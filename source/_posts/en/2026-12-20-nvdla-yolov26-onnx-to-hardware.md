---
title: 'End-to-End YOLOv26 Deployment on NVDLA Architecture: From ONNX Computation Graph to Hardware Execution'
date: 2026-12-20 10:50:00
tags: [NVDLA, NPU, YOLOv26, ONNX, Quantization, Embedded]
mathjax: true
---

Using the YOLOv26 object detector as a concrete target, this article details the complete compilation and execution pipeline that transforms a floating-point ONNX computation graph—through graph optimization, operator fusion, symmetric INT8 quantization, hardware atomic /memory repacking, and static memory planning—into real-time inference on fixed-function NVDLA (NVIDIA Deep Learning Accelerator) dataflow hardware. Accounting for YOLOv26's DFL-free (Distribution Focal Loss) regression head, native end-to-end (NMS-free) one-to-one prediction branches, and hybrid `C3k2` / `C2PSA` blocks, we analyze the partitioning boundary between the NVDLA hardware pipeline and CPU fallback paths, fixed-point numerical mappings, and low-level execution timing.

## 1. End-to-End Pipeline from ONNX to Hardware Execution

Deploying a standard ONNX model onto embedded NVDLA hardware cannot rely on just-in-time compilation at runtime; instead, it is split into **host-side offline compilation** and **device-side online execution**. The offline stage performs all graph transformations, quantization calibration, tensor repacking, and static address assignment, emitting a flat binary artifact ready for direct loading. The online stage handles only image preprocessing, command-list submission, heterogeneous operator dispatch, and lightweight head decoding. The overall dataflow is shown below.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 900 410" width="900" height="410" style="width: 100%; max-width: 900px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-y1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-y1-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="402" height="382" rx="8" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="215" y="36" text-anchor="middle" font-size="12.5" font-weight="600" fill="#8b5cf6">Host-Side Offline Compiler</text>
  <rect x="34" y="50" width="362" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">1. YOLOv26 ONNX Float Graph Parse &amp; Shape Infer</text>
  <rect x="34" y="106" width="362" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="125" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">2. Graph Rewriting &amp; Hardware Fusion</text>
  <text x="215" y="141" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Conv+BN Fold · Conv+SiLU(LUT) · Conv+Add(EW)</text>
  <rect x="34" y="166" width="362" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="185" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3. PTQ Calibration &amp; Symmetric INT8 Quantization</text>
  <text x="215" y="201" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Per-Channel Wt · {bias, mul, shift} · 256-Entry SiLU LUT</text>
  <rect x="34" y="226" width="362" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="245" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">4. Hardware Atomic Layout Repacking</text>
  <text x="215" y="261" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Weight Cube (16×32) · 128 B Bias Block · LUT Table</text>
  <rect x="34" y="286" width="362" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="310" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">5. Liveness Analysis &amp; Static Tensor Arena Planning</text>
  <rect x="34" y="342" width="362" height="40" rx="6" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="215" y="366" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">6. Flat Model Binary (Header + Tensors + Ops + Blobs)</text>
  <line x1="215" y1="90" x2="215" y2="104" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="215" y1="150" x2="215" y2="164" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="215" y1="210" x2="215" y2="224" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="215" y1="270" x2="215" y2="284" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="215" y1="326" x2="215" y2="340" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <rect x="462" y="14" width="424" height="382" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="674" y="36" text-anchor="middle" font-size="12.5" font-weight="600" fill="#3b82f6">Device-Side Embedded Runtime</text>
  <rect x="482" y="50" width="384" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="674" y="69" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">RGB Input Preprocessing &amp; Packing</text>
  <text x="674" y="85" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Letterbox + INT8 Quant → [1][H][W][16] + D-Cache Clean</text>
  <rect x="482" y="110" width="384" height="40" rx="6" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="674" y="134" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Heterogeneous Graph Runner</text>
  <rect x="482" y="172" width="184" height="62" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.3"/>
  <text x="574" y="194" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">NVDLA Hardware Pipeline</text>
  <text x="574" y="210" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Conv / Conv+SiLU / Pool</text>
  <text x="574" y="224" text-anchor="middle" font-size="9.5" fill="#10b981">2D Tiling + CmdList + IRQ</text>
  <rect x="682" y="172" width="184" height="62" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.3"/>
  <text x="774" y="194" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CPU Same-Layout Fallback</text>
  <text x="774" y="210" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">C2PSA Attn / DWConv / Concat</text>
  <text x="774" y="224" text-anchor="middle" font-size="9.5" fill="#d97706">In-Place NC16HW16 R/W</text>
  <rect x="482" y="254" width="384" height="38" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3"/>
  <text x="674" y="277" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Contiguous Tensor Arena DRAM (64 B Cache-Line Aligned)</text>
  <rect x="482" y="310" width="384" height="72" rx="6" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="674" y="334" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">YOLOv26 NMS-Free / DFL-Free End-to-End Decode</text>
  <text x="674" y="352" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">D-Cache Invalidate → Dequant → Logit Prune + Top-K</text>
  <text x="674" y="369" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">Direct Output of Final Boxes &amp; Classes</text>
  <line x1="674" y1="94" x2="674" y2="108" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="574" y1="150" x2="574" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="774" y1="150" x2="774" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="574" y1="234" x2="574" y2="252" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="774" y1="234" x2="774" y2="252" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="674" y1="292" x2="674" y2="308" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <path d="M 396 362 L 438 362 L 438 130 L 480 130" fill="none" stroke="#3b82f6" stroke-width="1.8" marker-end="url(#arr-y1-b)"/>
  <text x="438" y="246" text-anchor="middle" font-size="10" font-weight="600" fill="#3b82f6" transform="rotate(-90 438 246)">Static Load / Zero-Copy Map</text>
