---
title: '38ms Person Detection on V821: Kernel, KD & Gating'
date: 2027-01-02 10:30:00
mathjax: true
tags: [Allwinner, V821, RISC-V, Andes, P-Extension, QAT, Knowledge-Distillation, Person-Detection, Avaota-F1]
---

### Abstract

On NPU-less single-core edge SoCs such as the Allwinner V821B (Andes A27L2 RV32 + P-Extension `p0p5`, 32 KiB L1 D-cache, 64 MiB DDR2), person detection must coexist with ISP 3A, H.264/H.265 encoding, WiFi/RTSP streaming, and application logic on a single CPU core. Even a $132\ \text{ms}$ detector consumes $26.2\%$ CPU at 1/8 stride under 15 FPS video, leaving tight headroom for production workloads. To break this single-core CPU bottleneck without sacrificing deployment simplicity, we present a three-level co-optimization stack yielding `PExtPersonNet-Fast` (`v2.1f`) and a zero-spill RV32 P-Extension runtime:

1. **Micro-Kernel Level (Zero-Loss $1.70\times$ Speedup)**: A hand-scheduled zero-spill $4\times 4$ RV32 P-Extension assembly micro-kernel (`32` `smaqa` ops per `51` instructions across 16 live GPR accumulators), single-cycle pure-integer `kmmac.u` $\to$ `sra.u` $\to$ `sclip32` $\to$ `insb` requantization eliminating all FP32 and 1024-byte $\mathrm{ReLU6}$ LUT lookups, and 16 KiB L1 dynamic tiling with overlap-reusing `pack4`. On unchanged `v2.1` weights, on-board latency drops from $132.91\ \text{ms}$ to **$78.41\ \text{ms}$ ($1820.2\ \text{MMAC/s}$)** with identical 12/12 confidences.
2. **Architecture & Distillation Level**: Retaining full $320\times 192$ input and the $40\times 24$ P3 grid for small-target geometry, we prune hidden widths to 4-aligned $\{12, 24, 32, 44, 48\}$ ($59.35\ \text{MMACs}$, $184.8\ \text{KiB}$ `.pnn`) and apply same-grid logit knowledge distillation from the frozen `v2.1` FP32 teacher followed by Masked-STE QAT, achieving $41.00\%$ COCO `val2017` $\mathrm{AP}_{50}$ with $+0.21\%$ gain over FP32.
3. **Temporal Gating Level**: An optional P-Extension `pbsada` $8\times 6$ block frame-difference gate over $64\times 48$ luma ($0.12\ \text{ms}$ skipped frame) guarded by active-track persistence, static-background reference accumulation, and bounded heartbeat checks.

Evaluated natively on Avaota F1 silicon, `v2.1f` executes in **$37.66\ \text{ms}$ ($26.56\ \text{FPS}$)**—**$4.26\times$ faster** than Allwinner's closed-source `pdet_320x192` ($160.28\ \text{ms}$)—within $1628\ \text{KiB}$ RSS ($-27.3\%$ vs. Factory), cutting 1/8-stride continuous-motion AI CPU to **$\sim 7.1\%$** ($-77\%$ vs. Factory $30.8\%$) and static-scene AI CPU below **$1\%$** with `pbsada` gating. Meanwhile, `v2.1f` sustains **$0.0\%$ empty-scene FP** across 438 surveillance frames (vs. $9.4\%$ Factory), **$3.1\times\text{–}3.3\times$** unseen LLVIP nighttime recall, and higher recall than Factory ($51.4\%$ vs. $42.9\%$) on a 20-image public COCO seated-in-office-chair stress test.

---

# 1. Introduction: Single-Core CPU Budgets and Cache-Aware Memory Trade-Offs

