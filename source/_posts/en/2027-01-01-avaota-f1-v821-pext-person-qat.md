---
title: 'PExtPersonNet: Hardware-Aware QAT Person Detection for Allwinner V821'
date: 2027-01-01 17:30:00
tags: [Allwinner, V821, RISC-V, Andes, P-Extension, QAT, RepVGG, Person-Detection, Avaota-F1]
---

Deploying object detectors on low-power edge SoCs without a dedicated NPU requires co-designing the network topology with the CPU's SIMD pipeline and memory hierarchy. This article presents `PExtPersonNet-320x192`, a hardware-aware single-class person detector tailored to the Allwinner V821B (single-core Andes A27L2 with RISC-V P-Extension `p0p5`, 64 MiB DDR2). By combining RepVGG-style structural re-parameterization (`RepConv`), globally bounded `ReLU6` activations, and exact-match Quantization-Aware Training (QAT) aligned with our C runtime (`ops_pext.c`), the model achieves `50.95%` INT8 `person AP50` on the full 5,000-image COCO 2017 `val2017` benchmark. Evaluated on Avaota F1 silicon, `PExtPersonNet-320x192` occupies `362.4 KiB` of INT8 weights (`399.3 KiB` `.pnn`), peaks at `1564 KiB` RSS, and runs in `133.38 ms` (`7.50 FPS`), outperforming Allwinner's closed-source `pdet_320x192` baseline (`461.2 KiB`, `2240 KiB`, `152.00 ms`) in size, memory footprint, latency, and detection quality.

---

# 1. Hardware Constraints and Architectural Design Principles

Prior profiling of YOLOv5m, ResNet-18, and MobileNetV2 on Avaota F1 (detailed in *RISC-V P-Extension Operators on Allwinner V821 for ONNX Models*) established four architectural rules for the Andes A27L2 `p0p5` pipeline:

1. **Standard Convolutions over Depthwise Separable Blocks**: A `2×2`-blocked, `4×`-unrolled `smaqa` kernel sustains `1.24–1.27 GMAC/s` (`5.6×–6.0×` over pure RV32IMAFDC scalar) on standard `3×3` and `1×1` convolutions. In contrast, depthwise `3×3` convolutions are memory-bound (`2.87×` speedup with `kmabb`/`kmatt`), reducing MobileNetV2's effective throughput to `676.5 MMAC/s`. `PExtPersonNet` therefore eliminates depthwise convolutions entirely in favor of narrow standard convolutions.
2. **Channel Widths Divisible by 16**: The `smaqa` inner loop advances along `K = kh × kw × Cin` in 16-byte chunks. Constraining every hidden channel count to multiples of 16 (`16 / 32 / 48 / 64`) removes scalar tail iterations across all layers.
3. **Globally Bounded `ReLU6 [0, 6]` for Zero-Copy Concatenation**: Multi-scale feature fusion (SPPF and FPN/PANet) introduces five `Concat` nodes. Enforcing `ReLU6` on all 24 hidden convolution outputs guarantees an identical quantization grid (`scale = 6/255`, `zp = -128`) across the entire backbone and neck, turning `Concat` into pure `memcpy` with zero rescaling overhead and minimal zero-shot PTQ degradation.
4. **64 MiB DDR2 Coexistence**: With 20 MiB reserved in `size_pool` for VIN and CedarC VE, Linux retains ~15 MiB of available RAM. Keeping weights and the static activation arena under 1 MiB combined allows full `--mode resident` execution with zero storage I/O overhead.

---

# 2. Macro-Architecture and Layer-Wise Profile

`PExtPersonNet-320x192` adopts a single-path **RepVGG-style backbone + SPPF + FPN/PANet neck + 3-scale portrait-anchor detection head**. Thirteen `RepConv` blocks use three parallel branches during FP32 training and are algebraically folded into single `3×3` convolutions prior to QAT. The deployed runtime graph contains 27 standard convolutions, 3 `5×5` max-pooling ops, 2 nearest-neighbor `2×` upsamples, and 5 zero-copy concatenations (37 ops and 38 tensors in total).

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
  <text x="470" y="22" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Fused PExtPersonNet-320×192 Inference Topology (362.4 KiB Weights · 142.73 MMACs · 480 KiB Arena)</text>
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
  <text x="863" y="271" text-anchor="middle" font-size="9.2" font-weight="700" fill="#3b82f6">0.24 ms decode</text>
  <text x="470" y="318" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">All 24 hidden convolutions use ReLU6 [0, 6] (shared scale=6/255, zp=-128) and channel widths divisible by 16 (16/32/48/64).</text>
