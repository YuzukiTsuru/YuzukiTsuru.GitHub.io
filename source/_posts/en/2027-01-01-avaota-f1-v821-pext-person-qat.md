---
title: 'PExtPersonNet: Hardware-Aware QAT Person Detection for Allwinner V821'
date: 2027-01-01 17:30:00
mathjax: true
tags: [Allwinner, V821, RISC-V, Andes, P-Extension, QAT, RepVGG, Person-Detection, Avaota-F1]
---

### Abstract

Deploying real-time object detectors on low-power edge SoCs without a dedicated NPU requires co-designing network topology, quantization arithmetic, and low-level SIMD memory access. Targeting the Allwinner V821B (single-core Andes A27L2 with RISC-V P-Extension `p0p5`, 64 MiB DDR2), we present `PExtPersonNet-320x192`, a hardware-aware single-class person detector built exclusively from 16-channel-aligned standard convolutions. By combining RepVGG-style three-branch structural re-parameterization (`RepConv`), globally bounded $\mathrm{ReLU6}$ activations, and masked straight-through estimator Quantization-Aware Training (Masked-STE QAT) bit-aligned with our C runtime (`ops_pext.c`), the network eliminates depthwise bottlenecks, supports zero-copy multi-scale concatenation, and folds all training branches into a single-path inference graph. On the full 5,000-image COCO 2017 `val2017` benchmark, our pure-COCO baseline `v1` achieves $50.95\%$ INT8 $\mathrm{AP}_{50}$, while our seven-dataset IPC-hardened `v2.1` achieves $50.05\%$ INT8 $\mathrm{AP}_{50}$ with $0.00\%$ quantization drop relative to FP32. Evaluated natively on Avaota F1 silicon across 898 surveillance frames, `PExtPersonNet-320x192 v2.1` requires $362.4\ \text{KiB}$ of INT8 weights ($399.3\ \text{KiB}$ `.pnn`) and runs in $132.36\ \text{ms}$ ($7.56\ \text{FPS}$, $1564\ \text{KiB}$ RSS) on our initial $2\times 2$ C kernel. Upgrading the runtime with a hand-scheduled zero-spill $4\times 4$ RV32 P-Extension assembly micro-kernel, pure integer `kmmac.u`/`sra.u`/`sclip32`/`insb` requantization, and L1-hot dynamic tiling further accelerates the exact same weights—with zero retraining and zero accuracy loss—to **$78.41\ \text{ms}$ ($12.75\ \text{FPS}$, $1820.2\ \text{MMAC/s}$, $1988\ \text{KiB}$ RSS)**, $2.04\times$ faster than Allwinner's closed-source `pdet_320x192` ($160.28\ \text{ms}$). Under live $1280\times 720@15\ \text{FPS}$ 1/8-stride UVC streaming, pure AI thread CPU drops from $30.8\%$ (Factory) to **$16.2\%$** ($-47.4\%$), while maintaining $3.4\times\text{–}3.9\times$ higher unseen nighttime recall and $0.0\%$ empty-scene false positives across 438 IPC frames (vs. $9.4\%$ Factory).

---

# 1. Introduction

Low-cost IP cameras (IPCs) and battery-powered visual edge nodes frequently operate on NPU-less SoCs such as the Allwinner V821B, where neural inference shares a single-core 32-bit RISC-V CPU (Andes A27L2 with Packed-SIMD P-Extension `p0p5`) and $64\ \text{MiB}$ of DDR2 with the ISP and video encoder. Directly deploying mainstream lightweight detectors (e.g., MobileNet-SSD, YOLOv5n) on such hardware exposes two structural mismatches:

1. **Operator Arithmetic Intensity Mismatch**: Depthwise separable convolutions minimize theoretical MACs, yet their low arithmetic intensity saturates memory bandwidth on single-core processors with small caches, running slower than compact standard $3\times 3$ convolutions.
2. **Multi-Scale Fusion and Quantization Mismatch**: FPN/PANet necks combine unbounded activations (e.g., $\mathrm{SiLU}$) with repeated cross-scale `Concat` operations, amplifying post-training quantization (PTQ) outlier distortion and imposing rescaling overhead at every concatenation boundary.

Co-designed around the V821B `smaqa` (4-way `int8 × int8 → int32` accumulate) pipeline, `PExtPersonNet-320x192` makes three contributions:

- **Hardware-Aware Architecture**: Guided by operator-level profiling on Avaota F1, we remove depthwise convolutions and runtime residual skips, constrain all hidden widths to multiples of 16 ($C \equiv 0 \pmod{16}$), and enforce global $\mathrm{ReLU6}\ [0,6]$ activations, fitting weights ($362.4\ \text{KiB}$) and the static activation arena ($480.0\ \text{KiB}$) under $1\ \text{MiB}$.
- **Re-Parameterized Masked-STE QAT**: We algebraically fold 13 three-branch `RepConv` blocks before QAT and introduce interval-masked STE gradients for $\mathrm{ReLU6}$ with offline zero-point bias absorption and 1024-entry LUT epilogues, yielding $0.00\%$ INT8 accuracy drop and bit-exact equivalence ($0 / 20160$ diff bytes) between P-Extension and scalar C backends.
- **Multi-Domain Surveillance Adaptation & On-Board Evaluation**: We construct a 162,729-sample/epoch training mixture across seven public and real IPC datasets with synthetic 850 nm near-IR degradation, and report 100% on-board Avaota F1 evaluations across 898 surveillance frames plus public COCO `val2017` and LLVIP benchmarks.

---

# 2. Hardware-Aware Architectural Co-Design

### 2.1 Arithmetic Intensity under Andes `smaqa`

Let $P = H_{\text{out}} W_{\text{out}}$ denote the spatial output size, with reduction dimensions $K_{\text{std}} = k_h k_w C_{\text{in}}$ and $K_{\text{dw}} = k_h k_w$ for standard and depthwise convolutions, respectively. Under a $2\times 2$-blocked, $4\times$-unrolled `smaqa` micro-kernel executing four 8-bit MACs per instruction, the arithmetic intensities (MACs per byte transferred) follow:

$$I_{\text{std}} = \frac{P \cdot C_{\text{out}} \cdot k_h k_w C_{\text{in}}}{P \cdot k_h k_w C_{\text{in}} + C_{\text{out}} \cdot k_h k_w C_{\text{in}} + P \cdot C_{\text{out}}} \approx \mathcal{O}\!\left(\min(P, C_{\text{out}})\right), \qquad I_{\text{dw}} = \frac{k_h k_w}{2 + \frac{k_h k_w}{P}} \le \frac{9}{2}$$

