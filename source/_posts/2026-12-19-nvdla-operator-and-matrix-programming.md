---
title: Neural Network Operator Mapping and Matrix Multiplication on the NVDLA Architecture
date: 2026-12-19 23:25:00
tags: [NVDLA, NPU, Embedded, Operator Development, GEMM]
mathjax: true
---

From the perspective of NVIDIA Deep Learning Accelerator (NVDLA) hardware architecture and low-level register programming, this article systematically examines neural network operator mapping and general matrix multiplication (GEMM) implementation for embedded int8 accelerators. Unlike CPUs or GPUs equipped with a general-purpose instruction set architecture (ISA), NVDLA is fundamentally a fixed-function dataflow pipeline without a general-purpose register file, control-flow branch instructions, or a standalone matrix multiplication unit. Low-level driver and operator development on this architecture reduces to three core problems: tensor memory layout aligned to hardware atomic access granularity, operator register scheduling and tiling constrained by the on-chip convolution buffer (CBUF) capacity, and equivalent mapping of matrix multiplication to $1 \times 1$ convolution with zero-copy multidimensional partitioning.

## 1. NVDLA Hardware Pipeline and Execution Model

In a typical embedded int8 configuration, NVDLA comprises a global control module (`GLB`) and three primary datapaths: the convolution pipeline, the Single Data Processor (`SDP`), and the Planar Data Processor (`PDP`). Dataflow across these functional units is illustrated below.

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
  <text x="28" y="34" font-size="12" font-weight="600" fill="#3b82f6">Convolution Pipeline</text>
  <rect x="28" y="50" width="90" height="68" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="73" y="77" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CDMA</text>
  <text x="73" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Feat / Wt DMA</text>
  <rect x="136" y="50" width="96" height="68" rx="6" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="184" y="75" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CBUF</text>
  <text x="184" y="92" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">On-Chip SRAM</text>
  <text x="184" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Data + Weight Banks</text>
  <rect x="250" y="50" width="88" height="68" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="294" y="77" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CSC</text>
  <text x="294" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Seq Controller</text>
  <rect x="356" y="50" width="88" height="68" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="400" y="77" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CMAC</text>
  <text x="400" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">int8 MAC Array</text>
  <rect x="462" y="50" width="82" height="68" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="503" y="77" text-anchor="middle" font-size="13" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CACC</text>
  <text x="503" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">32-bit Accum</text>
  <line x1="118" y1="84" x2="134" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <line x1="232" y1="84" x2="248" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <line x1="338" y1="84" x2="354" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <line x1="444" y1="84" x2="460" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <rect x="598" y="14" width="306" height="202" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.2" stroke-dasharray="5 3"/>
  <text x="610" y="34" font-size="12" font-weight="600" fill="#10b981">Single Data Processor (SDP)</text>
  <rect x="612" y="50" width="60" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="642" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">BS</text>
  <text x="642" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Bias/Mul</text>
  <rect x="684" y="50" width="60" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="714" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">BN</text>
  <text x="714" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">ReLU</text>
  <rect x="756" y="50" width="60" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="786" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LUT</text>
  <text x="786" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">256-Entry</text>
  <rect x="828" y="50" width="62" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="859" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">EW</text>
  <text x="859" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Res Add</text>
  <line x1="672" y1="79" x2="682" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p1)"/>
  <line x1="744" y1="79" x2="754" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p1)"/>
  <line x1="816" y1="79" x2="826" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p1)"/>
  <rect x="612" y="144" width="132" height="56" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="678" y="168" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">SDP_RDMA</text>
  <text x="678" y="186" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Offline / Bias / EW Read</text>
  <rect x="768" y="144" width="122" height="56" rx="6" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.3"/>
  <text x="829" y="168" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Output CVT</text>
  <text x="829" y="186" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Requant → int8</text>
  <path d="M 859 108 L 859 126 L 829 126 L 829 142" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p1)"/>
  <path d="M 642 144 L 642 110" fill="none" stroke="#10b981" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-p1-g)"/>
  <path d="M 712 144 L 712 126 L 844 126 L 844 110" fill="none" stroke="#10b981" stroke-width="1.2" stroke-dasharray="4 2" marker-end="url(#arr-p1-g)"/>
  <line x1="544" y1="84" x2="610" y2="84" stroke="#10b981" stroke-width="2" marker-end="url(#arr-p1-g)"/>
  <text x="577" y="75" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">Fly Mode</text>
  <text x="577" y="98" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">On-Chip Direct</text>
  <rect x="196" y="152" width="360" height="74" rx="8" fill="rgba(245,158,11,0.06)" stroke="#d97706" stroke-width="1.2" stroke-dasharray="5 3"/>
  <text x="208" y="170" font-size="11.5" font-weight="600" fill="#d97706">Planar Data Processor (PDP)</text>
  <rect x="210" y="178" width="136" height="38" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.3"/>
  <text x="278" y="201" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PDP_RDMA</text>
  <rect x="380" y="178" width="162" height="38" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.3"/>
  <text x="461" y="201" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PDP (LineBuf + Max/Avg)</text>
  <line x1="346" y1="197" x2="378" y2="197" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <rect x="16" y="268" width="888" height="54" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.5"/>
  <text x="460" y="294" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DRAM Physical Memory (Feature Cube / Weight Cube / Bias / Command List)</text>
  <text x="460" y="311" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">DMA bypasses CPU D-Cache to access physical addresses; Clean before submit, Invalidate after completion</text>
  <line x1="73" y1="268" x2="73" y2="120" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <text x="80" y="248" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Feature &amp; Weight</text>
  <line x1="278" y1="268" x2="278" y2="218" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <text x="285" y="250" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Read Feat</text>
  <line x1="461" y1="216" x2="461" y2="266" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <text x="468" y="250" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Write int8</text>
  <line x1="678" y1="268" x2="678" y2="202" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" stroke-dasharray="4 2" marker-end="url(#arr-p1)"/>
  <text x="685" y="250" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Bias / EW / Offline</text>
  <line x1="829" y1="200" x2="829" y2="266" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p1)"/>
  <text x="836" y="250" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Write int8</text>
