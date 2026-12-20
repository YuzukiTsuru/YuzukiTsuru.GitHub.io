---
title: Implementing Classical CNN and Transformer Operators on the NVDLA Architecture
date: 2026-12-20 12:00:00
tags: [NVDLA, NPU, Operator Development, Transformer, CNN, Embedded]
mathjax: true
---

Unlike GPUs or DSPs equipped with a general-purpose vector instruction set, NVDLA (NVIDIA Deep Learning Accelerator) is a fixed-function dataflow deep learning accelerator without a general-purpose register file or arbitrary control-flow branching. Implementing a neural network operator on NVDLA means reducing its mathematical semantics to the hardware's three native datapaths and register configuration space; operations beyond fixed-function expressiveness—such as global reductions or dynamic-shape indexing—are handled via offline equivalence transformations, tensor layout repacking, or heterogeneous NPU–CPU co-execution. Drawing on classical CNN and Transformer operators, this article systematically examines operator mapping principles and engineering implementation on NVDLA.

## 1. NVDLA Hardware Primitives and Operator Mapping Paradigm

NVDLA's compute capability is organized across three independent yet on-chip-chainable datapaths:

1. **Convolution pipeline (`CDMA → CBUF → CSC → CMAC → CACC`)**: Specialized for high-throughput int8 vector dot products and 32-bit high-precision accumulation, serving as the sole compute engine for all dense multiply-accumulate operators (standard convolution, matrix multiplication, fully connected layers, and attention dot products).
2. **Single Data Processor (`SDP`)**: Chains `BS` (bias/scale), `BN` (batch normalization/ReLU), `LUT` (256-entry piecewise-linear lookup table), `EW` (dual-tensor elementwise add/sub/mul), and `Output CVT` (requantization and clamping). `SDP` can operate in **Fly Mode**, consuming `CACC`'s 32-bit streaming output on-chip for zero-DRAM fusion, or in **Offline Mode**, where `SDP_RDMA` fetches DRAM tensors independently for elementwise processing.
3. **Planar Data Processor (`PDP`)**: Uses an on-chip line buffer to compute 2D spatial-window maximum, minimum, and average pooling.

The diagram below summarizes how classical CNN operators and core Transformer operators map onto these hardware primitives and CPU coprocessing paths.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 356" width="920" height="356" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-op1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-op1-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-op1-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-op1-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#d97706"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="268" height="156" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="148" y="34" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Classic CNN Operators</text>
  <rect x="28" y="46" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="148" y="63" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Conv2D / Depthwise Conv / FC</text>
  <rect x="28" y="78" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1"/>
  <text x="148" y="95" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">BN / Bias / ReLU / SiLU / Residual Add</text>
  <rect x="28" y="110" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1"/>
  <text x="148" y="127" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MaxPool / AvgPool / Global AvgPool</text>
  <text x="148" y="158" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Matches native NVDLA hardware dataflow</text>
  <rect x="14" y="186" width="268" height="156" rx="8" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="148" y="206" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">Transformer Core Operators</text>
  <rect x="28" y="218" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="148" y="235" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Q/K/V/O Proj, FFN, Dynamic QKᵀ / PV</text>
  <rect x="28" y="250" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1"/>
  <text x="148" y="267" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">GELU / SwiGLU / Causal Mask / Residual</text>
  <rect x="28" y="282" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1"/>
  <text x="148" y="299" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Softmax / LayerNorm / K,V Repack</text>
  <text x="148" y="330" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Requires 1×1 Conv + hetero co-exec</text>
  <rect x="374" y="14" width="532" height="74" rx="8" fill="rgba(59,130,246,0.07)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="390" y="36" font-size="12" font-weight="600" fill="#3b82f6">1. Convolution Pipeline (CDMA → CBUF → CSC → CMAC → CACC)</text>
  <text x="390" y="56" font-size="10" fill="var(--endspace-text-primary, #1f2937)">• Standard Conv2D / 1×1 Conv (maps GEMM, QKV/FFN proj, dynamic QKᵀ &amp; PV)</text>
  <text x="390" y="74" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">• 2D spatial folding (H, W) &amp; CBUF tiling support arbitrary seq lengths &amp; matrices</text>
  <rect x="374" y="102" width="532" height="76" rx="8" fill="rgba(16,185,129,0.07)" stroke="#10b981" stroke-width="1.4"/>
  <text x="390" y="124" font-size="12" font-weight="600" fill="#10b981">2. Single Data Processor SDP (BS → BN → LUT → EW → Output CVT)</text>
  <text x="390" y="144" font-size="10" fill="var(--endspace-text-primary, #1f2937)">• Fly Mode zero-DRAM fusion: Bias, ReLU, SiLU/GELU(LUT), 1/√d_k scale, Residual</text>
  <text x="390" y="162" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">• Offline Mode: SwiGLU elementwise mul, Causal Mask add, cross-domain requant</text>
  <rect x="374" y="192" width="532" height="62" rx="8" fill="rgba(245,158,11,0.07)" stroke="#d97706" stroke-width="1.4"/>
  <text x="390" y="214" font-size="12" font-weight="600" fill="#d97706">3. Planar Data Processor PDP (Line Buffer + Max / Min / Avg)</text>
  <text x="390" y="234" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">• Spatial window pooling and cascaded Global Average Pooling (GAP)</text>
  <rect x="374" y="268" width="532" height="74" rx="8" fill="rgba(239,68,68,0.06)" stroke="#ef4444" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="390" y="290" font-size="11.5" font-weight="600" fill="#ef4444">4. CPU / Scalar Coprocessor Heterogeneous Execution (Fallback &amp; Repack)</text>
  <text x="390" y="310" font-size="10" fill="var(--endspace-text-primary, #1f2937)">• Cross-dim reductions: Softmax (max/sum), LayerNorm / RMSNorm (μ, σ²)</text>
  <text x="390" y="328" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">• Dynamic layout conversion: repack dynamic K, V from Feature Cube to Weight Cube</text>
  <line x1="268" y1="59" x2="372" y2="48" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-op1-b)"/>
  <line x1="268" y1="231" x2="372" y2="66" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-op1-b)"/>
  <line x1="268" y1="91" x2="372" y2="132" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-op1-g)"/>
  <line x1="268" y1="263" x2="372" y2="152" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-op1-g)"/>
  <line x1="268" y1="123" x2="372" y2="220" stroke="#d97706" stroke-width="1.4" marker-end="url(#arr-op1-o)"/>
  <line x1="268" y1="295" x2="372" y2="305" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op1)"/>