Empirical profiling on Avaota F1 confirms that standard $3\times 3$ and $1\times 1$ convolutions with $K_{\text{std}} \equiv 0 \pmod{16}$ sustain $1.24\text{–}1.27\ \text{GMAC/s}$ ($5.6\times\text{–}6.0\times$ over RV32IMAFDC scalar), whereas depthwise $3\times 3$ achieves only $2.87\times$ speedup even with `kmabb`/`kmatt` vectorization, pulling MobileNetV2 down to $676.5\ \text{MMAC/s}$. We therefore enforce four architectural constraints: (i) standard convolutions only, (ii) hidden widths $C \in \{16, 32, 48, 64\}$ eliminating scalar tail loops, (iii) branchless inference via RepVGG folding [1], and (iv) uniform $\mathrm{ReLU6}$ quantization grids $(s_a, z_a) = (\frac{6}{255}, -128)$ across all 24 hidden layers.

### 2.2 Macro-Architecture and Compute Breakdown

`PExtPersonNet-320x192` combines a RepVGG/YOLOv6 single-path backbone [1, 3], a YOLOv5 SPPF + FPN/PANet bidirectional neck [2], and MobileNetV2 bounded $\mathrm{ReLU6}$ activations [4]. After folding all 13 `RepConv` blocks, the deployed graph comprises 27 standard convolutions, 3 $5\times 5$ max-pools, 2 nearest-neighbor $2\times$ upsamples, and 5 zero-copy concatenations (37 ops, 38 tensors).

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 940 330" width="940" height="330" style="width: 100%; max-width: 940px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-arch-en-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-arch-en-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-arch-en-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
    <marker id="arr-arch-en-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <text x="470" y="22" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Fig. 1: Fused PExtPersonNet-320×192 Inference Graph (362.4 KiB Weights · 142.73 MMACs · 480 KiB Arena)</text>
  <rect x="14" y="42" width="106" height="62" rx="7" fill="var(--endspace-bg-primary, #ffffff)" stroke="#64748b" stroke-width="1.3"/>
  <text x="67" y="65" text-anchor="middle" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Input</text>
  <text x="67" y="81" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">320×192×3</text>
  <text x="67" y="96" text-anchor="middle" font-size="8.5" fill="#64748b">C_pad=4 · s=1/255</text>
  <line x1="120" y1="73" x2="146" y2="73" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-arch-en-b)"/>
  <rect x="150" y="42" width="118" height="62" rx="7" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="209" y="63" text-anchor="middle" font-size="10.2" font-weight="700" fill="#3b82f6">Stem + Stage 1</text>
  <text x="209" y="79" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">3×3 s2 (16) → Rep s2 (32)</text>
  <text x="209" y="94" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">1×1 (32) → 80×48×32</text>
  <line x1="268" y1="73" x2="294" y2="73" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-arch-en-b)"/>
  <rect x="298" y="42" width="132" height="62" rx="7" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="364" y="63" text-anchor="middle" font-size="10.2" font-weight="700" fill="#3b82f6">Stage 2 (P3)</text>
  <text x="364" y="79" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Rep s2 + 2×Rep (48)</text>
  <text x="364" y="94" text-anchor="middle" font-size="8.6" font-weight="600" fill="#3b82f6">40×24×48 (53.1M)</text>
  <line x1="430" y1="73" x2="456" y2="73" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-arch-en-b)"/>
  <rect x="460" y="42" width="132" height="62" rx="7" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="526" y="63" text-anchor="middle" font-size="10.2" font-weight="700" fill="#3b82f6">Stage 3 (P4)</text>
  <text x="526" y="79" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Rep s2 + 2×Rep (64)</text>
  <text x="526" y="94" text-anchor="middle" font-size="8.6" font-weight="600" fill="#3b82f6">20×12×64 (24.3M)</text>
  <line x1="592" y1="73" x2="618" y2="73" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-arch-en-b)"/>
  <rect x="622" y="42" width="142" height="62" rx="7" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="693" y="63" text-anchor="middle" font-size="10.2" font-weight="700" fill="#8b5cf6">Stage 4 + SPPF (P5)</text>
  <text x="693" y="79" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">2×Rep (64) + 3×MP5</text>
  <text x="693" y="94" text-anchor="middle" font-size="8.6" font-weight="600" fill="#8b5cf6">10×6×64 → p5_lat (48)</text>
  <line x1="693" y1="104" x2="693" y2="140" stroke="#8b5cf6" stroke-width="1.5" marker-end="url(#arr-arch-en-p)"/>
  <rect x="622" y="144" width="142" height="58" rx="7" fill="rgba(245,158,11,0.10)" stroke="#f59e0b" stroke-width="1.3"/>
  <text x="693" y="165" text-anchor="middle" font-size="10" font-weight="700" fill="#d97706">P5 Lateral (48)</text>
  <text x="693" y="181" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">10×6×48 · Up2×→20×12</text>
  <text x="693" y="195" text-anchor="middle" font-size="8.3" fill="var(--endspace-text-secondary, #52525b)">Zero-copy Concat</text>
  <line x1="622" y1="173" x2="596" y2="173" stroke="#f59e0b" stroke-width="1.5" marker-end="url(#arr-arch-en-o)"/>
  <line x1="526" y1="104" x2="526" y2="140" stroke="#3b82f6" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-arch-en-b)"/>
  <rect x="460" y="144" width="132" height="58" rx="7" fill="rgba(245,158,11,0.12)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="526" y="165" text-anchor="middle" font-size="10" font-weight="700" fill="#d97706">FPN P4 (p4_td)</text>
  <text x="526" y="181" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">Cat(112)→1×1→Rep(48)</text>
  <text x="526" y="195" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-secondary, #52525b)">20×12×48 · Up2×→40×24</text>
  <line x1="460" y1="173" x2="434" y2="173" stroke="#f59e0b" stroke-width="1.5" marker-end="url(#arr-arch-en-o)"/>
  <line x1="364" y1="104" x2="364" y2="140" stroke="#3b82f6" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-arch-en-b)"/>
  <rect x="298" y="144" width="132" height="58" rx="7" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="364" y="165" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">FPN P3 (p3_out)</text>
  <text x="364" y="181" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">Cat(96)→1×1→Rep(32)</text>
  <text x="364" y="195" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-secondary, #52525b)">40×24×32</text>
  <line x1="364" y1="202" x2="364" y2="236" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-arch-en-g)"/>
  <path d="M 412 202 L 412 222 L 456 222 L 456 258" fill="none" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-arch-en-g)"/>
  <line x1="526" y1="202" x2="526" y2="236" stroke="#f59e0b" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-arch-en-o)"/>
  <rect x="298" y="240" width="132" height="54" rx="7" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#10b981" stroke-width="1.4"/>
  <text x="364" y="261" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">Head P3 (1×1→15)</text>
  <text x="364" y="277" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">40×24×3A · Small Persons</text>
  <text x="364" y="290" text-anchor="middle" font-size="8.2" fill="#10b981">[7×16, 13×32, 22×54]</text>
  <rect x="460" y="240" width="132" height="54" rx="7" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="526" y="260" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">PAN P4 → Head P4</text>
  <text x="526" y="276" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">p3_dn+Cat(80)→Rep(48)</text>
  <text x="526" y="289" text-anchor="middle" font-size="8.2" fill="#10b981">20×12×15 [24×64..64×132]</text>
  <line x1="592" y1="267" x2="618" y2="267" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-arch-en-g)"/>
  <line x1="693" y1="202" x2="693" y2="236" stroke="#f59e0b" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-arch-en-o)"/>
  <rect x="622" y="240" width="142" height="54" rx="7" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="693" y="260" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">PAN P5 → Head P5</text>
  <text x="693" y="276" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">p4_dn+Cat(96)→Rep(48)</text>
  <text x="693" y="289" text-anchor="middle" font-size="8.2" fill="#10b981">10×6×15 [68×148..190×184]</text>
  <line x1="764" y1="267" x2="796" y2="267" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-arch-en-g)"/>
  <rect x="800" y="144" width="126" height="150" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.4"/>
  <text x="863" y="170" text-anchor="middle" font-size="10.2" font-weight="700" fill="#10b981">Person Decoder</text>
  <text x="863" y="191" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">3,780 anchor cells</text>
  <text x="863" y="209" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">5-dim [tx,ty,tw,th,obj]</text>
  <text x="863" y="227" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Dequant + Sigmoid</text>
  <text x="863" y="245" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">NMS (IoU 0.45)</text>
  <text x="863" y="271" text-anchor="middle" font-size="9.2" font-weight="700" fill="#3b82f6">0.25 ms decode</text>
  <text x="470" y="318" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">All 24 hidden convolutions use ReLU6 [0, 6] (shared scale=6/255, zp=-128) and widths divisible by 16 (16/32/48/64).</text>