In our previous work (`PExtPersonNet v2.1`), eliminating depthwise convolutions and aligning channel widths to 16 delivered $132.36\ \text{ms}$ inference on Avaota F1—faster and substantially more accurate than Allwinner's $160.28\ \text{ms}$ closed-source detector. In mass-production IP cameras, however, AI inference competes on a single core with ISP control, video encoding, networking, and device services. Given video rate $f_{\text{vid}}$, frame stride $k$, and pure inference CPU time $t_{\text{cpu}}$, steady-state AI CPU utilization is:

$$U_{\text{AI}} = \frac{f_{\text{vid}}}{k} \cdot t_{\text{cpu}}$$

At $15\ \text{FPS}$ and $k = 8$ ($1.875\ \text{Hz}$), Factory ($t_{\text{cpu}} = 156.0\ \text{ms}$) consumes $30.8\%$ CPU and initial `v2.1` ($133.5\ \text{ms}$) still consumes $26.2\%$. Pushing worst-case continuous-motion AI CPU below $10\%$ (and idle static scenes below $2\%$) requires bringing $t_{\text{cpu}}$ under $40\ \text{ms}$.

Trading memory for CPU on V821B (32 KiB L1 D-cache, 64 MiB DDR2) requires distinguishing cache-hostile expansion from cache-friendly layout transformation:

- **Counterproductive Expansion**: Materializing full-layer `im2col` buffers or large LUTs thrashes the 32 KiB L1 cache and inflates DDR2 traffic, slowing execution down.
- **Cache-Resident Repacking**: Spending a small one-time memory budget ($153\text{–}362\ \text{KiB}$) at initialization to interleave weights into 4-channel contiguous strips (`[M/4][K/4][4]`) paired with $\le 16\ \text{KiB}$ L1 input tiles cuts load instructions in half and converts strided cache-conflicting accesses into two sequential L1-hot streams.

We combine this micro-kernel overhaul with a distilled $59.35\ \text{MMAC}$ architecture (`v2.1f`) and a P-Extension `pbsada` temporal gate, all packaged behind Allwinner's drop-in `aw_person_detection_v821.h` ABI.

---

# 2. Zero-Spill $4\times 4$ P-Extension Micro-Kernel & Pure-Integer $\mathrm{ReLU6}$

### 2.1 Micro-Architectural Bottlenecks in the Initial C Kernel

Disassembly and operator profiling of initial `v2.1` ($132.91\ \text{ms}$, $1074\ \text{MMAC/s}$) exposed three bottlenecks:

1. **Low Register Reuse & GCC Spilling**: A $2\times 2$ register block issues 4 `lw` per 4 `smaqa` ($1.0$ load/MAC-group), while outer-`N` / inner-`M` looping evicts weights from the 32 KiB L1 cache. Attempting a $2\times$-unrolled $4\times 4$ loop in C causes GCC 10 to hoist all 16 loads simultaneously and spill 8 of 16 accumulators onto the stack.
2. **FP32 + LUT Epilogue Overhead**: Across $834,900$ convolution output elements per frame, executing `fcvt.s.w` $\to$ two `fmadd.s` $\to$ `fcvt.w.s` $\to$ `uclip32` $\to$ random 1024-byte `act_lut[idx]` loads costs $\sim 25\text{–}30$ cycles per output ($\sim 16\text{–}18\ \text{ms}$ total).
3. **`im2col` Scalar Overhead**: `im2col_tile_nhwc` consumed $18.49\ \text{ms}$ ($13.9\%$) due to per-pixel hardware division (`pix / Wout`) and falling back to per-pixel `memcpy(..., 4)` on `stride=2` layers ($138,240$ calls on `stem` alone).

### 2.2 Zero-Spill $4\times 4$ RV32 Assembly Micro-Kernel

RV32 provides 27 usable GPRs (excluding `zero, ra, sp, gp, tp`). Packing weights into `[M/4][K/4][4]` and input tiles into `[N/4][K/4][4]` reduces pointer state to just two sequential stream pointers (`a0=ap`, `a1=wp`) and one loop bound (`a2=wp_end2`), fitting all state inside 25 registers with **zero stack spills**:

- $16$ `int32` accumulators (`s0..s11, a4..a7`)
- $3$ loop pointers (`a0, a1, a2`)
- $6$ ping-pong load temporaries (`t0..t3` for 4 weight words, `t4..t5` staggered 2–4 instructions ahead for pixel inputs to hide A27L2 load-use latency)

The $2\times$-unrolled inner loop issues **32 `smaqa` ops (128 INT8 MACs) in 51 instructions** ($1.59$ insns/`smaqa`, $2.51\ \text{MACs/insn}$):

```asm
.Lm4_k2_loop:
    lw    t0,  0(a1)        # 4 contiguous weight words (1 cache line)
    lw    t1,  4(a1)
    lw    t2,  8(a1)
    lw    t3, 12(a1)
    lw    t4,  0(a0)        # prefetch pixel 0 & pixel 1
    lw    t5,  4(a0)
    smaqa s0,  t4, t0       # c00..c03 (zero load-use stall)
    smaqa s1,  t4, t1
    smaqa s2,  t4, t2
    smaqa s3,  t4, t3
    lw    t4,  8(a0)        # prefetch pixel 2 four instructions ahead
    smaqa s4,  t5, t0       # c10..c13
    smaqa s5,  t5, t1
    smaqa s6,  t5, t2
    smaqa s7,  t5, t3
    lw    t5, 12(a0)        # prefetch pixel 3 four instructions ahead
    smaqa s8,  t4, t0       # c20..c23
    smaqa s9,  t4, t1
    smaqa s10, t4, t2
    smaqa s11, t4, t3
    lw    t4, 16(a0)        # prefetch next half-iteration pixel 0
    smaqa a4,  t5, t0       # c30..c33
    smaqa a5,  t5, t1
    smaqa a6,  t5, t2
    smaqa a7,  t5, t3
    /* Second unrolled half (+16 offset) + addi a0,32 / addi a1,32 / bltu */
```

### 2.3 Exact Pure-Integer $\mathrm{ReLU6}$ Requantization

Because all 24 hidden layers use bounded $\mathrm{ReLU6}(x) = \min(\max(x, 0), 6)$ on grid $(s_{\text{out}}, z_{\text{out}}) = (\frac{6}{255}, -128)$, integer saturation implements $\mathrm{ReLU6}$ identically without any LUT:

$$q = \mathrm{clip}_{[-128,127]}\!\left(\left\lfloor \frac{\mathrm{ReLU6}(x)}{6/255} \right\rceil - 128\right) \equiv \mathrm{clip}_{[-128,127]}\!\left(\left\lfloor \frac{x}{6/255} \right\rceil - 128\right)$$

At load time, we verify ReLU6 equivalence and compute the largest overflow-safe per-layer shift $S \in [0, 16]$ satisfying:

$$\max_c |M_c|\cdot 2^{32+S} < 2^{31} - 1024, \qquad \max_c |B_c|\cdot 2^S < 2^{28}$$

with $m_{q,c} = \lfloor M_c \cdot 2^{32+S} \rceil$ and $b_{q,c} = \lfloor B_c \cdot 2^S \rceil$. Across all 27 convolutions (including the 3 linear detection heads), $S \in [5, 8]$ and $|t| \le 5.03 \times 10^6 \ll 2^{31}-1$. Each output reduces to three single-cycle integer P-Extension instructions followed by single-cycle `insb` byte packing and one 32-bit `sw` store per 4 channels:

$$q = \mathrm{sclip}_{7}\!\Big(\mathrm{sra.u}\!\big(\mathrm{kmmac.u}(b_{q,c},\, a,\, m_{q,c}),\; S\big)\Big)$$

### 2.4 Dynamic 16 KiB L1 Tiling and Overlap-Reusing `pack4`

