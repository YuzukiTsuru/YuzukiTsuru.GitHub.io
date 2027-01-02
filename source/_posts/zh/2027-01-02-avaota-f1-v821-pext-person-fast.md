---
title: 'V821 单核 38ms 人形检测：微内核、蒸馏与门控'
date: 2027-01-02 10:30:00
mathjax: true
tags: [Allwinner, V821, RISC-V, Andes, P-Extension, QAT, Knowledge-Distillation, Person-Detection, Avaota-F1]
---

### 摘要

在无独立 NPU 的单核低功耗 IPC 芯片（全志 V821B，Andes A27L2 RV32 + P-Extension `p0p5`，32 KiB L1 D-Cache，64 MiB DDR2）上，人形检测算法必须与 ISP 3A、H.264/H.265 编码、WiFi/RTSP 推流及主控业务共享同一颗 CPU 核心。即便算法达到 $132\ \text{ms}$ 的单帧推理延迟，在 15 FPS 隔 8 帧调用下仍会占用 $26.2\%$ 单核 CPU，留给系统业务的算力余量捉襟见肘。针对单核量产的硬性 CPU 预算约束，本文从微架构执行、网络容量蒸馏与时序计算剪枝三个正交层级展开联合优化，提出 `PExtPersonNet-Fast`（`v2.1f`）及其零溢出汇编运行时：

1. **微核层（零精度损失 $1.70\times$ 加速）**：手写 16 累加器零栈溢出 $4\times 4$ RV32 P-Ext 汇编微内核（`51` 条指令执行 `32` 条 `smaqa`），以单周期定点链 `kmmac.u` $\to$ `sra.u` $\to$ `sclip32` $\to$ `insb` 取代全部浮点重排与 1024 字节 $\mathrm{ReLU6}$ LUT 查表，并引入 16 KiB L1 动态分块与水平重叠复用 `pack4`，将既有 `v2.1` 推理耗时从 $132.91\ \text{ms}$ 压至 $78.41\ \text{ms}$（$1820.2\ \text{MMAC/s}$）。
2. **模型层（同分辨率 4 对齐剪枝 + 同网格教师蒸馏）**：保持 $320\times 192$ 输入与 $40\times 24$ P3 细粒度网格不变，将隐藏宽度裁剪至 4 对齐序列 $\{12, 24, 32, 44, 48\}$（算力降至 $59.35\ \text{MMACs}$，完整 `.pnn` 仅 $184.8\ \text{KiB}$），并以 `v2.1` 浮点模型作为同网格教师执行目标置信度与前景框蒸馏，经 Masked-STE QAT 后取得 $41.00\%$ COCO `val2017` $\mathrm{AP}_{50}$（相对 FP32 零掉点，$+0.21\%$）。
3. **系统层（P-Ext `pbsada` $8\times 6$ 分块运动门控）**：利用 4 路并行绝对差累加指令 `pbsada` 在 $64\times 48$ 亮度图上执行 48 块局部运动检测（单次跳过耗时 $0.12\ \text{ms}$），结合在场目标保持、静态背景累积与周期心跳机制，避免慢速与静止人员漏检。

在 Avaota F1 实机评测中，`v2.1f` 单帧纯推理耗时 **$37.66\ \text{ms}$（$26.56\ \text{FPS}$）**，较全志原厂闭源库 `pdet_320x192`（$160.28\ \text{ms}$）快 **$4.26\times$**，驻留内存仅 $1628\ \text{KiB}$（较原厂低 $27.3\%$），1/8 隔帧满运动 AI CPU 降至约 **$7.1\%$**（较原厂 $30.8\%$ 降幅 $77\%$），开启 `pbsada` 门控后静止监控场景 AI CPU 低于 **$1\%$**。精度方面，`v2.1f` 在 438 帧空场景上维持 **$0.0\%$ 误报**（原厂 $9.4\%$），在未见过 LLVIP 夜间 RGB/IR 基准上取得原厂 **$3.1\times\text{–}3.3\times$** 的召回率，并在 20 张公开 COCO 坐办公椅压力测试中取得高于原厂的召回率（$51.4\%$ vs. $42.9\%$）。

---

# 1. 引言：单核量产的 CPU 预算与“内存换 CPU”边界

在前作 `PExtPersonNet v2.1` 中，我们通过消除深度可分离卷积、16 通道对齐、折叠 `RepConv` 与 Masked-STE QAT，在全志 V821B 上以 $132.36\ \text{ms}$ 实现了对原厂库（$160.28\ \text{ms}$）的全面超越。但在客户真实量产样机中，单核处理器不仅需要执行目标检测，还同时承担 VIN/ISP 3A、硬件编解码调度、网络协议栈、音频与云端业务。设系统视频帧率为 $f_{\text{vid}}$，抽帧间隔为 $k$，单次推理纯 CPU 时间为 $t_{\text{cpu}}$，则 AI 线程的稳态单核占用率为：

$$U_{\text{AI}} = \frac{f_{\text{vid}}}{k} \cdot t_{\text{cpu}}$$

