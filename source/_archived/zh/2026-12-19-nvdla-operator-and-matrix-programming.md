---
title: 基于 NVDLA 架构的神经网络算子映射与矩阵乘法实现
date: 2026-12-19 23:25:00
tags: [NVDLA, NPU, 嵌入式, 算子开发, GEMM]
mathjax: true
---

本文从 NVDLA（NVIDIA Deep Learning Accelerator）硬件体系结构与底层寄存器编程的视角出发，系统阐述面向嵌入式 int8 神经网络加速器的算子映射方法与通用矩阵乘法（GEMM）实现机制。区别于具备通用指令集架构（ISA）的中央处理器或图形处理器，NVDLA 本质上是一套固定功能数据流管线，不存在通用寄存器堆、控制流跳转指令或独立的矩阵乘法运算单元。在该架构上进行底层驱动与算子开发，核心问题可归结为三方面：面向硬件原子访存粒度的张量内存排布、受片上卷积缓存（CBUF）容量约束的算子寄存器编排与分块调度，以及将矩阵乘法等价映射为 $1 \times 1$ 卷积并实现零拷贝多维切分。

## 1. NVDLA 硬件管线与执行模型

典型嵌入式 int8 配置下的 NVDLA 由全局控制模块（`GLB`）及三条核心数据通路构成，分别为卷积计算管线、单点数据处理器（Single Data Processor, `SDP`）与平面数据处理器（Planar Data Processor, `PDP`）。各功能模块之间的数据流向如下图所示。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 340" width="920" height="340" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-p1-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="16" y="14" width="540" height="122" rx="8" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.2" stroke-dasharray="5 3"/>
  <text x="28" y="34" font-size="12" font-weight="600" fill="#3b82f6">卷积主干管线 (Convolution Pipeline)</text>
  <rect x="28" y="50" width="90" height="68" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="73" y="77" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CDMA</text>
  <text x="73" y="96" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">特征/权重 DMA</text>
  <rect x="136" y="50" width="96" height="68" rx="6" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="184" y="75" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CBUF</text>
  <text x="184" y="92" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">片上共享缓存</text>
  <text x="184" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Data + Weight Banks</text>
  <rect x="250" y="50" width="88" height="68" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="294" y="77" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CSC</text>
  <text x="294" y="96" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">滑窗序列控制</text>
  <rect x="356" y="50" width="88" height="68" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="400" y="77" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CMAC</text>
  <text x="400" y="96" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">int8 乘加阵列</text>
  <rect x="462" y="50" width="82" height="68" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="503" y="77" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CACC</text>
  <text x="503" y="96" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">32-bit 累加</text>
  <line x1="118" y1="84" x2="134" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <line x1="232" y1="84" x2="248" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <line x1="338" y1="84" x2="354" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <line x1="444" y1="84" x2="460" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <rect x="598" y="14" width="306" height="202" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.2" stroke-dasharray="5 3"/>
  <text x="610" y="34" font-size="12" font-weight="600" fill="#10b981">单点数据处理器 (SDP)</text>
  <rect x="612" y="50" width="60" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="642" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">BS</text>
  <text x="642" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Bias/Mul</text>
  <rect x="684" y="50" width="60" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="714" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">BN</text>
  <text x="714" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">ReLU</text>
  <rect x="756" y="50" width="60" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="786" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LUT</text>
  <text x="786" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">256项表</text>
  <rect x="828" y="50" width="62" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="859" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">EW</text>
  <text x="859" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">残差加</text>
  <line x1="672" y1="79" x2="682" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p1)"/>
  <line x1="744" y1="79" x2="754" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p1)"/>
  <line x1="816" y1="79" x2="826" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p1)"/>
  <rect x="612" y="144" width="132" height="56" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="678" y="168" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">SDP_RDMA</text>
  <text x="678" y="186" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Offline / Bias / EW 读取</text>
  <rect x="768" y="144" width="122" height="56" rx="6" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.3"/>
  <text x="829" y="168" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Output CVT</text>
  <text x="829" y="186" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">重定量化 → int8</text>
  <path d="M 859 108 L 859 126 L 829 126 L 829 142" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p1)"/>
  <path d="M 642 144 L 642 110" fill="none" stroke="#10b981" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-p1-g)"/>
  <path d="M 712 144 L 712 126 L 844 126 L 844 110" fill="none" stroke="#10b981" stroke-width="1.2" stroke-dasharray="4 2" marker-end="url(#arr-p1-g)"/>
  <line x1="544" y1="84" x2="610" y2="84" stroke="#10b981" stroke-width="2" marker-end="url(#arr-p1-g)"/>
  <text x="577" y="75" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">Fly Mode</text>
  <text x="577" y="98" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">片上直连</text>
  <rect x="196" y="152" width="360" height="74" rx="8" fill="rgba(245,158,11,0.06)" stroke="#d97706" stroke-width="1.2" stroke-dasharray="5 3"/>
  <text x="208" y="170" font-size="11.5" font-weight="600" fill="#d97706">平面池化单元 (PDP)</text>
  <rect x="210" y="178" width="136" height="38" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.3"/>
  <text x="278" y="201" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PDP_RDMA</text>
  <rect x="380" y="178" width="162" height="38" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.3"/>
  <text x="461" y="201" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PDP (LineBuf + Max/Avg)</text>
  <line x1="346" y1="197" x2="378" y2="197" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <rect x="16" y="268" width="888" height="54" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.5"/>
  <text x="460" y="294" text-anchor="middle" font-size="14" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DRAM 物理内存 (Feature Cube / Weight Cube / Bias / Command List)</text>
  <text x="460" y="311" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">DMA 绕过处理器 D-Cache 直接访问物理地址，提交前需 Clean，完成后需 Invalidate</text>
  <line x1="73" y1="268" x2="73" y2="120" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <text x="80" y="248" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Feature &amp; Weight</text>
  <line x1="278" y1="268" x2="278" y2="218" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <text x="285" y="250" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">读特征</text>
  <line x1="461" y1="216" x2="461" y2="266" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <text x="468" y="250" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">写回 int8</text>
  <line x1="678" y1="268" x2="678" y2="202" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" stroke-dasharray="4 2" marker-end="url(#arr-p1)"/>
  <text x="685" y="250" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Bias / EW / Offline</text>
  <line x1="829" y1="200" x2="829" y2="266" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <text x="836" y="250" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">写回 int8</text>
</svg>
</div>

在执行机制上，NVDLA 呈现三项显著的架构特征。其一，`CACC` 与 `SDP` 之间支持片上直连模式（Fly Mode），32 位高精度卷积累加结果无需写回片外 DRAM，即可直接进入 `SDP` 依次完成偏置叠加、逐通道缩放、非线性激活、残差融合及定点饱和截断，从而显著降低外部存储带宽压力；同时，`SDP` 亦可切换至离线模式（Offline Mode），由 `SDP_RDMA` 独立从内存读取特征图并执行逐元素运算。其二，各运算单元均配置有双影子寄存器组（Ping-Pong Register Group 0/1），通过寄存器组指针 `*_S_POINTER` 切换当前配置目标，以支持硬件执行与软件预配置的重叠流水。

在任务提交层面，软件可通过直接 MMIO 写寄存器触发单次算子执行，亦可通过命令列表（Command List）机制批量提交多段子任务。命令列表将寄存器写入序列 `(addr, value)` 编码为 64 位条目数组并存放于物理内存，每条命令末尾附加地址与数据的异或校验词。硬件状态机按序读取并自动重放多组配置，从而使分块后的数十个子任务仅需一次启动与一次中断同步即可完成。命令列表的编码过程如下列代码所示：

```c
struct nvdla_reg {
    uint16_t addr;
    uint32_t value;
};

int nvdla_cmd_list_encode(uint64_t *dst, const struct nvdla_reg *regs, unsigned int count)
{
    uint16_t addr_check = 0xffffu;
    uint32_t data_check = 0xffffffffu;

    for (unsigned int i = 0; i < count; i++) {
        dst[i] = (uint64_t)regs[i].value | ((uint64_t)((i << 16) | regs[i].addr) << 32);
        addr_check ^= regs[i].addr;
        data_check ^= regs[i].value;
    }
    dst[count] = (uint64_t)data_check | ((uint64_t)(0xffff0000u | addr_check) << 32);
    return (int)count + 1;
}
```

## 2. 面向硬件原子粒度的内存布局

NVDLA 的乘加阵列（`CMAC`）在单周期内沿通道维度并行执行固定宽度的向量点积，该并行宽度称为原子通道粒度（Atomic Channel Size）。常规 `NCHW` 或 `NHWC` 内存排布难以匹配硬件的突发访存宽度与通道并行度，因此驱动层必须将输入特征图、卷积权重及偏置参数转换为硬件原生布局。下文以典型的 int8 架构配置（特征原子通道数 $G = 16$，权重输出核组大小 $16$，输入通道分块大小 $32$）为基准展开分析。

### 2.1 特征图布局（Feature Cube）

特征张量按每 $G = 16$ 个通道划分为 $\lceil C / 16 \rceil$ 个通道组（Surface），形成 `[ceil(C/16)][H][W][16]` 的四维内存排布。每个通道组内部按行主序遍历空间像素 $(y, x)$，同一像素对应的 16 个 `int8` 通道字节连续存储。由此定义行跨度 $\text{line_stride} = W \times 16$ 与面跨度 $\text{surface_stride} = H \times W \times 16$，张量总占用字节数为 $\lceil C / 16 \rceil \times H \times W \times 16$。

任意逻辑坐标 $(x, y, c)$ 在内存中的字节偏移由下式唯一确定：

$$\text{offset}(x, y, c) = \left\lfloor \frac{c}{16} \right\rfloor \cdot \text{surface_stride} + (y \cdot W + x) \cdot 16 + (c \bmod 16)$$

对应的元素寻址辅助函数实现如下：

```c
#define NVDLA_ATOM_C 16u

static inline int8_t *nvdla_feat_at(int8_t *base, uint32_t w, uint32_t h,
                                    uint32_t x, uint32_t y, uint32_t c)
{
    uint32_t surf = w * h * NVDLA_ATOM_C;
    return base + (size_t)(c / NVDLA_ATOM_C) * surf
                + ((size_t)y * w + x) * NVDLA_ATOM_C
                + (c % NVDLA_ATOM_C);
}
```

当有效通道数 $C$ 非 16 的整数倍时，末个通道组中超出 $C$ 的填充通道（Padding Lanes）在输入前须置零；硬件写回结果时亦会自动将无效填充通道清零。

### 2.2 卷积权重布局（Weight Cube）

逻辑维度为 $W[K_{\text{out}}][R][S][C_{\text{in}}]$ 的卷积核权重须经四级嵌套重排后方可被 `CDMA` 与 `CSC` 正确索引，且整体长度需向上对齐至 32 字节边界：

1. 外层按 16 个输出通道划分为核组（Kernel Group），末组包含实际剩余核数 $K_g = \min(16, K_{\text{out}} - 16 k_g)$；
2. 组内按 32 个输入通道划分为输入块（Channel Block），末块包含实际剩余通道数 $C_n = \min(32, C_{\text{in}} - 32 c_b)$；
3. 块内按空间核坐标 $(r, s)$ 的行主序 $r \cdot S + s$ 顺序排列；
4. 最内层按组内输出通道索引 $k_{\text{in}} \in [0, K_g)$ 与块内输入通道索引 $c_{\text{in,b}} \in [0, C_n)$ 紧密存储。

权重缓冲区大小计算及离线重排算法如下：

```c
uint32_t nvdla_conv_weight_bytes(uint16_t kw, uint16_t kh, uint16_t cin, uint16_t cout)
{
    uint32_t bytes = (uint32_t)kw * kh * cin * cout;
    return (bytes + 31u) & ~31u;
}

/* 将逻辑布局 src[k][r][s][c] 重排为 NVDLA int8 权重布局 */
void nvdla_pack_weights(int8_t *dst, const int8_t *src,
                        uint16_t cin, uint16_t cout, uint16_t kh, uint16_t kw)
{
    memset(dst, 0, nvdla_conv_weight_bytes(kw, kh, cin, cout));

    for (uint32_t k = 0; k < cout; k++) {
        uint32_t kg = k / 16u, kin = k % 16u;
        uint32_t kgsz = (cout - kg * 16u < 16u) ? (cout - kg * 16u) : 16u;

        for (uint32_t r = 0; r < kh; r++) {
            for (uint32_t s = 0; s < kw; s++) {
                for (uint32_t c = 0; c < cin; c++) {
                    uint32_t cb = c / 32u, cin_b = c % 32u;
                    uint32_t cn = (cin - cb * 32u < 32u) ? (cin - cb * 32u) : 32u;
                    size_t dst_off = (size_t)kg * 16u * kh * kw * cin
                                   + (size_t)cb * 32u * kh * kw * kgsz
                                   + ((size_t)(r * kw + s) * kgsz + kin) * cn
                                   + cin_b;
                    size_t src_off = (((size_t)k * kh + r) * kw + s) * cin + c;
                    dst[dst_off] = src[src_off];
                }
            }
        }
    }
}
```

### 2.3 偏置与量化缩放参数布局（SDP BRDMA）

在 `SDP` 的偏置与逐通道缩放阶段，每个输出通道对应一组 `{int32_t bias, int32_t multiplier}` 参数对（共 8 字节），并按 16 个输出通道组织为 128 字节的数据块，总字节数为 $\lceil K_{\text{out}} / 16 \rceil \times 128$。配置 `SDP_RDMA` 时需将 `BS_LINE_STRIDE` 与 `BS_SURFACE_STRIDE` 均设为 `128`。以 32 位整型数组寻址时，输出通道 $k$ 的偏置项位于 `(k / 16) * 32 + (k % 16) * 2`，其对应的乘子紧随其后。

### 2.4 数据排布的图示

下图以 $C = 40$、$H \times W$ 的特征图为例，说明从逻辑坐标到内存字节的映射。通道被划分为 3 个通道组（40 = 16 + 16 + 8），末组的 8 个填充通道补零；组与组之间相隔 `surface_stride`，组内逐行逐像素排列，每个像素携带 16 个通道字节。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 300" width="880" height="300" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="230" height="268" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="129" y="38" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">逻辑张量 (H × W × C=40)</text>
  <rect x="30" y="54" width="198" height="60" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="129" y="80" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">通道组 0 (C: 0..15)</text>
  <text x="129" y="99" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">16 个有效通道</text>
  <rect x="30" y="130" width="198" height="60" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.3"/>
  <text x="129" y="156" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">通道组 1 (C: 16..31)</text>
  <text x="129" y="175" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">16 个有效通道</text>
  <rect x="30" y="206" width="198" height="60" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.3"/>
  <text x="129" y="232" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">通道组 2 (C: 32..39)</text>
  <text x="129" y="251" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">8 有效通道 + 8 填充通道 (补零)</text>
  <rect x="296" y="16" width="570" height="268" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="581" y="38" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DRAM 线性布局 [ceil(C/16)][H][W][16]</text>
  <rect x="312" y="54" width="538" height="60" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="322" y="71" font-size="10.5" font-weight="600" fill="#3b82f6" font-family="'JetBrains Mono', monospace">Surface 0  @ offset 0</text>
  <rect x="322" y="78" width="110" height="28" rx="4" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1"/>
  <text x="377" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">px(0,0) · 16 B</text>
  <rect x="440" y="78" width="110" height="28" rx="4" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1"/>
  <text x="495" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">px(1,0) · 16 B</text>
  <text x="592" y="96" text-anchor="middle" font-size="13" fill="var(--endspace-text-secondary, #4b5563)">· · ·</text>
  <rect x="634" y="78" width="204" height="28" rx="4" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1"/>
  <text x="736" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">px(W-1, H-1) · 16 B</text>
  <rect x="312" y="130" width="538" height="60" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="322" y="147" font-size="10.5" font-weight="600" fill="#10b981" font-family="'JetBrains Mono', monospace">Surface 1  @ offset 1 × surface_stride</text>
  <rect x="322" y="154" width="110" height="28" rx="4" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1"/>
  <text x="377" y="172" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">px(0,0) · 16 B</text>
  <rect x="440" y="154" width="110" height="28" rx="4" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1"/>
  <text x="495" y="172" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">px(1,0) · 16 B</text>
  <text x="592" y="172" text-anchor="middle" font-size="13" fill="var(--endspace-text-secondary, #4b5563)">· · ·</text>
  <rect x="634" y="154" width="204" height="28" rx="4" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1"/>
  <text x="736" y="172" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">px(W-1, H-1) · 16 B</text>
  <rect x="312" y="206" width="538" height="60" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.2"/>
  <text x="322" y="223" font-size="10.5" font-weight="600" fill="#d97706" font-family="'JetBrains Mono', monospace">Surface 2  @ offset 2 × surface_stride</text>
  <rect x="322" y="230" width="110" height="28" rx="4" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1"/>
  <text x="377" y="248" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">8 B + 8 B(0)</text>
  <rect x="440" y="230" width="110" height="28" rx="4" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1"/>
  <text x="495" y="248" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">8 B + 8 B(0)</text>
  <text x="592" y="248" text-anchor="middle" font-size="13" fill="var(--endspace-text-secondary, #4b5563)">· · ·</text>
  <rect x="634" y="230" width="204" height="28" rx="4" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1"/>
  <text x="736" y="248" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">px(W-1, H-1) · 8 B + 8 B(0)</text>
  <line x1="228" y1="84" x2="310" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p2)"/>
  <line x1="228" y1="160" x2="310" y2="160" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p2)"/>
  <line x1="228" y1="236" x2="310" y2="236" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p2)"/>