Setting per-layer tile pixels dynamically to $N_{\text{tile}} = \mathrm{clip}(\lfloor 16384 / K \rfloor_{\times 4},\, 16,\, 256)$ keeps both the packed input tile and the 4-channel weight strip ($\le 2.3\ \text{KiB}$) inside the 32 KiB L1 cache while cutting micro-kernel call overhead by up to $8\times$ on early layers (`stem`, `s1_b`). For interior 3×3 windows, our 32-bit word packer exploits horizontal overlap—loading 6 words to emit 12 packed words on `stride=1` ($2\times$ less input traffic) and 9 words for 12 on `stride=2`—reducing `im2col` from $18.49\ \text{ms}$ to $5.84\ \text{ms}$.

---

# 3. `PExtPersonNet-Fast` (`v2.1f`) & Same-Grid Logit Distillation

### 3.1 Full-Resolution 4-Aligned Channel Pruning

To push latency below $40\ \text{ms}$ while retaining the $40\times 24$ P3 small-object grid, identical anchors, and drop-in $320\times 192$ ABI, we leverage the fact that the new $4\times 4$ micro-kernel runs at full speed for any multiple-of-4 width. `PExtPersonNet-Fast` drops one redundant `RepConv` each from Stages 2 and 3 and prunes hidden widths to $\{12, 24, 32, 44, 48\}$ (neck $\{24, 32, 36\}$):

**Table 1: Stage-wise comparison between `PExtPersonNet v2.1` and `v2.1f` (identical $320\times 192$ input).**

| Stage | `v2.1` Widths / Grid | `v2.1` MACs | **`v2.1f` Widths / Grid** | **`v2.1f` MACs** | Reduction |
| --- | --- | ---: | --- | ---: | ---: |
| Stem + Stage 1 | $16 \to 32 \to 32$ ($80\times 48$) | `30.47 M` | $12 \to 24 \to 24$ ($80\times 48$) | **`18.80 M`** | $-38.3\%$ |
| Stage 2 (P3) | $3\times\text{Rep}(48)$ ($40\times 24$) | `53.09 M` | $2\times\text{Rep}(32)$ ($40\times 24$) | **`15.48 M`** | **$-70.8\%$** |
| Stage 3 (P4) | $3\times\text{Rep}(64)$ ($20\times 12$) | `24.34 M` | $2\times\text{Rep}(44)$ ($20\times 12$) | **`7.22 M`** | **$-70.3\%$** |
| Stage 4 + SPPF (P5) | $2\times\text{Rep}(64)+\text{SPPF}(64)$ | `5.03 M` | $2\times\text{Rep}(48)+\text{SPPF}(48)$ | **`2.73 M`** | $-45.7\%$ |
| FPN + PANet + Heads | Neck $48/32/48 \to 3\times 15$ | `29.79 M` | Neck $32/24/36 \to 3\times 15$ | **`15.12 M`** | $-49.2\%$ |
| **Total** | **371K params · 37 Ops** | **`142.73 M`** | **156.6K params (`.pnn` 184.8 KiB) · 35 Ops** | **`59.35 M`** | **$-58.4\%$ ($2.41\times$)** |

### 3.2 Same-Grid Cross-Capacity Logit Distillation (`v2.1` $\to$ `v2.1f`)

Because both networks emit identical three-scale head tensors ($[B,15,24,40]$, $[B,15,12,20]$, $[B,15,6,10]$), we directly distill soft objectness and confident foreground boxes from the frozen `v2.1` FP32 teacher [5] without feature adapters:

$$\mathcal{L}_{\text{KD}} = \frac{1}{3}\sum_{l\in\{3,4,5\}}\left[\mathcal{L}_{\text{BCE}}\!\Big(\sigma\big(t_o^{(s,l)}\big),\; p_o^{(t,l)}\Big) + \frac{0.5}{4 N_{\text{fg}}^{(l)}}\sum_{i}\mathbb{I}\!\big[p_{o,i}^{(t,l)} > 0.30\big]\,\left\|\sigma\big(\mathbf{t}_{b,i}^{(s,l)}\big) - \sigma\big(\mathbf{t}_{b,i}^{(t,l)}\big)\right\|_2^2\right]$$

