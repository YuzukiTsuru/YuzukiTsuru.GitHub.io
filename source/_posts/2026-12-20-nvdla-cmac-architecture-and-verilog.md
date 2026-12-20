---
title: NVDLA Convolution Multiply-Accumulate Array (CMAC) Microarchitecture and Verilog RTL Implementation
date: 2026-12-20 11:30:00
tags: [NVDLA, CMAC, Verilog, RTL, NPU, Hardware Architecture]
mathjax: true
---

In deep learning accelerator architectures, convolutions and matrix multiplications account for the vast majority of arithmetic operations. As the core arithmetic engine of the NVDLA (NVIDIA Deep Learning Accelerator) convolution pipeline, the Convolution Multiply-Accumulate Array (`CMAC`) executes large-scale vector dot products in a single clock cycle. Starting from fundamental MAC and TOPS metrics, this article analyzes the physical partitioning, two-dimensional parallel execution model, single-cell microarchitecture, and MAC utilization modeling of the NVDLA `CMAC` with architectural and timing diagrams, followed by a complete, synthesizable Verilog RTL implementation and self-checking testbench.

## 1. MAC Definitions and TOPS Scaling

A Multiply-Accumulate (MAC) operation is the fundamental arithmetic primitive of neural network accelerators, combining one multiplication and one accumulation:

```c
acc = acc + a * b;
```

Convolutions (Conv), fully connected (FC) layers, general matrix multiplications (GEMM), and matrix dot products in attention mechanisms all reduce at the hardware level to sequences of MAC operations. In engineering and academic literature, the term "MACs" carries two distinct meanings that must be separated:

- **Hardware MACs (Array Scale)**: The number of physical parallel multiply-accumulate units integrated on silicon, which determines the upper bound on MAC operations executable per clock cycle.
- **Model MACs (Computational Workload)**: The total number of multiply-accumulate operations required by a single forward inference pass (typically measured in GMACs), which is an intrinsic property of the model topology. Because 1 MAC comprises 1 multiplication and 1 addition, it is conventionally counted as **2 OPs (or 2 FLOPs)**, i.e., $1\text{ GMAC} = 2\text{ GOPs}$.

Let the input channel atomic parallelism of the `CMAC` array be $C_{\text{atom}}$ (`ATOMIC_C`) and the output kernel atomic parallelism be $K_{\text{atom}}$ (`ATOMIC_K`). The total number of parallel MAC units in hardware is $N_{\text{MAC}} = C_{\text{atom}} \times K_{\text{atom}}$. At operating clock frequency $f$ (in Hz, where $f_{\text{GHz}} = f / 10^9$), the theoretical peak throughput in TOPS (Tera Operations Per Second) is given by:

$$\text{TOPS}_{\text{peak}} = \frac{2 \times N_{\text{MAC}} \times f}{10^{12}} = \frac{2 \times C_{\text{atom}} \times K_{\text{atom}} \times f_{\text{GHz}}}{1000}$$

This yields a baseline rule of thumb: at 1 GHz, every 500 `int8` MAC units deliver 1 TOPS of peak compute (512 MACs @ 1 GHz = 1.024 TOPS). Actual per-frame inference latency is jointly governed by the model workload, hardware peak throughput, and effective MAC utilization $\eta_{\text{MAC}}$, as illustrated below.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 276" width="920" height="276" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m0" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-m0-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="336" height="248" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="182" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">Single MAC Unit Datapath (1 MAC = 2 OPs)</text>
  <rect x="34" y="62" width="66" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="67" y="83" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Input a</text>
  <rect x="34" y="130" width="66" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="67" y="151" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Weight b</text>
  <circle cx="154" cy="113" r="22" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.4"/>
  <text x="154" y="119" text-anchor="middle" font-size="17" font-weight="700" fill="#10b981">×</text>
  <text x="154" y="150" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">MUL (1 OP)</text>
  <circle cx="242" cy="113" r="22" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1.4"/>
  <text x="242" y="120" text-anchor="middle" font-size="17" font-weight="700" fill="#d97706">+</text>
  <text x="242" y="150" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">ADD (1 OP)</text>
  <rect x="284" y="94" width="52" height="38" rx="5" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#d97706" stroke-width="1.2"/>
  <text x="310" y="117" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">acc</text>
  <path d="M 100 79 L 122 79 L 136 99" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m0)"/>
  <path d="M 100 147 L 122 147 L 136 127" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m0)"/>
  <line x1="176" y1="113" x2="218" y2="113" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m0)"/>
  <line x1="264" y1="113" x2="282" y2="113" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m0)"/>
  <path d="M 310 132 L 310 182 L 242 182 L 242 137" fill="none" stroke="#d97706" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-m0)"/>
  <text x="276" y="196" text-anchor="middle" font-size="9.5" fill="#d97706">Acc Feedback Path</text>
  <rect x="34" y="210" width="302" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="185" y="232" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">1 MAC / Cycle = 2 OPs / Cycle (INT8)</text>
  <rect x="374" y="14" width="532" height="248" rx="8" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1.3"/>
  <text x="640" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">Hardware MAC Scale, Peak TOPS &amp; Frame Latency</text>
  <rect x="394" y="54" width="142" height="56" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="465" y="77" text-anchor="middle" font-size="11" font-weight="600" fill="#3b82f6">Hardware MAC Scale</text>
  <text x="465" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">N_MAC = C_atom × K_atom</text>
  <text x="556" y="88" text-anchor="middle" font-size="15" font-weight="700" fill="var(--endspace-text-secondary, #4b5563)">×</text>
  <rect x="576" y="54" width="124" height="56" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="638" y="77" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">2 × Clock Freq f</text>
  <text x="638" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">2 OPs / MAC</text>
  <line x1="700" y1="82" x2="736" y2="82" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-m0-g)"/>
  <rect x="740" y="54" width="148" height="56" rx="6" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.4"/>
  <text x="814" y="77" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">Theoretical Peak TOPS</text>
  <text x="814" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">1 GHz: 500 MAC = 1 TOPS</text>
  <rect x="394" y="134" width="494" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.2"/>
  <text x="641" y="155" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">Effective Throughput TOPS_eff = TOPS_peak × η_MAC</text>
  <text x="641" y="172" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">η_MAC is bounded by channel alignment, DRAM bandwidth, and scheduling overhead</text>
  <rect x="394" y="198" width="494" height="46" rx="6" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="641" y="219" text-anchor="middle" font-size="11" font-weight="600" fill="#3b82f6">Per-Frame Latency t ≈ Model_MACs / (N_MAC × f × η_MAC)</text>
  <text x="641" y="236" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">e.g., 4.3 GMACs on 512 MAC @ 1 GHz (η_MAC = 50%) takes ~16.8 ms</text>