</svg>
</div>

权重与偏置在内存中的四级/二级嵌套结构如下图所示：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 232" width="880" height="232" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="14" width="524" height="204" rx="8" fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="26" y="34" font-size="12" font-weight="600" fill="#8b5cf6">Weight Cube (32 B 对齐)</text>
  <rect x="28" y="46" width="496" height="158" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="40" y="65" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">1. Kernel Group (每组 16 输出核，末组取实际核数 Kg)</text>
  <rect x="42" y="76" width="468" height="116" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="54" y="95" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">2. Channel Block (每块 32 输入通道，末块取实际通道数 Cn)</text>
  <rect x="56" y="106" width="440" height="74" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="68" y="125" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3. 核空间位置 (r, s) 按行主序 r·S + s 排列</text>
  <rect x="70" y="136" width="412" height="32" rx="5" fill="rgba(139,92,246,0.16)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="276" y="156" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">4. 最内层连续字节: kin ∈ [0, Kg) × cin_b ∈ [0, Cn)</text>
  <rect x="558" y="14" width="308" height="204" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.3"/>
  <text x="570" y="34" font-size="12" font-weight="600" fill="#10b981">Bias / Scale Block (SDP BRDMA)</text>
  <rect x="572" y="46" width="280" height="158" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.1"/>
  <text x="584" y="65" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">每 16 输出通道 = 128 B 块</text>
  <text x="584" y="81" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">line_stride = surf_stride = 128</text>
  <rect x="584" y="94" width="256" height="30" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1"/>
  <text x="712" y="113" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">ch 0: { int32 bias, int32 mul } (8B)</text>
  <rect x="584" y="130" width="256" height="30" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1"/>
  <text x="712" y="149" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">ch 1: { int32 bias, int32 mul } (8B)</text>
