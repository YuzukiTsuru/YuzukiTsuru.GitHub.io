---
title: 全志 V821（Andes A27L2）手写 RISC-V P 扩展算子实战：从逆向官方人形库到实机跑通 YOLOv5m、ResNet-18 与 MobileNetV2
date: 2027-01-01 12:15:00
tags: [Allwinner, V821, RISC-V, Andes, P-Extension, SIMD, ONNX, YOLOv5, ResNet, MobileNet, Avaota-F1]
---

全志 V821 没有独立 NPU，官方宣传的“AI 算子加速”来自主核 **Andes A27L2** 内建的 **RISC-V P 扩展（Packed-SIMD DSP `p0p5`）**、半精度浮点 `zfh1p0` 与晶心定制扩展 `xandes5p0`。

这篇文章记录完整的研究与实现过程：先拆解原厂人形检测库 `aw_person_detection_v821.h`（`libnn_p.so`）弄清它究竟用了哪些硬件指令，接着手写 13 条 RISC-V P 扩展算子和一个 108 KiB 的 ONNX INT8 轻量运行时，在 **Avaota F1（V821B，64 MiB DDR2）** 上跑通 **YOLOv5m（2117 万参数）**、**ResNet-18（1168 万参数）** 与 **MobileNetV2（349 万参数）** 三个真实 ONNX 模型，最后给出 64 MiB 内存下应对 `size_pool` 挤占的两套方案，以及逐字节对齐的纯 RV32IMAFDC 标量对比数据。

---

# 一、研究起点：拆解原厂 `aw_person_detection_v821.h` 与 `libnn_p.so`

在原厂 Tina SDK 的 `openwrt/package/allwinner/vision/person_detection/src/` 下，人形检测由 5 个预编译库组成：`libaw_person_det_v821`（前后处理）、`libaw_person_det_nn_v821`（静态展开的推理图与权重）、`libnn_p`（Andes NN 算子库）、`libnn_qt_dq_p`（量化与反量化）和 `libaw_utilities_nano`。

用原厂工具链 `nds32le-linux-musl-v5d` 检查 `libnn_p.so` 的 ELF 属性与版本串，可以看到它就是晶心为全志定制发布的 `libnn`（`nds_ver_321_ans-v1_0_1-release_allwinner_40d16055`），架构标签为：

```text
Tag_RISCV_arch: "rv32i2p0_m2p0_a2p0_f2p0_d2p0_c2p0_p0p5_zfh1p0_xandes5p0"
```

把 `libnn_p.so` 和 `libaw_person_det_nn_v821.so` 反汇编统计后，底层结构一目了然：

- **网络本体**：`libaw_person_det_nn_v821.so` 只导出一个函数 `run_nn()`，里面是静态展开的 200 次 `libnn_p` 算子调用（75 次 `conv_1x1`、56 次 `concate_s8_x`、33 次 `conv_HWC_s8`、26 次 `ew_add_s8_asym`、6 次 `maxpool_HWC_s8`、4 次 `upsampling2d_HWC_s8`），`.data` 权重 461.2 KiB，`.bss` 激活缓冲 302.4 KiB。
- **高频硬件指令**：`libnn_p.so` 里高频出现的扩展指令包括 `kmada`（655 处）、`sclip32`（556 处）、`maxw`（403 处）、`minw`（398 处）、`smaqa`（176 处）、`uclip32`（134 处）、`smaqa.su`（132 处）、`pkbb16`（78 处）、`smax8`（24 处）。
- **卷积热点内循环**：`riscv_nn_mat_mult_nt_t_s8` 用 32 位通用寄存器打包 4 个 `int8`，采用 `2×2` 分块加 4 路展开，一次迭代发射 16 条 `smaqa` 指令，完成 64 次 INT8 乘累加：

```asm
32870: lw    t1,4(s2)            # 一次载入 4 个 int8
32874: lw    a5,4(s3)
32878: lw    a7,4(s4)
3287c: lw    t3,4(a0)
32880: smaqa a4,s10,s9           # 4 路 int8 x int8 -> int32 乘累加
32884: smaqa a3,s10,a6
32888: smaqa a2,t4,s9
3288c: smaqa a1,t4,a6
```

把原厂 `pdet_demo.c` 链接 `pdet_320x192/musl` 静态库直接推到我们的 Buildroot musl 系统上试跑，出现了第一个关键发现：Avaota F1 的 `/proc/cpuinfo` 只报告 `isa : rv32imafdc`（DTS 没有写 `p`），但 **A27L2 硬件在用户态原生放行 `p0p5` 和 `xandes5p0` 指令，不需要改内核，也不需要在 OpenSBI 里额外开 CSR 位**。实测官方测试图 `0000004.png`（`320×192` 篮球合照）20 次循环平均 **`152.00 ms`（6.58 FPS）**，峰值内存 `2240 KiB`，前排检出 11 人，零 `SIGILL`。

---

# 二、工具链陷阱与手写 13 条 P 扩展指令

弄清硬件无需解锁后，下一步是自己手写 P 扩展算子并验证真实加速比。

### 2.1 GCC `-mext-dsp` 的两种写法与标量对照陷阱

原厂工具链 `riscv32-linux-musl-gcc`（10.4.0）传入 `-mext-dsp` 后会定义 `__riscv_dsp`、`__riscv_p == 5000` 和 `__riscv_xandes == 5000000`，同时在 `nds_intrinsic.h` 里提供全部 `__nds__*` 宏。也可以直接写裸内联汇编，但**计算类内联汇编不要加 `volatile`**，否则会阻止 GCC 把下一轮的 `lw` 提前调度到当前 `smaqa` 之前，在 A27L2 上会多出 15%~20% 的 Load-to-Use 停顿：

```c
// 方式 1：使用 <nds_intrinsic.h>（推荐，方便 GCC 调度寄存器）
int32_t acc = __nds__smaqa(acc, a4, b4);

// 方式 2：不带 volatile 的纯计算内联汇编
static inline int32_t asm_smaqa(int32_t acc, uint32_t a, uint32_t b) {
    __asm__("smaqa %0, %1, %2" : "+r"(acc) : "r"(a), "r"(b));
    return acc;
}
```

写微基准时踩到的第一个坑是**编译器悄悄帮标量对照组开了挂**。最初把标量循环和手写 `smaqa` 放在同一个 `.c` 文件里用 `-O3 -mext-dsp` 编译，反汇编一看：

- 标量 ReLU 循环被 GCC 自动向量化成了 4 路 `smax8`，跑出了 `1.00×` 的假平局。
- 标量 GEMM 里的 `acc += a[k] * b[k]` 被 GCC 自动融合成了 P 扩展指令 `maddr32`。

把标量对照组拆到独立文件 `ops_scalar.c`，强制传 `-march=rv32imafdc -mabi=ilp32d -mno-ext-dsp` 并用 `objdump` 检查确认 P 扩展指令清零后，才得到干净的硬件微基准（Avaota F1 实测，`64×320×128 = 2.62M MACs` GEMM 取 10 次平均，`256 KiB` ReLU 取 50 次平均）：

| 算子与实现 | 单次耗时 | 实测吞吐 | 相对加速比 |
|---|---:|---:|---:|
| GEMM：纯 RV32IM `1×1`（`mul+add`，`-mno-ext-dsp`） | `22.553 ms` | `116.2 MMAC/s` | `1.00×` |
| GEMM：纯 RV32IM `2×2` 分块（`mul+add`，`-mno-ext-dsp`） | `10.975 ms` | `238.9 MMAC/s` | `2.06×` |
| GEMM：GCC `-mext-dsp` 自动生成 `maddr32`（`2×2`） | `7.236 ms` | `362.3 MMAC/s` | `3.12×` |
| **GEMM：手写 `smaqa` `2×2` + 4× 展开** | **`2.033 ms`** | **`1289.7 MMAC/s`（2.58 GOPS）** | **`11.10×`**（相对同分块 RV32IM **`5.40×`**） |
| ReLU：纯 RV32IM 标量（`-mno-ext-dsp`） | `2.785 ms` | `94.1 MB/s` | `1.00×` |
| **ReLU：P 扩展 `smax8`（4 路并行）** | **`0.455 ms`** | **`576.2 MB/s`** | **`6.12×`** |

结论很明确：GCC 开 `-mext-dsp` 能自动向量化 ReLU，但**无法把 INT8 卷积点积识别成 `smaqa`**。手写 `smaqa` 比编译器自动生成的 `maddr32` 还能再快 **3.56×**。

### 2.2 本运行时用到的 13 条 P 扩展指令与算子映射