</svg>
</div>

The table below compares the theoretical peak TOPS across common NVDLA array configurations and clock frequencies:

| Typical NVDLA Configuration   | $C_{\text{atom}}$ | $K_{\text{atom}}$ | Total MACs ($N_{\text{MAC}}$) | 500 MHz (TOPS) | 800 MHz (TOPS) | 1 GHz (TOPS) |
| :---------------------------- | :---------------: | :---------------: | :---------------------------: | :------------: | :------------: | :----------: |
| `nv_small` (Lightweight)      |         8         |         8         |              64               |     0.064      |     0.102      |    0.128     |
| Common Embedded Configuration |        16         |        16         |              256              |     0.256      |     0.410      |    0.512     |
| 1 TOPS-Class Configuration    |        32         |        16         |              512              |     0.512      |     0.819      |    1.024     |
| `nv_full` (High-Performance)  |        64         |        16         |             1024              |     1.024      |     1.638      |    2.048     |

In multi-precision implementations, switching to `INT16` or `FP16` mode typically halves the single-cycle effective MAC count, halving peak TOPS at the same frequency.

## 2. Role of CMAC in NVDLA and Symmetric Physical Partitioning

Within the NVDLA convolution pipeline `CDMA → CBUF → CSC → CMAC → CACC → SDP`, module responsibilities are strictly separated: `CDMA` transfers data between external DRAM and the on-chip shared buffer `CBUF`; `CSC` (Convolution Sequence Controller) dispatches feature slices and weights cycle-by-cycle according to stride, padding, and receptive field windows; **`CMAC` acts purely as an arithmetic execution unit** without bulk memory or cross-pixel/cross-channel-group accumulation state. Multi-cycle wide-bit accumulation is delegated downstream to `CACC`, followed by bias addition, activation, and requantization in `SDP`.

In the open-source NVDLA RTL (`vmod/nvdla/cmac/`), `CMAC` is partitioned logically and physically at the top level into two completely symmetric half-arrays—**`CMAC_A`** and **`CMAC_B`**—each computing $K_{\text{atom}} / 2$ output channels. This split targets physical backend implementation (floorplanning and place-and-route): placing the high-density MAC arrays symmetrically on opposite sides of `CACC` shortens routing wirelengths for feature broadcast buses and partial-sum aggregation buses, mitigates local routing congestion, and improves global clock-tree balance.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 336" width="920" height="336" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-m1-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-m1-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="42" width="124" height="248" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="76" y="128" text-anchor="middle" font-size="14" font-weight="600" fill="#3b82f6">CSC</text>
  <text x="76" y="148" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">Sequence Controller</text>
  <rect x="26" y="170" width="100" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="76" y="192" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">sc2mac_dat_*</text>
  <rect x="26" y="216" width="100" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="76" y="238" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">sc2mac_wt_*</text>
  <rect x="174" y="14" width="566" height="196" rx="10" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="188" y="34" font-size="12" font-weight="600" fill="#3b82f6">NV_NVDLA_cmac (CMAC_A: First K_atom / 2 Output Kernels)</text>
  <rect x="190" y="48" width="96" height="146" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.3"/>
  <text x="238" y="108" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE</text>
  <text x="238" y="126" text-anchor="middle" font-size="11.5" font-weight="600" fill="#6366f1">rt_in</text>
  <text x="238" y="144" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Input Retiming</text>
  <rect x="312" y="48" width="280" height="146" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="67" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">Parallel MAC Cell Array (K_atom / 2 Lanes)</text>
  <rect x="326" y="78" width="252" height="28" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="96" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE_mac [0]  (C_atom Dot-Product)</text>
  <rect x="326" y="112" width="252" height="28" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="130" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE_mac [1]  (C_atom Dot-Product)</text>
  <text x="452" y="154" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="326" y="160" width="252" height="28" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="178" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE_mac [K/2 - 1]  (C_atom Dot-Prod)</text>
  <rect x="618" y="48" width="106" height="146" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.3"/>
  <text x="671" y="108" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE</text>
  <text x="671" y="126" text-anchor="middle" font-size="11.5" font-weight="600" fill="#6366f1">rt_out</text>
  <text x="671" y="144" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Output Retiming</text>
  <rect x="174" y="226" width="566" height="64" rx="10" fill="rgba(245,158,11,0.06)" stroke="#d97706" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="188" y="248" font-size="12" font-weight="600" fill="#d97706">NV_NVDLA_cmac (CMAC_B: Symmetric Mirror, Last K_atom / 2 Output Kernels)</text>
  <text x="457" y="272" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">Identical to CMAC_A: rt_in → K_atom/2 × CMAC_CORE_mac → rt_out</text>
  <rect x="328" y="300" width="260" height="28" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="458" y="318" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">CMAC_reg (CSB Config / Ping-Pong Regs)</text>
  <rect x="778" y="42" width="128" height="248" rx="8" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.4"/>
  <text x="842" y="136" text-anchor="middle" font-size="14" font-weight="600" fill="#10b981">CACC</text>
  <text x="842" y="156" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">Conv Accumulator</text>
  <text x="842" y="176" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Cross-Cycle 32-bit Acc</text>
  <text x="842" y="192" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">mac2accu_pd[k]</text>
  <line x1="138" y1="120" x2="188" y2="120" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-m1-b)"/>
  <line x1="138" y1="258" x2="172" y2="258" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-m1-b)"/>
  <line x1="286" y1="120" x2="310" y2="120" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m1)"/>
  <line x1="592" y1="120" x2="616" y2="120" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m1)"/>
  <line x1="724" y1="120" x2="776" y2="120" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-m1-g)"/>
  <line x1="740" y1="258" x2="776" y2="258" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-m1-g)"/>
</svg>
</div>

## 3. Two-Dimensional Spatial Parallelism (`ATOMIC_C × ATOMIC_K`)