Trained over 20 FP32 epochs ($\lambda_{\text{kd}}=0.25$) and 5 Masked-STE QAT epochs ($\lambda_{\text{kd}}=0.15$) on our 150,575-sample seven-dataset surveillance mixture with synthetic 850 nm IR augmentation, `v2.1f` converges to $40.79\%$ FP32 $\to$ $40.49\%$ zero-shot PTQ $\to$ **$41.00\%$ QAT INT8** COCO `val2017` $\mathrm{AP}_{50}$ ($+0.21\%$ vs. FP32, zero quantization drop).

---

# 4. P-Extension `pbsada` $8\times 6$ Block Motion Gating

Fixed-mount security cameras spend most of their runtime observing empty static scenes. We embed an optional P-Extension motion gate directly inside `libaw_person_det_v821` (disabled by default; toggleable via API or zero-code-change `PEXT_MOTION_GATE=1`).

Downsampling incoming frames to $64\times 48$ luma ($3072\ \text{B}$ in L1) partitions the frame into $8\times 6 = 48$ blocks of $8\times 8$ pixels. Using 4-way parallel unsigned absolute-difference-accumulate (`pbsada`), evaluating all 48 blocks takes $768$ instructions ($0.12\ \text{ms}$ end-to-end skipped call):

$$\mathrm{MAD}_{b_y, b_x} = \frac{1}{64} \sum_{r=0}^{7} \sum_{c=0}^{1} \mathrm{pbsada}\!\big(\mathbf{Y}_t[b_y, b_x, r, c],\; \mathbf{Y}_{\text{ref}}[b_y, b_x, r, c]\big), \qquad d_{\max} = \max_{b_y, b_x} \mathrm{MAD}_{b_y, b_x}$$

Full inference is invoked whenever any of four safety conditions holds:

$$\text{RunNN}(t) = \mathbb{I}\big[\text{first\_frame}\big] \;\lor\; \mathbb{I}\big[N_{\text{prev}} > 0\big] \;\lor\; \mathbb{I}\big[d_{\max} \ge \tau_{\text{mad}}\big] \;\lor\; \mathbb{I}\big[s_{\text{skip}} \ge H - 1\big]$$

1. **Active-track persistence ($N_{\text{prev}} > 0$)**: never skips while a person is present, preventing missed stationary subjects.
2. **Static-reference accumulation**: $\mathbf{Y}_{\text{ref}}$ updates only on full NN runs, so slow-moving subjects accumulate difference against the static background until triggering.
3. **Bounded heartbeat ($H = 8$)**: forces periodic full verification every 8 calls, bounding static-scene AI CPU to $\frac{1}{8} U_{\text{AI}}$ ($< 1\%$ for `v2.1f`).

---

# 5. Experiments on Avaota F1 Silicon