</svg>
</div>

At the execution level, NVDLA exhibits three defining architectural characteristics. First, `CACC` and `SDP` support an on-chip direct streaming mode (Fly Mode), allowing 32-bit high-precision convolution accumulator outputs to enter `SDP` directly without round-tripping through off-chip DRAM. Inside `SDP`, bias addition, per-channel scaling, nonlinear activation, residual fusion, and fixed-point saturation are performed sequentially, substantially reducing external memory bandwidth pressure. `SDP` can also operate in Offline Mode, where `SDP_RDMA` independently reads feature maps from memory to execute elementwise operations. Second, each compute unit is equipped with dual shadow register groups (Ping-Pong Register Group 0/1), selected via `*_S_POINTER` to overlap hardware execution with software pre-configuration.

At the task submission level, software can trigger a single operator via direct MMIO register writes, or batch multiple sub-tasks using a Command List. A Command List encodes register write sequences `(addr, value)` as an array of 64-bit entries in physical memory, terminated by an XOR checksum word over addresses and data. A hardware state machine fetches and replays the configuration batches sequentially, enabling dozens of tiled sub-tasks to execute with a single trigger and a single interrupt synchronization. The Command List encoder is shown below:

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

## 2. Memory Layout Aligned to Hardware Atomic Granularity

NVDLA's multiply-accumulate array (`CMAC`) executes fixed-width vector dot products along the channel dimension in a single cycle; this parallel width is termed the atomic channel size. Standard `NCHW` or `NHWC` layouts do not align with hardware burst-access widths and channel parallelism, so the driver layer must convert input feature maps, convolution weights, and bias parameters into hardware-native layouts. The analysis below uses a typical int8 configuration as the baseline: feature atomic channel size $G = 16$, weight output kernel group size $16$, and input channel block size $32$.

### 2.1 Feature Map Layout (Feature Cube)

Feature tensors are partitioned every $G = 16$ channels into $\lceil C / 16 \rceil$ channel surfaces, forming a 4D memory layout of `[ceil(C/16)][H][W][16]`. Within each surface, spatial pixels $(y, x)$ are traversed in row-major order, with the 16 `int8` channel bytes of each pixel stored contiguously. This defines $\text{line_stride} = W \times 16$ and $\text{surface_stride} = H \times W \times 16$, giving a total tensor byte size of $\lceil C / 16 \rceil \times H \times W \times 16$.

The byte offset of any logical coordinate $(x, y, c)$ is uniquely determined by:

$$\text{offset}(x, y, c) = \left\lfloor \frac{c}{16} \right\rfloor \cdot \text{surface_stride} + (y \cdot W + x) \cdot 16 + (c \bmod 16)$$

The corresponding element addressing helper is implemented as follows:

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

When the active channel count $C$ is not a multiple of 16, trailing padding lanes in the last surface beyond $C$ must be zeroed prior to input; hardware also automatically zeros unused padding lanes when writing back outputs.

### 2.2 Convolution Weight Layout (Weight Cube)

Convolution weights with logical shape $W[K_{\text{out}}][R][S][C_{\text{in}}]$ require a four-level nested repacking before `CDMA` and `CSC` can index them properly, with the total buffer length aligned up to a 32-byte boundary:

1. Outermost: partition output channels into groups of 16 (Kernel Group), where the final group holds the actual remaining kernel count $K_g = \min(16, K_{\text{out}} - 16 k_g)$;
2. Within each kernel group: partition input channels into blocks of 32 (Channel Block), where the final block holds the actual remaining channel count $C_n = \min(32, C_{\text{in}} - 32 c_b)$;
3. Within each channel block: arrange spatial kernel coordinates $(r, s)$ in row-major order $r \cdot S + s$;
4. Innermost: store contiguously across intra-group output channel index $k_{\text{in}} \in [0, K_g)$ and intra-block input channel index $c_{\text{in,b}} \in [0, C_n)$.

Weight buffer size calculation and offline repacking algorithm:

```c
uint32_t nvdla_conv_weight_bytes(uint16_t kw, uint16_t kh, uint16_t cin, uint16_t cout)
{
    uint32_t bytes = (uint32_t)kw * kh * cin * cout;
    return (bytes + 31u) & ~31u;
}

/* Repack logical layout src[k][r][s][c] into NVDLA int8 weight layout */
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

### 2.3 Bias and Quantization Scale Layout (SDP BRDMA)

In `SDP`'s bias and per-channel scaling stage, each output channel corresponds to a `{int32_t bias, int32_t multiplier}` pair (8 bytes), organized into 128-byte blocks per 16 output channels for a total size of $\lceil K_{\text{out}} / 16 \rceil \times 128$ bytes. When configuring `SDP_RDMA`, both `BS_LINE_STRIDE` and `BS_SURFACE_STRIDE` are set to `128`. Indexed as a 32-bit integer array, output channel $k$'s bias resides at `(k / 16) * 32 + (k % 16) * 2`, immediately followed by its multiplier.

### 2.4 Data Layout Diagrams

The diagram below illustrates the mapping from logical coordinates to DRAM bytes for a feature map with $C = 40$ and spatial dimensions $H \times W$. Channels are divided into 3 surfaces (40 = 16 + 16 + 8), with the 8 trailing padding lanes of the last surface zero-filled; surfaces are separated by `surface_stride`, and pixels within each surface are laid out row-by-row, carrying 16 channel bytes each.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 300" width="880" height="300" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="230" height="268" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="129" y="38" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Logical Tensor (H × W × C=40)</text>
  <rect x="30" y="54" width="198" height="60" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="129" y="80" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Surface 0 (C: 0..15)</text>
  <text x="129" y="99" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">16 valid channels</text>
  <rect x="30" y="130" width="198" height="60" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.3"/>
  <text x="129" y="156" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Surface 1 (C: 16..31)</text>
  <text x="129" y="175" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">16 valid channels</text>
  <rect x="30" y="206" width="198" height="60" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.3"/>
  <text x="129" y="232" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Surface 2 (C: 32..39)</text>
  <text x="129" y="251" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">8 valid + 8 zero-padded lanes</text>
  <rect x="296" y="16" width="570" height="268" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="581" y="38" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DRAM Linear Layout [ceil(C/16)][H][W][16]</text>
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

The four-level and two-level nested structures of weights and biases in memory are shown below:

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 232" width="880" height="232" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="14" width="524" height="204" rx="8" fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="26" y="34" font-size="12" font-weight="600" fill="#8b5cf6">Weight Cube (32 B Aligned)</text>
  <rect x="28" y="46" width="496" height="158" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="40" y="65" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">1. Kernel Group (16 output kernels/group, tail takes Kg)</text>
  <rect x="42" y="76" width="468" height="116" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="54" y="95" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">2. Channel Block (32 input channels/block, tail takes Cn)</text>
  <rect x="56" y="106" width="440" height="74" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="68" y="125" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3. Spatial kernel coord (r, s) in row-major order r·S + s</text>
  <rect x="70" y="136" width="412" height="32" rx="5" fill="rgba(139,92,246,0.16)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="276" y="156" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">4. Innermost contiguous: kin ∈ [0, Kg) × cin_b ∈ [0, Cn)</text>
  <rect x="558" y="14" width="308" height="204" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.3"/>
  <text x="570" y="34" font-size="12" font-weight="600" fill="#10b981">Bias / Scale Block (SDP BRDMA)</text>
  <rect x="572" y="46" width="280" height="158" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.1"/>
  <text x="584" y="65" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">16 output channels = 128 B block</text>
  <text x="584" y="81" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">line_stride = surf_stride = 128</text>
  <rect x="584" y="94" width="256" height="30" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1"/>
  <text x="712" y="113" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">ch 0: { int32 bias, int32 mul } (8B)</text>
  <rect x="584" y="130" width="256" height="30" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1"/>
  <text x="712" y="149" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">ch 1: { int32 bias, int32 mul } (8B)</text>
<text x="712" y="176" text-anchor="middle" font-size="12" fill="var(--endspace-text-secondary, #4b5563)">· · ·</text>
<text x="712" y="194" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">ch 15: offset +120 .. +127</text>
</svg>
</div>

Taking $1 \times 1$ matrix multiplication as an example, a 2D matrix folds into the exact same Feature Cube layout, with row index $m$ mapped to spatial coordinates $(y, x)$ as shown below:

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 184" width="880" height="184" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="18" width="142" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="85" y="42" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Left Matrix A[M][K]</text>
  <text x="85" y="61" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">row m, col k</text>
  <rect x="242" y="18" width="190" height="58" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="337" y="41" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Input Feature Cube</text>
  <text x="337" y="60" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">[ceil(K/16)][H][W][16]</text>
  <rect x="14" y="108" width="142" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="85" y="132" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Right Matrix B[K][N]</text>
  <text x="85" y="151" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Col-transposed kernel</text>
  <rect x="242" y="108" width="190" height="58" rx="6" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="337" y="131" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">1×1 Weight Cube</text>
  <text x="337" y="150" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">[ceil(N/16)][ceil(K/32)][16][32]</text>
  <rect x="480" y="60" width="108" height="64" rx="8" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.5"/>
  <text x="534" y="88" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">1×1 Conv</text>
  <text x="534" y="108" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">NVDLA + SDP</text>
  <rect x="626" y="60" width="118" height="64" rx="6" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.2"/>
  <text x="685" y="86" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Output Feature</text>
  <text x="685" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">[N/16][H][W][16]</text>
  <rect x="780" y="60" width="88" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3"/>
  <text x="824" y="88" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">C[M][N]</text>
  <text x="824" y="108" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Row-Major</text>
  <line x1="156" y1="47" x2="240" y2="47" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <text x="198" y="38" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">y=m/W, x=m%W</text>
  <line x1="156" y1="137" x2="240" y2="137" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <text x="198" y="128" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">16c×32r pack</text>
  <path d="M 432 47 L 456 47 L 456 80 L 478 80" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <path d="M 432 137 L 456 137 L 456 104 L 478 104" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <line x1="588" y1="92" x2="624" y2="92" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <line x1="744" y1="92" x2="778" y2="92" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-p3)"/>
  <text x="761" y="83" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Unpack</text>
</svg>
</div>

### 2.5 Overall Software Architecture

From top to bottom, the driver stack comprises the application layer, graph execution layer, operator layer, command encoding/submission layer, and register/interrupt layer above the hardware pipeline. Matrix multiplication resides in the operator layer and reuses the same execution path via $1 \times 1$ convolution.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 450" width="880" height="450" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p4" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="16" y="12" width="848" height="58" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="45" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Application</text>
  <rect x="148" y="21" width="320" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="308" y="45" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">NN Inference (Conv / Pool / Act / Linear)</text>
  <rect x="520" y="21" width="220" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="630" y="45" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">nvdla_gemm()</text>
  <rect x="16" y="84" width="848" height="62" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="119" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Graph Exec</text>
  <rect x="148" y="94" width="320" height="42" rx="6" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="308" y="113" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Heterogeneous Op Scheduler</text>
  <text x="308" y="129" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Auto-fuse Conv+LUT · CPU fallback if unsupported</text>
  <rect x="520" y="94" width="326" height="42" rx="6" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="683" y="113" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Same-Layout CPU Fallback</text>
  <text x="683" y="129" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Depthwise / Softmax / GAP · In-place NC16HW16</text>
  <rect x="16" y="160" width="848" height="62" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="195" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Operator</text>
  <rect x="148" y="170" width="286" height="42" rx="6" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="291" y="189" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">nvdla_conv_tiled()</text>
  <text x="291" y="205" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">CBUF Sizing + 2D Tiling (incl. 1×1 GEMM)</text>
  <rect x="454" y="170" width="180" height="42" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="544" y="195" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PDP Pooling</text>
  <rect x="654" y="170" width="192" height="42" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.2"/>
  <text x="750" y="195" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Offline SDP (ReLU/LUT)</text>
  <rect x="16" y="236" width="848" height="58" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="269" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Submission</text>
  <rect x="148" y="245" width="210" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="253" y="269" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Reg Stream (addr, value)</text>
  <rect x="382" y="245" width="246" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="505" y="269" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Command List (64-bit + XOR)</text>
  <rect x="652" y="245" width="194" height="40" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="749" y="269" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">D-Cache Clean / Invalidate</text>
  <rect x="16" y="308" width="848" height="52" rx="7" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="30" y="338" font-size="11.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Low-Level Drv</text>
  <rect x="148" y="316" width="320" height="36" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="308" y="338" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">MMIO Reg R/W / GLB Trigger</text>
  <rect x="520" y="316" width="326" height="36" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="683" y="338" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">IRQ Arm / Sem Wait / Timeout Reset</text>
  <rect x="16" y="374" width="848" height="62" rx="7" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="30" y="409" font-size="11.5" font-weight="600" fill="#3b82f6">NVDLA HW</text>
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

## 3. Hardware Programming of Core Neural Network Operators

Once memory layouts are prepared, neural network operators are mapped to deterministic register configuration sequences according to pipeline topology and buffer constraints.

### 3.1 Convolution Operator and Single-Pass SDP Pipeline Fusion

A full fused convolution chains `CACC`, `CMAC`, `CSC`, `CDMA`, and `SDP` in Fly Mode. Note that most dimension, channel count, and stride fields in the NVDLA register specification use `value - 1` encoding (for instance, width and height are packed as `((H - 1) << 16) | (W - 1)`).

Register programming follows a strict sequence of "group pointer selection -> datapath parameter writes -> unified enable":

1. Set `*_S_POINTER` on `CACC`, `CMAC`, `CSC`, `CDMA`, `SDP`, and `SDP_RDMA` to the same register group index;
2. Configure `CACC` with output dimensions `(ow - 1, oh - 1)`, kernel count `K - 1`, destination base address, and stride parameters;
3. Configure `CSC` with input/weight/output 3D dimensions, CBUF entries per input row `CSC_D_ENTRY_PER_SLICE = line_entries - 1`, total output atomic pixels `CSC_D_ATOMICS = ow * oh - 1`, strides, dilation, top-left padding, and on-chip buffer allocation `CSC_D_BANK = (data_banks - 1) | ((weight_banks - 1) << 16)`;
4. Configure `CDMA` with physical base addresses for features and weights, line/surface strides, packing mode (`DAIN_MAP`), `ENTRY_PER_SLICE` and `BANK` values strictly matching `CSC`, and the four-sided zero-padding register (`bottom << 24 | top << 16 | right << 8 | left`);
5. Configure `SDP` in direct-streaming mode (`SDP_RDMA_D_FEATURE_MODE_CFG = 1`, `SDP_D_FEATURE_MODE_CFG = 1`), enabling its four internal sub-stages as needed:
   - **BS (Bias & Scale)**: enable `BRDMA` to fetch 32-bit parameter pairs, applying per-channel bias addition and fixed-point scaling:
     $$y_{\text{bs}} = \text{round_shift}\Big((\text{acc} + \text{bias}[k]) \cdot \text{mul}[k],\ \text{bias_rshift}\Big)$$
   - **BN (Normalization / ReLU)**: without external memory access, configure the BN stage as $\max(x, 0)$ (unit multiplier set to 1) to fuse ReLU activation at zero additional cost;
   - **LUT (Lookup Table)**: before triggering the operator, load 256 `int16` coefficients into `SDP_LUT_TABLE_DATA` to evaluate nonlinear activations such as SiLU or Swish on-chip:
     $$y_{\text{lut}} = \text{round_shift}\Big(x \cdot \text{LUT}\big[\text{clip}(x + 127,\ 0,\ 255)\big],\ \text{lut_shift}\Big)$$
     In gated mode, the index is derived via $\text{idx} = ((x \cdot m) \gg s) + 128$, fetching a Q15 fixed-point Sigmoid gate value to multiply with the input;
   - **EW (Element-Wise)**: enable `ERDMA` to read a same-shaped `int8` residual tensor `ew_src`, performing residual addition and rescaling on-chip:
     $$y_{\text{ew}} = \text{round_shift}\Big((y_{\text{bs}} + \text{ew_scale} \cdot \text{ew_src}) \cdot \text{ew_mul},\ \text{ew_truncate}\Big)$$
   - **Output Converter**: compute `((x - offset) * scale) >> truncate`, saturate to `[-128, 127]`, and write back to memory;
6. After all parameters are written, enable execution sequentially by setting `*_D_OP_ENABLE = 1` on `CDMA`, `CMAC`, `CSC`, `CACC`, (optionally) `SDP_RDMA`, and `SDP`.

#### On-Chip CBUF Capacity Accounting and Zero-Copy 2D Tiling

Whether a single convolution fits directly in hardware depends on the capacity constraint of the shared `CBUF`. Assume `CBUF` contains $32$ banks of $8\text{ KiB}$ each, composed of $256$ 32-byte entries per bank. Since one 32-byte entry holds two 16-channel atomic pixels, for a feature map of dimensions $(H, W, C_{\text{in}})$ and $G = \lceil C_{\text{in}} / 16 \rceil$ surfaces, even-numbered surfaces pair pixels cleanly while an odd $G$ shares one entry between adjacent pixels in the final surface. Thus, the entries occupied per input row are:

$$\text{line_entries} = \left\lfloor \frac{G}{2} \right\rfloor \cdot W + (G \bmod 2) \cdot \left\lceil \frac{W}{2} \right\rceil$$

The bank counts occupied by input features and weights are respectively:

$$\text{data_banks} = \left\lceil \frac{\text{line_entries} \cdot H}{256} \right\rceil, \qquad \text{weight_banks} = \left\lceil \frac{\text{weight_bytes}}{8192} \right\rceil$$

The necessary and sufficient condition for executing a single convolution directly in hardware is:

$$1 \le \text{data_banks} \le 31 \quad \text{and} \quad \text{data_banks} + \text{weight_banks} \le 32$$

When high-resolution feature maps or wide-channel convolutions exceed this capacity limit, the driver performs two-dimensional tiling (2D Tiling) along the output channel and output row dimensions. Built on the atomic memory layout from Section 2, this tiling scheme requires zero temporary buffer copies, as shown below.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 184" width="880" height="184" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p5" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="12" y="42" width="128" height="96" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3"/>
  <text x="76" y="78" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Full Conv2D</text>
  <text x="76" y="98" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">(H, W, Cin → Cout)</text>
  <text x="76" y="116" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Exceeds 32-Bank CBUF</text>
  <rect x="166" y="18" width="186" height="144" rx="8" fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" stroke-width="1.2" stroke-dasharray="4 3"/>
  <text x="259" y="38" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">Outer: Output Ch Tile (K)</text>
  <rect x="178" y="48" width="162" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="259" y="67" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Split Cout aligned to 16</text>
  <text x="259" y="83" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">weight_banks ≤ BANKS/2</text>
  <rect x="178" y="102" width="162" height="48" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="259" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">weights += (k0/16)*grp</text>
  <text x="259" y="137" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)" font-family="'JetBrains Mono', monospace">dst += (k0/16)*out_surf</text>
  <rect x="378" y="18" width="290" height="144" rx="8" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.2" stroke-dasharray="4 3"/>
  <text x="523" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Inner: Output Row Stripe</text>
  <rect x="390" y="48" width="266" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="523" y="67" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Greedy max output rows, derive [top, bottom]</text>
  <text x="523" y="83" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Compute per-stripe pad_top / pad_bottom</text>
  <rect x="390" y="102" width="266" height="48" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="523" y="121" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Zero-copy: preserve parent surface_stride</text>
  <text x="523" y="138" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">src += top*in_line, dst += row*out_line</text>
  <rect x="696" y="42" width="172" height="96" rx="8" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="782" y="76" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Command List Merge</text>
  <text x="782" y="96" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Pack all sub-tasks in one list</text>
  <text x="782" y="114" text-anchor="middle" font-size="10" fill="#10b981" font-weight="600">Single Trigger · Single IRQ</text>
  <line x1="140" y1="90" x2="164" y2="90" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p5)"/>
  <line x1="352" y1="90" x2="376" y2="90" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p5)"/>
  <line x1="668" y1="90" x2="694" y2="90" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p5)"/>
</svg>
</div>

Specifically, the outer loop repeatedly halves `k_piece` and aligns upward to 16 until the tile's weights occupy at most half of total CBUF banks ($\le 16$), reserving adequate space for feature data. Because weights, biases, and output features are all grouped in 16-channel units, channel slicing requires only linear base-address offsets. Starting from the current output row `row`, the inner loop greedily finds the maximum contiguous output row count `rows` that fits within the remaining CBUF banks and back-computes the required valid input row span:

$$\text{top_edge} = \text{row} \cdot s_y - p_t, \qquad \text{bottom_edge} = (\text{row} + \text{rows} - 1) \cdot s_y + k_h - 1 - p_t$$

Clamping these bounds to $[0, H - 1]$ yields the stripe's input sub-height along with independent `pad_top` and `pad_bottom` values (interior stripes have zero top/bottom padding, while leading and trailing stripes inherit global edge padding). When configuring DMA parameters per stripe, `CDMA_D_SURF_STRIDE` and `SDP_D_DST_SURFACE_STRIDE` retain the surface stride of the full parent tensor while advancing only the row base offset, allowing hardware to fetch local row slices across all channel surfaces contiguously. Finally, all sub-task register streams are encoded into a single Command List and submitted together.

### 3.2 Standalone Elementwise Operators (Offline SDP)

When an activation function is not preceded by a fusible convolution layer (for example, directly following concatenation, upsampling, or pooling), setting `SDP_RDMA_D_FEATURE_MODE_CFG` and `SDP_D_FEATURE_MODE_CFG` to `0` lets `SDP` read feature maps independently from memory.

For standalone ReLU, the BS and EW stages are bypassed, BN's ReLU mode is enabled, and the output converter is configured as an identity pass (`offset = 0, scale = 1, shift = 0`). For any elementwise nonlinear activation expressible as $f(x) = x \cdot g(x)$ (such as SiLU, GELU, or HardSwish), a 256-entry fixed-point slope table can be precomputed offline:

$$\text{table}[i] = \text{round}\!\left(g(i - 127) \cdot 2^{\text{shift}}\right), \quad i \in [0, 255]$$

The driver writes table entries sequentially to `SDP_LUT_TABLE_DATA` (encoding address `0x100 + i` in the upper 16 bits and the `int16` coefficient in the lower 16 bits, terminated by writing `0`), then enables `SDP_RDMA` and `SDP` to execute full-tensor LUT activation.

### 3.3 Planar Pooling Operators (PDP)

Two-dimensional max pooling and average pooling are executed by the standalone `PDP_RDMA` and `PDP` units. Three hardware behaviors must be handled explicitly in driver code:

1. **Boundary padding value for max pooling**: All seven contiguous padding-value registers starting at `PDP_D_POOLING_PADDING_VALUE_1_CFG` must be set to `-128` (`int8` minimum). Leaving them at `0` causes zero-padded boundaries to override genuine negative maxima when input features are negative.
2. **Fixed-point reciprocal approximation for average pooling**: `PDP` lacks a hardware divider and implements average pooling via multiplication by Q16 fixed-point reciprocals of the kernel width and height, configured explicitly by software:
   ```c
   reg_write(PDP_D_RECIP_KERNEL_WIDTH,  0x10000u / op->kernel_w);
   reg_write(PDP_D_RECIP_KERNEL_HEIGHT, 0x10000u / op->kernel_h);
   ```
3. **On-chip line buffer width limit**: `PDP`'s internal line buffer constrains the maximum output width `ow` per submission. This limit decreases as the vertical input-row span ratio $\text{ratio} = \lceil k_h / s_y \rceil$ increases (`ow <= 128 / bank_factor[ratio]`, where `bank_factor` steps through `1, 1, 2, 4, 4, 8`). When `ow` exceeds this threshold, horizontal partial-width splitting must be enabled.

### 3.4 Hardware Capability Boundaries and Heterogeneous Fallback

Because NVDLA is heavily specialized for dense standard convolutions and regular elementwise operations, it lacks native hardware support for depthwise separable convolutions, self-attention (Softmax and dynamic $Q K^T$), global average pooling, and unaligned tensor concatenation. Emulating depthwise convolution via zero-padded dense convolution incurs an $(C - 1)\times$ waste in compute and memory bandwidth. Complete inference graph executors therefore adopt heterogeneous NPU–CPU scheduling: dispatching standard convolutions (with automatically fused trailing LUT activations), standalone LUTs, and pooling operators to NVDLA while seamlessly falling back to CPU for unsupported operators or `-ENOTSUP` returns. To eliminate layout conversion overhead across heterogeneous boundaries, CPU fallback kernels operate directly in place on the `[ceil(C/16)][H][W][16]` atomic feature layout.

## 4. Matrix Multiplication (GEMM) Mapping and Programming on NVDLA

In fully connected layers, multilayer perceptrons (MLPs), and Transformer linear projections, the core computation is integer matrix multiply-accumulate with bias and requantization:

$$Y_{M \times N} = \text{Requant}\Big(A_{M \times K} \cdot B_{K \times N} + b_{1 \times N}\Big)$$

Generalized to include a fused residual matrix (BLAS GEMM semantics), this becomes:

$$C_{M \times N} = \text{Requant}\Big(\alpha \cdot (A_{M \times K} \cdot B_{K \times N} + b) + \beta \cdot D_{M \times N}\Big)$$

Although NVDLA contains no dedicated GEMM engine, mapping matrix multiplication onto the convolution pipeline combined with `SDP` post-processing and spatial reshaping achieves near-peak hardware utilization.

### 4.1 Mathematical Equivalence Between $1 \times 1$ Convolution and GEMM

Consider the definition of standard 2D convolution:

$$Y[h, w, n] = \sum_{r=0}^{R-1} \sum_{s=0}^{S-1} \sum_{k=0}^{K-1} X\big[h \cdot s_y + r - p_t,\ w \cdot s_x + s - p_l,\ k\big] \cdot W[n, r, s, k] + b[n]$$

Setting kernel size $R = 1, S = 1$, stride $s_x = s_y = 1$, and zero padding on all four sides collapses the spatial sliding window to a single-point sample:

$$Y[h, w, n] = \sum_{k=0}^{K-1} X[h, w, k] \cdot W[n, k] + b[n]$$

Defining a flattened row index $m = h \cdot W_{\text{feat}} + w \in [0, M)$ and kernel weights $W[n, k] = B^T[n, k]$, this $1 \times 1$ convolution is mathematically and numerically identical to matrix multiplication $Y[m, n] = \sum_{k=0}^{K-1} A[m, k] \cdot B[k, n] + b[n]$. The correspondence between dimensions and buffers is summarized below.

| GEMM Concept                                    | NVDLA `1×1 Conv` Hardware Concept            | Mapping Semantics                                                  |
| ----------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------ |
| $M$ (rows of $A$ / tokens / batch)              | $H \times W$ (spatial pixels in feature map) | Each spatial pixel corresponds to one row vector of matrix $A$     |
| $K$ (inner reduction dimension)                 | $C_{\text{in}}$ (input channels)             | `CMAC` performs vector dot-product accumulation along channels     |
| $N$ (cols of $B$ / output features)             | $C_{\text{out}}$ (output kernels)            | Each convolution kernel corresponds to one column of matrix $B$    |
| Left matrix $A \in \mathbb{Z}^{M \times K}$     | Input Feature Cube (`src`)                   | Repacked as `[ceil(K/16)][H][W][16]`                               |
| Right matrix $B \in \mathbb{Z}^{K \times N}$    | Weight Cube (`weights`)                      | Column-transposed and packed as `[ceil(N/16)][ceil(K/32)][16][32]` |
| Bias vector $b \in \mathbb{Z}^{N}$              | SDP `BRDMA` parameter pairs                  | Each column maps to a `{bias, multiplier}` pair                    |
| Residual matrix $D \in \mathbb{Z}^{M \times N}$ | SDP `ERDMA` input (`ew_src`)                 | Repacked as `[ceil(N/16)][H][W][16]`                               |

In $1 \times 1$ mode, there is zero boundary-padding overhead and no redundant window overlap reads, allowing the `CMAC` array to sustain steady peak compute density.

### 4.2 2D Folding Strategy for the $M$ Dimension

When mapping the 1D row count $M$ onto 2D spatial dimensions $(H, W)$, naively setting `H = 1, W = M` fails for three reasons: first, NVDLA's width register is bit-width limited (typically 13 bits, max 8192), causing large matrices to overflow; second, the row-striping mechanism in Section 3.1 splits feature maps along $H$, so if $H = 1$ and a single row exceeds available Data Banks, the driver cannot tile and returns `-ENOTSUP`; third, by the row-entry formula

$$\text{line_entries} = \left\lfloor \frac{G}{2} \right\rfloor \cdot W + (G \bmod 2) \cdot \left\lceil \frac{W}{2} \right\rceil$$

when both surface count $G = \lceil K / 16 \rceil$ and width $W$ are odd, every row incurs a 16-byte half-entry alignment waste.

Accordingly, the 1D dimension $M$ should be folded (reshaped) into a "narrow-width, tall-height" 2D grid $(H, W)$, as depicted below.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 198" width="880" height="198" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-p6" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="218" height="170" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="123" y="34" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Logical Matrix A (M × K)</text>
  <rect x="28" y="46" width="190" height="28" rx="4" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1"/>
  <text x="123" y="64" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Row 0 .. W-1</text>
  <rect x="28" y="80" width="190" height="28" rx="4" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1"/>
  <text x="123" y="98" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Row W .. 2W-1</text>
  <text x="123" y="128" text-anchor="middle" font-size="13" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="28" y="140" width="190" height="30" rx="4" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1"/>
  <text x="123" y="159" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Row (H-1)W .. M-1 + Pad 0</text>
  <rect x="334" y="14" width="270" height="170" rx="8" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="469" y="34" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Folded Feature Cube (H × W × K)</text>
  <rect x="348" y="48" width="242" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="469" y="70" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Stripe 0: y = 0 .. rows-1 (≤ 1 Bank/row)</text>
  <rect x="348" y="92" width="242" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="469" y="114" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Stripe 1: y = rows .. 2·rows-1</text>
  <rect x="348" y="136" width="242" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1" stroke-dasharray="4 2"/>
  <text x="469" y="157" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Stripe k: remaining rows to H-1</text>
  <rect x="698" y="44" width="168" height="110" rx="8" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="782" y="84" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">NVDLA 2D Tiling</text>
  <text x="782" y="104" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Reuse row striping</text>
  <text x="782" y="124" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">Zero-copy streaming</text>
  <line x1="232" y1="99" x2="332" y2="99" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p6)"/>
  <text x="282" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Small even W</text>
  <text x="282" y="114" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">H = ceil(M/W)</text>
  <line x1="604" y1="99" x2="696" y2="99" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-p6)"/>
  <text x="650" y="89" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Feed by Stripe</text>
</svg>
</div>

Folding parameter selection follows two rules:

1. **Matrix-vector multiplication (GEMV, $M = 1$)**: Set $W = 1, H = 1$. The input vector occupies minimal entries (typically at most 1 Data Bank), leaving the remaining 31 banks (~248 KiB) for weight buffering to maximize on-chip weight residency.
2. **General matrix multiplication (GEMM, $M > 1$)**: Choose a small width $W$ such that `line_entries` per row stays within 1 bank (256 entries), forcing $W$ to be even when $G$ is odd to eliminate half-entry fragmentation, then set $H = \lceil M / W \rceil$. If $H \cdot W > M$, the trailing $H \cdot W - M$ dummy pixels are zero-padded; because pixels in $1 \times 1$ convolution are mutually independent, dummy pixels do not affect valid row results, and only the first $M$ pixels are extracted at output. For example, when $K = 1024$ ($G = 64$), $W = 8$ ensures one row fits exactly inside one bank, allowing arbitrarily large $M$ to be finely striped along $H$.

### 4.3 Matrix Packing and Zero-Repack Multi-Layer Chaining

Under $R = S = 1$, the weight layout simplifies to a two-level arrangement of 16-column output groups and 32-row input blocks. Packing for left matrix $A$ and right matrix $B$, plus unpacking for output matrix $C$, are shown below:

```c
/* Pack row-major matrix A[M][K] into NVDLA Feature Cube [ceil(K/16)][H][W][16] */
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