<text x="712" y="176" text-anchor="middle" font-size="12" fill="var(--endspace-text-secondary, #4b5563)">· · ·</text>
<text x="712" y="194" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">ch 15: offset +120 .. +127</text>
</svg>
</div>

以 $1 \times 1$ 矩阵乘法为例，二维矩阵经折叠后落入同一套特征图布局，行索引 $m$ 与空间坐标 $(y, x)$ 的对应关系如下：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 184" width="880" height="184" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="18" width="142" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="85" y="42" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">左矩阵 A[M][K]</text>
  <text x="85" y="61" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">行 m, 列 k</text>
  <rect x="242" y="18" width="190" height="58" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="337" y="41" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">输入 Feature Cube</text>
  <text x="337" y="60" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">[ceil(K/16)][H][W][16]</text>
  <rect x="14" y="108" width="142" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="85" y="132" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">右矩阵 B[K][N]</text>
  <text x="85" y="151" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">按列转置为卷积核</text>
  <rect x="242" y="108" width="190" height="58" rx="6" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="337" y="131" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">1×1 Weight Cube</text>
  <text x="337" y="150" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">[ceil(N/16)][ceil(K/32)][16][32]</text>
  <rect x="480" y="60" width="108" height="64" rx="8" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.5"/>
  <text x="534" y="88" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">1×1 Conv</text>
  <text x="534" y="108" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">NVDLA + SDP</text>
  <rect x="626" y="60" width="118" height="64" rx="6" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.2"/>
  <text x="685" y="86" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">输出 Feature</text>
  <text x="685" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">[N/16][H][W][16]</text>
  <rect x="780" y="60" width="88" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3"/>
  <text x="824" y="88" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">C[M][N]</text>
  <text x="824" y="108" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Row-Major</text>
  <line x1="156" y1="47" x2="240" y2="47" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <text x="198" y="38" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">y=m/W, x=m%W</text>
  <line x1="156" y1="137" x2="240" y2="137" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <text x="198" y="128" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">16列×32行重排</text>
  <path d="M 432 47 L 456 47 L 456 80 L 478 80" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <path d="M 432 137 L 456 137 L 456 104 L 478 104" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <line x1="588" y1="92" x2="624" y2="92" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <line x1="744" y1="92" x2="778" y2="92" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <text x="761" y="83" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">解包</text>
</svg>
</div>

### 2.5 整体架构