</svg>
</div>

## 2. Hardware Mapping of Classical CNN Operators

### 2.1 Single-Pass On-Chip Fusion of Conv + BN + Bias + SiLU + Residual Add

In modern convolutional backbones such as ResNet and YOLO, the dominant compute motif is the composite block "convolution → batch normalization → nonlinear activation → residual addition." Mapping this block onto NVDLA consists of offline folding followed by online fusion:

1. **Offline BN folding**: Because BatchNorm mean $\mu$, variance $\sigma^2$, and affine parameters $(\gamma, \beta)$ are constant at inference time, they are folded directly into the preceding convolution weights $W$ and bias $b$ during model compilation:
   $$W'_k = \frac{\gamma_k}{\sqrt{\sigma_k^2 + \epsilon}} W_k, \qquad b'_k = \frac{\gamma_k (b_k - \mu_k)}{\sqrt{\sigma_k^2 + \epsilon}} + \beta_k$$
   Per-output-channel symmetric quantization (int8) is then applied to $W'_k$, while $b'_k$ is quantized to int32.
2. **Online single-pass Fly Mode fusion**: With `CACC → SDP` direct streaming enabled, 32-bit convolution accumulator results flow directly into `SDP`:
   - `BS` loads and adds the per-channel int32 bias $b'_k$;
   - `BN` applies fixed-point scaling and, for ReLU activations, enables hardware ReLU clamping at zero extra cost;
   - For smooth nonlinearities such as SiLU ($x \cdot \sigma(x)$) or Swish, `LUT` is enabled (a 256-entry piecewise-linear lookup table supporting automatic switching between linear `LO` and exponential `LE` sub-tables with hardware linear interpolation);
   - `EW` asynchronously fetches the skip-connection tensor via `SDP_RDMA`, aligns quantization scales, and performs residual addition;
   - `Output CVT` executes final bit-shifting and saturation clamping, writing back an `int8` feature map.

This five-operator composite block incurs only **one input read, one skip-connection read, and one output write**, eliminating DRAM round-trips for intermediate high-precision tensors.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 220" width="920" height="220" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-op2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-op2-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="42" width="114" height="66" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="71" y="70" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">CMAC + CACC</text>
  <text x="71" y="90" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">int32 Conv Accum</text>
  <rect x="164" y="14" width="606" height="122" rx="8" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="178" y="34" font-size="11.5" font-weight="600" fill="#10b981">SDP On-Chip Direct Fusion Zone (Fly Mode: Zero Intermediate DRAM Writeback)</text>
  <rect x="180" y="48" width="96" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="228" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">BS</text>
  <text x="228" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">+ Bias (BN-fused)</text>
  <rect x="298" y="48" width="96" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="346" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">BN</text>
  <text x="346" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Per-Ch Scale</text>
  <rect x="416" y="48" width="96" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="464" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LUT</text>
  <text x="464" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">SiLU / GELU LUT</text>
  <rect x="534" y="48" width="96" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="582" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">EW</text>
  <text x="582" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">+ Residual Skip</text>
  <rect x="652" y="48" width="104" height="58" rx="6" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.2"/>
  <text x="704" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Output CVT</text>
  <text x="704" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Requant → int8</text>
  <rect x="802" y="42" width="104" height="66" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3"/>
  <text x="854" y="70" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DRAM</text>
  <text x="854" y="90" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Output Feature</text>
  <rect x="180" y="158" width="196" height="44" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="278" y="177" text-anchor="middle" font-size="10.5" font-weight="600" fill="#8b5cf6">SDP_RDMA (Bias Block)</text>
  <text x="278" y="193" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Read per-ch bias &amp; scale</text>
  <rect x="498" y="158" width="214" height="44" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#d97706" stroke-width="1.2"/>
  <text x="605" y="177" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">SDP_RDMA (Skip Tensor)</text>
  <text x="605" y="193" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Async read residual int8 feat</text>
  <line x1="128" y1="75" x2="178" y2="75" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-op2-g)"/>
  <line x1="276" y1="77" x2="296" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op2)"/>
  <line x1="394" y1="77" x2="414" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op2)"/>
  <line x1="512" y1="77" x2="532" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op2)"/>
  <line x1="630" y1="77" x2="650" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op2)"/>
  <line x1="756" y1="75" x2="800" y2="75" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op2)"/>
  <line x1="228" y1="158" x2="228" y2="108" stroke="#8b5cf6" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-op2)"/>
  <line x1="582" y1="158" x2="582" y2="108" stroke="#d97706" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-op2)"/>