### 5.1 Latency, CPU Utilization, and Pareto Frontier

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 330" width="920" height="330" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="460" y="24" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Fig. 1: Avaota F1 (V821B) Latency, 1/8-Stride AI CPU, and Nighttime Recall Pareto Frontier</text>
  <text x="20" y="54" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">A. Latency (ms) &amp; 1/8-Stride AI CPU</text>
  <text x="20" y="84" font-size="10" fill="var(--endspace-text-secondary, #52525b)">Factory pdet_320x192</text>
  <rect x="165" y="71" width="320" height="18" rx="3" fill="#94a3b8" opacity="0.82"/>
  <text x="492" y="84" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">160.3 ms · 30.8% CPU</text>
  <text x="20" y="118" font-size="10" fill="var(--endspace-text-secondary, #52525b)">v2.1 (Initial 2×2 C)</text>
  <rect x="165" y="105" width="265" height="18" rx="3" fill="#f59e0b" opacity="0.82"/>
  <text x="437" y="118" font-size="9.8" fill="#d97706">132.4 ms · 26.2% CPU</text>
  <text x="20" y="152" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">v2.1 (4×4 ASM)</text>
  <rect x="165" y="139" width="157" height="18" rx="3" fill="#f97316"/>
  <text x="329" y="152" font-size="10" font-weight="700" fill="#ea580c">78.4 ms · 16.2% CPU (-47%)</text>
  <text x="20" y="186" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">v2.1f Fast (Motion)</text>
  <rect x="165" y="173" width="75" height="18" rx="3" fill="#10b981"/>
  <text x="247" y="186" font-size="10" font-weight="700" fill="#059669">37.7 ms · ~7.1% CPU (-77%)</text>
  <text x="20" y="220" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">v2.1f + pbsada Idle</text>
  <rect x="165" y="207" width="10" height="18" rx="3" fill="#06b6d4"/>
  <text x="182" y="220" font-size="10" font-weight="700" fill="#0891b2">0.12 ms skip · ~0.9% CPU (hb=8)</text>
  <text x="640" y="54" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">B. Speed vs. Night Recall Pareto</text>
  <line x1="650" y1="255" x2="895" y2="255" stroke="var(--endspace-text-secondary, #71717a)" stroke-width="1.2"/>
  <line x1="650" y1="75" x2="650" y2="255" stroke="var(--endspace-text-secondary, #71717a)" stroke-width="1.2"/>
  <text x="772" y="278" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Throughput (FPS, higher better)</text>
  <text x="636" y="165" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)" transform="rotate(-90 636 165)">LLVIP Night Image Recall (%)</text>
  <text x="645" y="255" text-anchor="end" font-size="8.5" fill="#71717a">20%</text>
  <text x="645" y="175" text-anchor="end" font-size="8.5" fill="#71717a">60%</text>
  <text x="645" y="95" text-anchor="end" font-size="8.5" fill="#71717a">100%</text>
  <text x="675" y="267" text-anchor="middle" font-size="8.5" fill="#71717a">5</text>
  <text x="750" y="267" text-anchor="middle" font-size="8.5" fill="#71717a">15</text>
  <text x="860" y="267" text-anchor="middle" font-size="8.5" fill="#71717a">30</text>
  <path d="M 746 119 Q 800 121 856 125" fill="none" stroke="#10b981" stroke-width="1.5" stroke-dasharray="4 3"/>
  <circle cx="697" cy="225" r="6" fill="#94a3b8"/>
  <text x="707" y="229" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">Factory (6.2 FPS, 35%)</text>
  <circle cx="707" cy="119" r="5" fill="#f59e0b" opacity="0.7"/>
  <text x="665" y="109" font-size="8.8" fill="#d97706">v2.1 C</text>
  <circle cx="746" cy="119" r="6.5" fill="#f97316"/>
  <text x="746" y="107" text-anchor="middle" font-size="9.2" font-weight="700" fill="#ea580c">v2.1 ASM (12.8 FPS, 88%)</text>
  <circle cx="849" cy="125" r="7" fill="#10b981"/>
  <text x="840" y="145" text-anchor="middle" font-size="9.2" font-weight="700" fill="#059669">v2.1f (26.6 FPS, 85%)</text>
  <text x="20" y="308" font-size="9" fill="var(--endspace-text-secondary, #52525b)">All latencies measured natively on Avaota F1 (V821B); LLVIP nighttime image recall evaluated at conf ≥ 0.45, IoU ≥ 0.40.</text>
</svg>
</div>

**Table 2: End-to-end hardware efficiency and 898-frame accuracy comparison on Avaota F1 ($\tau_{\text{conf}} = 0.45$; parentheses show `v2.1f` at $\tau_{\text{conf}} = 0.35$).**