驱动自上而下分为应用层、图执行层、算子层、命令编码与提交层、寄存器与中断层，其下为硬件管线。矩阵乘法位于算子层，经 $1 \times 1$ 卷积复用同一条路径。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 450" width="880" height="450" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p4" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="16" y="12" width="848" height="58" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="45" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">应用层</text>
  <rect x="148" y="21" width="320" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="308" y="45" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">神经网络推理 (Conv / Pool / Act / Linear)</text>
  <rect x="520" y="21" width="220" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="630" y="45" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">nvdla_gemm()</text>
  <rect x="16" y="84" width="848" height="62" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="119" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">图执行层</text>
  <rect x="148" y="94" width="320" height="42" rx="6" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="308" y="113" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">异构算子调度器</text>
  <text x="308" y="129" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Conv+LUT 自动融合 · 不支持则回退 CPU</text>
  <rect x="520" y="94" width="326" height="42" rx="6" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="683" y="113" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CPU 同布局回退算子</text>
  <text x="683" y="129" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Depthwise / Softmax / GAP · 原地读写 NC16HW16</text>
  <rect x="16" y="160" width="848" height="62" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="195" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">算子层</text>
  <rect x="148" y="170" width="286" height="42" rx="6" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="291" y="189" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">nvdla_conv_tiled()</text>
  <text x="291" y="205" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">CBUF 核算 + 2D Tiling (兼承载 1×1 GEMM)</text>
  <rect x="454" y="170" width="180" height="42" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="544" y="195" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PDP Pooling</text>
  <rect x="654" y="170" width="192" height="42" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.2"/>
  <text x="750" y="195" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Offline SDP (ReLU/LUT)</text>
  <rect x="16" y="236" width="848" height="58" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="269" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">编码提交层</text>
  <rect x="148" y="245" width="210" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="253" y="269" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">寄存器流 (addr, value)</text>
  <rect x="382" y="245" width="246" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="505" y="269" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Command List (64-bit + XOR)</text>
  <rect x="652" y="245" width="194" height="40" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="749" y="269" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">D-Cache Clean / Invalidate</text>
  <rect x="16" y="308" width="848" height="52" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="338" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">底层驱动层</text>
  <rect x="148" y="316" width="320" height="36" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="308" y="338" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">MMIO 寄存器读写 / GLB 启动</text>
  <rect x="520" y="316" width="326" height="36" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="683" y="338" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">中断 arm / 信号量 wait / 超时总线复位</text>
  <rect x="16" y="374" width="848" height="62" rx="7" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="30" y="409" font-size="11.5" font-weight="600" fill="#3b82f6">NVDLA 硬件</text>
  <rect x="148" y="384" width="236" height="42" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="266" y="409" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CDMA / CBUF / CSC / CMAC / CACC</text>
  <rect x="398" y="384" width="186" height="42" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="491" y="409" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">SDP (BS/BN/LUT/EW/CVT)</text>
  <rect x="598" y="384" width="102" height="42" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.2"/>
  <text x="649" y="409" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PDP</text>
  <rect x="714" y="384" width="132" height="42" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3"/>
  <text x="780" y="409" text-anchor="middle" font-size="12" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">DRAM</text>
  <line x1="308" y1="61" x2="308" y2="92" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p4)"/>
  <path d="M 630 61 L 630 74 L 494 74 L 494 152 L 360 152 L 360 168" fill="none" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-p4)"/>
  <line x1="468" y1="115" x2="518" y2="115" stroke="#8b5cf6" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-p4)"/>
  <line x1="291" y1="136" x2="291" y2="168" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p4)"/>
  <line x1="253" y1="212" x2="253" y2="243" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p4)"/>
  <line x1="358" y1="265" x2="380" y2="265" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p4)"/>
  <line x1="628" y1="265" x2="650" y2="265" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p4)"/>
  <line x1="308" y1="285" x2="308" y2="314" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p4)"/>
  <line x1="308" y1="352" x2="308" y2="382" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p4)"/>
  <line x1="683" y1="384" x2="683" y2="354" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-p4)"/>
</svg>
</div>

## 3. 核心神经网络算子的硬件编程

在完成内存布局准备后，各类神经网络算子需按照硬件流水线拓扑与缓存约束映射为确定性的寄存器配置序列。

### 3.1 卷积算子与 SDP 单周期流水融合

完整的融合卷积操作将 `CACC`、`CMAC`、`CSC`、`CDMA` 与处于 Fly Mode 的 `SDP` 串联执行。需要注意的是，NVDLA 寄存器规范中绝大多数尺寸、通道数及步长字段均采用 `value - 1` 编码（例如宽高打包为 `((H - 1) << 16) | (W - 1)`）。

寄存器编排遵循“组指针选定 → 各级数据通路参数写入 → 统一使能”的严格时序：

1. 将 `CACC`、`CMAC`、`CSC`、`CDMA`、`SDP` 与 `SDP_RDMA` 的 `*_S_POINTER` 均置为同一寄存器组编号；
2. 配置 `CACC` 的输出张量维度 `(ow - 1, oh - 1)`、核数 `K - 1`、目标基址及跨度参数；
3. 配置 `CSC` 的输入/权重/输出三维尺寸、单行输入所占 CBUF 条目数 `CSC_D_ENTRY_PER_SLICE = line_entries - 1`、输出原子像素总数 `CSC_D_ATOMICS = ow * oh - 1`、步长、膨胀率、左上填充量及片上缓存分配寄存器 `CSC_D_BANK = (data_banks - 1) | ((weight_banks - 1) << 16)`；
4. 配置 `CDMA` 的特征图与权重物理基址、行/面跨度、打包模式（`DAIN_MAP`）、与 `CSC` 严格一致的 `ENTRY_PER_SLICE` 与 `BANK` 分配值，以及四向零填充寄存器（`bottom << 24 | top << 16 | right << 8 | left`）；
5. 配置 `SDP` 为直连模式（`SDP_RDMA_D_FEATURE_MODE_CFG = 1`、`SDP_D_FEATURE_MODE_CFG = 1`），并按需启用内部四级子流水线：
   - **BS（Bias & Scale）**：启用 `BRDMA` 读取 32 位参数对，完成逐通道偏置叠加与定点缩放：
     $$y_{\text{bs}} = \text{round_shift}\Big((\text{acc} + \text{bias}[k]) \cdot \text{mul}[k],\ \text{bias_rshift}\Big)$$
   - **BN（Normalization / ReLU）**：无需外部访存即可将 BN 级配置为 $\max(x, 0)$（单位乘子设为 1），零额外开销地融合 ReLU 激活；
   - **LUT（Lookup Table）**：在触发算子前向 `SDP_LUT_TABLE_DATA` 写入 256 项 `int16` 查表系数，可在片上直接完成 SiLU、Swish 等非线性激活：
     $$y_{\text{lut}} = \text{round_shift}\Big(x \cdot \text{LUT}\big[\text{clip}(x + 127,\ 0,\ 255)\big],\ \text{lut_shift}\Big)$$
     在门控模式下，索引由 $\text{idx} = ((x \cdot m) \gg s) + 128$ 生成，查得 Q15 定点 Sigmoid 门控值并与输入相乘；
   - **EW（Element-Wise）**：启用 `ERDMA` 读取同形状的 `int8` 残差张量 `ew_src`，在片上实现残差连接与再缩放：
     $$y_{\text{ew}} = \text{round_shift}\Big((y_{\text{bs}} + \text{ew_scale} \cdot \text{ew_src}) \cdot \text{ew_mul},\ \text{ew_truncate}\Big)$$
   - **Output Converter**：执行 `((x - offset) * scale) >> truncate` 并饱和截断至 `[-128, 127]` 写回内存；
6. 所有参数配置完毕后，依次写入 `CDMA`、`CMAC`、`CSC`、`CACC`、（可选）`SDP_RDMA` 及 `SDP` 的 `*_D_OP_ENABLE = 1` 启动运算。

#### 片上 CBUF 容量核算与零拷贝二维分块（2D Tiling）