</svg>
</div>

### 2.2 Depthwise Convolution and Global Average Pooling (GAP)

- **Depthwise Convolution**: Standard NVDLA `CMAC` hardware lacks a dedicated depthwise bypass path. One approach maps a grouped convolution with $g = C$ onto a **block-diagonal sparse standard convolution**: every $C_{\text{atom}}$ channels form an independent weight block in which only the diagonal entries (the $i$-th output kernel paired with the $i$-th input channel) hold nonzero kernel weights, while off-diagonal positions are zeroed and gated via `wt_mask`. While exact without hardware changes, single-channel correlation caps `CMAC` spatial utilization at $1 / C_{\text{atom}}$.
- **Global Average Pooling (GAP)**: `PDP` enforces an upper bound on pooling window dimensions (typically $8 \times 8$). When input spatial dimensions satisfy $H, W \le 8$, a single `PDP` average-pooling pass suffices; when $H, W$ exceed the window limit (such as $14 \times 14$ or $16 \times 16$), GAP can be implemented either by cascading two `PDP` stages (e.g., $4 \times 4$ followed by $4 \times 4$) or via an equivalent spatial convolution with constant weights.

## 3. NVDLA Mapping Principles for Core Transformer Operators

Unlike CNNs dominated by static kernels and local sliding windows, a Transformer block (Encoder / Decoder Layer) comprises four primary operator classes: **linear projections (Q/K/V/O and FFN)**, **dynamic activation-by-activation matrix multiplications ($QK^T$ and $P \cdot V$)**, **sequence-level reductions (Softmax and LayerNorm / RMSNorm)**, and **GELU / SwiGLU activations**. Deploying Transformers on NVDLA centers on reducing as much compute as possible to `1×1` convolutions and `SDP` while minimizing dynamic layout repacking and synchronization overhead.

### 3.1 $1 \times 1$ Convolution Mapping for Linear Projections (Q/K/V/O and FFN)

Given an input sequence tensor $X \in \mathbb{R}^{B \times S \times D_{\text{in}}}$ and weight matrix $W \in \mathbb{R}^{D_{\text{out}} \times D_{\text{in}}}$, the linear projection $Y = X W^T$ is strictly equivalent to a $1 \times 1$ convolution:

- Map the flattened sequence dimension $M = B \cdot S$ to the spatial grid $(H, W)$ (satisfying $H \cdot W = M$; if $M$ exceeds the hardware single-dimension width limit, fold $M$ into a 2D $(H, W)$ grid so the $1 \times 1$ convolution sweeps all $M$ tokens);
- Map input hidden dimension $D_{\text{in}}$ to input channels $C$ and output dimension $D_{\text{out}}$ to output kernels $K$;
- Repack static weights $W$ offline at compile time into NVDLA's native Weight Cube layout.

In multi-head attention, **the Q, K, and V linear projections share the same input $X$**. Concatenating their weights along the output-channel dimension into $W_{\text{QKV}} \in \mathbb{R}^{3 D \times D}$ (Packed QKV Projection) executes all three projections in a single $1 \times 1$ convolution, loading $X$ into `CBUF` once for three-way reuse and cutting input feature memory bandwidth by two-thirds.

### 3.2 Layout Repacking Strategy for Dynamic Matrix Multiplications ($Q K^T$ and $P \cdot V$)

Scaled dot-product attention is defined as:

$$\text{Attention}(Q, K, V) = \text{Softmax}\left(\frac{Q K^T}{\sqrt{d_k}} + M_{\text{causal}}\right) V$$

For a single attention head ($Q, K, V \in \mathbb{R}^{S \times d_k}$), $Q K^T$ and $P \cdot V$ are also matrix multiplications, yet differ fundamentally from static linear projections: **the right-hand operands $K^T$ and $V$ are dynamically generated runtime activations** residing in Feature Cube layout (`[ceil(C/16)][H][W][16]`), whereas NVDLA's `CDMA` weight channel requires the right-hand operand in four-level Weight Cube layout (`[ceil(K/16)][ceil(C/32)][16][32]`).

The standard engineering flow for dynamic matrix multiplication on NVDLA proceeds as follows (see diagram below):