</svg>
</div>

**Table 1: Stage-wise parameter and MAC breakdown of `PExtPersonNet-320x192` (with 4-channel runtime `Cin_pad` alignment).**

| Stage | Layers | Output ($W\times H\times C$) | Fused Params | MACs (M) | Share |
| --- | --- | --- | ---: | ---: | ---: |
| Stem + Stage 1 | `stem`, `s1_a`(Rep), `s1_b`(1×1) | $80\times 48\times 32$ | 6,144 | 30.47 | $21.3\%$ |
| Stage 2 (P3) | `s2_a`(Rep s2), `s2_b`(Rep), `s2_c`(Rep) | $40\times 24\times 48$ | 55,440 | 53.09 | $37.2\%$ |
| Stage 3 (P4) | `s3_a`(Rep s2), `s3_b`(Rep), `s3_c`(Rep) | $20\times 12\times 64$ | 101,568 | 24.34 | $17.1\%$ |
| Stage 4 + SPPF (P5) | `s4_a`(Rep s2), `s4_b`(Rep), `sppf` | $10\times 6\times 64$ | 84,192 | 5.03 | $3.5\%$ |
| FPN Top-Down | `p5_lat`, `p4_td_1/2`, `p3_td_1/2` | $40\times 24\times 32$ | 41,680 | 18.25 | $12.8\%$ |
| PANet Bottom-Up | `p3_down`, `p4_bu_1/2`, `p4_down`, `p5_bu_1/2` | $10\times 6\times 48$ | 80,144 | 10.87 | $7.6\%$ |
| 3-Scale Heads | `head_p3`, `head_p4`, `head_p5` ($1\times 1\to 15$) | $40\times 24 / 20\times 12 / 10\times 6$ | 1,965 | 0.67 | $0.5\%$ |
| **Total** | **27 Convs (13 fused RepConv)** | — | **371,133 ($362.4\ \text{KiB}$)** | **142.73** | **$100.0\%$** |

---

# 3. Structural Re-Parameterization and Hardware-Aligned QAT

### 3.1 Algebraic `RepConv` Folding

During Stage 1 FP32 training, 13 core $3\times 3$ blocks are parameterized with three parallel branches:

$$\mathbf{y} = \mathrm{ReLU6}\!\Big(\mathrm{BN}_3(\mathbf{W}_3 * \mathbf{x}) + \mathrm{BN}_1(\mathbf{W}_1 * \mathbf{x}) + \mathrm{BN}_{\text{id}}(\mathbf{x})\Big)$$

with the identity branch omitted whenever $C_{\text{in}} \neq C_{\text{out}}$ or stride $s > 1$. Prior to QAT, each branch absorbs its BatchNorm statistics $(\mu_c, \sigma_c^2, \gamma_c, \beta_c)$:

$$\mathbf{W}'_c = \frac{\gamma_c}{\sqrt{\sigma_c^2 + \varepsilon}}\,\mathbf{W}_c, \qquad b'_c = \beta_c - \frac{\gamma_c \mu_c}{\sqrt{\sigma_c^2 + \varepsilon}}$$

Zero-padding the $1\times 1$ and identity Dirac kernels to $3\times 3$ yields a single equivalent biased convolution:

$$\mathbf{W}_{\text{eq}} = \mathbf{W}'_3 + \mathrm{pad}_{3\times 3}(\mathbf{W}'_1) + \mathbf{W}'_{\text{id}}, \qquad \mathbf{b}_{\text{eq}} = \mathbf{b}'_3 + \mathbf{b}'_1 + \mathbf{b}'_{\text{id}}$$

Numerical verification across all three detection outputs confirms a maximum absolute discrepancy of $1.57\times 10^{-5}$.

### 3.2 Masked-STE QAT Aligned with `.pnn` Integer Arithmetic

To ensure 1:1 equivalence between PyTorch fake quantization and our V821 C runtime (`ops_pext.c`) [5], we apply three quantization formulations:

**1) Per-Channel Symmetric Weight Quantization**: For output channel $c$:

$$s_w^{(c)} = \frac{\max\!\left(\|\mathbf{W}_c\|_\infty,\ 10^{-6}\right)}{127}, \qquad q_w(c) = \mathrm{clip}\!\left(\left\lfloor \frac{\mathbf{W}_c}{s_w^{(c)}} \right\rceil,\ -127,\ 127\right), \qquad \hat{\mathbf{W}}_c = s_w^{(c)} \cdot q_w(c)$$