在常见的 $15\ \text{FPS}$、隔 8 帧检测（$f_{\text{det}} = 1.875\ \text{Hz}$）配置下，原厂库（$t_{\text{cpu}} = 156.0\ \text{ms}$）持续吃掉 $30.8\%$ CPU，初版 `v2.1`（$133.5\ \text{ms}$）仍占 $26.2\%$ CPU。要将单核 AI 预算压至量产可接受的 $< 10\%$（静止场景 $< 2\%$），单次推理耗时必须压缩到 $40\ \text{ms}$ 以内。

工程上常讨论“用内存换 CPU”，但在仅有 $32\ \text{KiB}$ L1 D-Cache 与 $64\ \text{MiB}$ 片外 DDR2 的 V821B 上，这一权衡存在清晰的硬件边界：

- **无效的内存换算力**：展开整层大尺寸 `im2col` 矩阵或保存大尺度查找表会直接击穿 L1 缓存并放大 DDR2 读写带宽，反而拖慢推理。
- **有效的内存换算力**：在初始化阶段付出极小且一次性的内存代价（$153\text{–}362\ \text{KiB}$），将卷积权重重排为连续的 4 通道交错条带，使运行期每个输出微块只需单一连续权重流；同时将激活分块严格控制在 $16\ \text{KiB}$（L1 容量一半）以内。此类重构不仅没有增大推理期 DDR2 流量，反而通过更高寄存器复用将访存加载次数减半。

基于上述观察，本文构建了**微核重排 $\to$ 轻量蒸馏模型 $\to$ `pbsada` 运动门控**三层递进方案，在保持 `aw_person_detection_v821.h` 单库无缝替换接口的同时，将单核推理速度推进至 $37.66\ \text{ms}$（$26.56\ \text{FPS}$）。

---

# 2. 零溢出 $4\times 4$ P-Extension 微内核与纯定点重排

### 2.1 初版 C 内核的三大微观瓶颈

对初版 `v2.1`（$132.91\ \text{ms}$，$142.73\ \text{MMACs}$）在 Avaota F1 上做逐算子剖析与反汇编检查，发现仅达到 $1074\ \text{MMAC/s}$ 的三个具体原因：

1. **寄存器分块偏小与 L1 冲突**：初版采用 $2\times 2$ 分块，每 $4$ 条 `smaqa` 需配套 $4$ 条 `lw`（加载/算术比 $1.0$），且 `n` 在外、`m` 在内的循环顺序导致宽层权重反复冲刷 $32\ \text{KiB}$ L1 缓存。若直接在 C 层做 $2\times$ 展开的 $4\times 4$ 分块，GCC 10 会提前调度全部 16 路加载，反而将 8 个累加器溢出到栈上（每次内循环多出十余条 `c.lwsp`/`c.swsp`）。
2. **输出重排的浮点与 LUT 尾段开销**：全网 27 层卷积共计产生 $834,900$ 个输出元素。初版对每个元素执行 `fcvt.s.w` $\to$ 两次 `fmadd.s` $\to$ `fcvt.w.s` $\to$ `uclip32` $\to$ 随机 `lb act_lut[idx]`（约 $25\text{–}30$ 周期），仅尾段重排就消耗约 $16\text{–}18\ \text{ms}$。
3. **分块 `im2col` 标量开销**：`im2col_tile_nhwc` 占 $18.49\ \text{ms}$（$13.9\%$），主因是逐像素整除（`pix / Wout`）以及 `stride=2` 层回退到逐点 `memcpy(..., 4)`，仅首层 `stem` 就触发了 13.8 万次库函数调用。

### 2.2 零栈溢出 $4\times 4$ RV32 汇编微内核

RV32 共有 27 个可用通用寄存器（扣除 `zero, ra, sp, gp, tp`）。我们将权重在模型加载阶段一次性预重排为 `[M/4][K/4][4]` 连续字布局，输入分块打包为 `[N/4][K/4][4]`，使 $4\times 4$ 微内核只需 **2 个顺序指针**（`a0=ap`, `a1=wp`）与 **1 个终止指针**（`a2=wp_end2`），寄存器分配严格闭合在 25 个以内：

- $16$ 个 `int32` 累加器：`s0..s11, a4..a7`（全程常驻寄存器，**零栈溢出**）
- $3$ 个循环控制寄存器：`a0, a1, a2`
- $6$ 个乒乓加载寄存器：`t0..t3` 承载 4 通道权重字，`t4, t5` 交替提前预取下两像素输入字，隐藏 A27L2 的 Load-Use 延迟

2× 展开的内循环体如下（51 条指令完成 32 条 `smaqa`，即 **128 次 INT8 MAC**，理论指令密度达到 $1.59$ 指令/`smaqa`、$2.51\ \text{MAC/指令}$）：