1. **Dynamic Feature-to-Weight Repacking**: Immediately after QKV projection, the CPU (using SIMD instructions) or a lightweight DMA engine transposes and repacks each head's $K$ ($[S, d_k]$) into a Weight Cube for $Q K^T$, and repacks $V$ ($[S, d_k]$) into a Weight Cube for $P \cdot V$. Repacking has memory complexity $O(S \cdot d_k)$ compared with $O(S^2 \cdot d_k)$ compute complexity for the dot product; once sequence length $S \ge 64$, repacking cost is far outweighed by `CMAC` hardware acceleration.
2. **Zero-overhead fusion of $1/\sqrt{d_k}$ scaling and Causal Mask**: During the $Q K^T$ $1 \times 1$ convolution, the constant factor $1/\sqrt{d_k}$ is absorbed directly into `SDP`'s fixed-point output scale; for autoregressive decoding, the upper-triangular causal mask $M_{\text{causal}}$ is pre-stored in DRAM and fused on-chip via `SDP EW` addition.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 304" width="920" height="304" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-op3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-op3-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-op3-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="14" y="102" width="118" height="72" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="73" y="130" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Packed QKV</text>
  <text x="73" y="148" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">1×1 Conv (CMAC)</text>
  <text x="73" y="164" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">[S, D] → [S, 3D]</text>
  <rect x="166" y="18" width="118" height="54" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="225" y="42" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Q [S, d_k]</text>
  <text x="225" y="59" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Feature Cube</text>
  <rect x="166" y="110" width="118" height="54" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="225" y="134" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">K [S, d_k]</text>
  <text x="225" y="151" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Feature Cube</text>
  <rect x="166" y="218" width="118" height="54" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="225" y="242" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">V [S, d_k]</text>
  <text x="225" y="259" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Feature Cube</text>
  <rect x="316" y="106" width="126" height="62" rx="6" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.2" stroke-dasharray="4 2"/>
  <text x="379" y="130" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">CPU / DMA Repack</text>
  <text x="379" y="146" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Feature → Weight Cube</text>
  <text x="379" y="160" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Transpose to Kᵀ Wt</text>
  <rect x="316" y="214" width="126" height="62" rx="6" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.2" stroke-dasharray="4 2"/>
  <text x="379" y="238" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">CPU / DMA Repack</text>
  <text x="379" y="254" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Feature → Weight Cube</text>
  <text x="379" y="268" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Pack to V Weight</text>
  <rect x="476" y="26" width="152" height="106" rx="8" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="552" y="48" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">QKᵀ (1×1 Conv)</text>
  <text x="552" y="68" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Feature: Q (H=S, C=d_k)</text>
  <text x="552" y="84" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Weight: Kᵀ (K=S, C=d_k)</text>
  <rect x="488" y="94" width="128" height="28" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="552" y="112" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">SDP: ×1/√d_k + Mask</text>
  <rect x="656" y="46" width="102" height="66" rx="6" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.3" stroke-dasharray="4 2"/>
  <text x="707" y="72" text-anchor="middle" font-size="11" font-weight="600" fill="#ef4444">Softmax</text>
  <text x="707" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Row max/sum</text>
  <text x="707" y="104" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Output P [S, S]</text>
  <rect x="782" y="156" width="124" height="106" rx="8" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.4"/>
  <text x="844" y="180" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">P · V (1×1 Conv)</text>
  <text x="844" y="200" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Feature: P (H=S, C=S)</text>
  <text x="844" y="216" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Weight: V (K=d_k, C=S)</text>
  <text x="844" y="238" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">Output Head [S, d_k]</text>
  <text x="844" y="253" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">→ Concat to OutProj</text>
  <path d="M 132 124 L 148 124 L 148 45 L 164 45" fill="none" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-op3-b)"/>
  <line x1="132" y1="138" x2="164" y2="138" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-op3-p)"/>
  <path d="M 132 152 L 148 152 L 148 245 L 164 245" fill="none" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-op3-p)"/>
  <line x1="284" y1="45" x2="474" y2="45" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-op3-b)"/>
  <line x1="284" y1="137" x2="314" y2="137" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-op3-p)"/>
  <line x1="284" y1="245" x2="314" y2="245" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-op3-p)"/>
  <path d="M 442 137 L 458 137 L 458 84 L 474 84" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op3)"/>
  <line x1="628" y1="79" x2="654" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op3)"/>
  <path d="M 758 79 L 844 79 L 844 154" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op3)"/>
  <line x1="442" y1="245" x2="780" y2="245" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op3)"/>
</svg>
</div>

### 3.3 Reduction Operators: Softmax and LayerNorm / RMSNorm

Softmax and LayerNorm / RMSNorm both involve **cross-dimension global statistical reductions** (row maxima, exponential sums, means, and variances). Because the NVDLA pipeline supports only local spatial windows or elementwise operations, dynamic row-wise reductions cannot complete in a single hardware sweep. Production implementations use fixed-point lookup tables combined with CPU–NPU co-execution:

- **Softmax**: Uses the numerically stable form $\text{Softmax}(z_i) = \exp(z_i - z_{\max}) / \sum_j \exp(z_j - z_{\max})$. Because quantized differences $\Delta_i = z_i - z_{\max} \in [-255, 0]$ take only 256 discrete integer values, a 256-entry `uint16` fixed-point exponential table `exp_lut[256]` is precomputed. The CPU scans each row for the maximum, accumulates the denominator via table lookup, and scales by the fixed-point reciprocal to produce the quantized `uint8` / `int8` attention probability matrix $P$. For large sequence lengths $S$, `SDP LUT` can also batch-evaluate the exponentials prior to CPU row summation.
- **LayerNorm / RMSNorm**: Taking RMSNorm ($\hat{x}_i = \frac{x_i}{\sqrt{\frac{1}{D}\sum x_j^2 + \epsilon}} \cdot \gamma_i$) as an example, the CPU accumulates integer squares along hidden dimension $D$, evaluates inverse square root $s = \text{rsqrt}(\cdot)$ via fixed-point Newton iteration or table lookup, and normalizes the row; affine scale parameters $\gamma_i$ can either be applied on the CPU or absorbed into the subsequent linear projection weights or `SDP BS` per-channel scaling to avoid extra precision loss.

### 3.4 GELU and SwiGLU Activations in FFN