**2) Bounded $\mathrm{ReLU6}$ Masked Straight-Through Estimator**: All 24 hidden activations share the fixed grid $s_a = \frac{6}{255}, z_a = -128$:

$$\hat{x} = s_a \cdot \left\lfloor \frac{\mathrm{clip}(x, 0, 6)}{s_a} \right\rceil, \qquad \frac{\partial \mathcal{L}}{\partial x} = \frac{\partial \mathcal{L}}{\partial \hat{x}} \cdot \mathbb{I}(0 \le x \le 6)$$

Ablations confirm that omitting the interval indicator $\mathbb{I}(0 \le x \le 6)$ turns all 24 nonlinearities into linear identities in backpropagation, collapsing QAT from $50.32\%$ to $0.01\%$ on epoch 1 once BatchNorm is folded. Combining the masked STE with linear warmup, gradient clipping ($\|\nabla\|_2 \le 2.0$), and EMA ($\tau = 0.995$) eliminates quantization degradation completely.

**3) Zero-Point Bias Absorption & Zero-Copy Concatenation**: Writing quantized inputs as $x = s_x (q_x - z_x)$, the real-valued accumulator for pixel $p$ and output channel $c$ maps directly onto pure `smaqa` dot products plus an offline-folded bias:

$$y_{p,c} = s_x s_w^{(c)} \left(\sum_{k=0}^{K-1} q_x(p, k)\, q_w(c, k)\right) + \tilde{b}_c, \qquad \tilde{b}_c = b_c - s_x z_x s_w^{(c)} \sum_{k=0}^{K-1} q_w(c, k)$$

A 1024-entry lookup table (`fcvt.w.s rne` + `uclip32`) fuses $\mathrm{ReLU6}$ and requantization in a single epilogue. Because every input tensor $A, B$ to all five `Concat` layers satisfies $s_A = s_B = \frac{6}{255}$ and $z_A = z_B = -128$, concatenation reduces to zero-cost memory copy $q_{\text{cat}} = [q_A \,\|\, q_B]$. Detection heads use per-tensor asymmetric quantization clamped to $[\min(x_{\min}, -8.0),\ \max(x_{\max}, 8.0)]$.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 250" width="920" height="250" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-qat-en-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-qat-en-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
    <marker id="arr-qat-en-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="18" width="246" height="214" rx="9" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="137" y="40" text-anchor="middle" font-size="11.2" font-weight="700" fill="#3b82f6">Stage 1: FP32 RepConv Training</text>
  <rect x="28" y="54" width="68" height="72" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6"/>
  <text x="62" y="84" text-anchor="middle" font-size="9.2" font-weight="600" fill="#3b82f6">3×3 Conv</text>
  <text x="62" y="100" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">+ BN</text>
  <rect x="103" y="54" width="68" height="72" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6"/>
  <text x="137" y="84" text-anchor="middle" font-size="9.2" font-weight="600" fill="#8b5cf6">1×1 Conv</text>
  <text x="137" y="100" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">+ BN</text>
  <rect x="178" y="54" width="68" height="72" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981"/>
  <text x="212" y="84" text-anchor="middle" font-size="9.2" font-weight="600" fill="#10b981">Identity</text>
  <text x="212" y="100" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">BN</text>
  <rect x="28" y="140" width="218" height="36" rx="5" fill="rgba(59,130,246,0.10)" stroke="#3b82f6"/>
  <text x="137" y="162" text-anchor="middle" font-size="9.3" font-weight="600" fill="var(--endspace-text-primary, #18181b)">Branch Sum → ReLU6 [0, 6]</text>
  <text x="137" y="196" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">7 Datasets · 162,729 imgs/epoch</text>
  <text x="137" y="213" text-anchor="middle" font-size="9.2" font-weight="700" fill="#3b82f6">v2.1 FP32 AP50 = 50.05%</text>
  <line x1="260" y1="125" x2="300" y2="125" stroke="#f59e0b" stroke-width="1.7" marker-end="url(#arr-qat-en-o)"/>
  <text x="280" y="114" text-anchor="middle" font-size="8.5" font-weight="700" fill="#d97706">Fuse</text>
  <rect x="304" y="18" width="286" height="214" rx="9" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="447" y="40" text-anchor="middle" font-size="11.2" font-weight="700" fill="#d97706">Stage 2: Masked-STE QAT</text>
  <rect x="320" y="54" width="254" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#f59e0b"/>
  <text x="447" y="73" text-anchor="middle" font-size="9.3" font-weight="600" fill="var(--endspace-text-primary, #18181b)">Single 3×3 Conv (W_eq = W3' + pad(W1') + Wid')</text>
  <text x="447" y="89" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-secondary, #52525b)">Max diff 1.57e-05 · Per-Ch Sym INT8</text>
  <rect x="320" y="108" width="254" height="58" rx="5" fill="rgba(245,158,11,0.10)" stroke="#f59e0b"/>
  <text x="447" y="127" text-anchor="middle" font-size="9.3" font-weight="700" fill="#d97706">Bounded ReLU6 Masked-STE FakeQuant</text>
  <text x="447" y="143" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-primary, #18181b)">Fwd: round(clamp(x,0,6) / (6/255)) × (6/255)</text>
  <text x="447" y="158" text-anchor="middle" font-size="8.4" fill="#d97706">Bwd: grad * I(0 &lt;= x &lt;= 6)</text>
  <text x="447" y="191" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">Zero-shot PTQ: 49.70% → 5 Ep QAT</text>
  <text x="447" y="213" text-anchor="middle" font-size="9.3" font-weight="700" fill="#10b981">v2.1 QAT AP50 = 50.05% (0.00% drop)</text>
  <line x1="590" y1="125" x2="628" y2="125" stroke="#10b981" stroke-width="1.7" marker-end="url(#arr-qat-en-g)"/>
  <text x="609" y="114" text-anchor="middle" font-size="8.5" font-weight="700" fill="#10b981">Export</text>
  <rect x="632" y="18" width="274" height="214" rx="9" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#10b981" stroke-width="1.5"/>
  <text x="769" y="40" text-anchor="middle" font-size="11.2" font-weight="700" fill="#10b981">V821 .pnn Runtime (ops_pext.c)</text>
  <rect x="648" y="54" width="242" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981"/>
  <text x="769" y="73" text-anchor="middle" font-size="9.3" font-weight="600" fill="var(--endspace-text-primary, #18181b)">NHWC Weight Pack + zp_in in Bias</text>
  <text x="769" y="89" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-secondary, #52525b)">2×2 blocked 4× unrolled smaqa · zero tail</text>
  <rect x="648" y="108" width="242" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981"/>
  <text x="769" y="127" text-anchor="middle" font-size="9.3" font-weight="600" fill="var(--endspace-text-primary, #18181b)">Unified ReLU6 1024-Entry LUT Epilogue</text>
  <text x="769" y="143" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-secondary, #52525b)">fcvt.w.s rne + uclip32(10) · zero-copy Concat</text>
  <rect x="648" y="162" width="242" height="56" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981"/>
  <text x="769" y="182" text-anchor="middle" font-size="9.8" font-weight="700" fill="#10b981">Avaota F1: 132.36 ms (7.56 FPS)</text>
  <text x="769" y="198" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-primary, #18181b)">399.3 KiB .pnn · VmRSS 1564 KiB</text>
  <text x="769" y="212" text-anchor="middle" font-size="8.4" fill="#10b981">4.98× P-Ext speedup · 0 / 20160 diff bytes</text>