| Metric | Allwinner `pdet` | `v2.1` (`4×4` ASM) | **`v2.1f` Fast** | **`v2.1f` + `pbsada`** |
| --- | ---: | ---: | ---: | ---: |
| Model / Static Lib Size (musl) | 5 libs $>2.5\ \text{MiB}$ | `.pnn` $399\ \text{KiB}$ / $720\ \text{KiB}$ | **`.pnn` $185\ \text{KiB}$ / $506\ \text{KiB}$** | Same |
| Mean Latency (278 field frames) | $160.28\ \text{ms}$ | $78.29\ \text{ms}$ ($2.05\times$) | **$37.66\ \text{ms}$ ($4.26\times$)** | **$29.16\ \text{ms}$ (skip $0.12\ \text{ms}$)** |
| Throughput / Standalone `VmRSS` | $6.24\ \text{FPS}$ / $2240\ \text{KiB}$ | $12.77\ \text{FPS}$ / $1988\ \text{KiB}$ | **$26.56\ \text{FPS}$ / $1628\ \text{KiB}$** | **$34.30\ \text{FPS}$ / $1628\ \text{KiB}$** |
| 1/8-Stride AI CPU (15 FPS active) | $30.8\%$ | $16.2\%$ | **$\sim 7.1\%$** | Idle static **$\sim 0.9\%$** |
| LLVIP Unseen Night RGB (100) | Box $19.9\%$ / Img $35.0\%$ | Box **$68.0\%$** / Img **$88.0\%$** | Box **$61.8\%$** / Img **$85.0\%$** (`68.4%/92.0%`) | Identical |
| LLVIP Unseen Night IR (100) | Box $13.2\%$ / Img $24.0\%$ | Box **$51.1\%$** / Img **$74.0\%$** | Box **$44.1\%$** / Img **$70.0\%$** (`51.5%/75.0%`) | Identical |
| 11-Cam Real IPC Positives (220) | Box $19.4\%$ / Img $42.2\%$ | Box **$55.2\%$** / Img **$86.7\%$** | Box **$35.8\%$** / Img **$72.3\%$** (`45.3%/82.1%`) | Identical |
| Empty-Scene FP across 438 Frames ($\downarrow$) | $41/438$ ($9.4\%$) | **$0/438$ ($0.0\%$)** | **$0/438$ ($0.0\%$)** (`3/438 = 0.68%`) | **$0/438$ ($0.0\%$)** |
| Gated vs. Ungated 278-Frame Diff | — | Baseline | Baseline | **$0/278$ diff frames (0 misses)** |

### 5.2 Public Nighttime Benchmarks & Seated-in-Office-Chair Stress Test

Because hard-negative training explicitly suppresses empty office chairs, we evaluate whether seated people in office chairs suffer recall degradation. From public **COCO 2017 `val2017`**, we extract all **20 images containing a person overlapping a chair ($>20\%$) alongside office objects (`laptop`/`tv`/`keyboard`/`mouse`)** (35 seated people total) and benchmark all three detectors natively on Avaota F1:

**Table 3: Public COCO `val2017` seated-in-office-chair stress test (20 images, 35 seated persons).**

| Threshold | Allwinner `pdet` (`160ms`) | `v2.1` (`78ms`) | **`v2.1f` (`38ms`)** |
| --- | --- | --- | --- |
| $\tau_{\text{conf}} = 0.45$ | ImgHit $10/20$ \| BoxRec $40.0\%$ ($14/35$) | **ImgHit $13/20$ \| BoxRec $54.3\%$ ($19/35$)** | **ImgHit $10/20$ \| BoxRec $48.6\%$ ($17/35$)** |
| $\tau_{\text{conf}} = 0.40$ | ImgHit $10/20$ \| BoxRec $42.9\%$ ($15/35$) | **ImgHit $14/20$ \| BoxRec $57.1\%$ ($20/35$)** | **ImgHit $11/20$ \| BoxRec $51.4\%$ ($18/35$)** |
| $\tau_{\text{conf}} = 0.35$ | ImgHit $11/20$ \| BoxRec $45.7\%$ ($16/35$) | **ImgHit $15/20$ \| BoxRec $62.9\%$ ($22/35$)** | **ImgHit $11/20$ \| BoxRec $54.3\%$ ($19/35$)** |

Figures 2 and 3 show qualitative three-column comparisons exclusively on public benchmarks (**LLVIP `visible/test`** and **COCO `val2017`**, $\tau_{\text{conf}} = 0.40$, thin green = GT, red = Factory, orange = `v2.1`, cyan = `v2.1f`).