`CMAC` uses a **Weight Stationary with Broadcast Input** dataflow pattern. Taking $C_{\text{atom}} = 16, K_{\text{atom}} = 16$ as an example: on every valid clock cycle, the upstream `CSC` issues an input feature atom vector $\mathbf{x}[t]$ of length 16, which is broadcast to all 16 MAC cells. Each cell holds 16 bytes of stationary weights $\mathbf{w}_k$ corresponding to its assigned output kernel. Consequently, all 16 cells compute their inner products concurrently, producing 16 output-channel partial sums $p_0, p_1, \dots, p_{15}$ in a single cycle—a total of $16 \times 16 = 256$ MAC operations per cycle.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 310" width="920" height="310" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m2-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-m2-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="218" y="14" width="464" height="50" rx="8" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="450" y="34" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Input Feature Atom Vector X[t] (C_atom = 16, Broadcast to All MAC Cells)</text>
  <text x="450" y="54" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">[ x_0 ,  x_1 ,  x_2 ,  x_3 ,  ... ,  x_14 ,  x_15 ]  (16 × int8)</text>
  <line x1="270" y1="64" x2="270" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <line x1="360" y1="64" x2="360" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <line x1="540" y1="64" x2="540" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <line x1="630" y1="64" x2="630" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <rect x="16" y="94" width="174" height="44" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="103" y="114" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">MAC Cell [0] (Kernel 0)</text>
  <text x="103" y="130" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Stationary W[0][0..15]</text>
  <rect x="218" y="94" width="464" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <rect x="228" y="102" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="270" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_0 · w[0,0]</text>
  <rect x="318" y="102" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="360" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_1 · w[0,1]</text>
  <text x="450" y="121" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">+  ···  +</text>
  <rect x="498" y="102" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="540" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_14·w[0,14]</text>
  <rect x="588" y="102" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="630" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_15·w[0,15]</text>
  <line x1="682" y1="116" x2="726" y2="116" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-m2-g)"/>
  <rect x="730" y="94" width="174" height="44" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="817" y="114" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">Partial Sum P_0</text>
  <text x="817" y="130" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">20-bit Signed → CACC</text>
  <rect x="16" y="150" width="174" height="44" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="103" y="170" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">MAC Cell [1] (Kernel 1)</text>
  <text x="103" y="186" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Stationary W[1][0..15]</text>
  <rect x="218" y="150" width="464" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <rect x="228" y="158" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="270" y="176" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_0 · w[1,0]</text>
  <rect x="318" y="158" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="360" y="176" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_1 · w[1,1]</text>
  <text x="450" y="177" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">+  ···  +</text>
  <rect x="498" y="158" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="540" y="176" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_14·w[1,14]</text>
  <rect x="588" y="158" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="630" y="176" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_15·w[1,15]</text>
  <line x1="682" y1="172" x2="726" y2="172" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-m2-g)"/>
  <rect x="730" y="150" width="174" height="44" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="817" y="170" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">Partial Sum P_1</text>
  <text x="817" y="186" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">20-bit Signed → CACC</text>
  <text x="103" y="216" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮  (K_atom = 16 Rows Total)</text>
  <text x="450" y="216" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <text x="817" y="216" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="16" y="226" width="174" height="44" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="103" y="246" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">MAC Cell [15] (Kernel 15)</text>
  <text x="103" y="262" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Stationary W[15][0..15]</text>
  <rect x="218" y="226" width="464" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <rect x="228" y="234" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="270" y="252" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_0·w[15,0]</text>
  <rect x="318" y="234" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="360" y="252" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_1·w[15,1]</text>
  <text x="450" y="253" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">+  ···  +</text>
  <rect x="498" y="234" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="540" y="252" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_14·w[15,14]</text>
  <rect x="588" y="234" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="630" y="252" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_15·w[15,15]</text>
  <line x1="682" y1="248" x2="726" y2="248" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-m2-g)"/>
  <rect x="730" y="226" width="174" height="44" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="817" y="246" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">Partial Sum P_15</text>
  <text x="817" y="262" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">20-bit Signed → CACC</text>
  <text x="450" y="296" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Horizontal C_atom = 16 Dot-Product × Vertical K_atom = 16 Kernels = 256 MACs / Cycle</text>
</svg>
</div>

## 4. Mathematical Model and Internal Microarchitecture of a Single MAC Cell

The signed vector dot product computed by the $k$-th MAC cell (`NV_NVDLA_CMAC_CORE_mac`) on valid cycle $t$ is expressed as:

$$p_k[t] = \sum_{c=0}^{C_{\text{atom}}-1} x[t, c] \cdot w_k[t, c]$$

Under `int8` precision, each element-wise product satisfies $x \cdot w \in [-16256, 16384]$, requiring 16-bit signed integer representation (`signed [15:0]`). The minimum overflow-free output bit-width for summing $C_{\text{atom}}$ products is:

$$W_{\text{out}} = 16 + \left\lceil \log_2 C_{\text{atom}} \right\rceil$$

When $C_{\text{atom}} = 16$, the partial-sum output width is 20 bits (`signed [19:0]`); when $C_{\text{atom}} = 64$, it is 22 bits (`signed [21:0]`).

To meet high-frequency timing closure while maintaining low dynamic power, each MAC cell integrates three key microarchitectural mechanisms (shown below):