- **GELU**: A standard Transformer FFN ($\text{Linear}_2(\text{GELU}(\text{Linear}_1(X)))$) executes efficiently on NVDLA. After mapping $\text{Linear}_1$ to a $1 \times 1$ convolution, **Fly Mode** routes directly through `SDP LUT` (256-entry piecewise-linear table) to compute GELU and requantize without CPU intervention.
- **SwiGLU**: Modern LLM gated feed-forward networks $\text{SwiGLU}(X) = (\text{SiLU}(X W_{\text{gate}}) \odot (X W_{\text{up}})) W_{\text{down}}$ can likewise stay entirely on NVDLA: two $1 \times 1$ convolutions compute $A = \text{SiLU}(X W_{\text{gate}})$ (fused in Fly Mode with `SDP LUT`) and $B = X W_{\text{up}}$, `SDP EW` in multiply mode (`ALU_OP = MUL`) evaluates $A \odot B$ on-chip or offline, and a final $1 \times 1$ convolution executes $W_{\text{down}}$.

## 4. Heterogeneous Execution Schedule of a Transformer Block

Chaining these operators yields the complete heterogeneous execution schedule of a Transformer block across NVDLA and the CPU. As shown below, compute-intensive projections, attention dot products, and FFNs execute on NVDLA with all activations and residual additions fused via `SDP`, while the CPU handles only low-FLOP LayerNorm, dynamic $K/V$ repacking, and Softmax.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 236" width="920" height="236" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-op4" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="892" height="96" rx="8" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="26" y="36" font-size="11.5" font-weight="600" fill="#3b82f6">NVDLA Hardware Swimlane (CMAC + SDP Fly Mode)</text>
  <rect x="14" y="124" width="892" height="96" rx="8" fill="rgba(239,68,68,0.04)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="26" y="144" font-size="11.5" font-weight="600" fill="#ef4444">CPU Coprocessor Swimlane (Reductions + Dynamic Repack + D-Cache Sync)</text>
  <rect x="26" y="156" width="84" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="68" y="176" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LayerNorm 1</text>
  <text x="68" y="192" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">μ, σ² + Clean</text>
  <rect x="122" y="48" width="96" height="48" rx="5" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="170" y="69" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">Packed QKV</text>
  <text x="170" y="85" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">1×1 Conv</text>
  <rect x="230" y="156" width="88" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="274" y="176" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Repack K, V</text>
  <text x="274" y="192" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">→ Weight Cube</text>
  <rect x="330" y="48" width="96" height="48" rx="5" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="378" y="69" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">QKᵀ + Mask</text>
  <text x="378" y="85" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">CMAC + SDP</text>
  <rect x="438" y="156" width="84" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="480" y="176" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Softmax</text>
  <text x="480" y="192" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">exp_lut fixed</text>
  <rect x="534" y="48" width="114" height="48" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.2"/>
  <text x="591" y="69" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">PV → OutProj</text>
  <text x="591" y="85" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">+ Res1 (SDP EW)</text>
  <rect x="660" y="156" width="84" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="702" y="176" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LayerNorm 2</text>
  <text x="702" y="192" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">μ, σ² + Clean</text>
  <rect x="756" y="48" width="136" height="48" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.2"/>
  <text x="824" y="69" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">FFN1(GELU) → FFN2</text>
  <text x="824" y="85" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">LUT + Res2 (SDP EW)</text>
  <path d="M 110 179 L 116 179 L 116 72 L 120 72" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 218 72 L 224 72 L 224 179 L 228 179" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 318 179 L 324 179 L 324 72 L 328 72" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 426 72 L 432 72 L 432 179 L 436 179" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 522 179 L 528 179 L 528 72 L 532 72" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 648 72 L 654 72 L 654 179 L 658 179" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 744 179 L 750 179 L 750 72 L 754 72" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
</svg>
</div>

At the driver level, fused operators can be dispatched via unified operator descriptors bundling convolution parameters, LUT tables, and residual skip paths. The C snippet below shows descriptor configuration for a two-layer fused FFN (`Linear1 + GELU(LUT)` and `Linear2 + Residual Add`):

```c
struct nvdla_ffn_desc {
    uint32_t seq_len;       /* Sequence length S, mapped to spatial grid (H, W) */
    uint32_t d_model;       /* Hidden dimension D, mapped to channel count C */
    uint32_t d_ff;          /* FFN intermediate dimension, mapped to kernel count K */
    uint64_t x_addr;        /* LayerNorm2 output address (Feature Cube) */
    uint64_t res_addr;      /* Residual skip-connection input address (Feature Cube) */
    uint64_t w1_addr;       /* FFN1 weight address (Weight Cube) */
    uint64_t w2_addr;       /* FFN2 weight address (Weight Cube) */
    uint64_t mid_addr;      /* FFN1 intermediate activation address (Tensor Arena) */
    uint64_t out_addr;      /* Final block output address */
};

int nvdla_submit_ffn_block(struct nvdla_ctx *ctx, const struct nvdla_ffn_desc *d)
{
    struct nvdla_conv_op op1 = {0}, op2 = {0};

    /* 1. FFN1: [S, D] x [D, d_ff] -> 1x1 Conv + SDP Fly Mode (GELU LUT) */
    nvdla_fold_m_to_hw(d->seq_len, &op1.in_h, &op1.in_w);
    op1.in_c       = d->d_model;
    op1.out_c      = d->d_ff;
    op1.kernel_h   = 1;
    op1.kernel_w   = 1;
    op1.src_addr   = d->x_addr;
    op1.wt_addr    = d->w1_addr;
    op1.dst_addr   = d->mid_addr;
    op1.sdp_fly    = true;
    op1.sdp_lut_en = true;                 /* Enable 256-entry GELU lookup table */
    op1.sdp_ew_en  = false;

    /* 2. FFN2: [S, d_ff] x [d_ff, D] + Residual -> 1x1 Conv + SDP EW ADD */
    op2.in_h       = op1.in_h;
    op2.in_w       = op1.in_w;
    op2.in_c       = d->d_ff;
    op2.out_c      = d->d_model;
    op2.kernel_h   = 1;
    op2.kernel_w   = 1;
    op2.src_addr   = d->mid_addr;
    op2.wt_addr    = d->w2_addr;
    op2.dst_addr   = d->out_addr;
    op2.sdp_fly    = true;
    op2.sdp_lut_en = false;
    op2.sdp_ew_en  = true;                 /* Enable EW residual addition fusion */
    op2.sdp_ew_op  = NVDLA_SDP_EW_ADD;
    op2.ew_addr    = d->res_addr;

    /* Encode into a single Command List to minimize CPU interrupt overhead */
    return nvdla_submit_cmd_chain(ctx, &op1, &op2);
}
```