```asm
.Lm4_k2_loop:
    lw    t0,  0(a1)        # 连续加载 4 个输出通道权重字 (单缓存行)
    lw    t1,  4(a1)
    lw    t2,  8(a1)
    lw    t3, 12(a1)
    lw    t4,  0(a0)        # 预取 pixel 0, pixel 1 输入字
    lw    t5,  4(a0)
    smaqa s0,  t4, t0       # c00..c03 (t4 提前 2 指令加载，无流水线停顿)
    smaqa s1,  t4, t1
    smaqa s2,  t4, t2
    smaqa s3,  t4, t3
    lw    t4,  8(a0)        # 提前 4 指令预取 pixel 2
    smaqa s4,  t5, t0       # c10..c13
    smaqa s5,  t5, t1
    smaqa s6,  t5, t2
    smaqa s7,  t5, t3
    lw    t5, 12(a0)        # 提前 4 指令预取 pixel 3
    smaqa s8,  t4, t0       # c20..c23
    smaqa s9,  t4, t1
    smaqa s10, t4, t2
    smaqa s11, t4, t3
    lw    t4, 16(a0)        # 预取下一半展开的 pixel 0
    smaqa a4,  t5, t0       # c30..c33
    smaqa a5,  t5, t1
    smaqa a6,  t5, t2
    smaqa a7,  t5, t3
    /* 第二半展开 (+16 偏移) + addi a0,32 / addi a1,32 / bltu a1,a2 */
```

### 2.3 去浮点、去 LUT 的纯定点 $\mathrm{ReLU6}$ 重排证明

由于全网 24 层隐藏卷积均采用有界激活 $\mathrm{ReLU6}(x) = \min(\max(x, 0), 6)$，且统一量化到 $(s_{\text{out}}, z_{\text{out}}) = (\frac{6}{255}, -128)$，其量化输出满足：

$$q = \mathrm{clip}_{[-128,127]}\!\left(\left\lfloor \frac{\mathrm{ReLU6}(x)}{6/255} \right\rceil - 128\right) \equiv \mathrm{clip}_{[-128,127]}\!\left(\left\lfloor \frac{x}{6/255} \right\rceil - 128\right)$$

当 $x \le 0$ 时线性映射值 $\le -128$ 恰好被下界截断为 $-128$（对应实值 $0$）；当 $x \ge 6$ 时映射值 $\ge +127$ 恰好被上界截断为 $+127$（对应实值 $6$）。**因此有界 $\mathrm{ReLU6}$ 在 INT8 域与线性饱和重定量化完全等价，不需要任何 1024 项 LUT 查表**（实际上还消除了 1024 档查表引入的二级离散误差）。

设通道 $c$ 的融合乘子 $M_c = s_{\text{in}} s_{w,c} / s_{\text{out}}$ 与偏置 $B_c = b_{\text{adj},c} / s_{\text{out}} + z_{\text{out}}$。在加载模型时为每层自动选取最大安全位移 $S \in [0, 16]$，使得：

$$\max_c |M_c|\cdot 2^{32+S} < 2^{31} - 1024, \qquad \max_c |B_c|\cdot 2^S < 2^{28}$$

离线预计算定点乘子 $m_{q,c} = \lfloor M_c \cdot 2^{32+S} \rceil$ 与偏置 $b_{q,c} = \lfloor B_c \cdot 2^S \rceil$。遍历全网 27 层卷积（含 3 层线性检测头），所有层均满足 $S \in [5, 8]$ 且最坏累加和上界 $|t| \le 5.03 \times 10^6 \ll 2^{31}-1$，绝无 32 位溢出风险。每个输出元素仅需 3 条单周期 P-Ext 整数指令，再经 `insb` 单周期字节插入拼成 32 位字一次 `sw` 写回：

$$q = \mathrm{sclip}_{7}\!\Big(\mathrm{sra.u}\!\big(\mathrm{kmmac.u}(b_{q,c},\, a,\, m_{q,c}),\; S\big)\Big)$$

```asm
    mv      a3, t4          # 4 通道交错调度，彻底消除 kmmac.u -> sra.u 数据相关停顿
    kmmac.u a3, s0, t0      # bq0 + round((c00 * mq0) >> 32)
    mv      s0, t5
    kmmac.u s0, s1, t1
    mv      s1, t6
    kmmac.u s1, s2, t2
    mv      s2, a1
    kmmac.u s2, s3, t3
    sra.u   a3, a3, a2      # 四舍五入算术右移 S 位
    sra.u   s0, s0, a2
    sra.u   s1, s1, a2
    sra.u   s2, s2, a2
    sclip32 a3, a3, 7       # 有符号饱和至 [-128, 127]
    sclip32 s0, s0, 7
    sclip32 s1, s1, 7
    sclip32 s2, s2, 7
    insb    a3, s0, 1       # 单周期拼装 4 字节为 1 个 32-bit word
    insb    a3, s1, 2
    insb    a3, s2, 3
    sw      a3, 0(s0)       # 1 次 sw 替代 4 次 sb
```

### 2.4 16 KiB L1 动态分块与水平重叠 `pack4`