/* Pack row-major matrix B[K][N] into NVDLA 1x1 Weight Cube */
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

/* Unpack output Feature Cube [ceil(N/16)][H][W][16] back to row-major C[M][N] */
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

In production deployments, repacking overhead can be mitigated by two principles. Across consecutive linear layers (such as `Linear1 → SiLU → Linear2`), keeping consistent $(H, W)$ folding dimensions allows the output Feature Cube of one layer to feed directly into the next, requiring packing and unpacking only at the outermost network boundaries with zero intermediate repacking. For static model weights $B$, repacking is done offline at compile time with zero runtime cost; for dynamic matrix multiplications such as $Q \cdot K^T$ in self-attention, the right operand must be repacked dynamically at runtime, making it necessary to weigh CPU repacking cost against hardware MAC acceleration gains for the target matrix dimensions.

### 4.4 Generalized GEMM Semantic Fusion via SDP

Through the `SDP` pipeline, a single $1 \times 1$ convolution covers the composite semantics commonly found in linear layers: enabling `SDP BS` to load per-column `{bias[n], mul[n]}` pairs and configure `bias_rshift` performs affine transformation and per-column requantization $Y = \text{Requant}(A B + b)$; additionally enabling `SDP BN`'s ReLU bit or `SDP LUT`'s 256-entry slope table executes `Linear + Bias + ReLU/SiLU` in a single pass; and feeding a same-layout residual matrix $D$ into `SDP ERDMA` (`ew_src`) with scale and truncation parameters computes full BLAS semantics $\alpha (A B + b) + \beta D$ on-chip.