## 5. Software Programmability Boundaries and Hardware Primitive Evolution

The mapping exercises above establish a clear architectural boundary: NVDLA lacks a general-purpose ISA, scalar/vector register files, and arbitrary control-flow branching, so it cannot execute arbitrary new kernels natively like a GPU (e.g., CUDA). Post-tapeout silicon provides a fixed set of primitives; whether software can "implement" an operator depends strictly on whether its mathematical semantics reduce to those primitives, falling into three categories:

1. **Software-composable operators (no hardware changes required)**: Any operator decomposable into dot products, 256-entry piecewise-linear lookup tables, elementwise add/sub/mul, and window pooling can be mapped purely in software by the compiler and driver. Examples include mapping linear projections and dynamic matrix multiplications to $1 \times 1$ convolutions, reloading `SDP LUT` entries to support arbitrary univariate smooth activations (SiLU, GELU, Sigmoid, Tanh, Mish), and combining `1×1 Conv + LUT + EW` for SwiGLU and residual fusion.
2. **Hardware capability blind spots (mandatory CPU or coprocessor fallback)**: Operators involving cross-pixel/cross-channel global statistical reductions (e.g., row-wise max/exp-sum in `Softmax`, mean/variance in `LayerNorm` / `RMSNorm`) or irregular dynamic indexed memory access (e.g., `NMS`, `TopK`, `Gather/Scatter`, dynamic `K/V` `Feature Cube → Weight Cube` transpose repacking) cannot close inside NVDLA via register configuration alone due to the lack of reduction circuits and gather/scatter DMA, requiring fallback to a CPU or external coprocessor.
3. **Hardware extensions in modern NPUs**: To overcome frequent CPU fallbacks on Transformers and emerging operators, newer NPUs adopt two design strategies at RTL stage: either adding dedicated hardwired auxiliary blocks in the datapath (such as hardware transpose DMA or dedicated `Softmax`/`LayerNorm` engines), or adopting a **Cube (matrix array) + programmable Vector (general SIMD vector core)** dual-engine architecture—keeping a `CMAC`-like matrix array for dense MACs while integrating an ISA-programmable vector processor on-chip so new normalizations, positional encodings (such as RoPE), and custom activations run via on-chip microcode without bouncing back to the host CPU and flushing D-Cache.

### 5.1 Hardware Extension Paths: Hardwired Reduction Bypass vs. Cube + Vector Dual Engine

Eliminating CPU fallbacks for Transformer reductions on an NVDLA-derived RTL design corresponds to two microarchitectural paths (shown below):