为了同时跑通 YOLOv5m、ResNet-18 与 MobileNetV2，运行时共手写了 13 条 `p0p5` 指令，全部封装在独立的 `src/ops_pext.c` 中：

| 指令 | Intrinsic | 位级语义（RV32） | 对应算子 |
|---|---|---|---|
| `smaqa` | `__nds__smaqa(r,a,b)` | `r += a0*b0 + a1*b1 + a2*b2 + a3*b3`（4 路 INT8 MAC） | Conv 1×1 / k×k / FC |
| `kmabb` / `kmatt` | `__nds__kmabb` / `kmatt` | 低/高 16 位有符号乘累加 `r = sat32(r + a*b)` | MobileNetV2 Depthwise 3×3 |
| `kmada` | `__nds__kmada(r,a,b)` | 2 路 `int16×int16→int32` 饱和乘加 | ResNet/YOLO/MNv2 残差 Add |
| `uclip32` | `__nds__uclip32(a,10)` | 单周期截断到 `[0, 1023]` | 1024 项 SiLU/ReLU/ReLU6 LUT 索引 |
| `sclip32` | `__nds__sclip32(a,7)` | 单周期截断到 `[-128, 127]` | INT8 重定量化饱和 |
| `smax8` | `__nds__smax8(a,b)` | 4 路并行有符号 `int8` 最大值 | YOLOv5 SPPF 5×5 / ResNet 3×3 MaxPool |
| `maxw` | `__nds__maxw(a,b)` | 单周期无分支 32 位最大值 | ResNet `Add + ReLU` 融合 |
| `pkbb16` / `pktt16` | `__nds__pkbb16` / `pktt16` | 16 位半字拼装 | 复制零点、拼装 `kmada` 操作数 |
| `sunpkd820` / `831` | `__nds__sunpkd820` / `831` | `4×int8` 符号扩展拆包为两组 `2×int16` | DWConv / Add / AvgPool / 反量化 |
| `sub16` | `__nds__sub16(a,b)` | 2 路并行 `int16` 减法 | 并行减去量化零点 `q - zp` |

整条从 ONNX 到 A27L2 Packed-SIMD 硬件流水的数据流如下：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 290" width="920" height="290" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-pext-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-pext-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-pext-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
  </defs>
  <!-- Stage 1: Offline ONNX Compiler -->
  <rect x="14" y="20" width="215" height="250" rx="10" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="121" y="45" text-anchor="middle" font-size="12" font-weight="700" fill="#3b82f6">离线 AOT 编译器 (Python)</text>
  <rect x="28" y="60" width="187" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="121" y="77" text-anchor="middle" font-size="10.2" font-weight="600" fill="var(--endspace-text-primary, #18181b)">标准 .onnx（Opset 12）</text>
  <text x="121" y="92" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">YOLOv5m / ResNet18 / MNv2</text>
  <rect x="28" y="110" width="187" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="121" y="128" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">ORT 激活校准 + 逐通道 INT8</text>
  <text x="121" y="144" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">NHWC 对齐 C%4=0 · zp 吸收进 Bias</text>
  <rect x="28" y="166" width="187" height="42" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="121" y="183" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">1024 项激活 LUT 生成</text>
  <text x="121" y="198" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">SiLU / ReLU / ReLU6（1 KiB/层）</text>
  <rect x="28" y="218" width="187" height="40" rx="6" fill="rgba(59,130,246,0.12)" stroke="#3b82f6"/>
  <text x="121" y="235" text-anchor="middle" font-size="10" font-weight="700" fill="#3b82f6">生命周期图着色 → .pnn</text>
  <text x="121" y="250" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">激活池 0.96~1.76 MiB</text>

  <line x1="229" y1="145" x2="268" y2="145" stroke="#3b82f6" stroke-width="1.8" marker-end="url(#arr-pext-b)"/>

  <!-- Stage 2: Runtime Memory Engine -->
  <rect x="272" y="20" width="228" height="250" rx="10" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="386" y="45" text-anchor="middle" font-size="12" font-weight="700" fill="#d97706">V821 轻量运行时（108 KiB）</text>
  <rect x="286" y="60" width="200" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#f59e0b"/>
  <text x="386" y="78" text-anchor="middle" font-size="10.2" font-weight="700" fill="#d97706">TF 卡权重流式读取 / 常驻</text>
  <text x="386" y="94" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">stream：复用单层最大权重缓冲</text>
  <text x="386" y="109" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">（2.54 MiB，免改 20M size_pool）</text>
  <rect x="286" y="128" width="200" height="56" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="386" y="146" text-anchor="middle" font-size="10.2" font-weight="600" fill="var(--endspace-text-primary, #18181b)">静态 Arena + 分块 im2col</text>
  <text x="386" y="162" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">每次 32 像素 → 仅 108 KiB 缓冲</text>
  <text x="386" y="176" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">边界填充 zp_in（避免假偏置）</text>
  <rect x="286" y="194" width="200" height="64" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981"/>
  <text x="386" y="213" text-anchor="middle" font-size="10.2" font-weight="700" fill="#10b981">双后端热切与逐字节校验</text>
  <text x="386" y="229" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">--backend pext | scalar | both</text>
  <text x="386" y="245" text-anchor="middle" font-size="9" fill="#10b981">3 模型输出 diff 全部为 0 B</text>

  <line x1="500" y1="145" x2="538" y2="145" stroke="#10b981" stroke-width="1.8" marker-end="url(#arr-pext-g)"/>

  <!-- Stage 3: Hand-written Andes P-Ext Kernels -->
  <rect x="542" y="20" width="364" height="250" rx="10" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#10b981" stroke-width="1.5"/>
  <text x="724" y="45" text-anchor="middle" font-size="12" font-weight="700" fill="#10b981">手写 Andes A27L2 P-Ext 算子（p0p5）</text>

  <rect x="556" y="58" width="336" height="58" rx="6" fill="rgba(16,185,129,0.12)" stroke="#10b981"/>
  <text x="724" y="76" text-anchor="middle" font-size="10.5" font-weight="700" fill="#10b981">Conv 1×1 / k×k / FC：2×2 分块 + 4× 展开 smaqa</text>
  <text x="724" y="92" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-primary, #18181b)">37 条指令 = 16 条 smaqa（64 INT8 MACs，双缓冲零停顿）</text>
  <text x="724" y="107" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">尾段：fcvt.w.s rne + uclip32(10) 查 1 KiB 激活表 / sclip32(7)</text>

  <rect x="556" y="124" width="336" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6"/>
  <text x="724" y="142" text-anchor="middle" font-size="10.2" font-weight="700" fill="#8b5cf6">Depthwise 3×3（MobileNetV2）：kmabb + kmatt</text>
  <text x="724" y="158" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">权重 [9, C_pad] 排布，单 lw 载入 4 通道 + sunpkd820/831 拆包</text>

  <rect x="556" y="176" width="164" height="82" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="638" y="195" text-anchor="middle" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #18181b)">MaxPool 3×3 / 5×5</text>
  <text x="638" y="213" text-anchor="middle" font-size="9.2" fill="#3b82f6">smax8 × 4 展开</text>
  <text x="638" y="230" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">每次 16 通道并行取大</text>
  <text x="638" y="246" text-anchor="middle" font-size="8.8" fill="#10b981">实测 4.0× ~ 4.75×</text>

  <rect x="728" y="176" width="164" height="82" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="810" y="195" text-anchor="middle" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Add(+ReLU) / 反量化</text>
  <text x="810" y="213" text-anchor="middle" font-size="9" fill="#3b82f6">pkbb16+sub16+kmada</text>
  <text x="810" y="230" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Q12 定点 + maxw 融合 ReLU</text>
  <text x="810" y="246" text-anchor="middle" font-size="8.8" fill="#10b981">实测 1.76× ~ 2.02×</text>
</svg>
</div>

---

# 三、全部算子的完整实现代码与反汇编验证

### 3.1 NHWC 对齐、输入零点吸收与公共指令封装

三个模型在离线编译时统一转换成 **NHWC（`[H, W, C_pad]`）**，所有通道步长向上对齐到 4 的倍数（输入 `C=3→4`，YOLOv5 检测头 `C=255→256`）。这样每个空间像素的起始地址天然 4 字节对齐，内循环可以直接用 `uint32_t *` 打包读取。

非对称激活 `(x_q - zp_in)` 与逐通道权重 `w_q[oc]` 做卷积时，离线把 `-zp_in * sum(w_q[oc])` 预吸收进 `bias_adj[oc]`，内循环变成纯 `smaqa` 点积，零点减法彻底移出循环。`im2col` 边界填充值必须填 `zp_in` 而不能填 `0`，否则边缘会引入 `-zp_in * s_in` 的虚假偏置。