![Fig. 2: Three-model comparison on public LLVIP unseen nighttime RGB and IR surveillance scenes](/images/post/2027-01-02-avaota-f1-v821-pext-person-fast/llvip_3models_compare.png)

![Fig. 3: Three-model stress test on public COCO 2017 val2017 seated-in-office-chair scenes](/images/post/2027-01-02-avaota-f1-v821-pext-person-fast/coco_office_chair_3models_compare.png)

Mid-to-close seated people—including the dark backlit silhouette in Row 1 of Figure 3 where Factory hallucinates on a cabinet and misses the person—are reliably detected by both `v2.1` ($0.68$) and `v2.1f` ($0.55$). The accuracy gap between `v2.1` and `v2.1f` concentrates on heavily occluded distant desks (Rows 5–6), directly reflecting the $2.41\times$ MAC reduction.

### 5.3 Deployment Selection Guide

- **Tight Single-Core CPU Budget ($< 10\%$, doorways / corridors / mid-range IPC)**: Deploy `v2.1f` ($37.7\ \text{ms}$) at $\tau_{\text{conf}} = 0.38\text{–}0.40$ with `PEXT_MOTION_GATE=1` ($\sim 7.1\%$ active CPU, $< 1\%$ idle CPU, $0\%$ empty-chair FP).
- **Dense Far-Field Offices (with $\sim 16\%$ peak AI CPU budget)**: Deploy `v2.1` ($78.4\ \text{ms}$, $4\times 4$ ASM) with `PEXT_MOTION_GATE=1` for maximum occluded/small-target recall while still dropping idle CPU to $\sim 2\%$.

---

# 6. Conclusion

Combining a zero-spill $4\times 4$ RV32 P-Extension assembly micro-kernel, exact pure-integer `kmmac.u`/`sra.u`/`sclip32`/`insb` requantization, same-grid logit distillation (`v2.1` $\to$ `v2.1f`), and `pbsada` $8\times 6$ block motion gating pushes single-core V821B person detection from $160.28\ \text{ms}$ (Factory) down to $78.41\ \text{ms}$ (`v2.1`, zero accuracy loss) and **$37.66\ \text{ms}$ / $26.56\ \text{FPS}$ (`v2.1f`, $4.26\times$ faster)** within $1628\ \text{KiB}$ RSS. With active AI CPU down to $\sim 7.1\%$ (and $< 1\%$ in static scenes) alongside $0/438$ empty-scene false positives, real-time on-device person detection becomes practical for resource-constrained single-core mass-production IPCs.

---

# References

- [1] X. Ding, X. Zhang, N. Ma, J. Han, G. Ding, and J. Sun. *RepVGG: Making VGG-style ConvNets Great Again*. In Proc. IEEE/CVF CVPR, 2021.
- [2] G. Jocher et al. *YOLOv5*. Ultralytics, 2020.
- [3] M. Sandler, A. Howard, M. Zhu, A. Zhmoginov, and L.-C. Chen. *MobileNetV2: Inverted Residuals and Linear Bottlenecks*. In Proc. IEEE/CVF CVPR, 2018.
- [4] B. Jacob et al. *Quantization and Training of Neural Networks for Efficient Integer-Arithmetic-Only Inference*. In Proc. IEEE/CVF CVPR, 2018.
- [5] G. Hinton, O. Vinyals, and J. Dean. *Distilling the Knowledge in a Neural Network*. NeurIPS Deep Learning Workshop, 2015.
- [6] X. Jia, C. Zhu, M. Li, W. Tang, and W. Zhou. *LLVIP: A Visible-Infrared Paired Dataset for Low-Light Vision*. In Proc. IEEE/CVF ICCV Workshops, 2021.
- [7] T.-Y. Lin et al. *Microsoft COCO: Common Objects in Context*. In Proc. ECCV, 2014.