- **Path A (local hardwired extension)**: Add a streaming reduction bypass (`Reduction Unit`) and a small row buffer (`Row SRAM`, sized for a single row of sequence length $S$ or hidden dimension $D$) inside `SDP`. Pass 1 computes row maximum $z_{\max}$, exponential sum $\sum \exp$, or sum of squares $\sum x_i^2$; Pass 2 reads the row back from on-chip `Row SRAM` and uses existing `SDP` LUT and multipliers to emit the normalized result without touching off-chip DRAM.
- **Path B (tightly coupled Cube + Vector dual engine)**: Retain `CMAC + CACC` as a high-density matrix engine (Cube) and attach a programmable SIMD vector core (VPU) to the opposite port of a shared on-chip SRAM (Shared Buffer). Intermediate activations from Cube stay resident in shared SRAM while the VPU executes `Softmax`, `RMSNorm`, `RoPE`, or dynamic `K/V` repacking in place before handing back to Cube, completely eliminating CPU synchronization and D-Cache coherency overhead.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 292" width="920" height="292" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-op5" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-op5-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-op5-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="436" height="264" rx="8" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="232" y="36" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">Path A: Hardwired Reduction Bypass in NVDLA SDP (Minimal Area)</text>
  <rect x="28" y="54" width="92" height="50" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="74" y="76" text-anchor="middle" font-size="11" font-weight="600" fill="#3b82f6">CACC / RDMA</text>
  <text x="74" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Stream x_i</text>
  <rect x="150" y="54" width="136" height="50" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="218" y="75" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Orig SDP Pipe</text>
  <text x="218" y="91" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">BS → BN → LUT → CVT</text>
  <rect x="316" y="54" width="118" height="50" rx="5" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="375" y="76" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">SDP Output</text>
  <text x="375" y="92" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Write int8</text>
  <rect x="150" y="138" width="136" height="60" rx="6" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.4"/>
  <text x="218" y="160" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">New: Reduction Unit</text>
  <text x="218" y="176" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">MAX / SUM / SUM_SQ</text>
  <text x="218" y="190" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Pass 1 stream stats</text>
  <rect x="316" y="138" width="118" height="60" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.3"/>
  <text x="375" y="160" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">New: Row SRAM</text>
  <text x="375" y="176" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Row buf (4~16 KB)</text>
  <text x="375" y="190" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Pass 2 in-place read</text>
  <rect x="28" y="218" width="406" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="231" y="237" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Pro: Minimal area overhead; closes Softmax / RMSNorm loop</text>
  <text x="231" y="253" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Con: Still fixed-mode; cannot cover arbitrary future ops</text>
  <line x1="120" y1="79" x2="148" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op5)"/>
  <line x1="286" y1="79" x2="314" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op5)"/>
  <path d="M 134 79 L 134 168 L 148 168" fill="none" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-op5-g)"/>
  <line x1="286" y1="168" x2="314" y2="168" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-op5-g)"/>
  <path d="M 375 138 L 375 120 L 218 120 L 218 106" fill="none" stroke="#d97706" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-op5)"/>
  <rect x="468" y="14" width="438" height="264" rx="8" fill="rgba(139,92,246,0.04)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="687" y="36" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">Path B: Dual-Engine Cube (CMAC) + Programmable Vector (VPU)</text>
  <rect x="486" y="54" width="150" height="84" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="561" y="78" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Cube Engine</text>
  <text x="561" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">CMAC + CACC Array</text>
  <text x="561" y="114" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Conv / GEMM / QKᵀ</text>
  <text x="561" y="129" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">90%+ dense MAC compute</text>
  <rect x="738" y="54" width="150" height="84" rx="6" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="813" y="78" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">Vector Engine (VPU)</text>
  <text x="813" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">General SIMD Core</text>
  <text x="813" y="114" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">SW microcode for new ops</text>
  <text x="813" y="129" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Softmax / Norm / RoPE / Pack</text>
  <rect x="526" y="156" width="322" height="46" rx="6" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1.4"/>
  <text x="687" y="177" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">Shared On-Chip SRAM / Unified Buffer</text>
  <text x="687" y="193" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Cube &amp; VPU exchange via ping-pong banks, zero DRAM</text>
  <rect x="486" y="218" width="402" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="687" y="237" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Pro: Survives algorithm evolution without respin; dense + flexible</text>
  <text x="687" y="253" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Con: Requires VPU ISA, compiler backend &amp; dual-core sync</text>
  <line x1="561" y1="138" x2="561" y2="154" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-op5)"/>
  <line x1="600" y1="156" x2="600" y2="140" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-op5)"/>
  <line x1="774" y1="138" x2="774" y2="154" stroke="#8b5cf6" stroke-width="1.4" marker-end="url(#arr-op5-p)"/>
  <line x1="813" y1="156" x2="813" y2="140" stroke="#8b5cf6" stroke-width="1.4" marker-end="url(#arr-op5-p)"/>
</svg>
</div>

### 5.2 Streaming Reduction Hardware Extension for SDP (Verilog RTL)

Taking Path A as an example, adding a single-cycle streaming reduction module `sdp_reduce_unit` inside NVDLA's `SDP` accelerates `Softmax` (maximum and exponential sum) and `RMSNorm` (sum of squares) directly in hardware. The synthesizable Verilog below illustrates the core state-update logic (processing one `int16` element per cycle; in production it can be unrolled into a parallel reduction tree matching the atomic channel width):

```verilog
`timescale 1ns / 1ps