</svg>
</div>

| Stage | Layers | Output (`W×H×C`) | Fused Params | MACs (M) | Share |
| --- | --- | --- | ---: | ---: | ---: |
| Stem + Stage 1 | `stem`, `s1_a`(Rep), `s1_b`(1×1) | `80×48×32` | 6,144 | 30.47 | 21.3% |
| Stage 2 (P3) | `s2_a`(Rep s2), `s2_b`(Rep), `s2_c`(Rep) | `40×24×48` | 55,440 | 53.09 | 37.2% |
| Stage 3 (P4) | `s3_a`(Rep s2), `s3_b`(Rep), `s3_c`(Rep) | `20×12×64` | 101,568 | 24.34 | 17.1% |
| Stage 4 + SPPF (P5) | `s4_a`(Rep s2), `s4_b`(Rep), `sppf` | `10×6×64` | 84,192 | 5.03 | 3.5% |
| FPN Top-Down | `p5_lat`, `p4_td_1/2`, `p3_td_1/2` | `40×24×32` | 41,680 | 18.25 | 12.8% |
| PANet Bottom-Up | `p3_down`, `p4_bu_1/2`, `p4_down`, `p5_bu_1/2` | `10×6×48` | 80,144 | 10.87 | 7.6% |
| 3-Scale Heads | `head_p3`, `head_p4`, `head_p5` (`1×1→15`) | `40×24 / 20×12 / 10×6` | 1,965 | 0.67 | 0.5% |
| **Total** | **27 Convs (13 fused RepConv)** | — | **371,133 (`362.4 KiB`)** | **142.73** | **100.0%** |

---

# 3. Structural Re-Parameterization and Exact-Match QAT

### 3.1 RepConv Folding

During Stage 1 FP32 training, the 13 core `3×3` layers are parameterized as three-branch `RepConv` blocks (`3×3 Conv+BN` + `1×1 Conv+BN` + identity `BN`). Prior to Stage 2, `fuse_for_qat()` folds each branch's BatchNorm statistics into its convolution kernel, zero-pads the `1×1` and identity kernels to `3×3`, and sums them into a single biased `3×3` convolution. Numerical verification confirms a maximum absolute discrepancy of **`1.62 × 10⁻⁵`** across all three detection outputs, while eliminating residual activation buffers and element-wise add ops (reducing the static arena to `480.0 KiB`).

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
  <text x="137" y="196" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">50 Epochs · COCO 70,484 imgs</text>
  <text x="137" y="213" text-anchor="middle" font-size="9.2" font-weight="700" fill="#3b82f6">FP32 AP50 = 50.52%</text>
  <line x1="260" y1="125" x2="300" y2="125" stroke="#f59e0b" stroke-width="1.7" marker-end="url(#arr-qat-en-o)"/>
  <text x="280" y="114" text-anchor="middle" font-size="8.5" font-weight="700" fill="#d97706">Fuse</text>
  <rect x="304" y="18" width="286" height="214" rx="9" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="447" y="40" text-anchor="middle" font-size="11.2" font-weight="700" fill="#d97706">Stage 2: Exact-Match QAT</text>
  <rect x="320" y="54" width="254" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#f59e0b"/>
  <text x="447" y="73" text-anchor="middle" font-size="9.3" font-weight="600" fill="var(--endspace-text-primary, #18181b)">Single 3×3 Conv (W_f = W3 + pad(W1) + Wid)</text>
  <text x="447" y="89" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-secondary, #52525b)">Max diff 1.62e-05 · Per-Ch Sym INT8 [-127, 127]</text>
  <rect x="320" y="108" width="254" height="58" rx="5" fill="rgba(245,158,11,0.10)" stroke="#f59e0b"/>
  <text x="447" y="127" text-anchor="middle" font-size="9.3" font-weight="700" fill="#d97706">Masked STE ReLU6 FakeQuantize</text>
  <text x="447" y="143" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-primary, #18181b)">Fwd: round(clamp(x,0,6) / (6/255)) × (6/255)</text>
  <text x="447" y="158" text-anchor="middle" font-size="8.4" fill="#d97706">Bwd: grad * ((x &gt;= 0) &amp; (x &lt;= 6)) clamp mask</text>
  <text x="447" y="191" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">Zero-shot PTQ: 50.32% → 12 Ep QAT + EMA</text>
  <text x="447" y="213" text-anchor="middle" font-size="9.3" font-weight="700" fill="#10b981">QAT INT8 AP50 = 50.95% (+0.63%)</text>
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
  <text x="769" y="182" text-anchor="middle" font-size="9.8" font-weight="700" fill="#10b981">Avaota F1: 133.38 ms (7.50 FPS)</text>
  <text x="769" y="198" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-primary, #18181b)">399.3 KiB .pnn · VmHWM 1564 KiB</text>
  <text x="769" y="212" text-anchor="middle" font-size="8.4" fill="#10b981">4.97× P-Ext speedup · 0 / 20160 diff bytes</text>