</svg>
</div>

## 2. YOLOv26 Graph Topology and NVDLA Hardware Mapping Boundaries

Compared with earlier detectors, YOLOv26 introduces structural changes across its backbone, feature pyramid neck, and detection head specifically tailored for edge deployment, directly impacting operator coverage and execution efficiency on NVDLA.

In the backbone and neck, YOLOv26 combines standard `Conv-BN-SiLU` blocks, `C3k2` modules (channel split, multi-branch bottleneck residual convolutions, and concatenation), `SPPF` (cascaded $5 \times 5$ max-pooling and concatenation), $2\times$ nearest-neighbor upsampling (`Resize`), and `C2PSA` (Cross Stage Partial with Position-Sensitive Spatial Attention). In the detection head, YOLOv26 introduces two major simplifications: first, **complete removal of DFL (Distribution Focal Loss)** so that the regression branch directly emits continuous bounding-box offsets, eliminating the fragmented `Reshape → Softmax → discrete expectation integral` subgraph and substantially reducing INT8 quantization sensitivity; second, a **native end-to-end (NMS-free) one-to-one prediction head** that requires only confidence thresholding and Top-K selection at inference time to output non-redundant detections.

Mapped against the capabilities of NVDLA's fixed-function dataflow engines (the convolution pipeline `CDMA/CBUF/CSC/CMAC/CACC`, Single Data Processor `SDP`, and Planar Data Processor `PDP`), all YOLOv26 operators partition cleanly between NPU and CPU as follows:

| YOLOv26 Structural Module          | Raw ONNX Operator Pattern               | NVDLA Hardware Target      | Partitioning Rationale                               |
| ---------------------------------- | --------------------------------------- | -------------------------- | ---------------------------------------------------- |
| Base Convolution Block             | `Conv + BatchNorm + Sigmoid + Mul`      | `Conv + SDP(BS + LUT)`     | Single-pass NPU fusion (Fly Mode)                    |
| `C3k2` Residual Branch             | `Conv + BN + Add`                       | `Conv + SDP(BS + EW)`      | On-chip residual add via NPU ERDMA                   |
| `C2PSA` Linear Projections         | `1×1 Conv` (Q/K/V/Proj)                 | `Conv (1×1)`               | Full-utilization equivalent GEMM on NPU              |
| `SPPF` Pooling Layer               | `MaxPool (5×5, s=1, p=2)`               | `PDP` (`pad_value = -128`) | Dedicated NPU pooling engine                         |
| `C2PSA` Self-Attention             | `MatMul(QK^T) + Softmax + MatMul(V)`    | CPU In-Place Fixed-Point   | Dynamic correlation &amp; exp norm exceed NVDLA      |
| Lightweight Head / Positional Enc. | `Conv (groups = C)` (Depthwise Conv)    | CPU In-Place Fixed-Point   | Zero-padding a dense array wastes $(C-1)\times$ MACs |
| Tensor Restructuring Operators     | `Concat`, `Slice`, `Resize(2x nearest)` | CPU In-Place Memory Copy   | Operates directly on `[C/16][H][W][16]` layout       |

The pivotal architectural invariant here is a **unified memory layout**: both NPU hardware engines and CPU fallback kernels read and write the exact same `[ceil(C/16)][H][W][16]` atomic channel-packed feature format (`NC16HW16`), eliminating `NCHW ↔ NC16HW16` format-transposition overhead across heterogeneous execution boundaries.

## 3. Graph Optimization and Hardware-Level Operator Fusion

### 3.1 BatchNorm Parameter Folding

During inference, `BatchNormalization` mean $\mu_k$, variance $\sigma_k^2$, scale $\gamma_k$, and shift $\beta_k$ are constants. The compiler first folds them strictly along output channel $k$ into the preceding convolution weights $W_k$ and bias $b_k$:

$$W'_k = \frac{\gamma_k}{\sqrt{\sigma_k^2 + \epsilon}} \cdot W_k, \qquad b'_k = \beta_k + \frac{\gamma_k (b_k - \mu_k)}{\sqrt{\sigma_k^2 + \epsilon}}$$

Folding removes `BatchNormalization` nodes completely from the graph, avoiding redundant arithmetic and preventing large dynamic-range swings from un-folded BN parameters under low-bitwidth quantization.

### 3.2 `Conv + SiLU` and `Conv + Residual Add` Pattern Fusion

YOLOv26 relies extensively on the SiLU activation $\text{SiLU}(x) = x \cdot \sigma(x)$, which appears in ONNX as a three-node chain `Conv → Sigmoid → Mul`. Executing these nodes separately forces the convolution output back to DRAM only to be read out again for activation, doubling off-chip memory bandwidth. Through subgraph pattern matching, the compiler rewrites the triplet into a single fused operator that leverages the direct `CACC → SDP` Fly Mode datapath to perform activation and requantization in one pass inside `SDP LUT`.

Similarly, for the `Conv → Add` residual junction at the end of a `C3k2` bottleneck, when the quantization scales of both inputs satisfy fusion constraints, the residual branch tensor is bound directly as the `SDP EW` bypass input (fetched via `ERDMA`), summed on-chip, and saturated back to `int8`—reducing a two-pass memory traversal to a single pass.

### 3.3 End-to-End Output Boundary Pruning

Across the three feature pyramid scales (P3, P4, and P5, corresponding to strides 8, 16, and 32), the compiler marks the final regression convolutions (4 bounding-box channels) and classification convolutions ($N_{\text{cls}}$ class logit channels) of the one-to-one head as terminal graph outputs. Because YOLOv26 omits DFL, no `Softmax` integration or cross-axis `Transpose`/`Concat` nodes remain at the tail; convolution outputs stay in `NC16HW16` format for direct consumption by a lightweight decoder.

## 4. Symmetric INT8 Quantization for the NVDLA Fixed-Point Pipeline

NVDLA's integer convolution datapath operates on **symmetric quantization** (zero-point $z = 0$), avoiding cross-compensation terms between non-zero activation zero-points and weights. For any floating-point tensor $x$, quantization and dequantization are defined as:

$$x_q = \text{clip}\!\left(\text{round}\!\left(\frac{x}{s_x}\right),\ -128,\ 127\right), \qquad \hat{x} = x_q \cdot s_x$$