针对不同层的归约维 $K \in [32, 576]$，固定 32 像素分块在 `stem`（$K=36$）上仅占 $1.1\ \text{KiB}$，导致微核函数被反复调用近 2,000 次；我们将每层分块尺寸动态设定为 $N_{\text{tile}} = \mathrm{clip}(\lfloor 16384 / K \rfloor_{\times 4},\, 16,\, 256)$，使输入分块与 4 通道权重条带（$\le 2.3\ \text{KiB}$）合计严格驻留在 $32\ \text{KiB}$ L1 内。同时，3×3 卷积内点打包直接按 32 位字复用水平滑动重叠：`stride=1` 时加载 6 个连续像素字即可写出 4 个输出像素的 12 个打包字（访存减半），`stride=2` 时加载 9 字写出 12 字，彻底消除整除与 `memcpy` 调用，将 `im2col` 耗时从 $18.49\ \text{ms}$ 压至 $5.84\ \text{ms}$。

---

# 3. `PExtPersonNet-Fast`（`v2.1f`）架构与跨容量蒸馏

### 3.1 保留 $320\times 192$ 分辨率的 4 对齐通道裁剪

要将延迟从 $78.4\ \text{ms}$ 进一步压缩至 $< 40\ \text{ms}$，常见做法有“降输入分辨率（如 $256\times 160$）”与“同分辨率通道裁剪”两条路线。对于安防远距小目标而言，P3 网格的空间分辨率决定最小可检出像素高度，且保留 $320\times 192$ 输入可维持与 `v2.1` 及原厂库完全一致的先验锚框与调用接口。

得益于新微内核仅要求通道数为 4 的倍数即可跑满 $4\times 4$ `smaqa`（不再受限于 16 的倍数），`PExtPersonNet-Fast` 保留完整 RepVGG + SPPF + PANet 三尺度拓扑，移除 Stage 2/3 各 1 层冗余 `RepConv` 并采用更精细的 4 对齐通道配置 $\{12, 24, 32, 44, 48\}$（颈部 $\{24, 32, 36\}$）：

**表 1：`PExtPersonNet v2.1` 与极速版 `v2.1f` 逐阶段结构与算力对比（同为 $320\times 192$ 输入）**

| 阶段 | `v2.1` 配置 / 输出 | `v2.1` MACs | **`v2.1f` 配置 / 输出** | **`v2.1f` MACs** | 算力压缩 |
| --- | --- | ---: | --- | ---: | ---: |
| Stem + Stage 1 | $16 \to 32 \to 32$ ($80\times 48$) | `30.47 M` | $12 \to 24 \to 24$ ($80\times 48$) | **`18.80 M`** | $-38.3\%$ |
| Stage 2 (P3) | $3\times\text{Rep}(48)$ ($40\times 24$) | `53.09 M` | $2\times\text{Rep}(32)$ ($40\times 24$) | **`15.48 M`** | **$-70.8\%$** |
| Stage 3 (P4) | $3\times\text{Rep}(64)$ ($20\times 12$) | `24.34 M` | $2\times\text{Rep}(44)$ ($20\times 12$) | **`7.22 M`** | **$-70.3\%$** |
| Stage 4 + SPPF (P5) | $2\times\text{Rep}(64)+\text{SPPF}(64)$ | `5.03 M` | $2\times\text{Rep}(48)+\text{SPPF}(48)$ | **`2.73 M`** | $-45.7\%$ |
| FPN + PANet + Heads | 颈部 $48/32/48 \to 3\times 15$ | `29.79 M` | 颈部 $32/24/36 \to 3\times 15$ | **`15.12 M`** | $-49.2\%$ |
| **整网总计** | **371K 参数 · 37 Ops** | **`142.73 M`** | **156.6K 参数（`.pnn` 184.8 KiB）· 35 Ops** | **`59.35 M`** | **$-58.4\%$ ($2.41\times$)** |

### 3.2 同网格跨容量 Logit 知识蒸馏（`v2.1` $\to$ `v2.1f`）

由于 `v2.1` 与 `v2.1f` 共享完全相同的三尺度输出张量形状（$[B,15,24,40],\ [B,15,12,20],\ [B,15,6,10]$）与锚框定义，无需任何特征适配器即可直接以冻结的 `v2.1` FP32 权重作为教师网络执行逐锚点软标签蒸馏 [5]：

$$\mathcal{L}_{\text{KD}} = \frac{1}{3}\sum_{l\in\{3,4,5\}}\left[\mathcal{L}_{\text{BCE}}\!\Big(\sigma\big(t_o^{(s,l)}\big),\; p_o^{(t,l)}\Big) + \frac{0.5}{4 N_{\text{fg}}^{(l)}}\sum_{i}\mathbb{I}\!\big[p_{o,i}^{(t,l)} > 0.30\big]\,\left\|\sigma\big(\mathbf{t}_{b,i}^{(s,l)}\big) - \sigma\big(\mathbf{t}_{b,i}^{(t,l)}\big)\right\|_2^2\right]$$