首先在 `src/ops_pext.c` 顶部封装 13 条 Andes P 扩展指令、硬件浮点取整 `fcvt.w.s` 与统一的重定量化/1024 项激活 LUT 尾段（同一套代码通吃 YOLOv5m 的 **SiLU**、ResNet-18 的 **ReLU** 和 MobileNetV2 的 **ReLU6**）：

```c
#include <nds_intrinsic.h>

static inline int32_t fast_round_i32(float x) {
    int32_t r;
    __asm__("fcvt.w.s %0, %1, rne" : "=r"(r) : "f"(x));
    return r;
}

static inline int32_t  pext_smaqa(int32_t acc, uint32_t a, uint32_t b) { return __nds__smaqa(acc, a, b); }
static inline int32_t  pext_kmabb(int32_t acc, uint32_t a, uint32_t b) { return __nds__kmabb(acc, a, b); }
static inline int32_t  pext_kmatt(int32_t acc, uint32_t a, uint32_t b) { return __nds__kmatt(acc, a, b); }
static inline int32_t  pext_kmada(int32_t acc, uint32_t a, uint32_t b) { return __nds__kmada(acc, a, b); }
static inline int32_t  pext_sclip8(int32_t x)                          { return __nds__sclip32(x, 7); }
static inline uint32_t pext_uclip10(int32_t x)                         { return (uint32_t)__nds__uclip32(x, 10); }
static inline uint32_t pext_smax8(uint32_t a, uint32_t b)              { return __nds__smax8(a, b); }
static inline int32_t  pext_maxw(int32_t a, int32_t b)                 { return __nds__maxw(a, b); }
static inline uint32_t pext_pkbb16(uint32_t a, uint32_t b)             { return __nds__pkbb16(a, b); }
static inline uint32_t pext_pktt16(uint32_t a, uint32_t b)             { return __nds__pktt16(a, b); }
static inline uint32_t pext_sunpkd820(uint32_t a)                      { return __nds__sunpkd820(a); }
static inline uint32_t pext_sunpkd831(uint32_t a)                      { return __nds__sunpkd831(a); }
static inline uint32_t pext_sub16(uint32_t a, uint32_t b)              { return __nds__sub16(a, b); }

static inline int8_t requant_one(
    int32_t acc, float scale, float bias,
    int has_act, const int8_t *act_lut, float lut_scale, float lut_offset,
    float inv_s_out, int zp_out)
{
    float val = (float)acc * scale + bias;
    if (has_act) {
        int32_t idx = fast_round_i32(val * lut_scale + lut_offset);
        return act_lut[pext_uclip10(idx)];
    } else {
        int32_t q = fast_round_i32(val * inv_s_out) + zp_out;
        return (int8_t)pext_sclip8(q);
    }
}
```

### 3.2 算子 1：Conv 1×1 / k×k / FC（`2×2` 分块 + 4 路展开 `smaqa`）

`2×2` 输出分块同时维护 4 个累加器（2 像素 × 2 输出通道），访存指令减半。再沿 `K` 方向 4 路展开（每次 16 字节），全连接层（`Gemm 512→1000` / `1280→1000`）直接以 `N = 1` 复用下面的奇数 `N` 分支：

```c
static void pext_gemm_s8_requant(
    const int8_t *A, const int8_t *W, int8_t *Y,
    int N, int M, int K, int M_stride,
    const float *combined_scale, const float *bias_adj,
    int has_act, const int8_t *act_lut, float lut_scale, float lut_offset,
    float inv_s_out, int zp_out)
{
    const int K4 = K >> 2;
    const int K4_u4 = K4 & ~3;
    int n = 0;

    for (; n + 1 < N; n += 2) {
        const uint32_t *a0_base = (const uint32_t *)(A + (size_t)n * K);
        const uint32_t *a1_base = (const uint32_t *)(A + (size_t)(n + 1) * K);
        int8_t *y0 = Y + (size_t)n * M_stride;
        int8_t *y1 = Y + (size_t)(n + 1) * M_stride;

        int m = 0;
        for (; m + 1 < M; m += 2) {
            const uint32_t *w0 = (const uint32_t *)(W + (size_t)m * K);
            const uint32_t *w1 = (const uint32_t *)(W + (size_t)(m + 1) * K);
            const uint32_t *a0 = a0_base;
            const uint32_t *a1 = a1_base;

            int32_t c00 = 0, c01 = 0, c10 = 0, c11 = 0;
            int k = 0;

            for (; k < K4_u4; k += 4) {
                uint32_t va0 = a0[0], va1 = a1[0], vw0 = w0[0], vw1 = w1[0];
                c00 = pext_smaqa(c00, va0, vw0);
                c01 = pext_smaqa(c01, va0, vw1);
                c10 = pext_smaqa(c10, va1, vw0);
                c11 = pext_smaqa(c11, va1, vw1);

                va0 = a0[1]; va1 = a1[1]; vw0 = w0[1]; vw1 = w1[1];
                c00 = pext_smaqa(c00, va0, vw0);
                c01 = pext_smaqa(c01, va0, vw1);
                c10 = pext_smaqa(c10, va1, vw0);
                c11 = pext_smaqa(c11, va1, vw1);

                va0 = a0[2]; va1 = a1[2]; vw0 = w0[2]; vw1 = w1[2];
                c00 = pext_smaqa(c00, va0, vw0);
                c01 = pext_smaqa(c01, va0, vw1);
                c10 = pext_smaqa(c10, va1, vw0);
                c11 = pext_smaqa(c11, va1, vw1);

                va0 = a0[3]; va1 = a1[3]; vw0 = w0[3]; vw1 = w1[3];
                c00 = pext_smaqa(c00, va0, vw0);
                c01 = pext_smaqa(c01, va0, vw1);
                c10 = pext_smaqa(c10, va1, vw0);
                c11 = pext_smaqa(c11, va1, vw1);

                a0 += 4; a1 += 4; w0 += 4; w1 += 4;
            }
            for (; k < K4; k++) {
                uint32_t va0 = *a0++, va1 = *a1++, vw0 = *w0++, vw1 = *w1++;
                c00 = pext_smaqa(c00, va0, vw0);
                c01 = pext_smaqa(c01, va0, vw1);
                c10 = pext_smaqa(c10, va1, vw0);
                c11 = pext_smaqa(c11, va1, vw1);
            }

            float s0 = combined_scale[m],     b0 = bias_adj[m];
            float s1 = combined_scale[m + 1], b1 = bias_adj[m + 1];
            y0[m]     = requant_one(c00, s0, b0, has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
            y0[m + 1] = requant_one(c01, s1, b1, has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
            y1[m]     = requant_one(c10, s0, b0, has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
            y1[m + 1] = requant_one(c11, s1, b1, has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
        }
        if (m < M) {
            const uint32_t *w0 = (const uint32_t *)(W + (size_t)m * K);
            int32_t c00 = 0, c10 = 0;
            for (int k = 0; k < K4; k++) {
                uint32_t vw = w0[k];
                c00 = pext_smaqa(c00, a0_base[k], vw);
                c10 = pext_smaqa(c10, a1_base[k], vw);
            }
            float s0 = combined_scale[m], b0 = bias_adj[m];
            y0[m] = requant_one(c00, s0, b0, has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
            y1[m] = requant_one(c10, s0, b0, has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
        }
    }

    /* 奇数 N 尾段（同时处理 ResNet / MobileNetV2 的 FC 层 N=1） */
    for (; n < N; n++) {
        const uint32_t *a0_base = (const uint32_t *)(A + (size_t)n * K);
        int8_t *y0 = Y + (size_t)n * M_stride;
        int m = 0;
        for (; m + 1 < M; m += 2) {
            const uint32_t *w0 = (const uint32_t *)(W + (size_t)m * K);
            const uint32_t *w1 = (const uint32_t *)(W + (size_t)(m + 1) * K);
            const uint32_t *a0 = a0_base;
            int32_t c0 = 0, c1 = 0;
            int k = 0;
            for (; k < K4_u4; k += 4) {
                uint32_t va = a0[0]; c0 = pext_smaqa(c0, va, w0[0]); c1 = pext_smaqa(c1, va, w1[0]);
                va = a0[1];          c0 = pext_smaqa(c0, va, w0[1]); c1 = pext_smaqa(c1, va, w1[1]);
                va = a0[2];          c0 = pext_smaqa(c0, va, w0[2]); c1 = pext_smaqa(c1, va, w1[2]);
                va = a0[3];          c0 = pext_smaqa(c0, va, w0[3]); c1 = pext_smaqa(c1, va, w1[3]);
                a0 += 4; w0 += 4; w1 += 4;
            }
            for (; k < K4; k++) {
                uint32_t va = *a0++;
                c0 = pext_smaqa(c0, va, *w0++);
                c1 = pext_smaqa(c1, va, *w1++);
            }
            y0[m]     = requant_one(c0, combined_scale[m],     bias_adj[m],
                                    has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
            y0[m + 1] = requant_one(c1, combined_scale[m + 1], bias_adj[m + 1],
                                    has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
        }
        if (m < M) {
            const uint32_t *w0 = (const uint32_t *)(W + (size_t)m * K);
            int32_t c0 = 0;
            for (int k = 0; k < K4; k++) c0 = pext_smaqa(c0, a0_base[k], w0[k]);
            y0[m] = requant_one(c0, combined_scale[m], bias_adj[m],
                                has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
        }
    }
}
```