### 4.5 3D Tiling Analysis for Oversized Matrices

When matrix dimensions exceed single-pass CBUF capacity (taking 32 banks = 256 KiB as an example), partitioning behaves differently across the three dimensions:

1. **$N$-dimension tiling (column slicing of the right matrix)**: Maps directly to 16-aligned output-channel slicing where each slice fits within 16 banks (128 KiB), writing independently to disjoint output surfaces with no cross-slice accumulation.
2. **$M$-dimension tiling (row-stripe slicing of the left matrix)**: Uses the $(H, W)$ folding from Section 4.2 to reuse convolution row striping, writing independently to disjoint output row ranges with no extra accumulation.
3. **$K$-dimension tiling (inner reduction splitting, K-Split)**: Reserving 1 bank for data rows in a 256 KiB CBUF leaves 31 banks (248 KiB) for weights. At the minimum output-channel slice $N_{\text{tile}} = 16$, the maximum single-pass reduction length is:
   $$K_{\max} = \frac{31 \times 8192}{16} = 15872$$
   Hidden dimensions in typical edge vision and lightweight language models fall well below this bound, requiring only $(N, M)$ 2D tiling. If $K > K_{\max}$ must be handled, the inner product is split into partial sums:
   $$A B = \sum_{p=0}^{P-1} A_{:, K_p} \cdot B_{K_p, :}$$
   When implementing K-Split, quantization error accumulation from repeated low-bit truncation must be avoided. If the hardware `SDP` supports higher-precision outputs (such as `int16` or `fp16`), partial sums remain in high precision and accumulate via `EW`, applying bias, activation, and `int8` requantization only on the final segment; if only `int8` writeback is supported, per-segment scaling is relaxed and final reduction is completed on the CPU in 32-bit integer arithmetic.