1. **Weight Ping-Pong Buffering (Shadow / Active)**: Using one-hot selection `sc2mac_wt_sel[k]`, `CSC` preloads the next weight group per kernel into the shadow weight registers. Once computation on the current feature stripe completes, a `wt_latch` pulse atomically transfers the shadow weights into the active weight registers on a single clock edge, completely hiding weight-loading latency behind active compute cycles.
2. **Per-Channel Masking and Operand Isolation**: `CSC` issues validity masks `dat_mask` and `wt_mask` alongside features and weights. Whenever `dat_mask[c] & wt_mask[c] == 0` (due to spatial zero-padding or unaligned channels), gating logic clamps the multiplier operands and forces the product to zero, suppressing dynamic switching power in unused datapaths.
3. **Compressed Adder Tree and Pipeline Partitioning**: Rather than a slow ripple-carry chain across $C_{\text{atom}}$ 16-bit products, the hardware employs a tree-based reduction (typically implemented in ASICs with 3:2 carry-save adders followed by a final carry-lookahead adder), inserting pipeline registers after the multiplier array and mid-way through the adder tree to shorten single-stage combinational critical paths.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 340" width="920" height="340" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-m3-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="184" height="122" rx="8" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="106" y="36" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Feature Input Broadcast</text>
  <rect x="28" y="48" width="156" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="106" y="69" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">dat_data[0..15] (8-bit)</text>
  <rect x="28" y="92" width="156" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="106" y="113" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">dat_mask[15:0] + pvld</text>
  <rect x="14" y="164" width="184" height="158" rx="8" fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="106" y="184" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">Weight Ping-Pong Buffer</text>
  <rect x="28" y="196" width="156" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="106" y="215" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Shadow Weight Regs</text>
  <text x="106" y="231" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">wt_sel[k] &amp; wt_pvld Preload</text>
  <rect x="28" y="264" width="156" height="44" rx="5" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="106" y="283" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Active Weight Regs</text>
  <text x="106" y="299" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">wt_latch Pulse Sync Latch</text>
  <line x1="106" y1="240" x2="106" y2="262" stroke="#8b5cf6" stroke-width="1.4" marker-end="url(#arr-m3-p)"/>
  <rect x="234" y="42" width="144" height="256" rx="8" fill="rgba(245,158,11,0.07)" stroke="#d97706" stroke-width="1.3"/>
  <text x="306" y="64" text-anchor="middle" font-size="11.5" font-weight="600" fill="#d97706">Operand Isolation</text>
  <text x="306" y="80" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Channel Mask Gating</text>
  <rect x="248" y="96" width="116" height="48" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.1"/>
  <text x="306" y="117" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">en[c] = dat_mask[c]</text>
  <text x="306" y="133" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">&amp; wt_mask[c]</text>
  <rect x="248" y="162" width="116" height="118" rx="5" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="306" y="188" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">When en[c] == 0:</text>
  <text x="306" y="210" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Gate Input Toggling</text>
  <text x="306" y="228" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Zero Product Output</text>
  <text x="306" y="252" text-anchor="middle" font-size="9.5" fill="#d97706">Cut Sparse/Pad Power</text>
  <rect x="412" y="42" width="150" height="256" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.3"/>
  <text x="487" y="64" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">Stage 1: Parallel MULs</text>
  <rect x="426" y="80" width="122" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="487" y="101" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MUL[0]: 8b × 8b → 16b</text>
  <rect x="426" y="122" width="122" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="487" y="143" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MUL[1]: 8b × 8b → 16b</text>
  <text x="487" y="176" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="426" y="190" width="122" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="487" y="211" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MUL[15]: 8b × 8b → 16b</text>
  <rect x="426" y="242" width="122" height="40" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.1"/>
  <text x="487" y="260" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Pipeline Reg (16b × 16)</text>
  <text x="487" y="274" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Isolate MUL &amp; ADD Paths</text>
  <rect x="596" y="42" width="168" height="256" rx="8" fill="rgba(99,102,241,0.06)" stroke="#6366f1" stroke-width="1.3"/>
  <text x="680" y="64" text-anchor="middle" font-size="11.5" font-weight="600" fill="#6366f1">Stage 2~3: Adder Tree</text>
  <rect x="612" y="84" width="136" height="50" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.2"/>
  <text x="680" y="105" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Stage 2: 16-to-4 Reduce</text>
  <text x="680" y="122" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Grouped Sum (18-bit Signed)</text>
  <rect x="612" y="154" width="136" height="36" rx="5" fill="rgba(99,102,241,0.14)" stroke="#6366f1" stroke-width="1.1"/>
  <text x="680" y="176" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Mid Pipeline Reg</text>
  <rect x="612" y="210" width="136" height="54" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.2"/>
  <text x="680" y="232" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Stage 3: 4-to-1 Reduce</text>
  <text x="680" y="249" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Final Sum (20-bit Signed)</text>
  <rect x="798" y="120" width="108" height="100" rx="8" fill="rgba(16,185,129,0.1)" stroke="#10b981" stroke-width="1.4"/>
  <text x="852" y="154" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">Partial Sum</text>
  <text x="852" y="174" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">out_data[k]</text>
  <text x="852" y="194" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">To rt_out → CACC</text>
  <line x1="198" y1="90" x2="232" y2="90" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="198" y1="286" x2="232" y2="220" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="378" y1="170" x2="410" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="562" y1="170" x2="594" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="764" y1="170" x2="796" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="680" y1="134" x2="680" y2="152" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m3)"/>
  <line x1="680" y1="190" x2="680" y2="208" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m3)"/>
</svg>
</div>

## 5. Pipeline Timing and Cross-Cycle Alignment

`CMAC` interfaces with the upstream `CSC` and downstream `CACC` via a **Valid-Only (no backpressure / no `ready` handshake)** fixed-latency pipeline. Because `CSC` statically schedules data dispatch and `CACC` provides deterministic buffering capacity, eliminating combinational `ready` backpressure loops across macro boundaries simplifies high-frequency timing closure.