GCC 10.4.0 编译后在 `build/riscv/ops_pext.o` 中自动生成了零停顿的双缓冲流水：

```asm
 62a:   00442303        lw      t1,4(s0)        # 预取下一拍激活与权重
 62e:   0043a883        lw      a7,4(t2)
 632:   43c8            c.lw    a0,4(a5)
 634:   0042a803        lw      a6,4(t0)
 638:   c9ef85ff        smaqa   a1,t6,t5        # 消耗上一拍数据（16 条 smaqa = 64 MACs/轮）
 63c:   c9cf867f        smaqa   a2,t6,t3
 640:   c9ee86ff        smaqa   a3,t4,t5
 644:   c9ce877f        smaqa   a4,t4,t3
```

### 3.3 算子 2：Depthwise k×k 卷积（`sunpkd820/831` + `kmabb/kmatt`）

Depthwise 卷积每个通道独立计算，不能跨通道做 `smaqa` 点积。把 Depthwise 权重离线重排为 Tap-major 格式 `[kh * kw, C_pad]`，通道维每次 `lw` 载入 4 通道，用 `sunpkd820`/`sunpkd831` 拆包成两组 `2×int16`，直接喂给单周期 16×16 乘加指令 `kmabb`（低半字）和 `kmatt`（高半字）。边界像素通过预填 `zp_in` 的 `zp_row` 指针数组统一索引，内循环零分支：

```c
static void pext_dwconv2d_s8_requant(
    const int8_t *in, const int8_t *w_tap, int8_t *out,
    int Hin, int Win, int Hout, int Wout, int C_pad, int8_t zp_in,
    int kh, int kw, int stride, int pad,
    const float *combined_scale, const float *bias_adj,
    int has_act, const int8_t *act_lut, float lut_scale, float lut_offset,
    float inv_s_out, int zp_out)
{
    const int C4 = C_pad >> 2;
    const int n_taps = kh * kw;
    const uint32_t *w_tap4 = (const uint32_t *)w_tap;

    uint32_t zp_stack[512];
    uint32_t *zp_row = (C4 <= 512) ? zp_stack : (uint32_t *)malloc((size_t)C_pad);
    memset(zp_row, (uint8_t)zp_in, (size_t)C_pad);

    const uint32_t *ptrs[25];

    for (int oy = 0; oy < Hout; oy++) {
        int iy0 = oy * stride - pad;
        for (int ox = 0; ox < Wout; ox++) {
            int ix0 = ox * stride - pad;
            int t = 0;
            for (int ky = 0; ky < kh; ky++) {
                int iy = iy0 + ky;
                for (int kx = 0; kx < kw; kx++, t++) {
                    int ix = ix0 + kx;
                    if ((unsigned)iy < (unsigned)Hin && (unsigned)ix < (unsigned)Win) {
                        ptrs[t] = (const uint32_t *)(in + ((size_t)iy * Win + ix) * C_pad);
                    } else {
                        ptrs[t] = zp_row;
                    }
                }
            }

            uint32_t *dst4 = (uint32_t *)(out + ((size_t)oy * Wout + ox) * C_pad);
            for (int c4 = 0; c4 < C4; c4++) {
                int32_t a0 = 0, a1 = 0, a2 = 0, a3 = 0;
                const uint32_t *wt = w_tap4 + c4;

                if (n_taps == 9) {
                    for (int k = 0; k < 9; k++) {
                        uint32_t x4 = ptrs[k][c4];
                        uint32_t w4 = wt[k * C4];
                        uint32_t x20 = pext_sunpkd820(x4), x31 = pext_sunpkd831(x4);
                        uint32_t w20 = pext_sunpkd820(w4), w31 = pext_sunpkd831(w4);
                        a0 = pext_kmabb(a0, x20, w20);
                        a2 = pext_kmatt(a2, x20, w20);
                        a1 = pext_kmabb(a1, x31, w31);
                        a3 = pext_kmatt(a3, x31, w31);
                    }
                } else {
                    for (int k = 0; k < n_taps; k++) {
                        uint32_t x4 = ptrs[k][c4];
                        uint32_t w4 = wt[k * C4];
                        uint32_t x20 = pext_sunpkd820(x4), x31 = pext_sunpkd831(x4);
                        uint32_t w20 = pext_sunpkd820(w4), w31 = pext_sunpkd831(w4);
                        a0 = pext_kmabb(a0, x20, w20);
                        a2 = pext_kmatt(a2, x20, w20);
                        a1 = pext_kmabb(a1, x31, w31);
                        a3 = pext_kmatt(a3, x31, w31);
                    }
                }

                int c = c4 << 2;
                int8_t y0 = requant_one(a0, combined_scale[c + 0], bias_adj[c + 0], has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
                int8_t y1 = requant_one(a1, combined_scale[c + 1], bias_adj[c + 1], has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
                int8_t y2 = requant_one(a2, combined_scale[c + 2], bias_adj[c + 2], has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);
                int8_t y3 = requant_one(a3, combined_scale[c + 3], bias_adj[c + 3], has_act, act_lut, lut_scale, lut_offset, inv_s_out, zp_out);

                dst4[c4] = ((uint32_t)(uint8_t)y0)
                         | ((uint32_t)(uint8_t)y1 << 8)
                         | ((uint32_t)(uint8_t)y2 << 16)
                         | ((uint32_t)(uint8_t)y3 << 24);
            }
        }
    }

    if (zp_row != zp_stack) free(zp_row);
}
```

实测 MobileNetV2 全部 17 层 DWConv 3×3 总耗时从 `356.75 ms` 压到 **`124.36 ms`（2.87×）**。

### 3.4 算子 3：MaxPool2d（`smax8` 4 路并行最大值）

无论是 YOLOv5m SPPF 的 `5×5 s=1` 还是 ResNet-18 的 `3×3 s=2`，在 NHWC 下都按 4 路展开调用 `smax8`，一次比较 16 通道，实测加速 **3.99× ~ 4.75×**：

```c
static void pext_maxpool2d_s8(
    const int8_t *in, int8_t *out,
    int Hin, int Win, int Hout, int Wout, int C_pad, int k, int stride, int pad)
{
    const int C4 = C_pad >> 2;
    const int C4_u4 = C4 & ~3;

    for (int oy = 0; oy < Hout; oy++) {
        int iy0 = oy * stride - pad;
        int iy_start = iy0 < 0 ? 0 : iy0;
        int iy_end = iy0 + k;
        if (iy_end > Hin) iy_end = Hin;

        for (int ox = 0; ox < Wout; ox++) {
            int ix0 = ox * stride - pad;
            int ix_start = ix0 < 0 ? 0 : ix0;
            int ix_end = ix0 + k;
            if (ix_end > Win) ix_end = Win;

            uint32_t *dst = (uint32_t *)(out + ((size_t)oy * Wout + ox) * C_pad);
            memset(dst, 0x80, (size_t)C_pad); /* 0x80808080 = 四个 int8(-128) */

            for (int iy = iy_start; iy < iy_end; iy++) {
                for (int ix = ix_start; ix < ix_end; ix++) {
                    const uint32_t *src = (const uint32_t *)(in + ((size_t)iy * Win + ix) * C_pad);
                    int c = 0;
                    for (; c < C4_u4; c += 4) {
                        dst[c]     = pext_smax8(dst[c],     src[c]);
                        dst[c + 1] = pext_smax8(dst[c + 1], src[c + 1]);
                        dst[c + 2] = pext_smax8(dst[c + 2], src[c + 2]);
                        dst[c + 3] = pext_smax8(dst[c + 3], src[c + 3]);
                    }
                    for (; c < C4; c++) {
                        dst[c] = pext_smax8(dst[c], src[c]);
                    }
                }
            }
        }
    }
}
```