</svg>
</div>

---

# 4. Detection Formulation and Multi-Domain Adaptation

### 4.1 Single-Class Anchor Decoding and Objective

At scales $l \in \{3, 4, 5\}$ (strides $s_l \in \{8, 16, 32\}$, grids $40\times 24,\ 20\times 12,\ 10\times 6$), each cell predicts 3 portrait-aspect person anchors with 5 attributes $(t_x, t_y, t_w, t_h, t_o)$ (15 channels/scale, 3,780 total proposals), removing multi-class classification heads:

$$b_x = \big(2\sigma(t_x) - 0.5 + g_x\big)\cdot s_l, \qquad b_y = \big(2\sigma(t_y) - 0.5 + g_y\big)\cdot s_l$$

$$b_w = \big(2\sigma(t_w)\big)^2 p_w, \qquad b_h = \big(2\sigma(t_h)\big)^2 p_h, \qquad p_{\text{obj}} = \sigma(t_o)$$

The composite training loss combines CIoU box regression and IoU-weighted objectness binary cross-entropy:

$$\mathcal{L} = \lambda_{\text{box}} \frac{1}{N_{\text{pos}}} \sum_{i \in \mathcal{P}} \Big(1 - \mathrm{CIoU}(\hat{\mathbf{b}}_i, \mathbf{b}_i)\Big) + \sum_{l \in \{3,4,5\}} \lambda_l\, \mathcal{L}_{\text{BCE}}\!\left(\sigma(t_o^{(l)}),\ y_{\text{iou}}^{(l)}\right)$$

with scale weights $(\lambda_3, \lambda_4, \lambda_5) = (4.0, 1.0, 0.4)$ balancing small-object sensitivity on P3 against coarse scales.

### 4.2 Multi-Dataset Surveillance Mixture and Synthetic 850 nm IR Degradation

To close the domain gap between daytime COCO photography and real 24/7 security cameras, we train `v2` and hard-negative reinforced `v2.1` over a 162,729-sample/epoch mixture spanning seven datasets:

**Table 2: Multi-domain training dataset composition (`v2.1`, 162,729 samples/epoch).**

| Dataset Source | Samples / Epoch | Target Domain Coverage |
| --- | ---: | --- |
| COCO 2017 (person + targeted indoor/street negatives) | `86,503` | General poses, scales, and indoor furniture suppression |
| CrowdHuman (visible boxes `vbox`) [6] | `15,000` | Crowded occlusion and partial upper bodies |
| WiderPerson (pedestrian, rider, partial) [7] | `9,000` | Small distant pedestrians and oblique angles |
| LLVIP `visible/train` (stride 2; `test` held out) [8] | `6,012` | Nighttime low-light surveillance pedestrians |
| ExDark (low-light pos $\times 2$ + hard negatives) [9] | `10,018` | Dark indoor/outdoor lighting and non-person clutter |
| VisDrone (filtered elevated oblique pedestrians) [10] | `2,484` | High-angle overhead camera geometry |
| Real IPC positives ($\times 6$) + empty hard negatives ($\times 5$) | `19,962 + 13,750` | Office occlusion, IR corridors, draped coats, and cluttered night-IR desks (`v2.1` uses only the first $65\%$ of newly added empty videos, holding out the final $35\%$ unseen) |

Online IPC augmentations apply $\pm 16^\circ$ tilt rotation ($30\%$), lower-body desk-occlusion cutout ($12\%$), wide scale jitter ($0.45\text{–}1.55\times$), and synthetic 850 nm near-IR degradation:

$$I_{\text{IR}}(u, v) = \mathrm{clip}\!\Big(V(u, v) \cdot \big(\mathbf{w}_{\text{lum}}^\top \mathbf{I}_{\text{RGB}}(u, v)\big)^\gamma + \eta(u, v),\; 0,\; 255\Big)$$

where $\mathbf{w}_{\text{lum}} = [0.299, 0.587, 0.114]^\top$, $V(u, v) = 1 - \alpha r^2(u, v)$ models IR illuminator vignetting, $\gamma \in [0.75, 1.35]$ varies sensor gamma, and $\eta \sim \mathcal{N}(0, \sigma_n^2)$ adds readout noise. In `v2.1`, applying this IR degradation to $40\%$ of pure negative samples (vs. $25\%$ of positives) transfers tens of thousands of COCO/ExDark indoor furniture negatives into the night-IR grayscale domain.

---

# 5. Experiments

### 5.1 Implementation Details and COCO 2017 `val2017` Ablations

All models are trained on a single NVIDIA GeForce GTX 1660 (6 GiB, batch size 128, AdamW, cosine schedule, EMA). `v1` trains 50 FP32 + 12 QAT epochs; `v2` trains 20 FP32 + 8 QAT epochs on the 7-dataset mixture; `v2.1` fine-tunes from `v2` for 6 FP32 epochs ($\text{lr}=4\times 10^{-4}$) and 5 QAT epochs ($\text{lr}=8\times 10^{-5}$). All COCO metrics are computed via `pycocotools` over all 5,000 `val2017` images.

**Table 3: Quantization ablation and domain-adaptation progression on COCO 2017 `val2017` (5,000 images).**