其中 $p_o^{(t,l)} = \sigma(t_o^{(t,l)})$ 为教师网络预测的目标概率。全网格软目标置信度蒸馏将 `v2.1` 在 15 万张多域数据与夜间红外难负样本上学到的正负决策边界（尤其是对空办公椅、暗光杂物的抑制与夜间行人的软响应）直接迁移给小容量学生网络；前景框回归项仅在教师置信度 $> 0.30$ 的位置激活，避免背景随机框干扰。Stage 1 以 $\lambda_{\text{kd}}=0.25$ 联合训练 20 轮 FP32（150,575 样本/轮，含 7 类多源数据与合成 850 nm 红外增强），折叠 `RepConv` 后以 $\lambda_{\text{kd}}=0.15$ 执行 5 轮 Masked-STE QAT：

- Stage 1 最佳 FP32（COCO `val2017` 5,000 张）：$\mathrm{AP}_{50} = 40.79\%$，$\mathrm{AP}_{50:95} = 17.32\%$
- 折叠零样本 INT8 PTQ：$\mathrm{AP}_{50} = 40.49\%$（$-0.30\%$）
- **Stage 2 Masked-STE QAT（Ep 04，最终导出）**：$\mathrm{AP}_{50} = \mathbf{41.00\%}$，$\mathrm{AP}_{50:95} = 17.05\%$（**相对 FP32 零掉点且反超 $+0.21\%$**）

---

# 4. P-Extension `pbsada` $8\times 6$ 分块运动门控

固定机位安防摄像头在绝大多数时间内处于静止无目标状态。为了在不修改模型的前提下进一步压低日常待机 CPU，我们在兼容库 `libaw_person_det_v821` 中内置了可选的 P-Extension 运动门控模块（默认关闭，支持 API 调用或零改代码环境变量 `PEXT_MOTION_GATE=1` 启用）。

### 4.1 基于 `pbsada` 的 48 块局部运动度量

每帧进入 `aw_run_person_det` 时，先抽取 $64\times 48$ 灰度亮度图 $\mathbf{Y}_t$（仅 $3072\ \text{B}$，常驻 L1；对 NV12/NV21 直接读 Y 平面），划分为 $8\times 6 = 48$ 个互不重叠的 $8\times 8$ 空间块。每行 8 字节恰好对齐 2 个 32 位字，直接调用 Andes P-Extension 四路并行无符号绝对差累加指令 **`pbsada`** 计算块级平均绝对差（MAD）：

$$\mathrm{MAD}_{b_y, b_x} = \frac{1}{64} \sum_{r=0}^{7} \sum_{c=0}^{1} \mathrm{pbsada}\!\big(\mathbf{Y}_t[b_y, b_x, r, c],\; \mathbf{Y}_{\text{ref}}[b_y, b_x, r, c]\big), \qquad d_{\max} = \max_{b_y, b_x} \mathrm{MAD}_{b_y, b_x}$$

全图仅需 $48 \times 16 = 768$ 条 `pbsada` 指令，单次门控判定含降采样总耗时仅 **$0.12\ \text{ms}$**。采用局部块最大值 $d_{\max}$ 而非全图均值，可确保即使画面角落只有一个远距小目标走动，也能在对应 $1/48$ 区域内立刻突破阈值。

### 4.2 零漏检安全状态机

为防止“静止人员被跳过”或“缓慢移动目标被相邻帧差吃掉”，门控状态机执行三条硬规则：

$$\text{RunNN}(t) = \mathbb{I}\big[\text{first\_frame}\big] \;\lor\; \mathbb{I}\big[N_{\text{prev}} > 0\big] \;\lor\; \mathbb{I}\big[d_{\max} \ge \tau_{\text{mad}}\big] \;\lor\; \mathbb{I}\big[s_{\text{skip}} \ge H - 1\big]$$

1. **在场目标不跳过（$N_{\text{prev}} > 0$）**：上一次完整推理检出人形时，下一帧强制执行完整推理，确保坐着不动或站立静止的人员持续被跟踪。
2. **仅在完整推理时更新参考背景 $\mathbf{Y}_{\text{ref}}$**：跳过帧不覆写参考图，缓慢移动的目标相对静态参考背景持续累积像素差直至触发检测。
3. **有界周期心跳兜底（默认 $H = 8$）**：即使画面完全静止，每连续跳过 $H-1$ 次后也强制执行 1 次完整神经网络巡检；在 15 FPS 1/8 隔帧流下相当于每 $4.2\ \text{s}$ 强制巡检一帧，日常静态 AI CPU 降至 $\frac{1}{8} U_{\text{AI}}$（`v2.1f` 下 $< 1\%$）。

---

# 5. 实验与 Avaota F1 实机评测

### 5.1 延迟、吞吐、内存与 CPU 帕累托前沿