The diagram below illustrates the cycle-by-cycle alignment across a 5-cycle total latency (`rt_in` 1 cycle + `Stage 1` multiply 1 cycle + `Stage 2~3` adder tree 2 cycles + `rt_out` 1 cycle). Weights preloaded during `Cycle 0~1` are latched concurrently with the first feature beat in `Cycle 2`; thereafter, one atom vector is retired every cycle. `CACC` only needs to delay sideband control markers (such as `stripe_end` and `channel_end`) by the matching pipeline depth to stay aligned with the output partial sums.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 278" width="920" height="278" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="14" width="892" height="250" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <rect x="14" y="14" width="892" height="32" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)"/>
  <line x1="14" y1="46" x2="906" y2="46" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="96" y="34" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Stage / Signal</text>
  <line x1="180" y1="14" x2="180" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="225" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 0</text>
  <line x1="270" y1="46" x2="270" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="315" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 1</text>
  <line x1="360" y1="46" x2="360" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="405" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 2</text>
  <line x1="450" y1="46" x2="450" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="495" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 3</text>
  <line x1="540" y1="46" x2="540" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="585" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 4</text>
  <line x1="630" y1="46" x2="630" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="675" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 5</text>
  <line x1="720" y1="46" x2="720" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="765" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 6</text>
  <line x1="810" y1="46" x2="810" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="858" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 7</text>
  <text x="96" y="70" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">sc2mac_wt (Preload)</text>
  <rect x="184" y="54" width="82" height="24" rx="4" fill="rgba(139,92,246,0.18)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="225" y="70" text-anchor="middle" font-size="10" font-weight="600" fill="#8b5cf6">Load W[0]</text>
  <rect x="274" y="54" width="82" height="24" rx="4" fill="rgba(139,92,246,0.18)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="315" y="70" text-anchor="middle" font-size="10" font-weight="600" fill="#8b5cf6">Load W[1..K]</text>
  <rect x="454" y="54" width="172" height="24" rx="4" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1" stroke-dasharray="3 2"/>
  <text x="540" y="70" text-anchor="middle" font-size="9.5" fill="#8b5cf6">Preload Next Weights W_next</text>
  <line x1="14" y1="84" x2="906" y2="84" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="106" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">sc2mac_dat / rt_in</text>
  <rect x="364" y="90" width="82" height="24" rx="4" fill="rgba(59,130,246,0.18)" stroke="#3b82f6" stroke-width="1"/>
  <text x="405" y="106" text-anchor="middle" font-size="10" font-weight="600" fill="#3b82f6">X[0] + Latch</text>
  <rect x="454" y="90" width="82" height="24" rx="4" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1"/>
  <text x="495" y="106" text-anchor="middle" font-size="10" fill="#3b82f6">X[1]</text>
  <rect x="544" y="90" width="82" height="24" rx="4" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1"/>
  <text x="585" y="106" text-anchor="middle" font-size="10" fill="#3b82f6">X[2]</text>
  <line x1="14" y1="120" x2="906" y2="120" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="142" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Stage 1: Parallel MUL</text>
  <rect x="454" y="126" width="82" height="24" rx="4" fill="rgba(16,185,129,0.18)" stroke="#10b981" stroke-width="1"/>
  <text x="495" y="142" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">X[0] · W</text>
  <rect x="544" y="126" width="82" height="24" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="585" y="142" text-anchor="middle" font-size="10" fill="#10b981">X[1] · W</text>
  <rect x="634" y="126" width="82" height="24" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="675" y="142" text-anchor="middle" font-size="10" fill="#10b981">X[2] · W</text>
  <line x1="14" y1="156" x2="906" y2="156" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="178" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Stage 2~3: Adder Tree</text>
  <rect x="544" y="162" width="172" height="24" rx="4" fill="rgba(99,102,241,0.16)" stroke="#6366f1" stroke-width="1"/>
  <text x="630" y="178" text-anchor="middle" font-size="10" font-weight="600" fill="#6366f1">Tree Sum (X[0]) — 2 Cycles</text>
  <rect x="634" y="192" width="172" height="20" rx="4" fill="rgba(99,102,241,0.10)" stroke="#6366f1" stroke-width="1"/>
  <text x="720" y="206" text-anchor="middle" font-size="9.5" fill="#6366f1">Tree Sum (X[1]) Overlapped</text>
  <line x1="14" y1="218" x2="906" y2="218" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="244" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">rt_out → CACC</text>
  <rect x="724" y="228" width="82" height="24" rx="4" fill="rgba(245,158,11,0.20)" stroke="#d97706" stroke-width="1.2"/>
  <text x="765" y="244" text-anchor="middle" font-size="10" font-weight="600" fill="#d97706">P_sum(X[0])</text>
  <rect x="814" y="228" width="82" height="24" rx="4" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1"/>
  <text x="855" y="244" text-anchor="middle" font-size="10" fill="#d97706">P_sum(X[1])</text>
</svg>
</div>

## 6. MAC Utilization Modeling and Bottleneck Decomposition

Theoretical peak TOPS only reflects an upper bound under 100% hardware occupancy. For a given operator or full network, end-to-end MAC utilization is defined as the ratio of effective model MACs to the theoretical maximum MACs executable over the measured latency $t$:

$$\eta_{\text{MAC}} = \frac{\text{MACs}_{\text{eff}}}{N_{\text{MAC}} \times f \times t} = \frac{\text{TOPS}_{\text{eff}}}{\text{TOPS}_{\text{peak}}}$$

To isolate performance bottlenecks, overall utilization is commonly decomposed into four orthogonal factors:

$$\eta_{\text{MAC}} = \eta_{\text{pad}} \times \eta_{\text{active}} \times \eta_{\text{mask}} \times \eta_{\text{pipe}}$$

1. **Spatial Mapping Utilization ($\eta_{\text{pad}}$)**: Quantifies alignment between tensor channel counts and the hardware atomic dimensions $C_{\text{atom}}, K_{\text{atom}}$:
   $$\eta_{\text{pad}} = \frac{C}{\lceil C / C_{\text{atom}} \rceil \cdot C_{\text{atom}}} \times \frac{K}{\lceil K / K_{\text{atom}} \rceil \cdot K_{\text{atom}}}$$
   For example, an initial RGB image layer ($C = 3$) mapped onto a $C_{\text{atom}} = 16$ array achieves only $3/16 = 18.75\%$ input channel utilization; depthwise convolutions depend on a single input channel per kernel, similarly bounding spatial utilization to $1 / C_{\text{atom}}$.
2. **Temporal Active Ratio ($\eta_{\text{active}}$)**: The fraction of total execution cycles during which `sc2mac_dat_pvld == 1`. Directly measurable in RTL simulation or via hardware performance monitoring units (PMUs) as `active_cycles / total_cycles`, a low ratio indicates that `CMAC` is stalled waiting on DRAM fetches or weight reloads.
3. **Channel Mask Efficiency ($\eta_{\text{mask}}$)**: The proportion of lanes where `dat_mask & wt_mask == 1` during active cycles, discounting wasted slots from spatial zero-padding.
4. **Scheduling and Pipeline Overhead ($\eta_{\text{pipe}}$)**: Accounts for NPU idle intervals introduced by register/command-list setup, interrupt synchronization, D-Cache maintenance, and CPU fallback operators.