### 4.6 General Matrix Multiplication Driver API

Layered atop `nvdla_conv_tiled()` with automatic 2D tiling and Command List submission, a complete `nvdla_gemm()` driver interface can be encapsulated as follows:

```c
struct nvdla_gemm_op {
    uintptr_t A_cube;        /* Packed left matrix [ceil(K/16)][H][W][16] */
    uintptr_t B_weights;     /* Packed right matrix 1x1 Weight Cube */
    uintptr_t C_cube;        /* Output matrix [ceil(N/16)][H][W][16] */
    uintptr_t bias;          /* Optional: per-col {int32 bias, int32 mul}, 0 if none */
    uintptr_t D_residual;    /* Optional: residual matrix [ceil(N/16)][H][W][16], 0 if none */
    uint32_t M, K, N;
    bool relu;
    uint8_t bias_rshift;
    int16_t scale;           /* Output CVT scale (pass 1 for identity) */
    uint8_t truncate;
    int32_t offset;
    const int16_t *lut;      /* Optional: 256-entry activation lookup table */
    uint8_t lut_shift;
    int16_t ew_scale, ew_mul;
    uint8_t ew_truncate;
};

/* Select (H, W) for matrix rows M and reduction dim K suitable for CBUF row striping */
void nvdla_gemm_choose_hw(uint32_t M, uint32_t K, uint16_t *out_h, uint16_t *out_w)
{
    if (M <= 1u) {
        *out_w = 1;
        *out_h = 1;
        return;
    }

    uint32_t groups = (K + 15u) / 16u;
    /* Cap each row at 1 CBUF bank (256 entries); prefer even width to avoid odd-surface waste */
    uint32_t max_w = (groups > 1u) ? (256u / ((groups + 1u) / 2u)) : 32u;
    uint32_t w = (max_w > 32u) ? 32u : max_w;

    if (w > M) {
        w = M;
    }
    if ((groups & 1u) && w > 1u) {
        w &= ~1u; /* Enforce even width for odd surface counts */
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

    /* Automatically performs N-dim channel tiling, M-dim row striping, and Command List submission */
    return nvdla_conv_tiled(&conv, timeout_ms);
}
```