下表与图 1 汇总了全志原厂闭源库、`v2.1` 两代内核、`v2.1f` 及叠加 `pbsada` 门控在 **Avaota F1（V821B，musl Buildroot）** 上的全量实测指标。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 330" width="920" height="330" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="460" y="24" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">图 1：Avaota F1（V821B）单核延迟、1/8 UVC AI CPU 占用与夜间召回帕累托前沿</text>
  <!-- Left Panel: Latency & 1/8 AI CPU bars -->
  <text x="20" y="54" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">A. 单帧延迟 (ms) 与 1/8 隔帧 AI CPU 占用</text>
  <!-- Bar 1: Factory -->
  <text x="20" y="84" font-size="10" fill="var(--endspace-text-secondary, #52525b)">原厂 pdet_320x192</text>
  <rect x="165" y="71" width="320" height="18" rx="3" fill="#94a3b8" opacity="0.82"/>
  <text x="492" y="84" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">160.3 ms · 30.8% CPU</text>
  <!-- Bar 2: v2.1 C -->
  <text x="20" y="118" font-size="10" fill="var(--endspace-text-secondary, #52525b)">v2.1（初版 2×2 C）</text>
  <rect x="165" y="105" width="265" height="18" rx="3" fill="#f59e0b" opacity="0.82"/>
  <text x="437" y="118" font-size="9.8" fill="#d97706">132.4 ms · 26.2% CPU</text>
  <!-- Bar 3: v2.1 ASM -->
  <text x="20" y="152" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">v2.1（4×4 ASM）</text>
  <rect x="165" y="139" width="157" height="18" rx="3" fill="#f97316"/>
  <text x="329" y="152" font-size="10" font-weight="700" fill="#ea580c">78.4 ms · 16.2% CPU (-47%)</text>
  <!-- Bar 4: v2.1f -->
  <text x="20" y="186" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">v2.1f Fast（满运动）</text>
  <rect x="165" y="173" width="75" height="18" rx="3" fill="#10b981"/>
  <text x="247" y="186" font-size="10" font-weight="700" fill="#059669">37.7 ms · ~7.1% CPU (-77%)</text>
  <!-- Bar 5: v2.1f + pbsada -->
  <text x="20" y="220" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">v2.1f + pbsada 静止</text>
  <rect x="165" y="207" width="10" height="18" rx="3" fill="#06b6d4"/>
  <text x="182" y="220" font-size="10" font-weight="700" fill="#0891b2">0.12 ms 跳过 · ~0.9% CPU (心跳 1/8)</text>
  <!-- Right Panel: Pareto Scatter (Latency vs LLVIP Night RGB ImgRec) -->
  <text x="640" y="54" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">B. 速度-夜间召回帕累托前沿</text>
  <line x1="650" y1="255" x2="895" y2="255" stroke="var(--endspace-text-secondary, #71717a)" stroke-width="1.2"/>
  <line x1="650" y1="75" x2="650" y2="255" stroke="var(--endspace-text-secondary, #71717a)" stroke-width="1.2"/>
  <text x="772" y="278" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">吞吐量 (FPS，越右越快)</text>
  <text x="636" y="165" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)" transform="rotate(-90 636 165)">LLVIP 夜间图级召回 (%)</text>
  <!-- Grid ticks -->
  <text x="645" y="255" text-anchor="end" font-size="8.5" fill="#71717a">20%</text>
  <text x="645" y="175" text-anchor="end" font-size="8.5" fill="#71717a">60%</text>
  <text x="645" y="95" text-anchor="end" font-size="8.5" fill="#71717a">100%</text>
  <text x="675" y="267" text-anchor="middle" font-size="8.5" fill="#71717a">5</text>
  <text x="750" y="267" text-anchor="middle" font-size="8.5" fill="#71717a">15</text>
  <text x="860" y="267" text-anchor="middle" font-size="8.5" fill="#71717a">30</text>
  <!-- Pareto dashed curve -->
  <path d="M 746 119 Q 800 121 856 125" fill="none" stroke="#10b981" stroke-width="1.5" stroke-dasharray="4 3"/>
  <!-- Point: Factory (6.24 FPS, 35%) -> x=650+6.24*7.5=697, y=255-(35-20)*2=225 -->
  <circle cx="697" cy="225" r="6" fill="#94a3b8"/>
  <text x="707" y="229" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">原厂 (6.2 FPS, 35%)</text>
  <!-- Point: v2.1 C (7.56 FPS, 88%) -> x=707, y=119 -->
  <circle cx="707" cy="119" r="5" fill="#f59e0b" opacity="0.7"/>
  <text x="665" y="109" font-size="8.8" fill="#d97706">v2.1 C</text>
  <!-- Point: v2.1 ASM (12.75 FPS, 88%) -> x=746, y=119 -->
  <circle cx="746" cy="119" r="6.5" fill="#f97316"/>
  <text x="746" y="107" text-anchor="middle" font-size="9.2" font-weight="700" fill="#ea580c">v2.1 ASM (12.8 FPS, 88%)</text>
  <!-- Point: v2.1f (26.56 FPS, 85%) -> x=849, y=125 -->
  <circle cx="849" cy="125" r="7" fill="#10b981"/>
  <text x="840" y="145" text-anchor="middle" font-size="9.2" font-weight="700" fill="#059669">v2.1f (26.6 FPS, 85%)</text>
  <!-- Bottom note -->
  <text x="20" y="308" font-size="9" fill="var(--endspace-text-secondary, #52525b)">注：所有延迟与吞吐均在 Avaota F1 (V821B) 实测；LLVIP 夜间图级召回统一按 conf ≥ 0.45、IoU ≥ 0.40 统计。</text>