| Model & Stage | $\mathrm{AP}_{50}$ | $\mathrm{AP}_{50:95}$ | Delta vs. PTQ / FP32 |
| --- | ---: | ---: | --- |
| `v1` (COCO-only) FP32 RepConv | $50.52\%$ | $26.18\%$ | — |
| `v1` Fused Zero-Shot INT8 PTQ | $50.32\%$ | $25.34\%$ | $-0.20\%$ vs. FP32 |
| `v1` QAT (unmasked $\mathrm{ReLU6}$ STE) | $0.01\%$ | $0.00\%$ | Immediate collapse (Ep 1) |
| **`v1` Masked-STE QAT (Ep 09)** | **$50.95\%$** | **$25.55\%$** | **$+0.63\%$ vs. PTQ ($+0.43\%$ vs. FP32)** |
| `v2` (7-Dataset) FP32 $\to$ Masked-STE QAT | $49.95\% \to 49.95\%$ | $24.47\% \to 23.62\%$ | **$0.00\%$ quantization drop** |
| `v2.1` (+ Night-IR Hard-Neg) FP32 $\to$ Zero-Shot PTQ | $50.05\% \to 49.70\%$ | $24.59\% \to 23.53\%$ | $-0.35\%$ vs. FP32 |
| **`v2.1` Masked-STE QAT (Ep 05, deployed)** | **$50.05\%$** | **$23.76\%$** | **$0.00\%$ drop ($+0.35\%$ vs. PTQ)** |

### 5.2 On-Board Hardware Efficiency on Avaota F1

Table 4 profiles our P-Extension backend against the pure RV32IMAFDC scalar baseline on Avaota F1 (V821B, musl Buildroot), while Figure 2 compares end-to-end 620-image throughput and memory against Allwinner's closed-source `pdet_320x192` (Release `2.0.0`, Model `4.2.0.0`).

**Table 4: Operator-level latency breakdown on Avaota F1 (`PExtPersonNet-320x192 v2.1`, `--mode resident`).**

| Operator Class | Scalar RV32IMAFDC (ms) | P-Ext v1 ($2\times 2$ C+LUT, ms) | **P-Ext v2 ($4\times 4$ ASM+Int, ms)** | Speedup vs. Scalar |
| --- | ---: | ---: | ---: | ---: |
| Conv $3\times 3$ GEMM (`smaqa`) | $588.08$ | $99.01$ | **$63.20$** | **$9.31\times$** |
| Conv $1\times 1$ (`smaqa`) | $51.97$ | $11.41$ | **$7.27$** | **$7.15\times$** |
| Tiled `im2col` / 32-bit overlap `pack4` | $18.56$ | $18.81$ | **$5.84$** | **$3.18\times$** |
| MaxPool $5\times 5$ (`smax8`) | $0.76$ | $0.19$ | **$0.19$** | **$3.91\times$** |
| Concat / Upsample / Weight I/O / Decode | $1.41$ | $1.48$ | **$1.38$** | — |
| **Total Inference (0.143 GMACs)** | **$662.80$** | **$132.98$ (1073 MMAC/s)** | **$78.41$ (1820.2 MMAC/s)** | **$8.45\times$** |