单次卷积能否在硬件上直接完成，取决于片上共享缓存 `CBUF` 的容量约束。设 `CBUF` 包含 $32$ 个 Bank，每个 Bank 容量为 $8\text{ KiB}$，由 $256$ 个 32 字节条目（Entry）组成。由于单个 32 字节 Entry 可容纳两个 16 通道原子像素，对于输入尺寸为 $(H, W, C_{\text{in}})$、通道组数为 $G = \lceil C_{\text{in}} / 16 \rceil$ 的特征图，偶数通道组按像素成对合并，若 $G$ 为奇数则末组相邻两像素共享一个 Entry，故单行输入占用的 Entry 数为：

$$\text{line_entries} = \left\lfloor \frac{G}{2} \right\rfloor \cdot W + (G \bmod 2) \cdot \left\lceil \frac{W}{2} \right\rceil$$

由此可得输入特征与权重各自占用的 Bank 数量：

$$\text{data_banks} = \left\lceil \frac{\text{line_entries} \cdot H}{256} \right\rceil, \qquad \text{weight_banks} = \left\lceil \frac{\text{weight_bytes}}{8192} \right\rceil$$

单次卷积合法执行的充要条件为：

$$1 \le \text{data_banks} \le 31 \quad \text{且} \quad \text{data_banks} + \text{weight_banks} \le 32$$

当高分辨率特征图或大通道卷积超出上述容量上限时，驱动程序需实施沿输出通道维度与输出行维度的二维分块（2D Tiling）。基于第 2 节定义的原子内存布局，该分块过程可完全避免临时缓冲区的内存拷贝，其调度流程如下图所示。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 184" width="880" height="184" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p5" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="12" y="42" width="128" height="96" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3"/>
  <text x="76" y="78" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">完整 Conv2D</text>
  <text x="76" y="98" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">(H, W, Cin → Cout)</text>
  <text x="76" y="116" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">超出 32-Bank CBUF</text>
  <rect x="166" y="18" width="186" height="144" rx="8" fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" stroke-width="1.2" stroke-dasharray="4 3"/>
  <text x="259" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">外层：输出通道分片 (K)</text>
  <rect x="178" y="48" width="162" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="259" y="67" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">按 16 对齐切分 Cout</text>
  <text x="259" y="83" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">weight_banks ≤ BANKS/2</text>
  <rect x="178" y="102" width="162" height="48" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="259" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">weights += (k0/16)*grp</text>
  <text x="259" y="137" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">dst += (k0/16)*out_surf</text>
  <rect x="378" y="18" width="290" height="144" rx="8" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.2" stroke-dasharray="4 3"/>
  <text x="523" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">内层：输出行条带切分 (Stripe)</text>
  <rect x="390" y="48" width="266" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="523" y="67" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">贪心取最大输出行数 rows，反算输入 [top, bottom]</text>
  <text x="523" y="83" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">独立计算每段条带的 pad_top / pad_bottom</text>
  <rect x="390" y="102" width="266" height="48" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="523" y="121" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">零拷贝秘诀：保持母张量 surface_stride</text>
  <text x="523" y="138" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">src += top*in_line, dst += row*out_line</text>
  <rect x="696" y="42" width="172" height="96" rx="8" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="782" y="76" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Command List 合并</text>
  <text x="782" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">全部子任务编码至同一列表</text>
  <text x="782" y="114" text-anchor="middle" font-size="10" fill="#10b981" font-weight="600">一次启动 · 一次中断</text>
  <line x1="140" y1="90" x2="164" y2="90" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p5)"/>
  <line x1="352" y1="90" x2="376" y2="90" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p5)"/>
  <line x1="668" y1="90" x2="694" y2="90" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p5)"/>
</svg>
</div>

具体而言，外层循环将输出通道数 `k_piece` 逐次折半并向上按 16 对齐，直至单片权重占用的 Bank 数不超过总容量的一半（即 $\le 16$），以保证数据缓存空间充足；由于权重、Bias 与输出特征均以 16 输出通道为基本分组单位，通道切片仅涉及基地址线性偏移。内层循环从当前输出行 `row` 出发，贪心求解满足 CBUF 约束的最大连续输出行数 `rows`，并据此反算所需的输入有效行区间：

$$\text{top_edge} = \text{row} \cdot s_y - p_t, \qquad \text{bottom_edge} = (\text{row} + \text{rows} - 1) \cdot s_y + k_h - 1 - p_t$$

将上述边界截断至 $[0, H - 1]$ 后即可确定当前条带（Stripe）的输入子高度以及独立的 `pad_top`、`pad_bottom`（中间条带上下填充自动归零，首尾条带继承全局边缘填充）。在配置条带 DMA 参数时，将 `CDMA_D_SURF_STRIDE` 与 `SDP_D_DST_SURFACE_STRIDE` 保持为原始完整张量的面跨度，仅对基地址做行偏移，硬件即可自动跨通道组连续读取对应的局部行片段。最终，全部子任务的寄存器流被依次编码至同一个命令列表统一提交执行。

### 3.2 独立逐元素算子（Offline SDP）

当激活函数前面不存在可融合的卷积层（例如紧随拼接、上采样或池化之后）时，可将 `SDP_RDMA_D_FEATURE_MODE_CFG` 与 `SDP_D_FEATURE_MODE_CFG` 置为 `0`，使 `SDP` 独立从内存读取特征图并完成运算。

对于独立 ReLU，仅需旁路 BS 与 EW 级、启用 BN 的 ReLU 模式并将输出转换器设为恒等变换（`offset = 0, scale = 1, shift = 0`）。对于任意可表示为 $f(x) = x \cdot g(x)$ 形式的逐元素非线性激活（如 SiLU、GELU、HardSwish），可预先离散化构建 256 项定点斜率表：

$$\text{table}[i] = \text{round}\!\left(g(i - 127) \cdot 2^{\text{shift}}\right), \quad i \in [0, 255]$$

驱动按序向 `SDP_LUT_TABLE_DATA` 写入表项（高 16 位编码地址 `0x100 + i`，低 16 位存放 `int16` 系数，末尾写 `0` 作为表加载结束标记），随后使能 `SDP_RDMA` 与 `SDP` 即可完成全张量查表激活。

### 3.3 平面池化算子（PDP）

二维最大池化与平均池化由独立的 `PDP_RDMA` 与 `PDP` 单元协同执行。工程实现中需重点处理三项硬件特性：

1. **最大池化的边界填充值**：`PDP_D_POOLING_PADDING_VALUE_1_CFG` 起的连续 7 个填充值寄存器必须全部配置为 `-128`（`int8` 最小值）。若误填 `0`，在输入特征为负值的边界窗口内，填充值将覆盖真实的负最大值并引入特征畸变。
2. **平均池化的定点倒数近似**：`PDP` 不内置硬件除法器，平均池化依赖窗口宽高的 Q16 定点倒数乘法实现，软件需显式配置：
   ```c
   reg_write(PDP_D_RECIP_KERNEL_WIDTH,  0x10000u / op->kernel_w);
   reg_write(PDP_D_RECIP_KERNEL_HEIGHT, 0x10000u / op->kernel_h);
   ```
3. **片上行缓存（Line Buffer）宽度约束**：`PDP` 内部行缓存容量限制了单次提交的最大输出宽度 `ow`。该上限随窗口纵向跨越的输入行数比 $\text{ratio} = \lceil k_h / s_y \rceil$ 递减（满足 `ow <= 128 / bank_factor[ratio]`，其中 `bank_factor` 随 `ratio` 按 `1, 1, 2, 4, 4, 8` 阶梯增长）。当输出宽度超限时，须启用横向分段（Partial Width）切分机制。