### 3.5 算子 4：残差 Add 与融合 `Add+ReLU`（`pkbb16/tt16` + `sunpkd820/831` + `sub16` + `kmada` + `maxw` + `sclip32`）

把两个分支的缩放比转成 Q12 定点，用 `pkbb16` 把 `[rb | ra]` 拼进同一个寄存器。循环内用 `sunpkd820/831` 与 `sub16` 减零点、`pkbb16/tt16` 配对后，一条 `kmada` 同时算完两项乘加。ResNet-18 的 `Add + ReLU` 只需在移位后多插一条 `pext_maxw(..., min_q)`，单周期融合 ReLU：

```c
static void pext_ew_add_s8(
    const int8_t *a, const int8_t *b, int8_t *out, int len,
    float sa, int zpa, float sb, int zpb, float sy, int zpy, int fuse_relu)
{
    int32_t ra_i = fast_round_i32((sa / sy) * 4096.0f);
    int32_t rb_i = fast_round_i32((sb / sy) * 4096.0f);

    if (ra_i >= -32768 && ra_i <= 32767 && rb_i >= -32768 && rb_i <= 32767) {
        const uint32_t zpa_pair = pext_pkbb16((uint32_t)zpa, (uint32_t)zpa);
        const uint32_t zpb_pair = pext_pkbb16((uint32_t)zpb, (uint32_t)zpb);
        const uint32_t coeff = pext_pkbb16((uint32_t)(uint16_t)(int16_t)rb_i,
                                           (uint32_t)(uint16_t)(int16_t)ra_i);
        const int32_t bias_q12 = (zpy << 12) + 2048;
        const int32_t min_q = fuse_relu ? zpy : -128;

        const uint32_t *a4 = (const uint32_t *)a;
        const uint32_t *b4 = (const uint32_t *)b;
        uint32_t *o4 = (uint32_t *)out;
        const int n4 = len >> 2;

        for (int i = 0; i < n4; i++) {
            uint32_t va = a4[i], vb = b4[i];
            uint32_t da20 = pext_sub16(pext_sunpkd820(va), zpa_pair);
            uint32_t da31 = pext_sub16(pext_sunpkd831(va), zpa_pair);
            uint32_t db20 = pext_sub16(pext_sunpkd820(vb), zpb_pair);
            uint32_t db31 = pext_sub16(pext_sunpkd831(vb), zpb_pair);

            uint32_t p0 = pext_pkbb16(db20, da20);
            uint32_t p1 = pext_pkbb16(db31, da31);
            uint32_t p2 = pext_pktt16(db20, da20);
            uint32_t p3 = pext_pktt16(db31, da31);

            int32_t r0 = pext_sclip8(pext_maxw(pext_kmada(bias_q12, p0, coeff) >> 12, min_q));
            int32_t r1 = pext_sclip8(pext_maxw(pext_kmada(bias_q12, p1, coeff) >> 12, min_q));
            int32_t r2 = pext_sclip8(pext_maxw(pext_kmada(bias_q12, p2, coeff) >> 12, min_q));
            int32_t r3 = pext_sclip8(pext_maxw(pext_kmada(bias_q12, p3, coeff) >> 12, min_q));

            o4[i] = ((uint32_t)(uint8_t)r0)
                  | ((uint32_t)(uint8_t)r1 << 8)
                  | ((uint32_t)(uint8_t)r2 << 16)
                  | ((uint32_t)(uint8_t)r3 << 24);
        }
        for (int i = n4 << 2; i < len; i++) {
            int32_t acc = bias_q12 + ((int32_t)a[i] - zpa) * ra_i + ((int32_t)b[i] - zpb) * rb_i;
            out[i] = (int8_t)pext_sclip8(pext_maxw(acc >> 12, min_q));
        }
    } else {
        float ra = sa / sy, rb = sb / sy;
        int32_t min_q = fuse_relu ? zpy : -128;
        for (int i = 0; i < len; i++) {
            float v = ((float)a[i] - zpa) * ra + ((float)b[i] - zpb) * rb + zpy;
            out[i] = (int8_t)pext_sclip8(pext_maxw(fast_round_i32(v), min_q));
        }
    }
}
```

### 3.6 算子 5~7：GlobalAveragePool、Concat 重定量化与检测头反量化

这三个辅助算子均采用 4 字节打包读取配合 `sunpkd820`/`sunpkd831`、`pkbb16`、`sub16` 与 `sclip32` 实现：

```c
/* GlobalAveragePool NHWC [H, W, C_pad] -> [1, 1, C_pad] */
static void pext_global_avgpool_s8(
    const int8_t *in, int8_t *out, int H, int W, int C_pad,
    float s_in, int zp_in, float s_out, int zp_out)
{
    const int HW = H * W;
    const int C4 = C_pad >> 2;
    const float mult = s_in / (s_out * (float)HW);
    const int32_t zp_sum = zp_in * HW;

    for (int c4 = 0; c4 < C4; c4++) {
        int32_t s0 = 0, s1 = 0, s2 = 0, s3 = 0;
        const uint32_t *p = ((const uint32_t *)in) + c4;
        for (int n = 0; n < HW; n++) {
            uint32_t v = p[(size_t)n * C4];
            uint32_t d20 = pext_sunpkd820(v);
            uint32_t d31 = pext_sunpkd831(v);
            s0 += (int16_t)(d20 & 0xFFFF);
            s2 += (int16_t)(d20 >> 16);
            s1 += (int16_t)(d31 & 0xFFFF);
            s3 += (int16_t)(d31 >> 16);
        }
        int32_t y0 = pext_sclip8(fast_round_i32((float)(s0 - zp_sum) * mult) + zp_out);
        int32_t y1 = pext_sclip8(fast_round_i32((float)(s1 - zp_sum) * mult) + zp_out);
        int32_t y2 = pext_sclip8(fast_round_i32((float)(s2 - zp_sum) * mult) + zp_out);
        int32_t y3 = pext_sclip8(fast_round_i32((float)(s3 - zp_sum) * mult) + zp_out);
        ((uint32_t *)out)[c4] = ((uint32_t)(uint8_t)y0)
                              | ((uint32_t)(uint8_t)y1 << 8)
                              | ((uint32_t)(uint8_t)y2 << 16)
                              | ((uint32_t)(uint8_t)y3 << 24);
    }
}

/* Concat 分支重定量化（Q12 定点缩放） */
static void pext_requant_s8(
    const int8_t *in, int8_t *out, int len,
    float s_in, int zp_in, float s_out, int zp_out)
{
    if (fabsf(s_in - s_out) < 1e-7f && zp_in == zp_out) {
        memcpy(out, in, (size_t)len);
        return;
    }
    int32_t r_q12 = fast_round_i32((s_in / s_out) * 4096.0f);
    int32_t bias_q12 = (zp_out << 12) + 2048;
    const uint32_t zp_pair = pext_pkbb16((uint32_t)zp_in, (uint32_t)zp_in);

    const uint32_t *src4 = (const uint32_t *)in;
    uint32_t *dst4 = (uint32_t *)out;
    int n4 = len >> 2;
    for (int i = 0; i < n4; i++) {
        uint32_t v = src4[i];
        uint32_t d20 = pext_sub16(pext_sunpkd820(v), zp_pair);
        uint32_t d31 = pext_sub16(pext_sunpkd831(v), zp_pair);
        int32_t x0 = (int16_t)(d20 & 0xFFFF);
        int32_t x1 = (int16_t)(d31 & 0xFFFF);
        int32_t x2 = (int16_t)(d20 >> 16);
        int32_t x3 = (int16_t)(d31 >> 16);

        int32_t y0 = pext_sclip8((bias_q12 + x0 * r_q12) >> 12);
        int32_t y1 = pext_sclip8((bias_q12 + x1 * r_q12) >> 12);
        int32_t y2 = pext_sclip8((bias_q12 + x2 * r_q12) >> 12);
        int32_t y3 = pext_sclip8((bias_q12 + x3 * r_q12) >> 12);

        dst4[i] = ((uint32_t)(uint8_t)y0)
                | ((uint32_t)(uint8_t)y1 << 8)
                | ((uint32_t)(uint8_t)y2 << 16)
                | ((uint32_t)(uint8_t)y3 << 24);
    }
    for (int i = n4 << 2; i < len; i++) {
        int32_t acc = bias_q12 + ((int32_t)in[i] - zp_in) * r_q12;
        out[i] = (int8_t)pext_sclip8(acc >> 12);
    }
}

/* 检测头 / 分类输出反量化 int8 -> float32 */
static void pext_dequantize_s8_f32(
    const int8_t *in, float *out, int len, float scale, int zp)
{
    const uint32_t zp_pair = pext_pkbb16((uint32_t)zp, (uint32_t)zp);
    const uint32_t *src4 = (const uint32_t *)in;
    int n4 = len >> 2;
    for (int i = 0; i < n4; i++) {
        uint32_t v = src4[i];
        uint32_t d20 = pext_sub16(pext_sunpkd820(v), zp_pair);
        uint32_t d31 = pext_sub16(pext_sunpkd831(v), zp_pair);
        out[i * 4 + 0] = (float)(int16_t)(d20 & 0xFFFF) * scale;
        out[i * 4 + 1] = (float)(int16_t)(d31 & 0xFFFF) * scale;
        out[i * 4 + 2] = (float)(int16_t)(d20 >> 16) * scale;
        out[i * 4 + 3] = (float)(int16_t)(d31 >> 16) * scale;
    }
    for (int i = n4 << 2; i < len; i++) {
        out[i] = (float)((int32_t)in[i] - zp) * scale;
    }
}
```