## 5. Key Engineering Constraints in Bare-Metal and Driver Implementation

When implementing and validating this driver in bare-metal firmware or an RTOS kernel, five hardware constraints directly govern correctness and stability:

1. **Non-zero output converter scale requirement**: Even when all quantization scaling is performed in `SDP BS`, `SDP_D_CVT_SCALE` must be explicitly configured to `1`; leaving it at its reset default of `0` zeros out all output elements.
2. **Data cache coherency and cache-line alignment**: NVDLA DMA accesses physical DRAM directly, bypassing the CPU data cache (D-Cache). Prior to task submission, in addition to cleaning input features, weights, biases, and Command Lists, the output buffer `dst` must also be pre-cleaned (or cleaned and invalidated) so dirty cache lines are not evicted over NPU-written outputs during execution; after completion, `dst` must be invalidated. Base addresses and lengths of all DMA buffers must align to cache-line boundaries (e.g., 64 bytes) to prevent cache invalidation from corrupting adjacent variables.
3. **Interrupt race protection and timeout reset**: Before setting `*_D_OP_ENABLE`, the driver must clear historical interrupt status, reset the software `pending` flag, and unmask interrupts (`irq_arm`). For short-running operators where the interrupt fires before the waiting thread blocks, the ISR must accumulate status bits into `pending` and post the semaphore to avoid lost wakeups. Upon a `-ETIMEDOUT` wait error, a bus reset pulse must be applied to the engine and interrupt mask registers reinitialized so a stalled state machine does not affect subsequent jobs.
4. **Command list buffer capacity management**: A single standard convolution consumes roughly 150 to 200 register writes, and fusing a 256-entry LUT adds 259 more (control registers, converter config, 256 table words, and terminator). Embedded drivers typically allocate a fixed cache-line-aligned Command List buffer (e.g., 16 KiB, holding 2048 64-bit entries); when appending tiled sub-tasks runs low on space, the current batch is dispatched and the counter reset before continuing with the remaining tiles.
5. **Bit-exact verification**: Rounding modes across integer stages (such as round-half-away-from-zero in BS vs. round-up in gated LUT mode), saturation points, and padding-lane zeroing exhibit subtle differences. Verification should build a 64-bit intermediate-precision CPU reference covering $1 \times 1$ (GEMM), $3 \times 3$, asymmetric padding, non-16-aligned channels, and large-dimension row-striping cases, confirming zero byte discrepancies across all valid output bytes prior to full-network integration.

## 6. Conclusion

Examining embedded NPU low-level development through the NVDLA architecture reveals that its core challenge is establishing an exact mapping between mathematical operator semantics and fixed-function dataflow constraints. On one hand, foundational operators such as convolution, elementwise activation, and pooling map efficiently onto `CDMA/CSC/CMAC/CACC`, `SDP`, and `PDP` by adhering to atomic channel layouts, leveraging `CACC → SDP` on-chip direct fusion, and applying zero-copy 2D tiling driven by CBUF bank accounting. On the other hand, general matrix multiplication achieves high utilization and fully automated tiling without dedicated GEMM hardware by mapping equivalently to $1 \times 1$ convolution, folding the 1D row count $M$ onto a 2D spatial grid $(H, W)$, and fusing bias, activation, and residual matrix addition inside `SDP`.