</svg>
</div>

**表 2：全方案系统资源与 898 帧多场景综合评测对照（$\tau_{\text{conf}} = 0.45$，括号内为 `v2.1f` 推荐阈值 $0.35$）**

| 评测指标 | 全志原厂 `pdet` | `v2.1`（`4×4` ASM） | **`v2.1f` Fast** | **`v2.1f` + `pbsada`** |
| --- | ---: | ---: | ---: | ---: |
| 模型文件 / 静态库体积（musl） | 5 库 $>2.5\ \text{MiB}$ | `.pnn` $399\ \text{KiB}$ / $720\ \text{KiB}$ | **`.pnn` $185\ \text{KiB}$ / $506\ \text{KiB}$** | 同左 |
| 单帧纯推理耗时（278 帧板端均值） | $160.28\ \text{ms}$ | $78.29\ \text{ms}$ ($2.05\times$) | **$37.66\ \text{ms}$ ($4.26\times$)** | **$29.16\ \text{ms}$（跳过帧 $0.12\ \text{ms}$）** |
| 满载纯推理吞吐 / 驻留内存 `VmRSS` | $6.24\ \text{FPS}$ / $2240\ \text{KiB}$ | $12.77\ \text{FPS}$ / $1988\ \text{KiB}$ | **$26.56\ \text{FPS}$ / $1628\ \text{KiB}$** | **$34.30\ \text{FPS}$ / $1628\ \text{KiB}$** |
| 1/8 隔帧 AI CPU（15 FPS 持续运动） | $30.8\%$ | $16.2\%$ | **约 $7.1\%$** | 静止监控 **约 $0.9\%$** |
| LLVIP 未见夜间 RGB（100 张） | Box $19.9\%$ / Img $35.0\%$ | Box **$68.0\%$** / Img **$88.0\%$** | Box **$61.8\%$** / Img **$85.0\%$** (`68.4%/92.0%`) | 一致 |
| LLVIP 未见夜间 IR（100 张） | Box $13.2\%$ / Img $24.0\%$ | Box **$51.1\%$** / Img **$74.0\%$** | Box **$44.1\%$** / Img **$70.0\%$** (`51.5%/75.0%`) | 一致 |
| 11 路真实 IPC 阳性（220 张） | Box $19.4\%$ / Img $42.2\%$ | Box **$55.2\%$** / Img **$86.7\%$** | Box **$35.8\%$** / Img **$72.3\%$** (`45.3%/82.1%`) | 一致 |
| 438 帧全量空场景误报率（$\downarrow$） | $41/438$ ($9.4\%$) | **$0/438$ ($0.0\%$)** | **$0/438$ ($0.0\%$)** (`3/438 = 0.68%`) | **$0/438$ ($0.0\%$)** |
| 278 帧客户实录门控检出差异 | — | 基准 | 基准 | **逐帧差异 $0/278$（0 漏检）** |

### 5.2 公开夜间基准对比与「人坐办公椅」压力测试

在安防场景引入大量空办公椅困难负样本后，一个关键的工程问题是：**模型是否会因此把真正坐在办公椅上的人也误抑制导致漏检？**

为此，我们在公开数据集 **COCO 2017 `val2017`** 中按严格标注规则筛选出全部 **20 张「人坐办公椅 + 电脑/显示器/键盘」室内场景**（要求 `person` 与 `chair` 框重叠度 $> 20\%$ 且同场景存在办公设备，共 35 位坐姿目标），在 Avaota F1 上对三个模型执行同口径对比：

**表 3：公开 COCO `val2017` 20 张「人坐办公椅」压力测试（35 个坐姿目标）**

| 置信度阈值 | 全志原厂 `pdet` (`160ms`) | `v2.1` (`78ms`) | **`v2.1f` (`38ms`)** |
| --- | --- | --- | --- |
| $\tau_{\text{conf}} = 0.45$ | 命中 $10/20$ 张｜BoxRec $40.0\%$ ($14/35$) | **命中 $13/20$ 张｜BoxRec $54.3\%$ ($19/35$)** | **命中 $10/20$ 张｜BoxRec $48.6\%$ ($17/35$)** |
| $\tau_{\text{conf}} = 0.40$ | 命中 $10/20$ 张｜BoxRec $42.9\%$ ($15/35$) | **命中 $14/20$ 张｜BoxRec $57.1\%$ ($20/35$)** | **命中 $11/20$ 张｜BoxRec $51.4\%$ ($18/35$)** |
| $\tau_{\text{conf}} = 0.35$ | 命中 $11/20$ 张｜BoxRec $45.7\%$ ($16/35$) | **命中 $15/20$ 张｜BoxRec $62.9\%$ ($22/35$)** | **命中 $11/20$ 张｜BoxRec $54.3\%$ ($19/35$)** |