</svg>
</div>

### 3.2 Masked Straight-Through Estimator QAT

Because BatchNorm layers are already folded into the convolutional weights prior to Stage 2, exact-match fake quantization requires careful gradient handling:

- **Per-Channel Weight Quantization (`STEQuantWeightPerChannel`)**: Symmetric per-output-channel quantization to `[-127, 127]` with `s_w[oc] = max(|W[oc]|, 1e-6) / 127`.
- **Masked `ReLU6` Activation Quantization (`STEQuantActReLU6`)**: Forward computes `round(clamp(x, 0, 6) / (6/255)) × (6/255)`; backward applies the clamping mask `(x >= 0) & (x <= 6)`. Without this mask, all 24 nonlinearities behave as linear identities in backpropagation, causing immediate collapse from `50.32%` to `0.01%` on epoch 1. With masked STE, 1-epoch linear warmup (`lr = 8e-5`), gradient clipping (`2.0`), and EMA (`0.995`), QAT rises to `50.57%` on epoch 1 and peaks at `50.95%` on epoch 9.
- **Unconstrained Head Quantization (`STEQuantActAsym`)**: Per-tensor asymmetric INT8 quantization calibrated over 10 validation batches and bounded by `lo = min(obs_min, -8.0)`, `hi = max(obs_max, 8.0)`, matching the `.pnn` serializer identically.

---

# 4. Detection Head, Training Protocol, and Runtime Optimization

Three detection heads (`40×24`, `20×12`, `10×6`) predict 5 attributes per anchor (`[tx, ty, tw, th, obj_logit]`, 15 channels/scale, 3,780 total candidates) using portrait-oriented person anchors (`P3: [7×16, 13×32, 22×54]`, `P4: [24×64, 40×96, 64×132]`, `P5: [68×148, 112×172, 190×184]`).

Training uses 70,484 COCO 2017 images (all 64,115 person images plus 10% randomly sampled non-person hard negatives) and evaluates on all 5,000 `val2017` images via `pycocotools`. On a single GTX 1660 (6 GiB, batch size 128), Stage 1 runs 50 FP32 RepConv epochs (50% Mosaic disabled in the final 8 epochs) and Stage 2 runs 12 QAT epochs after fusion. On the C runtime side, `PNN_TASK_PERSON_DET = 2` adds rectangular `320×192` letterbox decoding and an interior fast-path in `im2col_tile_nhwc()` copying contiguous `kw × Cin_pad` rows for `stride == 1`.

---

# 5. Experimental Evaluation

### 5.1 COCO 2017 `val2017` Accuracy Progression

| Stage | `val2017 person AP50` | `val2017 person AP50:95` | Delta vs. PTQ |
| --- | ---: | ---: | ---: |
| Stage 1 FP32 RepConv (best Ep 50) | `50.52%` | `26.18%` | `+0.20%` AP50 |
| Fused Zero-Shot INT8 PTQ | `50.32%` | `25.34%` | Baseline |
| **Stage 2 Exact-Match QAT (best Ep 09)** | **`50.95%`** | **`25.55%`** | **`+0.63%` AP50 (`+0.43%` over FP32)** |