通过 `make verify-disasm` 验证编译产物：

```text
=== P-ext instruction counts in ops_pext.o ===
     33 smaqa      28 sclip32    25 sunpkd831  25 sunpkd820
     20 kmatt      20 kmabb      13 uclip32     8 sub16
      8 maxw        7 pkbb16      5 smax8       4 kmada       2 pktt16
=== Verify ZERO P-ext instructions in ops_scalar.o ===
CLEAN: 0 P-ext instructions in ops_scalar.o
```

---

# 四、64 MiB DDR2 跑 2117 万参数模型：OOM 现场与 `size_pool` 解法

Avaota F1 只有 64 MiB DDR2，设备树 `avaota-f1.dts` 里为 VIN 摄像头和 VE 硬件编码器预留了 **20 MiB `size_pool`**（`0x01400000`），加上内核与 CMA，开机后 `free -m` 显示 Linux 仅剩 **`15 MiB` 可用内存**。

YOLOv5m INT8 模型重达 `20.41 MiB`，用 `--mode resident` 试图整包常驻内存时，串口立刻打印出 OOM Killer 日志：

```text
[ 1897.326299] [   285]     0   285     5901     3712    28672        0             0 yolov5m_pext
[ 1897.374337] Out of memory: Killed process 285 (yolov5m_pext) total-vm:23604kB, anon-rss:14756kB, file-rss:4kB, shmem-rss:88kB
```

实测总结出两套互补方案：

1. **软件侧压榨内存（免改 DTS，保留摄像头与 VE 的 20 MiB `size_pool`）**：
   - 离线生命周期图着色把全部激活张量压进单一 Arena（YOLOv5m `1.76 MiB`、ResNet-18 `0.96 MiB`、MobileNetV2 `1.44 MiB`）。
   - `im2col` 按 32 像素分块，临时缓冲从 >10 MiB 降到 **`108 KiB`**。
   - `--mode stream` 只分配一块“单层最大权重”缓冲（YOLOv5m `2.54 MiB`、ResNet-18 `2.25 MiB`），每层推理前从 TF 卡顺序 `pread`。相比 `--mode mmap`（`madvise(MADV_DONTNEED)` 会在 GEMM 热循环中触发 4 KiB 缺页中断，YOLOv5m 慢 316 ms），`--mode stream` 更快且峰值 `VmRSS` 仅 **3.3 ~ 5.1 MiB**。
   - 像 MobileNetV2 这样整包仅 `3.49 MiB` 的模型，哪怕不改 `size_pool` 也能直接跑 `--mode resident`（零 I/O，驻留内存 `5.57 MiB`）。

2. **设备树裁剪 `size_pool`（纯 AI 推理、想让 YOLOv5m / ResNet-18 全权重常驻或跑 640×640）**：
   把 `avaota-f1.dts` 中 `reserved-memory/size_pool` 与 `heap_size_pool@0` 两处的 `0x01400000`（20 MiB）同步缩到 `0x00400000`（4 MiB），可直接归还 **16 MiB DDR2** 给 Linux（可用内存升至 `~31 MiB`），从而开启 `--mode resident` 省掉 YOLOv5m 每帧 `733 ms`（或 ResNet-18 `349 ms`）的 TF 卡读盘开销：

```diff
         size_pool {
-            reg = <0 0x82000000 0 0x01400000>;
+            reg = <0 0x82000000 0 0x00400000>; /* 20 MiB -> 4 MiB */
         };
...
     heap_size_pool@0 {
         heap-base = <0x82000000>;
-        heap-size = <0x01400000>;
+        heap-size = <0x00400000>;
```

---

# 五、三模型 Avaota F1 实机性能与精度汇总

三个模型全部由真实预训练 PyTorch 权重导出标准 Opset-12 ONNX（Ultralytics YOLOv5m v7.0、torchvision ResNet-18 / MobileNetV2 ImageNet-1k），再通过离线编译器量化为 `.pnn`，最终在 Avaota F1 上用同一可执行文件（`108 KiB`）执行 `--backend both` 完成实机计时与输出逐字节核验。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 275" width="920" height="275" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="460" y="24" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Avaota F1（V821B / A27L2）三模型纯计算耗时与持续吞吐对比</text>
  <!-- Legend -->
  <rect x="275" y="38" width="14" height="10" rx="2" fill="#94a3b8"/>
  <text x="295" y="47" font-size="10.2" fill="var(--endspace-text-secondary, #52525b)">纯 RV32IMAFDC 标量（同 2×2 分块，-mno-ext-dsp）</text>
  <rect x="575" y="38" width="14" height="10" rx="2" fill="#10b981"/>
  <text x="595" y="47" font-size="10.2" fill="#10b981" font-weight="600">手写 Andes P-Ext（-mext-dsp）</text>

  <!-- Row 1: YOLOv5m -->
  <text x="18" y="88" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">YOLOv5m (320²)</text>
  <text x="18" y="104" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">21.17M · 6.153 GMACs</text>
  <rect x="165" y="72" width="520" height="16" rx="3" fill="#94a3b8" opacity="0.75"/>
  <text x="692" y="84" font-size="10" fill="var(--endspace-text-secondary, #52525b)">27848 ms（221 MMAC/s）</text>
  <rect x="165" y="93" width="93" height="16" rx="3" fill="#10b981"/>
  <text x="265" y="105" font-size="10.5" font-weight="700" fill="#10b981">4953 ms · 1242 MMAC/s (2.48 GOPS) · 5.62×</text>

  <!-- Row 2: ResNet-18 -->
  <text x="18" y="156" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">ResNet-18 (224²)</text>
  <text x="18" y="172" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">11.68M · 1.853 GMACs</text>
  <rect x="165" y="140" width="460" height="16" rx="3" fill="#94a3b8" opacity="0.75"/>
  <text x="632" y="152" font-size="10" fill="var(--endspace-text-secondary, #52525b)">8423 ms（220 MMAC/s）</text>
  <rect x="165" y="161" width="80" height="16" rx="3" fill="#10b981"/>
  <text x="252" y="173" font-size="10.5" font-weight="700" fill="#10b981">1459 ms · 1270 MMAC/s (2.54 GOPS) · 5.77×</text>

  <!-- Row 3: MobileNetV2 -->
  <text x="18" y="224" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">MobileNetV2 (224²)</text>
  <text x="18" y="240" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">3.49M · 0.304 GMACs</text>
  <rect x="165" y="208" width="400" height="16" rx="3" fill="#94a3b8" opacity="0.75"/>
  <text x="572" y="220" font-size="10" fill="var(--endspace-text-secondary, #52525b)">1756 ms（173 MMAC/s）</text>
  <rect x="165" y="229" width="103" height="16" rx="3" fill="#3b82f6"/>
  <text x="275" y="241" font-size="10.5" font-weight="700" fill="#3b82f6">450 ms (2.22 FPS) · 677 MMAC/s (1.35 GOPS) · 3.90×</text>

  <text x="165" y="266" font-size="9" fill="var(--endspace-text-secondary, #52525b)">注：每行条形按该模型自身标量耗时归一化展示加速比例，三模型逐字节误差均为 0 B（BIT-EXACT PASS）。</text>
</svg>
</div>

完整分算子实测表：