### 3.4 硬件能力边界与异构回退

NVDLA 针对标准稠密卷积与规则逐元素计算进行了高度专用化，因而对深度可分离卷积（Depthwise Convolution）、自注意力机制（Softmax 与动态 $Q K^T$）、全局平均池化及非对齐张量拼接等算子缺乏原生支持。若强行通过权重补零将深度卷积转化为稠密卷积，会造成 $(C - 1)$ 倍的计算与访存浪费。因此，完整的推理图执行器通常采用 NPU 与 CPU 异构协同调度：优先向 NVDLA 下发标准卷积（含自动融合的后继 LUT 激活）、独立 LUT 与池化算子，对硬件不支持或返回 `-ENOTSUP` 的算子无缝回退至 CPU 执行。为消除异构边界的格式转换开销，CPU 回退算子应直接在 `[ceil(C/16)][H][W][16]` 原子特征布局上原地运算。

## 4. 面向 NVDLA 的矩阵乘法（GEMM）映射与编程

在全连接层（Fully Connected）、多层感知机（MLP）及 Transformer 线性投影中，核心计算均为带偏置与重定量化的整数矩阵乘加：

$$Y_{M \times N} = \text{Requant}\Big(A_{M \times K} \cdot B_{K \times N} + b_{1 \times N}\Big)$$

进一步推广至融合残差矩阵的广义矩阵乘加（BLAS GEMM 语义），可表示为：

$$C_{M \times N} = \text{Requant}\Big(\alpha \cdot (A_{M \times K} \cdot B_{K \times N} + b) + \beta \cdot D_{M \times N}\Big)$$

尽管 NVDLA 不包含独立的 GEMM 引擎，但通过将矩阵运算等价映射至卷积管线并结合 `SDP` 后处理与空间维重塑，仍可在硬件上实现接近峰值利用率的矩阵加速。

### 4.1 $1 \times 1$ 卷积与 GEMM 的数学等价性

考察标准二维卷积的定义式：

$$Y[h, w, n] = \sum_{r=0}^{R-1} \sum_{s=0}^{S-1} \sum_{k=0}^{K-1} X\big[h \cdot s_y + r - p_t,\ w \cdot s_x + s - p_l,\ k\big] \cdot W[n, r, s, k] + b[n]$$

当取卷积核尺寸 $R = 1, S = 1$、步长 $s_x = s_y = 1$ 且四向填充量均为 $0$ 时，空间滑窗求和项退化为单点采样：

$$Y[h, w, n] = \sum_{k=0}^{K-1} X[h, w, k] \cdot W[n, k] + b[n]$$

令一维行索引 $m = h \cdot W_{\text{feat}} + w \in [0, M)$，并令卷积核权重 $W[n, k] = B^T[n, k]$，则上述 $1 \times 1$ 卷积与矩阵乘法 $Y[m, n] = \sum_{k=0}^{K-1} A[m, k] \cdot B[k, n] + b[n]$ 在数学和数值行为上完全等价。二者的维度与缓冲区对应关系汇总于下表。

| 矩阵乘法（GEMM）概念                     | NVDLA `1×1 Conv` 硬件概念        | 映射语义                                          |
| ---------------------------------------- | -------------------------------- | ------------------------------------------------- |
| $M$（左矩阵行数 / Token 数 / Batch）     | $H \times W$（特征图空间像素数） | 每个空间像素点对应矩阵 $A$ 的一行向量             |
| $K$（内积归约维度）                      | $C_{\text{in}}$（输入通道数）    | `CMAC` 沿通道维执行向量点积累加                   |
| $N$（右矩阵列数 / 输出特征维度）         | $C_{\text{out}}$（输出卷积核数） | 每个卷积核对应矩阵 $B$ 的一列                     |
| 左矩阵 $A \in \mathbb{Z}^{M \times K}$   | 输入 Feature Cube (`src`)        | 重排为 `[ceil(K/16)][H][W][16]`                   |
| 右矩阵 $B \in \mathbb{Z}^{K \times N}$   | 权重 Weight Cube (`weights`)     | 按列转置重排为 `[ceil(N/16)][ceil(K/32)][16][32]` |
| 偏置向量 $b \in \mathbb{Z}^{N}$          | SDP `BRDMA` 参数对               | 每列对应一组 `{bias, multiplier}`                 |
| 残差矩阵 $D \in \mathbb{Z}^{M \times N}$ | SDP `ERDMA` 输入 (`ew_src`)      | 重排为 `[ceil(N/16)][H][W][16]`                   |

在 $1 \times 1$ 模式下，不存在边界零填充开销与相邻滑窗的重复数据读取，`CMAC` 阵列可维持稳定的满载计算密度。

### 4.2 $M$ 维度的二维折叠策略

在将一维行数 $M$ 映射为二维空间尺寸 $(H, W)$ 时，直接令 `H = 1, W = M` 的朴素做法存在三项严重缺陷：首先，NVDLA 宽度寄存器受限于位宽上限（通常为 13 位，最大 8192），大批量矩阵将直接越界；其次，第 3.1 节所述的行条带切分机制沿 $H$ 维逐行切割特征图，若 $H = 1$，当单行占用的 CBUF Entry 数超过可用 Data Bank 时，驱动程序将无法进行任何行级切分而返回 `-ENOTSUP`；最后，由单行 Entry 计算公式

$$\text{line_entries} = \left\lfloor \frac{G}{2} \right\rfloor \cdot W + (G \bmod 2) \cdot \left\lceil \frac{W}{2} \right\rceil$$

可知，当通道组数 $G = \lceil K / 16 \rceil$ 与宽度 $W$ 同为奇数时，每行末尾均会产生 16 字节的半 Entry 碎片浪费。

因此，工程上应当将一维维度 $M$ 折叠（Reshape）为“窄宽度、多高度”的二维网格 $(H, W)$，如下图所示。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 198" width="880" height="198" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p6" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="218" height="170" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="123" y="34" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">逻辑左矩阵 A (M × K)</text>
  <rect x="28" y="46" width="190" height="28" rx="4" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1"/>
  <text x="123" y="64" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Row 0 .. W-1</text>
  <rect x="28" y="80" width="190" height="28" rx="4" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1"/>
  <text x="123" y="98" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Row W .. 2W-1</text>
  <text x="123" y="128" text-anchor="middle" font-size="13" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="28" y="140" width="190" height="30" rx="4" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1"/>
  <text x="123" y="159" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Row (H-1)W .. M-1 + 补零</text>
  <rect x="334" y="14" width="270" height="170" rx="8" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="469" y="34" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">折叠 Feature Cube (H × W × K)</text>
  <rect x="348" y="48" width="242" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="469" y="70" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Stripe 0: y = 0 .. rows-1 (≤ 1 Bank/行)</text>
  <rect x="348" y="92" width="242" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="469" y="114" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Stripe 1: y = rows .. 2·rows-1</text>
  <rect x="348" y="136" width="242" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1" stroke-dasharray="4 2"/>
  <text x="469" y="157" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">Stripe k: 剩余行直至 H-1</text>
  <rect x="698" y="44" width="168" height="110" rx="8" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="782" y="84" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">NVDLA 2D Tiling</text>
  <text x="782" y="104" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">直接复用行条带切分</text>
  <text x="782" y="124" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">零拷贝流式执行</text>
  <line x1="232" y1="99" x2="332" y2="99" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p6)"/>
  <text x="282" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">偶数小宽度 W</text>
  <text x="282" y="114" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">H = ceil(M/W)</text>
  <line x1="604" y1="99" x2="696" y2="99" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p6)"/>
  <text x="650" y="89" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">按 Stripe 喂入</text>