以下两张定性对比图全部采用公开学术数据集（**LLVIP `visible/test`** 与 **COCO 2017 `val2017`**），统一按 $\tau_{\text{conf}} = 0.40$ 绘制（绿细框为真值 GT，左红=原厂、中橙=`v2.1`、右青=`v2.1f`）：

![图 2：公开夜间监控基准 LLVIP visible/test（RGB 与红外）三模型并排对比](/images/post/2027-01-02-avaota-f1-v821-pext-person-fast/llvip_3models_compare.png)

如图 2 所示，在未见过夜间强眩光 RGB 与低对比度红外街道场景中，原厂普遍全漏或仅检出近景单人，而仅 $37.7\ \text{ms}$ 的 `v2.1f` 在绝大多数画面上已接近 `v2.1` 的多目标检出能力（如第 1 行 RGB 检出 $5/6$、第 6 行红外精准命中 $4/4$）。

![图 3：公开 COCO 2017 val2017「人坐办公椅 + 电脑」压力测试三模型并排对比](/images/post/2027-01-02-avaota-f1-v821-pext-person-fast/coco_office_chair_3models_compare.png)

如图 3 所示，中近景坐办公椅真人（含第 1 行暗光电脑背影，原厂漏检真人且误报左侧柜体）在 `v2.1` 与 `v2.1f` 上均稳定命中；而在第 5、6 行远景半身或被笔记本重度遮挡的坐姿场景中，`v2.1` 依托更宽的 Stage 2/3 特征通道仍保持更高召回，客观反映了 $59.3\ \text{MMACs}$ 与 $142.7\ \text{MMACs}$ 之间的真实精度-算力边界。

### 5.3 量产选型与阈值建议

1. **极低 CPU 预算优先（门口、走廊、中近景监控）**：选用 `v2.1f`（$37.7\ \text{ms}$）并将阈值设为 `0.38–0.40`，叠加 `PEXT_MOTION_GATE=1`；满运动 1/8 隔帧仅占约 $7.1\%$ CPU，静止待机低于 $1\%$ CPU，空办公椅误报率保持 $0\%$。
2. **大空间远距密集工位优先（且可接受 $16\%$ 峰值 AI CPU）**：选用 `v2.1`（$78.4\ \text{ms}$，4×4 ASM 优化版）+ `PEXT_MOTION_GATE=1`，在远距小目标与被显示器遮挡坐姿上获得最高召回，静止场景同样压至约 $2\%$ CPU。

---

# 6. 结论

针对无 NPU 单核边缘 SoC 的量产 CPU 瓶颈，本文展示了从指令级微核到网络蒸馏再到时序门控的端到端系统优化路径。零溢出 $4\times 4$ RV32 P-Extension 汇编微内核与纯定点 $\mathrm{ReLU6}$ 重排在不损失任何精度的前提下将单核有效算力推升至 $1820.2\ \text{MMAC/s}$（`v2.1` 延迟 $132.9\ \text{ms} \to 78.4\ \text{ms}$）；同分辨率 4 对齐裁剪与同网格教师蒸馏构建的 `PExtPersonNet-Fast`（`v2.1f`）以 $184.8\ \text{KiB}$ 完整模型在 Avaota F1 上跑出 $37.66\ \text{ms}$（$26.56\ \text{FPS}$，较原厂快 $4.26\times$）；配合 `pbsada` 8×6 分块运动门控后，在维持 438 帧空场景零误报与 278 帧现场视频零漏检差异的同时，将单核 AI CPU 降至满运动 $\sim 7.1\%$、静止 $< 1\%$，为单核视觉终端的量产落地留出了充裕的业务算力余量。

---

# 参考文献

- [1] X. Ding, X. Zhang, N. Ma, J. Han, G. Ding, and J. Sun. *RepVGG: Making VGG-style ConvNets Great Again*. In Proc. IEEE/CVF CVPR, 2021.
- [2] G. Jocher et al. *YOLOv5*. Ultralytics, 2020.
- [3] M. Sandler, A. Howard, M. Zhu, A. Zhmoginov, and L.-C. Chen. *MobileNetV2: Inverted Residuals and Linear Bottlenecks*. In Proc. IEEE/CVF CVPR, 2018.
- [4] B. Jacob et al. *Quantization and Training of Neural Networks for Efficient Integer-Arithmetic-Only Inference*. In Proc. IEEE/CVF CVPR, 2018.
- [5] G. Hinton, O. Vinyals, and J. Dean. *Distilling the Knowledge in a Neural Network*. NeurIPS Deep Learning Workshop, 2015.
- [6] X. Jia, C. Zhu, M. Li, W. Tang, and W. Zhou. *LLVIP: A Visible-Infrared Paired Dataset for Low-Light Vision*. In Proc. IEEE/CVF ICCV Workshops, 2021.
- [7] T.-Y. Lin et al. *Microsoft COCO: Common Objects in Context*. In Proc. ECCV, 2014.