module sdp_reduce_unit #(
    parameter DATA_W = 16,
    parameter ACC_W  = 40
) (
    input  wire                         clk,
    input  wire                         rst_n,

    // Mode config: 2'b00=MAX (Softmax Pass1), 2'b01=SUM (Softmax Pass2),
    //              2'b10=SUM_SQ (RMSNorm Pass1)
    input  wire [1:0]                   cfg_mode,
    input  wire                         in_pvld,
    input  wire                         in_first,   // First element in row: reset accumulator
    input  wire                         in_last,    // Last element in row: latch output stat
    input  wire signed [DATA_W-1:0]     in_data,

    output reg                          out_pvld,
    output reg  signed [ACC_W-1:0]      out_stat    // Outputs max / sum / sum_sq
);

    localparam [1:0] MODE_MAX    = 2'b00;
    localparam [1:0] MODE_SUM    = 2'b01;
    localparam [1:0] MODE_SUM_SQ = 2'b10;

    // Stage 1: Preprocess input according to mode (square or sign-extend)
    reg                         st1_pvld;
    reg                         st1_first;
    reg                         st1_last;
    reg [1:0]                   st1_mode;
    reg signed [2*DATA_W-1:0]   st1_val;

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            st1_pvld  <= 1'b0;
            st1_first <= 1'b0;
            st1_last  <= 1'b0;
            st1_mode  <= 2'b00;
            st1_val   <= {(2*DATA_W){1'b0}};
        end else begin
            st1_pvld  <= in_pvld;
            st1_first <= in_first;
            st1_last  <= in_last;
            st1_mode  <= cfg_mode;
            if (in_pvld) begin
                if (cfg_mode == MODE_SUM_SQ)
                    st1_val <= in_data * in_data;
                else
                    st1_val <= {{DATA_W{in_data[DATA_W-1]}}, in_data};
            end
        end
    end

    // Stage 2: Cross-cycle row-level reduction accumulator
    reg  signed [ACC_W-1:0] acc_reg;
    wire signed [ACC_W-1:0] st1_ext = {{(ACC_W-2*DATA_W){st1_val[2*DATA_W-1]}}, st1_val};
    reg  signed [ACC_W-1:0] next_acc;

    always @(*) begin
        if (st1_first) begin
            next_acc = st1_ext;
        end else begin
            case (st1_mode)
                MODE_MAX:    next_acc = (st1_ext > acc_reg) ? st1_ext : acc_reg;
                MODE_SUM,
                MODE_SUM_SQ: next_acc = acc_reg + st1_ext;
                default:     next_acc = acc_reg;
            endcase
        end
    end

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            acc_reg  <= {ACC_W{1'b0}};
            out_pvld <= 1'b0;
            out_stat <= {ACC_W{1'b0}};
        end else begin
            out_pvld <= st1_pvld & st1_last;
            if (st1_pvld) begin
                acc_reg <= next_acc;
                if (st1_last)
                    out_stat <= next_acc;
            end
        end
    end

endmodule
```

When integrated into `SDP`, `out_stat` (such as $\sum x_i^2$ from `RMSNorm`) simply feeds the existing `SDP LUT` to compute $1/\sqrt{\text{mean} + \epsilon}$; Pass 2 then reads the row back from `Row SRAM` and multiplies by this scalar factor to complete normalization entirely inside hardware.

### 5.3 On-Chip Microcode Example Under the Cube + Vector Dual-Engine Model

Unlike Path A, which adds dedicated state machines per reduction mode, Path B (Cube + programmable Vector core) only requires general-purpose SIMD vector instructions (vector load, FMA, horizontal reduction `vredsum`, reciprocal square root `vrsqrt`, and scaled store). Implementing `RMSNorm` then requires zero RTL changes—only vector microcode executing in place on shared on-chip SRAM (`ub_x` / `ub_y`):

```c
/* Runs on the on-chip Vector Engine (VPU); assumes vector width VL = 16 fp16/int16 elements */
void vpu_rmsnorm_row(const int16_t *ub_x, const int16_t *ub_gamma,
                     int16_t *ub_y, uint32_t d_model, float inv_d, float eps)
{
    vfloat32_t v_sq_acc = vdup_f32(0.0f);

    /* Pass 1: Vectorized sum of squares in on-chip SRAM, zero DRAM traffic */
    for (uint32_t i = 0; i < d_model; i += 16) {
        vfloat32_t vx = vcvt_s16_f32(vload_ub_s16(ub_x + i));
        v_sq_acc = vfma_f32(v_sq_acc, vx, vx);      /* v_sq_acc += vx * vx */
    }
    float mean_sq = vredsum_f32(v_sq_acc) * inv_d;  /* Hardware horizontal reduction sum */
    vfloat32_t v_inv_rms = vdup_f32(vrsqrt_f32(mean_sq + eps));

    /* Pass 2: Multiply by inv_rms and affine gamma; write back to shared SRAM for next Cube layer */
    for (uint32_t i = 0; i < d_model; i += 16) {
        vfloat32_t vx = vcvt_s16_f32(vload_ub_s16(ub_x + i));
        vfloat32_t vg = vcvt_s16_f32(vload_ub_s16(ub_gamma + i));
        vfloat32_t vy = vmul_f32(vmul_f32(vx, v_inv_rms), vg);
        vstore_ub_s16(ub_y + i, vcvt_f32_s16_sat(vy));
    }
}
```

When rotary position embeddings (RoPE), novel sparse attention variants, or dynamic gating operators emerge, a Path B NPU supports them on-chip simply by updating compiler-generated VPU microcode—explaining why modern AI accelerators have broadly converged on a "fixed matrix core + programmable vector core" architecture.

## 6. Engineering Trade-Offs and Performance Constraints in Operator Deployment

Deploying these CNN and Transformer operators on physical silicon exposes three hardware constraints that govern end-to-end throughput and accuracy:

1. **Dimension alignment and atomic granularity**: Transformer per-head dimensions $d_k$ (typically 32 or 64) and hidden dimensions $D$ are natural multiples of $C_{\text{atom}}$, yielding high `CMAC` spatial utilization in linear projections and FFNs. However, when a Vision Transformer (ViT) patch embedding layer or sequence length $S$ (such as $S = 197$ with a `[CLS]` token) is not divisible by the hardware alignment granularity, padding up to a multiple of 16 or 32 substantially simplifies tiling logic and avoids inefficient tail tiles.
2. **Heterogeneous synchronization and cache coherency overhead**: Within a Transformer block, `LayerNorm`, `Repack`, and `Softmax` repeatedly transfer buffer ownership between the CPU and NVDLA. Because NVDLA DMA accesses physical DRAM directly while bypassing the CPU D-Cache, every CPU–NPU boundary requires exact-range `Clean` or `Invalidate` operations. Batching consecutive NPU-only operators (such as `PV → OutProj + Res1` or `FFN1(GELU) → FFN2 + Res2`) into single Command List submissions is critical to curbing system scheduling latency.
3. **Activation outliers and quantization sensitivity**: Compared with CNNs, Transformer `LayerNorm` outputs and `FFN` intermediate activations frequently exhibit pronounced channel-wise outliers. On an `int8`-only NVDLA configuration, applying per-channel quantization to weights combined with offline SmoothQuant calibration—migrating activation dynamic range into the weights—effectively suppresses accuracy degradation without altering the underlying hardware mapping.