### 5.2 Avaota F1 Benchmark vs. Allwinner `pdet_320x192`

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 260" width="920" height="260" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="460" y="24" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Avaota F1 (V821B / 320×192): Allwinner pdet vs. QAT PExtPersonNet</text>
  <rect x="260" y="38" width="14" height="10" rx="2" fill="#94a3b8"/>
  <text x="280" y="47" font-size="10.2" fill="var(--endspace-text-secondary, #52525b)">Allwinner Factory pdet_320x192</text>
  <rect x="505" y="38" width="14" height="10" rx="2" fill="#10b981"/>
  <text x="525" y="47" font-size="10.2" fill="#10b981" font-weight="600">PExtPersonNet-320x192 (QAT + P-Ext)</text>
  <text x="18" y="88" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">INT8 Weights</text>
  <text x="18" y="103" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Lower is better</text>
  <rect x="160" y="72" width="461" height="15" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="628" y="84" font-size="10" fill="var(--endspace-text-secondary, #52525b)">461.2 KiB</text>
  <rect x="160" y="92" width="362" height="15" rx="3" fill="#10b981"/>
  <text x="529" y="104" font-size="10.2" font-weight="700" fill="#10b981">362.4 KiB (-21.4%; 399.3 KiB total .pnn)</text>
  <text x="18" y="150" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Peak VmHWM</text>
  <text x="18" y="165" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Lower is better</text>
  <rect x="160" y="134" width="448" height="15" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="615" y="146" font-size="10" fill="var(--endspace-text-secondary, #52525b)">2240 KiB (2.19 MiB)</text>
  <rect x="160" y="154" width="313" height="15" rx="3" fill="#10b981"/>
  <text x="480" y="166" font-size="10.2" font-weight="700" fill="#10b981">1564 KiB (1.53 MiB, -30.2%)</text>
  <text x="18" y="212" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Frame Latency</text>
  <text x="18" y="227" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Lower is better</text>
  <rect x="160" y="196" width="456" height="15" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="623" y="208" font-size="10" fill="var(--endspace-text-secondary, #52525b)">152.00 ms (6.58 FPS)</text>
  <rect x="160" y="216" width="400" height="15" rx="3" fill="#10b981"/>
  <text x="567" y="228" font-size="10.2" font-weight="700" fill="#10b981">133.38 ms (7.50 FPS, -12.3% / 4.97× over scalar)</text>
  <text x="160" y="250" font-size="9" fill="var(--endspace-text-secondary, #52525b)">Measured on Avaota F1 (V821B, Andes A27L2, musl Buildroot); P-Ext vs. scalar diff = 0 / 20160 bytes.</text>
</svg>
</div>

| Test Image | Allwinner `pdet_320x192` | `PExtPersonNet-320x192` (QAT, `conf=0.50`) |
| --- | --- | --- |
| `0000004.png` (12 front-row players) | `11 / 12` (`0.436–0.817`, 1 missed) | **`12 / 12` detected** (`0.557–0.874`) |
| `bus.jpg` (3 pedestrians) | `3 / 3` (`0.441–0.477`, right box `y1=197` overshoot) | **`3 / 3`** (`0.715 / 0.619 / 0.593`, tight `y1=415..890`) |
| `zidane.jpg` (2 close-up persons) | `2 / 2` (`0.643 / 0.639`) | **`2 / 2`** (`0.706 / 0.531`) |
| `dog.jpg` / GC2083 `post_uvc_hw.jpg` | `0` FP / `0` FP | **`0` FP / `0` FP** |

On-board visualizations rendered directly on Avaota F1 (`0000004.png` 12/12 detections and `bus.jpg` 3/3 detections):

![Avaota F1 on-board PExtPersonNet-320x192 detections on 0000004.png](/images/post/2027-01-01-avaota-f1-v821-pext-person-qat/det_pext_0000004.png)

![Avaota F1 on-board PExtPersonNet-320x192 detections on bus.jpg](/images/post/2027-01-01-avaota-f1-v821-pext-person-qat/det_pext_bus.png)

---

# 6. Conclusion

Aligning network topology with the Andes A27L2 `smaqa` datapath—eliminating depthwise layers, enforcing 16-channel alignment, folding RepConv branches, and applying masked-STE QAT over globally bounded `ReLU6` activations—enables a `362.4 KiB` INT8 person detector to reach `50.95%` COCO `val2017` `AP50` and execute at `133.38 ms` (`7.50 FPS`) within `1.53 MiB` peak RSS on Avaota F1, surpassing the vendor closed-source baseline across every metric.