| 模型（输入） | INT8 体积 / Arena | 权重模式 | 标量总耗时 | P 扩展总耗时（纯计算） | 纯计算加速 | 持续吞吐 | 驻留内存 `VmRSS` | 逐字节误差 |
|---|---|---|---:|---:|---:|---:|---:|---|
| **YOLOv5m** (`320×320`) | `20.41 MiB` / `1.76 MiB` | `stream` | `28583.20 ms` | **`5685.77 ms`**（`4952.80 ms`） | **`5.62×`** | `1242.4 MMAC/s` | `5.06 MiB` | `0 / 537600` |
| **ResNet-18** (`224×224`) | `11.20 MiB` / `0.96 MiB` | `stream` | `8622.22 ms` | **`1808.04 ms`**（`1459.41 ms`） | **`5.77×`** | `1270.0 MMAC/s` | `3.96 MiB` | `0 / 1008` |
| **MobileNetV2** (`224×224`) | `3.49 MiB` / `1.44 MiB` | `resident` | `1756.52 ms` | **`450.15 ms`**（`449.98 ms`） | **`3.90×`** | `676.5 MMAC/s` | `5.57 MiB` | `0 / 1008` |

三组数据放在一起看，可以清楚看出算术强度对 RISC-V P 扩展利用率的影响：

- **ResNet-18**（98.7% 为标准 `3×3` 卷积，`Conv k×k` 单项加速 **`6.02×`**）与 **YOLOv5m**（`Conv k×k` **`5.89×`**、`Conv 1×1` **`5.53×`**）算术强度高，整网持续算力稳定在 **`1.24 ~ 1.27 GMAC/s`（2.48 ~ 2.54 GOPS）**，吃满了单层 GEMM 微基准上限（`1.29 GMAC/s`）的 **96% ~ 98.5%**。
- **MobileNetV2** 虽然总耗时最短（**450 ms / 2.22 FPS**），但 17 层 Depthwise `3×3` 卷积访存占比大（单通道每像素仅 9 次 MAC），即便手写 `kmabb`/`kmatt` 带来了 **2.87×** 加速，DWConv 仍占总耗时的 27.6%（`124.36 ms`），同时窄通道 `1×1` 点卷积的尾段重定量化占比略高（`Conv 1×1` 加速 **4.50×**），因此整网有效吞吐落在 `676.5 MMAC/s`。

实机识别与检测精度对照（均与宿主机 FP32 ONNX Runtime 吻合）：

- **YOLOv5m**：`bus.jpg` 检出 3 名行人与 1 辆公交（`0.730 ~ 0.912`），`zidane.jpg` 检出 4 人与领带（`0.357 ~ 0.917`），`0000004.png` 检出前排全部 12 人（`0.710 ~ 0.842`）。
- **ResNet-18**：`dog.jpg` Top-1 为 **Samoyed（0.7709）**、Top-2 Arctic fox（0.1071），`bus.jpg` Top-1 为 **minibus（0.5596）**、Top-2 police van（0.1593）。
- **MobileNetV2**：`dog.jpg` Top-1 为 **Samoyed（0.6761）**、Top-2 West Highland white terrier（0.1796），`bus.jpg` Top-2 为 golfcart / minibus。

下图为 Avaota F1 板端实机推理 `bus.jpg` 后直接画框导出的检测结果：

![Avaota F1 实机手写 Andes P 扩展跑 YOLOv5m 检测结果](/images/post/2027-01-01-avaota-f1-v821-andes-pext-onnx-operators/det_bus.png)

---

# 六、完整示例：把一个标准 ONNX 模型真正跑起来

仅有上面的算子函数还不够，把一个 `.onnx` 文件变成 Avaota F1 上可运行的推理程序，还需要串联四个环节：导出标准 ONNX、离线校准并打包成 `.pnn`、在 C 端按拓扑序调度算子（含分块 `im2col`）、交叉编译并上板运行。下面以 **ResNet-18（`resnet18_224.onnx`）** 为例给出完整可复现代码。

### 6.1 第一步：导出融合 BN 后的标准 ONNX

推理阶段先把 `Conv2d + BatchNorm2d` 合并为单个带偏置的 `Conv2d`，再导出 Opset-12 ONNX：

```python
import torch, torchvision.models as models

def fuse_conv_bn(conv, bn):
    w = conv.weight.detach().clone()
    b = conv.bias.detach().clone() if conv.bias is not None else torch.zeros(w.size(0))
    scale = bn.weight / torch.sqrt(bn.running_var + bn.eps)
    fused = torch.nn.Conv2d(conv.in_channels, conv.out_channels, conv.kernel_size,
                            stride=conv.stride, padding=conv.padding, groups=conv.groups, bias=True)
    fused.weight.data.copy_(w * scale.view(-1, 1, 1, 1))
    fused.bias.data.copy_((b - bn.running_mean) * scale + bn.bias)
    return fused

net = models.resnet18(weights=models.ResNet18_Weights.IMAGENET1K_V1).eval()
# 递归把模型里所有 (conv, bn) 融合后导出
torch.onnx.export(net, torch.zeros(1, 3, 224, 224), "resnet18_224.onnx",
                  opset_version=12, input_names=["input"], output_names=["logits"], dynamo=False)
```

### 6.2 第二步：ONNX 激活校准、NHWC 权重重排与 `.pnn` 打包

离线编译器用 `onnx` 解析图节点、用 `onnxruntime` 在真实图片上跑一遍 FP32 收集每层激活范围，然后完成三件事：权重转 NHWC 并按通道对称量化、把输入零点 `zp_in` 吸收到偏置 `bias_adj`、生成 1024 项激活 LUT 并写入 `.pnn` 二进制文件。核心量化逻辑如下（完整脚本见工程 `tools/compile_classifier_onnx.py` 与 `tools/compile_yolov5m_onnx.py`）：

```python
# 1. Conv 权重 [Cout, Cin, kh, kw] -> NHWC [Cout, kh * kw * Cin_pad]
w_nhwc = np.zeros((Cout, kh, kw, Cin_pad), dtype=np.float32)
w_nhwc[:, :, :, :Cin] = w.transpose(0, 2, 3, 1)
w_flat = w_nhwc.reshape(Cout, kh * kw * Cin_pad)

# 2. 逐通道对称量化 + 吸收输入零点 zp_in 到 bias_adj
w_scale = np.maximum(np.max(np.abs(w_flat), axis=1), 1e-6) / 127.0
w_q = np.clip(np.rint(w_flat / w_scale[:, None]), -127, 127).astype(np.int8)
combined_scale = (s_in * w_scale).astype(np.float32)
bias_adj = (bias - combined_scale * float(zp_in) * w_q.astype(np.int32).sum(axis=1)).astype(np.float32)

# 3. 预生成 1024 项激活查找表（ReLU / ReLU6 / SiLU 通用）
lut_scale = 1023.0 / (hi - lo)
lut_offset = -lo * lut_scale
xs = lo + np.arange(1024, dtype=np.float64) / lut_scale
ys = np.maximum(xs, 0.0)  # ReLU6 换为 np.clip(xs, 0, 6)，SiLU 换为 xs / (1 + np.exp(-xs))
act_lut = np.clip(np.rint(ys / s_out) + zp_out, -128, 127).astype(np.int8)
```

执行编译命令生成板端模型：

```bash
python3 tools/compile_classifier_onnx.py \
  --onnx resnet18_224.onnx \
  --calib dog.jpg bus.jpg zidane.jpg \
  --out resnet18_224_int8.pnn
```

### 6.3 第三步：C 端图执行器与端到端调用示例

在 C 端，`pnn_run()` 按离线排好的拓扑顺序逐算子分发到前面手写的 `PnnBackend` 函数指针。`1×1` 卷积与全连接层直接把 NHWC 激活送进 `be->gemm_s8_requant()`，`k×k` 卷积则每次只展开 32 个输出像素做 `im2col_tile_nhwc()`（仅占 `108 KiB` 临时缓冲）：