</svg>
</div>

具体折叠参数的选择遵循以下准则：

1. **矩阵-向量乘（GEMV，$M = 1$）**：直接取 $W = 1, H = 1$。此时输入向量仅占用极少 Entry（通常不超过 1 个 Data Bank），剩余 31 个 Bank（约 248 KiB）可全部划归权重缓存，最大化片上权重驻留率。
2. **一般矩阵乘（GEMM，$M > 1$）**：选取较小的宽度 $W$，使单行 `line_entries` 不超过 1 个 Bank（256 Entries），并在 $G$ 为奇数时强制 $W$ 为偶数以消除半 Entry 对齐碎片，随后令 $H = \lceil M / W \rceil$。若 $H \cdot W > M$，末尾多余的 $H \cdot W - M$ 个哑元像素补零即可；由于 $1 \times 1$ 卷积各像素间相互独立，哑元像素不会影响有效行的计算精度，输出阶段仅提取前 $M$ 个像素。例如当 $K = 1024$（$G = 64$）时，取 $W = 8$ 可使单行恰好占用 1 个 Bank，从而保证任意大的 $M$ 均能沿 $H$ 维精细切分。

### 4.3 矩阵数据打包与多层零重排链路

在 $R = S = 1$ 条件下，权重布局公式退化为 16 列输出分组与 32 行输入分块的二级排布。左矩阵 $A$、右矩阵 $B$ 的打包以及结果矩阵 $C$ 的解包过程如下所示：

```c
/* 将 Row-Major 的左矩阵 A[M][K] 打包为 NVDLA Feature Cube [ceil(K/16)][H][W][16] */
void nvdla_pack_matrix_a(int8_t *dst, const int8_t *A,
                         uint32_t M, uint32_t K, uint16_t H, uint16_t W)
{
    uint32_t groups = (K + 15u) / 16u;
    uint32_t surf = (uint32_t)H * W * 16u;

    memset(dst, 0, (size_t)groups * surf);
    for (uint32_t m = 0; m < M; m++) {
        uint32_t y = m / W;
        uint32_t x = m % W;
        const int8_t *row = A + (size_t)m * K;

        for (uint32_t k = 0; k < K; k++) {
            uint32_t g = k / 16u, lane = k % 16u;
            dst[(size_t)g * surf + ((size_t)y * W + x) * 16u + lane] = row[k];
        }
    }
}

/* 将 Row-Major 的右矩阵 B[K][N] 打包为 NVDLA 1x1 Weight Cube */
void nvdla_pack_matrix_b(int8_t *dst, const int8_t *B, uint32_t K, uint32_t N)
{
    uint32_t wbytes = ((K * N) + 31u) & ~31u;
    memset(dst, 0, wbytes);

    for (uint32_t n = 0; n < N; n++) {
        uint32_t ng = n / 16u, nin = n % 16u;
        uint32_t ngsz = (N - ng * 16u < 16u) ? (N - ng * 16u) : 16u;

        for (uint32_t k = 0; k < K; k++) {
            uint32_t kb = k / 32u, kin = k % 32u;
            uint32_t kbsz = (K - kb * 32u < 32u) ? (K - kb * 32u) : 32u;
            size_t off = (size_t)ng * 16u * K
                       + (size_t)kb * 32u * ngsz
                       + (size_t)nin * kbsz + kin;
            dst[off] = B[(size_t)k * N + n];
        }
    }
}

/* 将输出 Feature Cube [ceil(N/16)][H][W][16] 解包回 Row-Major 的 C[M][N] */
void nvdla_unpack_matrix_c(int8_t *C, const int8_t *src,
                           uint32_t M, uint32_t N, uint16_t H, uint16_t W)
{
    uint32_t surf = (uint32_t)H * W * 16u;

    for (uint32_t m = 0; m < M; m++) {
        uint32_t y = m / W;
        uint32_t x = m % W;
        int8_t *row = C + (size_t)m * N;

        for (uint32_t n = 0; n < N; n++) {
            uint32_t g = n / 16u, lane = n % 16u;
            row[n] = src[(size_t)g * surf + ((size_t)y * W + x) * 16u + lane];
        }
    }
}
```

在实际系统部署中，数据重排开销可通过两项原则加以规避。对于连续串联的多层线性网络（如 `Linear1 → SiLU → Linear2`），只要相邻层保持一致的 $(H, W)$ 折叠维度，前一层输出的特征立方体即直接符合后一层的输入布局，仅需在网络最外层边界执行一次打包与解包，中间全程零重排。对于静态模型权重 $B$，重排操作在模型编译阶段离线完成，运行期无额外开销；而对于自注意力机制中类似 $Q \cdot K^T$ 的动态矩阵乘，右矩阵须在运行期实时重排，因此需结合具体矩阵规模权衡 CPU 重排耗时与硬件乘加加速收益。

### 4.4 基于 SDP 的广义 GEMM 语义融合

借助 `SDP` 流水线，单次 $1 \times 1$ 卷积即可完整覆盖线性层常见的复合语义：启用 `SDP BS` 加载每列 `{bias[n], mul[n]}` 参数对并配置右移位数 `bias_rshift`，即可实现仿射变换与逐列重定量化 $Y = \text{Requant}(A B + b)$；进一步开启 `SDP BN` 的 ReLU 位或 `SDP LUT` 的 256 项斜率表，即可单遍完成 `Linear + Bias + ReLU/SiLU` 融合；若同时将同布局的残差矩阵 $D$ 接入 `SDP ERDMA`（`ew_src`）并设置缩放与截断参数，则可在片上直接完成 $\alpha (A B + b) + \beta D$ 的完整 BLAS 语义计算。

### 4.5 超大矩阵的三维分块分析

当矩阵规模超出单次 CBUF 容量（以 32 Bank = 256 KiB 为例）时，三个维度的切分特性存在本质差异：

1. **$N$ 维切分（右矩阵按列分片）**：直接映射为按 16 对齐的输出通道切分，每片权重不超过 16 Bank（128 KiB），各分片独立写入输出张量的不同 Surface，无需跨分片累加。
2. **$M$ 维切分（左矩阵按行条带分片）**：借助 4.2 节的 $(H, W)$ 折叠直接复用卷积的 Row Striping 机制，各条带独立写入目标行区间，同样无需额外累加。
3. **$K$ 维切分（内积归约维度分片，K-Split）**：在 256 KiB CBUF 中保留 1 个 Bank 用于数据行，余下 31 个 Bank（248 KiB）存放权重。取最小输出通道分片 $N_{\text{tile}} = 16$ 时，单次可容纳的最大归约长度为：
   $$K_{\max} = \frac{31 \times 8192}{16} = 15872$$
   常见边缘侧视觉与轻量语言模型的隐藏维均远小于该阈值，仅依靠 $(N, M)$ 二维分块即可完成。若确需处理 $K > K_{\max}$ 的超大规模投影，则需将内积拆分为分段求和：
   $$A B = \sum_{p=0}^{P-1} A_{:, K_p} \cdot B_{K_p, :}$$
   实施 K-Split 时必须规避低位宽反复截断引起的量化误差累积。若目标硬件的 `SDP` 支持更高位宽输出（如 `int16` 或 `fp16`），可将中间部分和保留于高精度通路并通过 `EW` 累加，至末段再统一执行偏置、激活与 `int8` 重定量化；若硬件仅支持 `int8` 写出，则需放宽分段缩放系数并由 CPU 在 32 位整型空间完成最终归约。