### 4.1 Calibration and Per-Channel / Per-Tensor Scale Determination

During offline compilation, a representative calibration set (typically 100–500 target-domain images) is passed through the floating-point ONNX graph to gather activation statistics:

1. **Per-Channel Symmetric Quantization for Weights**: Because magnitude ranges vary by orders of magnitude across kernels, each output channel $k$ receives an independent scale $s_{w,k} = \max(|W'_k|) / 127$, quantizing $W'_k$ into `int8` weights $w_{q,k}$.
2. **Per-Tensor Symmetric Quantization for Activations**: Histogram percentile clipping or KL-divergence minimization determines the effective dynamic threshold $T$ for each layer's input/output tensor, setting the activation scale to $s_x = T / 127$.

### 4.2 Fixed-Point Decomposition of Requantization Multipliers for SDP

Substituting the symmetric quantization definitions, accumulation and requantization for output channel $k$ follow:

$$y_{q,k} = \text{clip}\!\left(\text{round}\!\left(\frac{s_x \cdot s_{w,k}}{s_y} \cdot \left(\sum_{r,s,c} x_q w_{q,k} + b_{q,k}\right)\right),\ -128,\ 127\right)$$

where the 32-bit integer bias is $b_{q,k} = \text{round}\!\big(b'_k / (s_x \cdot s_{w,k})\big)$ and the floating-point requantization factor is $M_k = \frac{s_x \cdot s_{w,k}}{s_y}$. To match the NVDLA `SDP BS` hardware equation—a per-channel 32-bit integer multiplier paired with a layer-wide right shift `bias_rshift`:

$$y_{\text{bs}} = \text{round_shift}\Big((\text{acc}_k + b_{q,k}) \cdot m_k,\ r\Big)$$

the compiler selects a single right-shift $r$ for the entire layer so that the integer multipliers $m_k = \text{round}(M_k \cdot 2^r)$ maximize fixed-point precision for the largest channel factor without overflowing the intermediate product $(\text{acc}_k + b_{q,k}) \cdot m_k$. Each output channel's $\{b_{q,k}, m_k\}$ pair is then packed into `SDP BRDMA` parameter blocks.

### 4.3 256-Entry Fixed-Point Lookup Table Construction for SiLU

When a convolution fuses `SiLU` or runs a standalone `LUT` operator, NVDLA `SDP LUT` hardware indexes the table with $\text{idx} = \text{clip}(x_q + 127, 0, 255)$ and evaluates:

$$y_q = \text{clip}\!\left(\text{round_shift}\Big(x_q \cdot \text{LUT}\big[\text{clip}(x_q + 127, 0, 255)\big],\ s_{\text{lut}}\Big),\ -128,\ 127\right)$$

Substituting $\text{SiLU}(x) = x \cdot \sigma(x)$ along with input scale $s_x$ and output scale $s_y$ yields the exact offline formula for the 256-entry `int16` slope table:

$$\text{LUT}[i] = \text{round}\!\left(\frac{s_x}{s_y} \cdot \sigma\big((i - 127) \cdot s_x\big) \cdot 2^{s_{\text{lut}}}\right), \quad i \in [0, 255]$$

The right-shift $s_{\text{lut}}$ is chosen as the largest integer satisfying $\max_i |\text{LUT}[i]| \le 32767$ to maximize Q-format precision. In gated mode (where the convolution output is first scaled by `BS` before entering a Q15 Sigmoid gating table), `SDP_LUT_TABLE_CFG` indexes the Q15 table at $((x \cdot m) \gg s) + 128$, multiplies the result by $x$, and relies on the output converter to rescale and clamp to `int8`.

## 5. Hardware Layout Repacking, Static Arena Planning, and Model Packaging

### 5.1 Offline Data Repacking

Once quantization parameters are finalized, the compiler performs a one-time offline repacking of all static weights and parameter blobs to match NVDLA atomic memory access granularity:

- **Convolution Weights (Weight Cube)**: Transformed from `[K][R][S][C]` into a four-level nested layout—outer groups of 16 output channels, inner blocks of 32 input channels, scanning across $(r, s)$ within each block with tightly packed group kernels and block channels—padded to a 32-byte boundary.
- **Bias and Multiplier Blocks (Bias Block)**: Interleaved `{int32 bias, int32 mul}` pairs for every 16 output channels, packed into contiguous 128-byte blocks.
- **Lookup Tables (LUT Block)**: A fixed 256-entry `int16` array (512 bytes) per fused or standalone SiLU operator.

### 5.2 Liveness Analysis and Static Tensor Arena Reuse

YOLOv26 generates dozens of intermediate feature tensors; allocating dedicated buffers for each would quickly exhaust embedded DRAM. Because the graph topology and tensor dimensions are completely static at compile time, the compiler runs **Liveness Analysis** after topological sorting: it records each tensor $t_i$'s producer index `birth[i]` and last consumer index `death[i]`, then applies interval allocation (such as size-descending first-fit reuse) to pack all non-overlapping tensors into a single contiguous **Tensor Arena** buffer, aligning every tensor offset to the processor cache-line size (e.g., 64 bytes).

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 284" width="880" height="284" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="12" width="852" height="148" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="28" y="33" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Tensor Liveness Intervals (by Topological Op Index op 0 .. 12)</text>
  <g stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1" stroke-dasharray="3 3">
    <line x1="140" y1="42" x2="140" y2="144"/>
    <line x1="255" y1="42" x2="255" y2="144"/>
    <line x1="370" y1="42" x2="370" y2="144"/>
    <line x1="485" y1="42" x2="485" y2="144"/>
    <line x1="600" y1="42" x2="600" y2="144"/>
    <line x1="715" y1="42" x2="715" y2="144"/>
    <line x1="830" y1="42" x2="830" y2="144"/>
  </g>
  <g font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace" text-anchor="middle">
    <text x="140" y="155">op 0</text>
    <text x="255" y="155">op 2</text>
    <text x="370" y="155">op 4</text>
    <text x="485" y="155">op 6</text>
    <text x="600" y="155">op 8</text>
    <text x="715" y="155">op 10</text>
    <text x="830" y="155">op 12</text>
  </g>
<text x="28" y="61" font-size="10.5" font-weight="600" fill="#3b82f6">Slot A (Reused)</text>
<rect x="140" y="46" width="60" height="22" rx="4" fill="rgba(59,130,246,0.18)" stroke="#3b82f6" stroke-width="1.2"/>
<text x="170" y="61" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T0 (In)</text>
<rect x="255" y="46" width="172" height="22" rx="4" fill="rgba(59,130,246,0.28)" stroke="#3b82f6" stroke-width="1.2"/>
<text x="341" y="61" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T3 (C3k2_b · Reuses Slot A)</text>
<text x="28" y="95" font-size="10.5" font-weight="600" fill="#10b981">Slot B (Reused)</text>
<rect x="140" y="80" width="115" height="22" rx="4" fill="rgba(16,185,129,0.18)" stroke="#10b981" stroke-width="1.2"/>
<text x="197" y="95" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T1 (Conv0)</text>
<rect x="370" y="80" width="460" height="22" rx="4" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.2"/>
<text x="600" y="95" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T4 (FPN Skip Branch · Reuses Slot B)</text>
<text x="28" y="129" font-size="10.5" font-weight="600" fill="#d97706">Slot C (Dedicated)</text>
<rect x="198" y="114" width="172" height="22" rx="4" fill="rgba(245,158,11,0.20)" stroke="#d97706" stroke-width="1.2"/>
<text x="284" y="129" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T2 (C3k2_a · Overlaps T1/T3)</text>
  <rect x="14" y="176" width="852" height="96" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="28" y="198" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Static Tensor Arena Physical Memory Map (64 B Cache-Line Aligned)</text>
  <rect x="28" y="210" width="268" height="48" rx="5" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="162" y="231" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Slot A: T0 → Freed &amp; Reused by T3</text>
  <text x="162" y="248" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">offset 0x00000</text>
  <rect x="306" y="210" width="268" height="48" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.3"/>
  <text x="440" y="231" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Slot B: T1 → Freed &amp; Reused by T4</text>
  <text x="440" y="248" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">offset 0x18000</text>
  <rect x="584" y="210" width="268" height="48" rx="5" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1.3"/>
  <text x="718" y="231" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Slot C: T2 (Concurrently Live)</text>
  <text x="718" y="248" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">offset 0x30000</text>
</svg>
</div>

Note that for fused `Conv + SiLU` pairs, the intermediate tensor is never written out to DRAM and is therefore omitted from Arena allocation altogether, further lowering peak memory footprint.

### 5.3 Flat Model Binary Packaging

The compiler serializes all metadata and static blobs into a single little-endian binary image suitable for direct static linking into read-only firmware sections or zero-copy memory mapping:

```
+---------------------------------------------------------------+
| Header (64 bytes): magic, ops, tensors, input_w/h, arena_size |
+---------------------------------------------------------------+
| Tensor Table: offset(in Arena), width, height, channels, scale|
+---------------------------------------------------------------+
| Op Table: kind, in[4], out, kernel, stride, pad, shift,       |
|           w_off, b_off, ext_off (LUT / EW extended offsets)   |
+---------------------------------------------------------------+
| Output Head IDs: P3 / P4 / P5 output tensor index table       |
+---------------------------------------------------------------+
| Packed Blobs (64B aligned): Weight Cubes + Bias Blocks + LUTs |
+---------------------------------------------------------------+
```

## 6. Real-Time Execution on NVDLA Hardware

### 6.1 Image Preprocessing and Input Feature Packing

Upon receiving a raw RGB frame, the preprocessor applies aspect-ratio-preserving letterbox scaling with constant border padding (e.g., gray 114), linearly quantizes each 3-channel `uint8` pixel (`0..255`) to `int8` according to the input tensor scale (e.g., symmetric mapping to `0..127`), writes directly into the first 3 channels of the `[1][H][W][16]` atomic input tensor at the start of the Arena, and zeros the remaining 13 padding lanes. Afterward, a **D-Cache Clean** over the entire input buffer flushes CPU-cached writes to physical DRAM before `CDMA` reads them:

```c
void preprocess_rgb_to_nvdla(int8_t *dst, const uint8_t *rgb,
                             uint32_t width, uint32_t height)
{
    const uint32_t pixels = width * height;
    for (uint32_t p = 0; p < pixels; p++) {
        int8_t *lane = dst + (size_t)p * 16u;
        for (uint32_t c = 0; c < 3u; c++) {
            uint32_t q = ((uint32_t)rgb[p * 3u + c] + 1u) >> 1;
            lane[c] = (int8_t)(q > 127u ? 127u : q);
        }
        memset(lane + 3u, 0, 16u - 3u);
    }
    dma_cache_clean(dst, (size_t)pixels * 16u);
}
```

### 6.2 Heterogeneous Graph Runner Dispatch and Hardware Submission

The graph runner walks the `Op Table` sequentially and dispatches each operator using four mechanisms:

1. **Dynamic Lookahead Fusion**: When encountering a standard convolution, the runner checks whether the immediately following operator is a LUT activation (`SiLU`) that exclusively consumes its output; if so, it merges them into a single LUT-enabled convolution targeting the activation's destination tensor and skips the next op entry.
2. **CBUF Capacity Accounting and 2D Tiling Submission**: Convolutions invoke `nvdla_conv_tiled()`. The driver computes input row `line_entries`, data banks, and weight banks; if the working set exceeds the 32 on-chip banks (256 KiB), an outer loop tiles output channels in 16-channel increments and an inner loop greedily splits output row stripes while preserving the base `src_surface`/`dst_surface` pointers for zero-copy cross-channel-group access. All tiled register writes and 259 LUT load writes are encoded into a single 64-bit **Command List** (protected by address/data XOR parity words).
3. **Cache Coherency and Interrupt Synchronization**: Before hardware launch, D-Cache Clean is executed across the input tensor, weights, biases, command list, and the **destination output tensor range** (preventing dirty cache-line evictions from overwriting NPU DMA writes). The driver then unmasks `CMD_LIST_DONE | CMD_LIST_ERR`, writes `GLB_CMD_LIST_START`, and sleeps on a semaphore until woken by the interrupt service routine (ISR), followed by a D-Cache Invalidate on the output range.
4. **Pooling and Same-Layout CPU Fallback**: $5 \times 5$ max-pooling in `SPPF` dispatches to `PDP` (with `pad_value = -128`). `C2PSA` self-attention, `DWConv`, `Concat`/`Slice`/`Resize2x`, or operators returning `-ENOTSUP` due to hardware line/width constraints automatically route to fixed-point CPU kernels operating in place on the `NC16HW16` Arena.

The hardware/CPU cooperative execution sequence for a single frame is shown below.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 900 404" width="900" height="404" style="width: 100%; max-width: 900px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-y3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-y3-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="20" y="14" width="126" height="34" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="83" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Application</text>
  <rect x="196" y="14" width="144" height="34" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="268" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Graph Runner</text>
  <rect x="386" y="14" width="146" height="34" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.2"/>
  <text x="459" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">NVDLA Driver</text>
  <rect x="578" y="14" width="136" height="34" rx="6" fill="rgba(16,185,129,0.16)" stroke="#10b981" stroke-width="1.3"/>
  <text x="646" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">NVDLA Hardware</text>
  <rect x="754" y="14" width="128" height="34" rx="6" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1.2"/>
  <text x="818" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CPU Fallback</text>
  <g stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.3" stroke-dasharray="4 4">
    <line x1="83" y1="48" x2="83" y2="390"/>
    <line x1="268" y1="48" x2="268" y2="390"/>
    <line x1="459" y1="48" x2="459" y2="390"/>
    <line x1="646" y1="48" x2="646" y2="390"/>
    <line x1="818" y1="48" x2="818" y2="390"/>
  </g>
  <line x1="83" y1="76" x2="266" y2="76" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-y3)"/>
  <text x="175" y="69" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">preprocess_rgb + D-Cache Clean</text>
  <rect x="180" y="94" width="704" height="238" rx="6" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.1" stroke-dasharray="6 3"/>
  <rect x="180" y="94" width="186" height="20" rx="4" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1"/>
  <text x="273" y="108" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">loop over Op Table (0 .. N-1)</text>
  <rect x="192" y="122" width="516" height="134" rx="5" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1"/>
  <text x="202" y="137" font-size="10" font-weight="600" fill="#10b981">[NPU Path] Conv / Conv+SiLU / Conv+EW / MaxPool</text>
  <line x1="268" y1="154" x2="457" y2="154" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y3)"/>
  <text x="362" y="148" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Dispatch Op Descriptor</text>
  <rect x="448" y="162" width="22" height="24" rx="3" fill="rgba(16,185,129,0.22)" stroke="#10b981" stroke-width="1"/>
  <text x="478" y="178" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">2D Tiling + 64-bit CmdList + Clean + irq_arm</text>
  <line x1="459" y1="198" x2="644" y2="198" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-y3-g)"/>
  <text x="552" y="192" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">Write GLB_CMD_LIST_START</text>
  <line x1="646" y1="222" x2="461" y2="222" stroke="#10b981" stroke-width="1.5" stroke-dasharray="4 2" marker-end="url(#arr-y3-g)"/>
  <text x="552" y="216" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">CMD_LIST_DONE IRQ Wakeup</text>
  <line x1="459" y1="244" x2="270" y2="244" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-y3)"/>
  <text x="362" y="238" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Invalidate Out Region · Return 0</text>
  <rect x="192" y="264" width="680" height="58" rx="5" fill="rgba(245,158,11,0.06)" stroke="#d97706" stroke-width="1"/>
  <text x="202" y="279" font-size="10" font-weight="600" fill="#d97706">[CPU Fallback Path] C2PSA Attn / DWConv / Concat / Resize2x</text>
  <line x1="268" y1="296" x2="816" y2="296" stroke="#d97706" stroke-width="1.3" marker-end="url(#arr-y3)"/>
  <text x="542" y="290" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">In-Place Fixed-Point Compute on Same NC16HW16 Tensor Arena</text>
  <line x1="818" y1="312" x2="270" y2="312" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" stroke-dasharray="4 2" marker-end="url(#arr-y3)"/>
  <line x1="268" y1="352" x2="85" y2="352" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" stroke-dasharray="4 2" marker-end="url(#arr-y3)"/>
  <text x="175" y="346" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Full-Graph Inference Complete</text>
  <rect x="20" y="362" width="320" height="28" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.2"/>
  <text x="180" y="380" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Invalidate Heads → Dequant → NMS-Free Top-K Decode</text>
</svg>
</div>

### 6.3 YOLOv26 NMS-Free End-to-End Head Decoding

Upon graph completion, the application invalidates the D-Cache over the P3, P4, and P5 output tensors and dequantizes `int8` elements to floating-point using each head's recorded `scale`:

$$v = q \cdot s_{\text{out}}$$

Owing to YOLOv26's dual head optimizations, edge post-processing is minimal: without DFL, regression channels directly encode continuous bounding-box offsets relative to the grid center $(g_x + 0.5, g_y + 0.5)$ and current `stride`, bypassing 16-bin `Softmax` and weighted integration. Meanwhile, because one-to-one label assignment during training already suppresses duplicate activations per object, inference only needs to apply Sigmoid to class confidences—or prune early in the logit domain against the inverse threshold $\text{logit}_{\min} = \ln\frac{p_{\min}}{1 - p_{\min}}$ to skip `expf` on low-confidence grid cells—select the Top-K highest-scoring candidates, and project them back to image coordinates without the branch-heavy per-class sorting and IoU suppression loops of traditional YOLO detectors.

## 7. Layer-by-Layer Numerical Alignment and Deployment Verification

When bringing up a full network on an embedded NPU for the first time, a single-operator rounding mismatch, unzeroed padding lane, or missed cache flush can compound across dozens of layers into corrupted detections. A three-stage progressive verification flow prevents these failures:

1. **Per-Operator Bit-Exact Regression**: Across `1×1` (including `C2PSA` projections), `3×3`, asymmetric padding, non-16-aligned channels, fused SiLU LUT, fused residual add, and stripe-tiled large feature maps, compare NVDLA outputs byte-for-byte against a 64-bit-intermediate CPU fixed-point reference, enforcing zero error across all valid channels.
2. **Full-Network Per-Op Checksum Comparison**: Run a reference frame with the graph runner's `force_cpu` flag enabled, recording per-tensor checksums (skipping trailing channel-group padding lanes) via an `after_op` hook as Golden Checksums. Re-run the same frame with NVDLA acceleration enabled; any diverging checksum immediately pinpoints the first faulty operator index.
3. **End-to-End Accuracy and Latency Profiling**: Once hardware execution matches the fixed-point reference 100% bit-for-bit, evaluate mAP delta against the floating-point ONNX baseline on a validation set (verifying PTQ calibration and per-layer scales), and measure NPU compute share, CPU fallback duration, and end-to-end frame latency with microsecond hardware timestamps.

## 8. Conclusion

Deploying YOLOv26 onto the NVDLA architecture amounts to compiling modern neural network graph semantics down to a static contract directly consumable by fixed-function dataflow hardware. Offline compilation converts the model into a zero-dynamic-allocation binary via BN folding, `Conv + SiLU` / `Conv + Add` fusion, symmetric per-channel INT8 quantization, 256-entry fixed-point LUT synthesis, atomic layout repacking, and static Tensor Arena reuse. At runtime, zero-copy CBUF 2D tiling, batched 64-bit command lists, strict cache-coherency management, shared-layout `NC16HW16` NPU/CPU execution, and lightweight DFL-free / NMS-free decoding together deliver low-latency, high-accuracy object detection on resource-constrained embedded platforms.