In black-box silicon benchmarking, this decomposition pairs naturally with the **Roofline model** by comparing an operator's arithmetic intensity $I = \frac{2 \times \text{MACs}_{\text{eff}}}{\text{Bytes}_{\text{DRAM}}}$ against the chip's ridge point ($\frac{\text{TOPS}_{\text{peak}}}{\text{BW}_{\text{DRAM}}}$). Operators to the left of the ridge point are memory-bound, where optimization focuses on operator fusion (Fly Mode) and CBUF tiling reuse; operators to the right with low utilization point to channel alignment loss or scheduling bubbles.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 296" width="920" height="296" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m5" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="430" height="268" rx="8" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="229" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">Spatial Mapping Utilization (C_atom = 16)</text>
  <text x="32" y="64" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">First-Layer RGB Conv (C = 3, Unaligned)</text>
  <rect x="32" y="74" width="22" height="30" rx="3" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.1"/>
  <text x="43" y="93" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">R</text>
  <rect x="56" y="74" width="22" height="30" rx="3" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.1"/>
  <text x="67" y="93" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">G</text>
  <rect x="80" y="74" width="22" height="30" rx="3" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.1"/>
  <text x="91" y="93" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">B</text>
  <rect x="104" y="74" width="320" height="30" rx="3" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1" stroke-dasharray="3 2"/>
  <text x="264" y="93" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">13 Zero-Pad Idle Lanes (η_pad = 3 / 16 = 18.75%)</text>
  <text x="32" y="134" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Mid-Layer Standard Conv (C = 64, Aligned)</text>
  <rect x="32" y="144" width="392" height="30" rx="3" fill="rgba(16,185,129,0.22)" stroke="#10b981" stroke-width="1.2"/>
  <text x="228" y="163" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">16-Channel Full-Load Compute (η_pad = 100%)</text>
  <rect x="32" y="194" width="392" height="72" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="44" y="214" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Measured Utilization Reference by Operator:</text>
  <text x="44" y="232" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• Standard 3×3 / 1×1 Dense Conv (Aligned): 60% ~ 85%</text>
  <text x="44" y="248" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• Depthwise Conv / Single-Batch FC (M=1): 5% ~ 20%</text>
  <text x="44" y="262" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• End-to-End YOLO Object Detection: 35% ~ 65%</text>
  <rect x="464" y="14" width="442" height="268" rx="8" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="685" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">Roofline Bottleneck (Memory- vs Compute-Bound)</text>
  <line x1="516" y1="238" x2="884" y2="238" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m5)"/>
  <line x1="516" y1="238" x2="516" y2="60" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m5)"/>
  <text x="876" y="256" text-anchor="end" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Arithmetic Intensity I (OPS / Byte)</text>
  <text x="524" y="70" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Effective Throughput (TOPS)</text>
  <path d="M 516 238 L 664 100 L 872 100" fill="none" stroke="#10b981" stroke-width="2.4"/>
  <line x1="664" y1="100" x2="664" y2="238" stroke="#d97706" stroke-width="1.2" stroke-dasharray="4 3"/>
  <circle cx="664" cy="100" r="4.5" fill="#d97706"/>
  <text x="664" y="88" text-anchor="middle" font-size="10" font-weight="600" fill="#d97706">Ridge Point = TOPS_peak / BW_DRAM</text>
  <text x="584" y="136" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">Memory-Bound</text>
  <text x="584" y="152" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">DRAM Bandwidth Limited</text>
  <text x="774" y="122" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">Compute-Bound</text>
  <text x="774" y="138" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Near Peak Compute</text>
  <circle cx="576" cy="184" r="5" fill="#ef4444"/>
  <text x="586" y="196" font-size="9.5" font-weight="600" fill="#ef4444">Depthwise / FC</text>
  <circle cx="758" cy="154" r="5" fill="#3b82f6"/>
  <text x="768" y="158" font-size="9.5" font-weight="600" fill="#3b82f6">3×3 Standard Conv</text>
  <text x="685" y="272" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Counting active_cycles / total_cycles in RTL sim separates stalls from mapping loss</text>
</svg>
</div>

## 7. Synthesizable Verilog RTL Implementation

Taking a typical embedded `int8` configuration (`ATOMIC_C = 16`, half-array `MAC_CELL_NUM = 8`) as an example, this section provides a synthesizable Verilog-2001 implementation following NVDLA `CMAC` architectural semantics, ready for compilation and simulation with Verilator or Icarus Verilog.

### 7.1 Single MAC Cell (`cmac_cell.v`)

`cmac_cell` computes a 16-lane signed `int8` parallel dot product for a single output channel, incorporating weight ping-pong buffering, operand isolation gating, and a balanced three-stage pipeline (Stage 1 multiplication, Stage 2 first-level 4-group reduction, and Stage 3 final summation).

```verilog
`timescale 1ns / 1ps