### 4.6 通用矩阵乘法驱动接口封装

在具备自动二维分块与命令列表提交能力的 `nvdla_conv_tiled()` 之上，可封装出完整的通用矩阵乘法接口 `nvdla_gemm()`：

```c
struct nvdla_gemm_op {
    uintptr_t A_cube;        /* 已打包的左矩阵 [ceil(K/16)][H][W][16] */
    uintptr_t B_weights;     /* 已打包的右矩阵 1x1 Weight Cube */
    uintptr_t C_cube;        /* 输出矩阵 [ceil(N/16)][H][W][16] */
    uintptr_t bias;          /* 可选：per-col {int32 bias, int32 mul}，0 表示无 */
    uintptr_t D_residual;    /* 可选：残差矩阵 [ceil(N/16)][H][W][16]，0 表示无 */
    uint32_t M, K, N;
    bool relu;
    uint8_t bias_rshift;
    int16_t scale;           /* Output CVT scale（恒等传 1） */
    uint8_t truncate;
    int32_t offset;
    const int16_t *lut;      /* 可选：256 项激活查找表 */
    uint8_t lut_shift;
    int16_t ew_scale, ew_mul;
    uint8_t ew_truncate;
};

/* 为矩阵行数 M 和归约维度 K 选择适合 CBUF 行条带切分的 (H, W) */
void nvdla_gemm_choose_hw(uint32_t M, uint32_t K, uint16_t *out_h, uint16_t *out_w)
{
    if (M <= 1u) {
        *out_w = 1;
        *out_h = 1;
        return;
    }

    uint32_t groups = (K + 15u) / 16u;
    /* 每行不超过 1 个 CBUF Bank (256 Entries)，且尽量取偶数宽度避免奇数通道组碎片 */
    uint32_t max_w = (groups > 1u) ? (256u / ((groups + 1u) / 2u)) : 32u;
    uint32_t w = (max_w > 32u) ? 32u : max_w;

    if (w > M) {
        w = M;
    }
    if ((groups & 1u) && w > 1u) {
        w &= ~1u; /* 奇数通道组下强制偶数宽度 */
    }
    if (w == 0u) {
        w = 1u;
    }

    *out_w = (uint16_t)w;
    *out_h = (uint16_t)((M + w - 1u) / w);
}

int nvdla_gemm(const struct nvdla_gemm_op *gemm, uint32_t timeout_ms)
{
    uint16_t h, w;
    struct nvdla_conv_op conv = { 0 };

    if (!gemm || !gemm->M || !gemm->K || !gemm->N) {
        return -EINVAL;
    }
    nvdla_gemm_choose_hw(gemm->M, gemm->K, &h, &w);

    conv.src          = gemm->A_cube;
    conv.dst          = gemm->C_cube;
    conv.weights      = gemm->B_weights;
    conv.bias         = gemm->bias;
    conv.width        = w;
    conv.height       = h;
    conv.channels     = (uint16_t)gemm->K;
    conv.out_channels = (uint16_t)gemm->N;
    conv.kernel_w     = 1;
    conv.kernel_h     = 1;
    conv.stride_x     = 1;
    conv.stride_y     = 1;
    conv.relu         = gemm->relu;
    conv.bias_rshift  = gemm->bias_rshift;
    conv.scale        = gemm->scale ? gemm->scale : 1;
    conv.truncate     = gemm->truncate;
    conv.offset       = gemm->offset;
    conv.lut          = gemm->lut;
    conv.lut_shift    = gemm->lut_shift;
    conv.ew_src       = gemm->D_residual;
    conv.ew_scale     = gemm->ew_scale;
    conv.ew_mul       = gemm->ew_mul;
    conv.ew_truncate  = gemm->ew_truncate;

    /* 自动完成 N 维通道分片、M 维行条带切分与 Command List 打包提交 */
    return nvdla_conv_tiled(&conv, timeout_ms);
}
```

## 5. 裸机与驱动层实现的关键工程约束

在嵌入式裸机或实时操作系统内核中实现与验证上述驱动时，下列五项硬件行为约束直接决定了系统的正确性与稳定性：

1. **输出转换器缩放因子的非零要求**：即使全部量化缩放已在 `SDP BS` 阶段完成，仍须将 `SDP_D_CVT_SCALE` 显式配置为 `1`；若保持复位默认值 `0`，硬件会将全部输出元素清零。
2. **数据缓存一致性与缓存行对齐**：NVDLA DMA 直接访问物理 DRAM 而绕过处理器数据缓存（D-Cache）。任务提交前，除需对输入特征、权重、偏置与命令列表执行 Cache Clean 外，亦须对输出缓冲区 `dst` 执行预先 Clean（或 Clean + Invalidate），以防止缓存中残留的脏行在 NPU 写出期间被驱逐回写并覆盖计算结果；任务完成后须对 `dst` 执行 Invalidate。所有 DMA 缓冲区的起始地址与总长度均须按 Cache Line（如 64 字节）对齐，避免缓存失效操作破坏相邻内存变量。
3. **中断竞争防护与超时复位**：驱动程序必须在写入 `*_D_OP_ENABLE` 之前完成历史中断状态清除、软件 `pending` 标志复位与中断屏蔽解除（`irq_arm`）。对于耗时极短的小算子，若硬件中断在等待线程进入睡眠前即已到达，中断服务程序（ISR）需将状态位累积至 `pending` 并释放信号量以防止事件丢失。一旦等待返回超时错误 `-ETIMEDOUT`，须对引擎施加总线复位脉冲并重新初始化中断屏蔽寄存器，防止异常状态机影响后续任务。
4. **命令列表缓冲容量管理**：单次标准卷积约占用 150 至 200 条寄存器写入，若融合 256 项 LUT 则额外增加 259 条写入（控制寄存器、转换配置、256 项表数据及结束标志）。嵌入式系统通常为命令列表分配固定大小的缓存行对齐内存块（如 16 KiB，可容纳 2048 条 64 位条目）；在二维分块追加子任务过程中，一旦剩余空间不足，需先行触发当前批次执行并清空计数器，随后继续填充剩余分片。
5. **逐字节精确（Bit-Exact）验证**：整数流水线中各阶段的舍入规则（例如 BS 阶段的半值远离零舍入与门控阶段的向上舍入）、饱和截断位置以及填充通道清零行为存在细微差异。工程验证应构造 64 位中间精度的 CPU 参考实现，覆盖 $1 \times 1$（GEMM）、$3 \times 3$、非对称填充、非 16 对齐通道数及触发行条带切分的大尺寸用例，确认全部有效输出字节零误差后再集成至整网推理。

## 6. 结语

从 NVDLA 体系结构的视角审视嵌入式 NPU 底层开发，其本质在于建立算法数学表达与固定功能数据流硬件约束之间的精确映射。一方面，卷积、逐元素激活与池化等基础算子通过遵循原子通道内存布局、利用 `CACC → SDP` 片上直连融合以及基于 CBUF Bank 核算的零拷贝二维分块，得以高效调度至 `CDMA/CSC/CMAC/CACC`、`SDP` 与 `PDP` 管线；另一方面，通用矩阵乘法通过等价转化为 $1 \times 1$ 卷积、将一维行数 $M$ 合理折叠为二维空间网格 $(H, W)$ 并借助 `SDP` 融合偏置、激活与残差矩阵加，无需独立 GEMM 硬件单元即可实现高利用率的矩阵计算与全自动分块执行。