> **Zero-Loss Micro-Kernel Upgrade**: P-Ext v2 repacks weights into 4-channel contiguous strips once at initialization ($+424\ \text{KiB}$ RAM; total `VmRSS` $1988\ \text{KiB}$, still $11.2\%$ below Factory's $2240\ \text{KiB}$), replaces all floating-point and 1024-byte LUT epilogues across all 27 convolutions with single-cycle integer `kmmac.u` $\to$ `sra.u` $\to$ `sclip32` $\to$ `insb`, and executes 32 `smaqa` ops per 51 instructions across 16 live accumulators with zero stack spills and 16 KiB L1 dynamic tiling. On `0000004.png`, all 12/12 detections match to 3 decimal places, and 278-frame field evaluation averages $78.29\ \text{ms}$.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 300" width="920" height="300" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="460" y="24" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Fig. 2: Avaota F1 (V821B / 320×192) Latency, UVC CPU, and Memory Comparison</text>
  <rect x="115" y="38" width="14" height="10" rx="2" fill="#94a3b8"/>
  <text x="135" y="47" font-size="10" fill="var(--endspace-text-secondary, #52525b)">Allwinner Factory pdet_320x192</text>
  <rect x="345" y="38" width="14" height="10" rx="2" fill="#f59e0b"/>
  <text x="365" y="47" font-size="10" fill="#d97706">v2.1 (Initial 2×2 C Kernel)</text>
  <rect x="545" y="38" width="14" height="10" rx="2" fill="#10b981"/>
  <text x="565" y="47" font-size="10" fill="#059669" font-weight="700">v2.1 (4×4 ASM + Integer Requant)</text>
  <text x="18" y="88" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Single-Frame Latency</text>
  <text x="18" y="103" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Lower is better</text>
  <rect x="160" y="70" width="481" height="14" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="648" y="81" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">160.28 ms (6.24 FPS)</text>
  <rect x="160" y="88" width="397" height="14" rx="3" fill="#f59e0b" opacity="0.88"/>
  <text x="564" y="99" font-size="9.8" fill="#d97706">132.36 ms (7.56 FPS, -17.4%)</text>
  <rect x="160" y="106" width="235" height="14" rx="3" fill="#10b981"/>
  <text x="402" y="117" font-size="10.2" font-weight="700" fill="#059669">78.41 ms (12.75 FPS, 2.04× faster / -51.1%)</text>
  <text x="18" y="164" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">1/8 UVC AI CPU</text>
  <text x="18" y="179" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">720p@15fps · Δnice</text>
  <rect x="160" y="146" width="462" height="14" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="629" y="157" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">30.8% (156.0 ms pure CPU/infer)</text>
  <rect x="160" y="164" width="393" height="14" rx="3" fill="#f59e0b" opacity="0.88"/>
  <text x="560" y="175" font-size="9.8" fill="#d97706">26.2% (133.5 ms pure CPU/infer)</text>
  <rect x="160" y="182" width="243" height="14" rx="3" fill="#10b981"/>
  <text x="410" y="193" font-size="10.2" font-weight="700" fill="#059669">16.2% (81.5 ms pure CPU/infer, -47.4% vs Factory)</text>
  <text x="18" y="240" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Resident VmRSS</text>
  <text x="18" y="255" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Standalone · Lower better</text>
  <rect x="160" y="222" width="448" height="14" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="615" y="233" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">2240 KiB (2.19 MiB)</text>
  <rect x="160" y="240" width="313" height="14" rx="3" fill="#f59e0b" opacity="0.88"/>
  <text x="480" y="251" font-size="9.8" fill="#d97706">1564 KiB (1.53 MiB, -30.2%)</text>
  <rect x="160" y="258" width="398" height="14" rx="3" fill="#10b981"/>
  <text x="565" y="269" font-size="10.2" font-weight="700" fill="#059669">1988 KiB (incl. 4-ch packed weights, -11.2% vs Factory)</text>
  <text x="160" y="290" font-size="9" fill="var(--endspace-text-secondary, #52525b)">Live UVC measurements use identical camera_capture_pext code swapping only the linked detector library over 154 frames / 20 inferences.</text>
</svg>
</div>

**Table 4B: Head-to-head live UVC (1280×720@15 FPS, every-8-frames) CPU comparison on Avaota F1.**

| Metric (Exact 154 Frames / 20 Inferences) | Allwinner `pdet_320x192` | `v2.1` (Initial C) | **`v2.1` (4×4 ASM Opt)** | Gain vs. Factory |
| --- | ---: | ---: | ---: | --- |
| Pure AI Thread CPU (`/proc/stat` `Δnice`) | $30.8\%$ (`312` ticks) | $26.2\%$ (`267` ticks) | **$16.2\%$ (`163` ticks)** | **$-47.4\%$ ($-14.6\%$ CPU)** |
| Pure CPU / Wall Time per Inference | $156.0$ / $197.1\ \text{ms}$ | $133.5$ / $176.5\ \text{ms}$ | **$81.5$ / $110.5\ \text{ms}$** | **$-74.5\ \text{ms}$ CPU** |
| Whole-Process UVC+ISP+VE+AI CPU (`ΔPID`) | $59.4\%$ (`602` ticks) | $56.2\%$ (`572` ticks) | **$45.1\%$ (`455` ticks)** | **$-14.3\%$ CPU** |
| UVC Peak `VmHWM` / Binary Size | $8228\ \text{KiB}$ / $988\ \text{KiB}$ | — / $547\ \text{KiB}$ | **$7656\ \text{KiB}$ / $552\ \text{KiB}$** | **$-572\ \text{KiB}$ / $-44.1\%$** |

We also packaged `v2.1` as a single-library drop-in replacement `libaw_person_det_v821.{a,so}` (`musl` and `glibc`) matching `aw_person_detection_v821.h` with weak-symbol `aw_image.h` helpers and optional `pbsada` motion gating. For our ultra-low-CPU $37.7\ \text{ms}$ variant `v2.1f` and full micro-kernel/distillation details, see the companion paper *38ms Person Detection on V821: Kernel, KD & Gating*.

### 5.3 Quantitative Benchmarks Across 898 On-Board Surveillance Frames

All detections below were produced directly on **Avaota F1 silicon** ($\tau_{\text{conf}} = 0.45$, $\text{IoU} \ge 0.40$).

**Table 5: 620-image stratified surveillance benchmark (100% on-board Avaota F1, $\tau_{\text{conf}} = 0.45$).**

| Benchmark Subset (Images) | Allwinner `pdet` | `v1` (COCO-only) | `v2` (7-Dataset) | **`v2.1` (Final)** |
| --- | --- | --- | --- | --- |
| **Unseen Night RGB** (LLVIP `test`, 100) | BoxRec $19.9\%$ / ImgRec $35.0\%$ (Prec $96.4\%$) | $45.6\%$ / $68.0\%$ ($91.9\%$) | $66.9\%$ / $87.0\%$ ($95.8\%$) | **$68.0\%$ / $88.0\%$ ($94.4\%$), $3.4\times$ Factory** |
| **Unseen Night IR** (LLVIP IR, 100) | BoxRec $13.2\%$ / ImgRec $24.0\%$ (Prec $100.0\%$) | $27.6\%$ / $47.0\%$ ($96.2\%$) | $49.6\%$ / $72.0\%$ ($95.7\%$) | **$51.1\%$ / $74.0\%$ ($95.2\%$), $3.9\times$ Factory** |
| **11-Camera Real IPC Positives** (173) | BoxRec $19.4\%$ / ImgRec $42.2\%$ (Prec $100.0\%$) | $39.3\%$ / $78.0\%$ ($95.1\%$) | $55.4\%$ / $86.7\%$ ($98.2\%$) | **$55.2\%$ / $86.7\%$ ($97.3\%$), $2.8\times$ Factory** |
| **Empty IPC False-Positive Set** (247, $\downarrow$) | $6/247$ ($2.4\%$; draped-coat chair $40.0\%$) | $28/247$ ($11.3\%$) | $0/247$ ($0.0\%$) | **$0/247$ ($0.0\%$)** |

**Table 6: 278-frame field surveillance video suite (100% on-board, $\tau_{\text{conf}} = 0.45$; `v2.1` $132.56\ \text{ms}$ vs. Factory $160.49\ \text{ms}$).**

| Field Surveillance Scene (Frames) | Allwinner `pdet` | `v1` | `v2` | **`v2.1`** | `v2.1` Strictly Unseen Split |
| --- | --- | --- | --- | --- | --- |
| Empty 1: Living-room sofa & plush toys (45, $\downarrow$) | $0/45$ ($0.0\%$) | $15/45$ ($33.3\%$) | $0/45$ ($0.0\%$) | **$0/45$ ($0.0\%$)** | Last $35\%$: $0/16$ ($0.0\%$) |
| Empty 2: Dining chair w/ red coat & mirror (45, $\downarrow$) | $0/45$ ($4.4\%$ $@0.40$) | $0/45$ ($0.0\%$) | $0/45$ ($0.0\%$) | **$0/45$ ($0.0\%$)** | Last $35\%$: $0/16$ ($0.0\%$) |
| Empty 3: Night-IR office stacked boxes (56, $\downarrow$) | $29/56$ ($51.8\%$) | $0/56$ ($0.0\%$) | $0/56$ ($0.0\%$) | **$0/56$ ($0.0\%$)** | Last $35\%$: $0/20$ ($0.0\%$) |
| Empty 4: Night-IR cluttered office desks (45, $\downarrow$) | $6/45$ ($13.3\%$) | $3/45$ ($6.7\%$) | $38/45$ ($84.4\%$) | **$0/45$ ($0.0\%$)** | Last $35\%$: $0/16$ ($0.0\%$) |
| Positive 1: Outdoor distant pedestrian (44, $\uparrow$) | $0/44$ ($0.0\%$) | $1/44$ ($2.3\%$) | $9/44$ ($20.5\%$) | **$14/44$ ($31.8\%$)** | $100\%$ unseen ($0$ bg FP) |
| Positive 2: Steep-overhead indoor person (43, $\uparrow$) | $17/43$ ($39.5\%$) | $29/43$ ($67.4\%$) | $37/43$ ($86.0\%$) | **$34/43$ ($79.1\%$)** | $100\%$ unseen ($88.4\%$ $@0.40$) |

Across all **438 empty real-world IPC frames** ($247 + 191$) at $\tau_{\text{conf}} = 0.45$, Allwinner `pdet` fires $41/438$ ($9.4\%$) false positives and `v1` fires $46/438$ ($10.5\%$), whereas **`v2.1` achieves $0/438$ ($0.0\%$)** ($1/438 = 0.23\%$ even at $\tau_{\text{conf}} = 0.40$). On an additional 40-image public COCO 2017 `val2017` on-board subset (28 multi-person + 12 indoor/pet negatives), `v2.1` achieves $51.7\%$ box recall in $132.44\ \text{ms}$ compared to $41.4\%$ in $161.98\ \text{ms}$ for Allwinner `pdet`.

### 5.4 Qualitative Comparison on Public Benchmarks

To ensure reproducibility without exposing private footage, Figures 3 and 4 present 100% on-board Avaota F1 detections exclusively on public academic benchmarks (**LLVIP `visible/test`** and **COCO 2017 `val2017`**), color-coded as **Cyan = GT**, **Crimson Red = Allwinner Factory `pdet`**, and **Bright Orange = `PExtPersonNet v2.1`** ($\tau_{\text{conf}} = 0.45$).

![Fig. 3: Avaota F1 on-board comparison on the public LLVIP visible/test nighttime RGB and IR benchmark](/images/post/2027-01-01-avaota-f1-v821-pext-person-qat/board_llvip_night_compare.png)

In Figure 3 (unseen nighttime RGB and IR surveillance from LLVIP), Allwinner `pdet` produces zero detections (`AW=0`) on 10 of 12 panels, whereas `PExtPersonNet v2.1` accurately localizes pedestrians and riders under harsh streetlight glare and monochrome IR contrast.

![Fig. 4: Avaota F1 on-board comparison on public COCO 2017 val2017 multi-person and empty indoor scenes](/images/post/2027-01-01-avaota-f1-v821-pext-person-qat/board_coco_val2017_compare.png)

In Figure 4 (public COCO 2017 `val2017`), `v2.1` recovers occluded multi-person groups (`000000142971`: $4/4$ vs. $1/4$; `000000534605`: $3/3$ vs. $1/3$) and low-light performers (`000000258388`). On the unseen empty bedroom panel `000000000632`, Allwinner `pdet` falsely detects a dark hanging coat on the door (`AW 0.45`), whereas `v2.1` suppresses it cleanly (`V2.1=0`).

---

# 6. Limitations and Discussion

1. **Resolution Floor**: With a $320\times 192$ input and finest stride $s_3 = 8$ ($40\times 24$ grid), distant pedestrians shorter than $14\ \text{px}$ or heavily occluded seated subjects showing only the top of the head remain difficult. Scaling the input to $384\times 224$ ($\sim 210\ \text{ms}$) provides a direct accuracy-latency trade-off where lower frame rates are acceptable.
2. **Single-Frame Evaluation**: All metrics above reflect frame-independent detection. Production IPC pipelines typically layer lightweight multi-frame temporal confirmation (e.g., $2/3$ consecutive hits) to further suppress transient jitter.
3. **Cross-Domain Night-IR Generalization**: Moving from `v2` to `v2.1` demonstrates that targeted night-IR indoor negative mining plus $40\%$ synthetic IR negative augmentation eliminates cluttered-desk false positives without sacrificing recall; extreme fisheye lenses or strong backlight still warrant domain-specific negative coverage.

---

# 7. Conclusion

Co-designing network topology around the Andes A27L2 `smaqa` datapath—eliminating depthwise layers, enforcing 16-channel alignment, algebraically folding `RepConv` blocks, and training with hardware-aligned Masked-STE QAT over globally bounded $\mathrm{ReLU6}$ activations—paired with multi-dataset surveillance adaptation yields a $362.4\ \text{KiB}$ INT8 detector that sustains $50.05\%$ COCO `val2017` $\mathrm{AP}_{50}$ with zero quantization drop. Further combining a zero-spill $4\times 4$ RV32 P-Extension assembly micro-kernel with pure integer requantization compresses on-board Avaota F1 latency to **$78.41\ \text{ms}$ ($12.75\ \text{FPS}$, $1820.2\ \text{MMAC/s}$, $1988\ \text{KiB}$ RSS)** and cuts live 1/8-stride UVC AI CPU to **$16.2\%$** ($-47.4\%$ vs. Factory $30.8\%$), outperforming Allwinner's closed-source baseline across all 898 on-board surveillance frames and public COCO/LLVIP benchmarks.

---

# References

- [1] X. Ding, X. Zhang, N. Ma, J. Han, G. Ding, and J. Sun. *RepVGG: Making VGG-style ConvNets Great Again*. In Proc. IEEE/CVF CVPR, 2021.
- [2] G. Jocher et al. *YOLOv5*. Ultralytics, 2020.
- [3] C. Li et al. *YOLOv6: A Single-Stage Object Detection Framework for Industrial Applications*. arXiv:2209.02976, 2022.
- [4] M. Sandler, A. Howard, M. Zhu, A. Zhmoginov, and L.-C. Chen. *MobileNetV2: Inverted Residuals and Linear Bottlenecks*. In Proc. IEEE/CVF CVPR, 2018.
- [5] B. Jacob et al. *Quantization and Training of Neural Networks for Efficient Integer-Arithmetic-Only Inference*. In Proc. IEEE/CVF CVPR, 2018.
- [6] S. Shao et al. *CrowdHuman: A Benchmark for Detecting Human in a Crowd*. arXiv:1805.00123, 2018.
- [7] S. Zhang, Y. Xie, J. Wan, H. Xia, S. Z. Li, and G. Guo. *WiderPerson: A Diverse Dataset for Dense Pedestrian Detection in the Wild*. IEEE Trans. Multimedia (TMM), 2020.
- [8] X. Jia, C. Zhu, M. Li, W. Tang, and W. Zhou. *LLVIP: A Visible-Infrared Paired Dataset for Low-Light Vision*. In Proc. IEEE/CVF ICCV Workshops, 2021.
- [9] Y. P. Loh and C. S. Chan. *Getting to Know Low-Light Images with the Exclusively Dark Dataset*. Computer Vision and Image Understanding (CVIU), 2019.
- [10] P. Zhu et al. *Detection and Tracking Meet Drones Challenge*. IEEE Trans. Pattern Analysis and Machine Intelligence (TPAMI), 2021.