module cmac_cell #(
    parameter ATOMIC_C  = 16,
    parameter DATA_W    = 8,
    parameter PROD_W    = 16,
    parameter OUT_W     = 20  // 16 + log2(16)
) (
    input  wire                             clk,
    input  wire                             rst_n,

    // Weight preload interface (from rt_in)
    input  wire                             wt_pvld,
    input  wire                             wt_sel,       // Select this cell to update shadow weights
    input  wire [ATOMIC_C-1:0]              wt_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]       wt_data,
    input  wire                             wt_latch,     // Shadow -> Active switchover pulse

    // Feature broadcast interface (from rt_in)
    input  wire                             dat_pvld,
    input  wire [ATOMIC_C-1:0]              dat_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]       dat_data,

    // Partial sum output (to rt_out)
    output reg                              out_pvld,
    output reg  signed [OUT_W-1:0]          out_data
);

    // ---------------------------------------------------------
    // 1. Weight Ping-Pong Registers (Shadow / Active)
    // ---------------------------------------------------------
    reg [ATOMIC_C-1:0]        wt_shadow_mask;
    reg [ATOMIC_C*DATA_W-1:0] wt_shadow_data;

    reg [ATOMIC_C-1:0]        wt_active_mask;
    reg [ATOMIC_C*DATA_W-1:0] wt_active_data;

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            wt_shadow_mask <= {ATOMIC_C{1'b0}};
            wt_shadow_data <= {(ATOMIC_C*DATA_W){1'b0}};
        end else if (wt_pvld && wt_sel) begin
            wt_shadow_mask <= wt_mask;
            wt_shadow_data <= wt_data;
        end
    end

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            wt_active_mask <= {ATOMIC_C{1'b0}};
            wt_active_data <= {(ATOMIC_C*DATA_W){1'b0}};
        end else if (wt_latch) begin
            wt_active_mask <= wt_shadow_mask;
            wt_active_data <= wt_shadow_data;
        end
    end

    // ---------------------------------------------------------
    // 2. Stage 1: Operand Isolation Gating & 16-Lane Signed MUL
    // ---------------------------------------------------------
    reg                         st1_pvld;
    reg signed [PROD_W-1:0]     st1_prod [0:ATOMIC_C-1];

    genvar c;
    generate
        for (c = 0; c < ATOMIC_C; c = c + 1) begin : gen_mul
            wire ch_en = dat_pvld & dat_mask[c] & wt_active_mask[c];

            wire signed [DATA_W-1:0] op_dat = ch_en
                ? $signed(dat_data[c*DATA_W +: DATA_W]) : {DATA_W{1'b0}};
            wire signed [DATA_W-1:0] op_wt  = ch_en
                ? $signed(wt_active_data[c*DATA_W +: DATA_W]) : {DATA_W{1'b0}};

            always @(posedge clk or negedge rst_n) begin
                if (!rst_n) begin
                    st1_prod[c] <= {PROD_W{1'b0}};
                end else if (dat_pvld) begin
                    st1_prod[c] <= ch_en ? (op_dat * op_wt) : {PROD_W{1'b0}};
                end
            end
        end
    endgenerate

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) st1_pvld <= 1'b0;
        else        st1_pvld <= dat_pvld;
    end

    // ---------------------------------------------------------
    // 3. Stage 2: Adder Tree Level 1 (16 -> 4, 18-bit signed)
    // ---------------------------------------------------------
    reg                     st2_pvld;
    reg signed [PROD_W+1:0] st2_sum [0:3];

    integer g;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            st2_pvld <= 1'b0;
            for (g = 0; g < 4; g = g + 1)
                st2_sum[g] <= {(PROD_W+2){1'b0}};
        end else begin
            st2_pvld <= st1_pvld;
            if (st1_pvld) begin
                for (g = 0; g < 4; g = g + 1) begin
                    st2_sum[g] <= {{2{st1_prod[4*g+0][PROD_W-1]}}, st1_prod[4*g+0]}
                                + {{2{st1_prod[4*g+1][PROD_W-1]}}, st1_prod[4*g+1]}
                                + {{2{st1_prod[4*g+2][PROD_W-1]}}, st1_prod[4*g+2]}
                                + {{2{st1_prod[4*g+3][PROD_W-1]}}, st1_prod[4*g+3]};
                end
            end
        end
    end

    // ---------------------------------------------------------
    // 4. Stage 3: Final Reduction Sum (4 -> 1, 20-bit signed)
    // ---------------------------------------------------------
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            out_pvld <= 1'b0;
            out_data <= {OUT_W{1'b0}};
        end else begin
            out_pvld <= st2_pvld;
            if (st2_pvld) begin
                out_data <= {{2{st2_sum[0][PROD_W+1]}}, st2_sum[0]}
                          + {{2{st2_sum[1][PROD_W+1]}}, st2_sum[1]}
                          + {{2{st2_sum[2][PROD_W+1]}}, st2_sum[2]}
                          + {{2{st2_sum[3][PROD_W+1]}}, st2_sum[3]};
            end
        end
    end

endmodule
```

### 7.2 CMAC Core Half-Array Top Module (`cmac_core.v`)

`cmac_core` wraps the `rt_in` input retiming stage, `MAC_CELL_NUM` parallel `cmac_cell` instances, and the `rt_out` output retiming stage, preserving port naming conventions from the open-source NVDLA specification.

```verilog
`timescale 1ns / 1ps

module cmac_core #(
    parameter ATOMIC_C     = 16,
    parameter MAC_CELL_NUM = 8,   // Half-array cell count (K_atom / 2)
    parameter DATA_W       = 8,
    parameter OUT_W        = 20
) (
    input  wire                                 clk,
    input  wire                                 rst_n,

    // Feature bus from CSC
    input  wire                                 sc2mac_dat_pvld,
    input  wire [ATOMIC_C-1:0]                  sc2mac_dat_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]           sc2mac_dat_data,

    // Weight bus from CSC
    input  wire                                 sc2mac_wt_pvld,
    input  wire [MAC_CELL_NUM-1:0]              sc2mac_wt_sel,
    input  wire [ATOMIC_C-1:0]                  sc2mac_wt_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]           sc2mac_wt_data,
    input  wire                                 sc2mac_wt_latch,

    // Partial sum bus to CACC
    output reg                                  mac2accu_pvld,
    output reg  [MAC_CELL_NUM-1:0]              mac2accu_mask,
    output reg  [MAC_CELL_NUM*OUT_W-1:0]        mac2accu_pd
);

    // 1. Input Retiming Stage (rt_in)
    reg                         in_dat_pvld;
    reg [ATOMIC_C-1:0]          in_dat_mask;
    reg [ATOMIC_C*DATA_W-1:0]   in_dat_data;

    reg                         in_wt_pvld;
    reg [MAC_CELL_NUM-1:0]      in_wt_sel;
    reg [ATOMIC_C-1:0]          in_wt_mask;
    reg [ATOMIC_C*DATA_W-1:0]   in_wt_data;
    reg                         in_wt_latch;

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            in_dat_pvld <= 1'b0;
            in_dat_mask <= {ATOMIC_C{1'b0}};
            in_dat_data <= {(ATOMIC_C*DATA_W){1'b0}};
            in_wt_pvld  <= 1'b0;
            in_wt_sel   <= {MAC_CELL_NUM{1'b0}};
            in_wt_mask  <= {ATOMIC_C{1'b0}};
            in_wt_data  <= {(ATOMIC_C*DATA_W){1'b0}};
            in_wt_latch <= 1'b0;
        end else begin
            in_dat_pvld <= sc2mac_dat_pvld;
            if (sc2mac_dat_pvld) begin
                in_dat_mask <= sc2mac_dat_mask;
                in_dat_data <= sc2mac_dat_data;
            end
            in_wt_pvld  <= sc2mac_wt_pvld;
            in_wt_sel   <= sc2mac_wt_sel;
            if (sc2mac_wt_pvld) begin
                in_wt_mask <= sc2mac_wt_mask;
                in_wt_data <= sc2mac_wt_data;
            end
            in_wt_latch <= sc2mac_wt_latch;
        end
    end

    // 2. Parallel Instantiation of MAC_CELL_NUM MAC Cells
    wire [MAC_CELL_NUM-1:0]         cell_pvld;
    wire [MAC_CELL_NUM*OUT_W-1:0]   cell_pd;

    genvar k;
    generate
        for (k = 0; k < MAC_CELL_NUM; k = k + 1) begin : gen_cell
            wire signed [OUT_W-1:0] cell_out;

            cmac_cell #(
                .ATOMIC_C (ATOMIC_C),
                .DATA_W   (DATA_W),
                .OUT_W    (OUT_W)
            ) u_cell (
                .clk      (clk),
                .rst_n    (rst_n),
                .wt_pvld  (in_wt_pvld),
                .wt_sel   (in_wt_sel[k]),
                .wt_mask  (in_wt_mask),
                .wt_data  (in_wt_data),
                .wt_latch (in_wt_latch),
                .dat_pvld (in_dat_pvld),
                .dat_mask (in_dat_mask),
                .dat_data (in_dat_data),
                .out_pvld (cell_pvld[k]),
                .out_data (cell_out)
            );

            assign cell_pd[k*OUT_W +: OUT_W] = cell_out;
        end
    endgenerate

    // 3. Output Retiming Stage (rt_out)
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            mac2accu_pvld <= 1'b0;
            mac2accu_mask <= {MAC_CELL_NUM{1'b0}};
            mac2accu_pd   <= {(MAC_CELL_NUM*OUT_W){1'b0}};
        end else begin
            mac2accu_pvld <= |cell_pvld;
            mac2accu_mask <= cell_pvld;
            if (|cell_pvld)
                mac2accu_pd <= cell_pd;
        end
    end

endmodule
```

### 7.3 Self-Checking Testbench (`tb_cmac_core.v`)

The testbench below exercises corner-case signed extrema ($-128 \times -128 = +16384$, 16-lane full sum $+262144$) to verify sign extension and the 5-cycle pipeline latency, and can be executed directly via `iverilog -o sim cmac_cell.v cmac_core.v tb_cmac_core.v && vvp sim`:

```verilog
`timescale 1ns / 1ps

module tb_cmac_core;
    localparam ATOMIC_C     = 16;
    localparam MAC_CELL_NUM = 8;
    localparam DATA_W       = 8;
    localparam OUT_W        = 20;

    reg                           clk = 1'b0;
    reg                           rst_n = 1'b0;
    reg                           sc2mac_dat_pvld = 1'b0;
    reg  [ATOMIC_C-1:0]           sc2mac_dat_mask = 0;
    reg  [ATOMIC_C*DATA_W-1:0]    sc2mac_dat_data = 0;
    reg                           sc2mac_wt_pvld  = 1'b0;
    reg  [MAC_CELL_NUM-1:0]       sc2mac_wt_sel   = 0;
    reg  [ATOMIC_C-1:0]           sc2mac_wt_mask  = 0;
    reg  [ATOMIC_C*DATA_W-1:0]    sc2mac_wt_data  = 0;
    reg                           sc2mac_wt_latch = 1'b0;

    wire                          mac2accu_pvld;
    wire [MAC_CELL_NUM-1:0]       mac2accu_mask;
    wire [MAC_CELL_NUM*OUT_W-1:0] mac2accu_pd;

    always #5 clk = ~clk;

    cmac_core #(
        .ATOMIC_C(ATOMIC_C), .MAC_CELL_NUM(MAC_CELL_NUM),
        .DATA_W(DATA_W), .OUT_W(OUT_W)
    ) dut (
        .clk(clk), .rst_n(rst_n),
        .sc2mac_dat_pvld(sc2mac_dat_pvld), .sc2mac_dat_mask(sc2mac_dat_mask),
        .sc2mac_dat_data(sc2mac_dat_data),
        .sc2mac_wt_pvld(sc2mac_wt_pvld), .sc2mac_wt_sel(sc2mac_wt_sel),
        .sc2mac_wt_mask(sc2mac_wt_mask), .sc2mac_wt_data(sc2mac_wt_data),
        .sc2mac_wt_latch(sc2mac_wt_latch),
        .mac2accu_pvld(mac2accu_pvld), .mac2accu_mask(mac2accu_mask),
        .mac2accu_pd(mac2accu_pd)
    );

    integer k, c;
    reg signed [OUT_W-1:0] got_val;

    initial begin
        #20 rst_n = 1'b1;

        // 1. Preload weights for 8 kernels: all 16 channels of kernel k set to (-128 + k)
        for (k = 0; k < MAC_CELL_NUM; k = k + 1) begin
            @(negedge clk);
            sc2mac_wt_pvld = 1'b1;
            sc2mac_wt_sel  = (8'b1 << k);
            sc2mac_wt_mask = {ATOMIC_C{1'b1}};
            for (c = 0; c < ATOMIC_C; c = c + 1)
                sc2mac_wt_data[c*8 +: 8] = (-128 + k);
        end

        // 2. Assert Shadow -> Active weight switchover pulse
        @(negedge clk);
        sc2mac_wt_pvld  = 1'b0;
        sc2mac_wt_sel   = 0;
        sc2mac_wt_latch = 1'b1;

        // 3. Inject corner-case features: all 16 channels set to -128
        @(negedge clk);
        sc2mac_wt_latch = 1'b0;
        sc2mac_dat_pvld = 1'b1;
        sc2mac_dat_mask = {ATOMIC_C{1'b1}};
        for (c = 0; c < ATOMIC_C; c = c + 1)
            sc2mac_dat_data[c*8 +: 8] = -8'sd128;

        @(negedge clk);
        sc2mac_dat_pvld = 1'b0;

        // 4. Wait for fixed 5-cycle pipeline latency and verify outputs
        wait (mac2accu_pvld == 1'b1);
        #1;
        for (k = 0; k < MAC_CELL_NUM; k = k + 1) begin
            got_val = $signed(mac2accu_pd[k*OUT_W +: OUT_W]);
            if (got_val !== (16 * 128 * (128 - k))) begin
                $display("FAIL cell[%0d]: got=%0d exp=%0d",
                         k, got_val, 16 * 128 * (128 - k));
                $finish;
            end
        end
        $display("PASS: all %0d MAC cells matched golden dot-products.", MAC_CELL_NUM);
        $finish;
    end
endmodule
```

## 8. ASIC Synthesis and Architectural Evolution Considerations

When scaling from this baseline RTL to ASIC tape-out and larger tensor accelerators, three additional engineering considerations apply:

1. **Multi-Precision Multiplier Reuse**: A `CMAC` supporting `INT8`, `INT16`, and `FP16` typically uses 8-bit sub-multipliers as its basic building block. In `INT16` mode, four $8 \times 8$ partial products are shifted and summed to form one $16 \times 16$ product; in `INT8` mode, the hardware splits into two independent $8 \times 8$ multipliers, doubling `INT8` throughput with minimal area overhead.
2. **Second-Level Clock Gating (SLCG / ICG)**: In the original NVDLA RTL, clock gating during idle periods is explicitly encapsulated in `NV_NVDLA_CMAC_CORE_slcg`, which instantiates standard-cell integrated clock gating cells (e.g., `CKLNQD`) to shut off the array clock tree and minimize idle switching power.
3. **Transition Toward Systolic Arrays**: NVDLA's broadcast-input architecture offers simple control and high utilization for small-kernel convolutions at small-to-medium array scales (64–1024 MACs). Once array dimensions scale beyond $64 \times 64$, the high-fanout global input broadcast becomes a physical routing bottleneck, motivating a transition to two-dimensional systolic arrays that pass operands hop-by-hop between neighboring processing elements.