```c
/* 分块 im2col：越界边界必须填充输入零点 zp_in */
static void im2col_tile_nhwc(
    const int8_t *in, int Hin, int Win, int Cin_pad, int8_t zp_in,
    int Wout, int kh, int kw, int stride, int pad,
    int p_start, int p_count, int8_t *col)
{
    const int K = kh * kw * Cin_pad;
    for (int i = 0; i < p_count; i++) {
        int pix = p_start + i;
        int oy = pix / Wout, ox = pix - oy * Wout;
        int iy0 = oy * stride - pad, ix0 = ox * stride - pad;
        int8_t *dst = col + (size_t)i * K;
        for (int ky = 0; ky < kh; ky++) {
            int iy = iy0 + ky;
            if ((unsigned)iy >= (unsigned)Hin) {
                memset(dst, (uint8_t)zp_in, (size_t)kw * Cin_pad);
                dst += kw * Cin_pad;
                continue;
            }
            const int8_t *row_in = in + (size_t)iy * Win * Cin_pad;
            for (int kx = 0; kx < kw; kx++) {
                int ix = ix0 + kx;
                if ((unsigned)ix >= (unsigned)Win)
                    memset(dst, (uint8_t)zp_in, (size_t)Cin_pad);
                else
                    memcpy(dst, row_in + (size_t)ix * Cin_pad, (size_t)Cin_pad);
                dst += Cin_pad;
            }
        }
    }
}

/* 图执行器核心循环：顺序遍历 .pnn 算子表并调度手写 P 扩展算子 */
int pnn_run(PnnModel *m, const PnnBackend *be, PnnProfile *prof) {
    for (uint32_t i = 0; i < m->hdr.num_ops; i++) {
        const PnnOpDesc *op = &m->ops[i];
        const PnnTensorDesc *tout = &m->tensors[op->output];
        int8_t *out_ptr = m->arena + tout->offset;

        if (op->type == PNN_OP_CONV2D || op->type == PNN_OP_CONV2D_ACT) {
            const PnnTensorDesc *tin = &m->tensors[op->inputs[0]];
            const int8_t *in_ptr = m->arena + tin->offset;
            const uint8_t *blob = fetch_op_weights(m, op, prof); /* stream 模式 pread，resident 模式直接取偏移 */
            int N = (int)(tout->h * tout->w), M = (int)tout->c, K = (int)op->k_padded;
            int has_act = (op->type == PNN_OP_CONV2D_ACT);

            const int8_t *w_q    = (const int8_t *)blob;
            const float *c_scale = (const float *)(blob + (size_t)M * K);
            const float *b_adj   = c_scale + M;
            const int8_t *lut    = has_act ? (const int8_t *)(b_adj + M) : NULL;

            if (op->kh == 1 && op->kw == 1 && op->stride == 1 && op->pad == 0) {
                be->gemm_s8_requant(in_ptr, w_q, out_ptr, N, M, K, (int)tout->c_pad,
                                    c_scale, b_adj, has_act, lut, op->lut_scale, op->lut_offset,
                                    1.0f / tout->scale, tout->zp);
            } else {
                for (int p0 = 0; p0 < N; p0 += m->tile_pixels) {
                    int cnt = (N - p0 > m->tile_pixels) ? m->tile_pixels : (N - p0);
                    im2col_tile_nhwc(in_ptr, (int)tin->h, (int)tin->w, (int)tin->c_pad, (int8_t)tin->zp,
                                     (int)tout->w, (int)op->kh, (int)op->kw, (int)op->stride, (int)op->pad,
                                     p0, cnt, m->im2col_buf);
                    be->gemm_s8_requant(m->im2col_buf, w_q, out_ptr + (size_t)p0 * tout->c_pad,
                                        cnt, M, K, (int)tout->c_pad,
                                        c_scale, b_adj, has_act, lut, op->lut_scale, op->lut_offset,
                                        1.0f / tout->scale, tout->zp);
                }
            }
        } else if (op->type == PNN_OP_DWCONV2D || op->type == PNN_OP_DWCONV2D_ACT) {
            /* 调度 be->dwconv2d_s8_requant(...) */
        } else if (op->type == PNN_OP_MAXPOOL) {
            const PnnTensorDesc *tin = &m->tensors[op->inputs[0]];
            be->maxpool2d_s8(m->arena + tin->offset, out_ptr,
                             (int)tin->h, (int)tin->w, (int)tout->h, (int)tout->w,
                             (int)tin->c_pad, (int)op->kh, (int)op->stride, (int)op->pad);
        } else if (op->type == PNN_OP_ADD || op->type == PNN_OP_ADD_RELU) {
            const PnnTensorDesc *ta = &m->tensors[op->inputs[0]];
            const PnnTensorDesc *tb = &m->tensors[op->inputs[1]];
            be->ew_add_s8(m->arena + ta->offset, m->arena + tb->offset, out_ptr,
                          (int)(tout->h * tout->w * tout->c_pad),
                          ta->scale, ta->zp, tb->scale, tb->zp, tout->scale, tout->zp,
                          op->type == PNN_OP_ADD_RELU);
        } else if (op->type == PNN_OP_GLOBAL_AVGPOOL) {
            const PnnTensorDesc *tin = &m->tensors[op->inputs[0]];
            be->global_avgpool_s8(m->arena + tin->offset, out_ptr,
                                  (int)tin->h, (int)tin->w, (int)tin->c_pad,
                                  tin->scale, tin->zp, tout->scale, tout->zp);
        }
    }
    return 0;
}
```

主程序只需要 4 步即可完成图片加载、推理、Top-5 解码和释放：

```c
PnnModel m;
PnnProfile prof;
ClsTopK topk[5];
int orig_w = 0, orig_h = 0;

/* 1. 加载编译好的 .pnn 模型（stream 模式仅分配 0.96 MiB Arena + 2.25 MiB 权重复用缓冲） */
if (pnn_load(&m, "/mnt/tf/resnet18_224_int8.pnn", PNN_LOAD_STREAM) != 0) return -1;

/* 2. 读取图片，256 短边缩放 + 224 中心裁剪 + ImageNet 归一化量化到输入张量 */
cls_load_imagenet_to_input("/mnt/tf/dog.jpg", &m, &orig_w, &orig_h);

/* 3. 调用手写 Andes P 扩展后端执行全图推理 */
pnn_run(&m, &PNN_BACKEND_PEXT, &prof);

/* 4. 反量化 1000 维 logits，做 Softmax 取 Top-5 */
cls_decode_topk(&m, &PNN_BACKEND_PEXT, topk, 5, &prof.decode_ms);
printf("Pure compute: %.2f ms (%.1f MMAC/s), Top-1 class=%d prob=%.4f\n",
       prof.total_ms - prof.weight_io_ms,
       (prof.total_macs / 1e6) / ((prof.total_ms - prof.weight_io_ms) / 1e3),
       topk[0].cls_id, topk[0].prob);

pnn_free(&m);
```

### 6.4 第四步：交叉编译、推送与上板运行

```bash
# 1. 交叉编译并校验反汇编（确认 ops_pext.o 含全部 P 扩展指令、ops_scalar.o 为 0）
make clean && make all verify-disasm

# 2. 推送到 Avaota F1 后实机运行三个模型
/tmp/yolov5m_pext --model /mnt/tf/yolov5m_320_int8.pnn     --image /mnt/tf/bus.jpg --backend both --mode stream
/tmp/yolov5m_pext --model /mnt/tf/resnet18_224_int8.pnn    --image /mnt/tf/dog.jpg --labels /mnt/tf/imagenet_classes.txt --backend both --mode stream
/tmp/yolov5m_pext --model /mnt/tf/mobilenetv2_224_int8.pnn --image /mnt/tf/bus.jpg --labels /mnt/tf/imagenet_classes.txt --backend both --mode resident
```

在 Avaota F1 上执行 ResNet-18 命令的实机终端输出如下：

```text
Loaded /mnt/tf/resnet18_224_int8.pnn (CLASSIFY, 224x224, 31 ops, arena=0.96 MiB, max_layer=2.25 MiB, mode=stream)

=== Profile (pext) ===
  Total inference  :  1898.62 ms (1.853 GMACs, 976.2 MMAC/s eff)
  Pure compute     :  1456.47 ms (1272.5 MMAC/s)
    Conv 1x1 / FC  :     1.01 ms
    Conv kxk GEMM  :  1379.00 ms
    im2col (tiled) :    59.53 ms
    Weight I/O     :   442.15 ms
    MaxPool        :     3.73 ms
    Add (Residual) :     9.01 ms
    GlobalAvgPool  :     0.25 ms
    Post Decode    :     0.37 ms

=== Top-5 Predictions on /mnt/tf/dog.jpg (1546x1213) ===
  #1 [258] Samoyed                  prob=0.7709 (logit=14.98)
  #2 [279] Arctic fox               prob=0.1071 (logit=13.01)
  #3 [270] white wolf               prob=0.0818 (logit=12.74)
  #4 [203] West Highland white terrier prob=0.0087 (logit=10.50)
  #5 [248] Eskimo dog               prob=0.0079 (logit=10.41)
[MEM] VmHWM:    11704 kB  VmRSS:     4080 kB
```
