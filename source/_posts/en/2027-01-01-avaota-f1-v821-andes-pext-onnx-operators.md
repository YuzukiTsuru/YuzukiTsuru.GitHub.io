---
title: 'RISC-V P-Extension Operators on Allwinner V821 for ONNX Models'
date: 2027-01-01 12:15:00
tags: [Allwinner, V821, RISC-V, Andes, P-Extension, SIMD, ONNX, YOLOv5, ResNet, MobileNet, Avaota-F1]
---

Allwinner V821 has no dedicated NPU. The "AI operator acceleration" advertised for the chip comes from the **Andes A27L2** CPU core's **RISC-V P-Extension (Packed-SIMD DSP `p0p5`)**, half-precision FP16 (`zfh1p0`), and Andes V5 custom extension (`xandes5p0`).

This article presents a systematic study and implementation of RISC-V P-Extension neural network operators on the Allwinner V821B (Avaota F1, 64 MiB DDR2). First, binary disassembly of Allwinner's prebuilt person detection library (`aw_person_detection_v821.h` / `libnn_p.so`) identifies the underlying hardware instructions. Second, a self-contained 108 KiB ONNX INT8 runtime implementing 13 `p0p5` instructions is constructed and evaluated on three pretrained models—**YOLOv5m (21.17M parameters)**, **ResNet-18 (11.68M parameters)**, and **MobileNetV2 (3.49M parameters)**—against a bit-exact pure RV32IMAFDC scalar baseline. Finally, two complementary memory strategies address the 20 MiB `size_pool` contention under 64 MiB DDR2.

---

# 1. Binary Analysis of Allwinner's `aw_person_detection_v821.h` and `libnn_p.so`

Inside Tina SDK's `openwrt/package/allwinner/vision/person_detection/src/`, person detection ships as five prebuilt libraries: `libaw_person_det_v821`, `libaw_person_det_nn_v821`, `libnn_p`, `libnn_qt_dq_p`, and `libaw_utilities_nano`.

Inspecting `libnn_p.so` with the vendor `nds32le-linux-musl-v5d` toolchain reveals an Andes NN SDK release (`nds_ver_321_ans-v1_0_1-release_allwinner_40d16055`) stamped with:

```text
Tag_RISCV_arch: "rv32i2p0_m2p0_a2p0_f2p0_d2p0_c2p0_p0p5_zfh1p0_xandes5p0"
```

Disassembling `libaw_person_det_nn_v821.so` and `libnn_p.so` exposes the full mechanism:

- **Static graph**: `libaw_person_det_nn_v821.so` exports a single `run_nn()` entry point containing 200 statically unrolled `libnn_p` calls (`75× conv_1x1`, `56× concate_s8_x`, `33× conv_HWC_s8`, `26× ew_add_s8_asym`, `6× maxpool_HWC_s8`, `4× upsampling2d_HWC_s8`), 461.2 KiB of INT8 weights in `.data`, and 302.4 KiB of static activation buffers in `.bss`.
- **Hot P-ext instructions in `libnn_p.so`**: `kmada` (655), `sclip32` (556), `maxw` (403), `minw` (398), `smaqa` (176), `uclip32` (134), `smaqa.su` (132), `pkbb16` (78), and `smax8` (24).
- **GEMM inner loop**: `riscv_nn_mat_mult_nt_t_s8` packs four `int8` elements per 32-bit GPR (`lw`) and issues 16 `smaqa` instructions per 2×2-blocked, 4×-unrolled K iteration (64 INT8 MACs per iteration):

```asm
32870: lw    t1,4(s2)            # load 4 packed int8 values
32874: lw    a5,4(s3)
32878: lw    a7,4(s4)
3287c: lw    t3,4(a0)
32880: smaqa a4,s10,s9           # 4-way int8 x int8 -> int32 MAC
32884: smaqa a3,s10,a6
32888: smaqa a2,t4,s9
3288c: smaqa a1,t4,a6
```

Cross-compiling `pdet_demo.c` against `pdet_320x192/musl` and running it on our Buildroot musl image revealed an important hardware fact: even though Linux `/proc/cpuinfo` only advertises `isa : rv32imafdc` (the DTS omits `p`), **A27L2 executes `p0p5` and `xandes5p0` natively in user mode with zero `SIGILL`, requiring no kernel patch or OpenSBI CSR unlock**. On the sample `0000004.png` (`320×192`), it averaged **152.00 ms (6.58 FPS)** at **2240 KiB** peak RSS, detecting 11 people cleanly.

---

# 2. Compiler Behavior and P-Extension Instruction Mapping

### 2.1 GCC `-mext-dsp` Scheduling and Scalar Baseline Isolation

Passing `-mext-dsp` to `riscv32-linux-musl-gcc` (10.4.0) defines `__riscv_dsp`, `__riscv_p == 5000`, and `__riscv_xandes == 5000000`, exposing `__nds__*` macros in `<nds_intrinsic.h>`. Pure inline assembly produces identical code—just omit `volatile` on pure arithmetic ops so GCC can hoist `lw` loads ahead of `smaqa` and hide A27L2's load-to-use latency:

```c
// Option A: Andes GCC intrinsic (allows free load/register scheduling)
int32_t acc = __nds__smaqa(acc, a4, b4);

// Option B: Raw inline assembly (no volatile!)
static inline int32_t asm_smaqa(int32_t acc, uint32_t a, uint32_t b) {
    __asm__("smaqa %0, %1, %2" : "+r"(acc) : "r"(a), "r"(b));
    return acc;
}
```

When writing scalar vs. P-ext benchmarks, compiling both in the same translation unit with `-O3 -mext-dsp` silently skews the baseline: GCC auto-vectorizes plain C ReLU into `smax8` and fuses scalar `mul+add` into `maddr32`. Separating `ops_scalar.c` with `-march=rv32imafdc -mabi=ilp32d -mno-ext-dsp` and asserting zero P-ext instructions via `objdump` yields clean microbenchmark numbers on Avaota F1 (`64×320×128 = 2.62M MACs` GEMM, 10-run avg; `256 KiB` ReLU, 50-run avg):

| Kernel Implementation | Latency | Throughput | Speedup |
|---|---:|---:|---:|
| GEMM: Pure RV32IM 1×1 (`mul+add`, `-mno-ext-dsp`) | `22.553 ms` | `116.2 MMAC/s` | `1.00×` |
| GEMM: Pure RV32IM 2×2 tiled (`mul+add`, `-mno-ext-dsp`) | `10.975 ms` | `238.9 MMAC/s` | `2.06×` |
| GEMM: GCC `-mext-dsp` auto-fused `maddr32` (2×2) | `7.236 ms` | `362.3 MMAC/s` | `3.12×` |
| **GEMM: Hand-written `smaqa` 2×2 + 4× unroll** | **`2.033 ms`** | **`1289.7 MMAC/s` (2.58 GOPS)** | **`11.10×`** (**`5.40×`** vs. 2×2 RV32IM) |
| ReLU: Pure RV32IM scalar (`-mno-ext-dsp`) | `2.785 ms` | `94.1 MB/s` | `1.00×` |
| **ReLU: P-ext `smax8` (4-way int8 max)** | **`0.455 ms`** | **`576.2 MB/s`** | **`6.12×`** |

GCC `-mext-dsp` can auto-vectorize simple ReLU (`smax8`), but **cannot recognize INT8 dot products as `smaqa`**—hand-writing `smaqa` adds another **3.56×** over compiler-generated `maddr32`.

### 2.2 The 13 Hand-Written P-Extension Instructions

| Instruction | Intrinsic | Bit Semantics (RV32) | Target Operator |
|---|---|---|---|
| `smaqa` | `__nds__smaqa(r,a,b)` | `r += a0*b0 + a1*b1 + a2*b2 + a3*b3` | Conv 1×1 / k×k / FC |
| `kmabb` / `kmatt` | `__nds__kmabb` / `kmatt` | Low/high 16×16→32 saturating MAC | MobileNetV2 DWConv 3×3 |
| `kmada` | `__nds__kmada(r,a,b)` | 2-way 16×16→32 saturating MAC | Q12 Residual Add |
| `uclip32` | `__nds__uclip32(a,10)` | 1-cycle clamp to `[0, 1023]` | 1024-entry SiLU/ReLU/ReLU6 LUT |
| `sclip32` | `__nds__sclip32(a,7)` | 1-cycle clamp to `[-128, 127]` | INT8 requantization |
| `smax8` | `__nds__smax8(a,b)` | 4-way signed `int8` max | SPPF 5×5 / ResNet 3×3 MaxPool |
| `maxw` | `__nds__maxw(a,b)` | 1-cycle branchless 32-bit max | ResNet fused `Add + ReLU` |
| `pkbb16` / `pktt16` | `__nds__pkbb16` / `pktt16` | Pack low/high 16-bit halfwords | Zero-point & `kmada` operand pack |
| `sunpkd820` / `831` | `__nds__sunpkd820` / `831` | Sign-extend 4× `int8` into two 2× `int16` | DWConv / Add / AvgPool / Dequant |
| `sub16` | `__nds__sub16(a,b)` | 2-way parallel `int16` subtract | Zero-point removal `q - zp` |

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 290" width="920" height="290" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-pext-en-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-pext-en-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="20" width="215" height="250" rx="10" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="121" y="45" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">Offline AOT Compiler (Python)</text>
  <rect x="28" y="60" width="187" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="121" y="77" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">Standard .onnx (Opset 12)</text>
  <text x="121" y="92" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">YOLOv5m / ResNet18 / MNv2</text>
  <rect x="28" y="110" width="187" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="121" y="128" text-anchor="middle" font-size="9.8" font-weight="600" fill="var(--endspace-text-primary, #18181b)">ORT Calibration + Per-Ch INT8</text>
  <text x="121" y="144" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">NHWC C%4=0 · zp folded into bias</text>
  <rect x="28" y="166" width="187" height="42" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="121" y="183" text-anchor="middle" font-size="9.8" font-weight="600" fill="var(--endspace-text-primary, #18181b)">1024-Entry Activation LUTs</text>
  <text x="121" y="198" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">SiLU / ReLU / ReLU6 (1 KiB/layer)</text>
  <rect x="28" y="218" width="187" height="40" rx="6" fill="rgba(59,130,246,0.12)" stroke="#3b82f6"/>
  <text x="121" y="235" text-anchor="middle" font-size="9.8" font-weight="700" fill="#3b82f6">Liveness Coloring → .pnn</text>
  <text x="121" y="250" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Arena 0.96–1.76 MiB</text>
  <line x1="229" y1="145" x2="268" y2="145" stroke="#3b82f6" stroke-width="1.8" marker-end="url(#arr-pext-en-b)"/>
  <rect x="272" y="20" width="228" height="250" rx="10" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="386" y="45" text-anchor="middle" font-size="11.5" font-weight="700" fill="#d97706">V821 C Runtime (108 KiB)</text>
  <rect x="286" y="60" width="200" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#f59e0b"/>
  <text x="386" y="78" text-anchor="middle" font-size="10" font-weight="700" fill="#d97706">Weight Streaming / Resident</text>
  <text x="386" y="94" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">stream: single reusable layer buf</text>
  <text x="386" y="109" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">(2.54 MiB, keeps 20M size_pool)</text>
  <rect x="286" y="128" width="200" height="56" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="386" y="146" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #18181b)">Static Arena + Tiled im2col</text>
  <text x="386" y="162" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">32 pixels/tile → 108 KiB scratch</text>
  <text x="386" y="176" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Border padding with zp_in</text>
  <rect x="286" y="194" width="200" height="64" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981"/>
  <text x="386" y="213" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">Dual Backend + Bit-Exact Check</text>
  <text x="386" y="229" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">--backend pext | scalar | both</text>
  <text x="386" y="245" text-anchor="middle" font-size="8.8" fill="#10b981">0 diff bytes across all 3 models</text>
  <line x1="500" y1="145" x2="538" y2="145" stroke="#10b981" stroke-width="1.8" marker-end="url(#arr-pext-en-g)"/>
  <rect x="542" y="20" width="364" height="250" rx="10" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#10b981" stroke-width="1.5"/>
  <text x="724" y="45" text-anchor="middle" font-size="11.5" font-weight="700" fill="#10b981">Andes A27L2 P-Ext Kernels (p0p5)</text>
  <rect x="556" y="58" width="336" height="58" rx="6" fill="rgba(16,185,129,0.12)" stroke="#10b981"/>
  <text x="724" y="76" text-anchor="middle" font-size="10.2" font-weight="700" fill="#10b981">Conv 1×1 / k×k / FC: 2×2 Blocked 4× Unrolled smaqa</text>
  <text x="724" y="92" text-anchor="middle" font-size="9" fill="var(--endspace-text-primary, #18181b)">37 insts = 16 smaqa (64 INT8 MACs, zero load-use stalls)</text>
  <text x="724" y="107" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Epilogue: fcvt.w.s rne + uclip32(10) 1 KiB LUT / sclip32(7)</text>
  <rect x="556" y="124" width="336" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6"/>
  <text x="724" y="142" text-anchor="middle" font-size="10" font-weight="700" fill="#8b5cf6">Depthwise 3×3 (MobileNetV2): kmabb + kmatt</text>
  <text x="724" y="158" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Tap-major [9, C_pad] weights, 1 lw per 4 channels + sunpkd820/831</text>
  <rect x="556" y="176" width="164" height="82" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="638" y="195" text-anchor="middle" font-size="9.8" font-weight="700" fill="var(--endspace-text-primary, #18181b)">MaxPool 3×3 / 5×5</text>
  <text x="638" y="213" text-anchor="middle" font-size="9" fill="#3b82f6">smax8 × 4 unrolled</text>
  <text x="638" y="230" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">16 channels/iteration</text>
  <text x="638" y="246" text-anchor="middle" font-size="8.6" fill="#10b981">Measured 4.0× – 4.75×</text>
  <rect x="728" y="176" width="164" height="82" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border, #d4d4d8)"/>
  <text x="810" y="195" text-anchor="middle" font-size="9.8" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Add(+ReLU) / Dequant</text>
  <text x="810" y="213" text-anchor="middle" font-size="8.8" fill="#3b82f6">pkbb16+sub16+kmada</text>
  <text x="810" y="230" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">Q12 fixed-point + maxw</text>
  <text x="810" y="246" text-anchor="middle" font-size="8.6" fill="#10b981">Measured 1.76× – 2.02×</text>
</svg>
</div>

---

# 3. Complete Operator Implementations

### 3.1 NHWC Alignment, Zero-Point Folding, and Instruction Wrappers

Every tensor is stored in NHWC with `C_pad` rounded up to a multiple of 4 (`C=3 → 4`, Detect `C=255 → 256`) so inner loops can load 4 packed `int8` lanes via `uint32_t *`. Input zero-points are folded offline into per-channel bias (`bias_adj[oc] = bias[oc] - s_in * w_scale[oc] * zp_in * sum(w_q[oc])`), keeping the `smaqa` inner loop pure dot products, while `im2col` border padding fills `zp_in` rather than `0`.

Common instruction wrappers and the unified `fcvt.w.s` + 1024-entry LUT requantization epilogue (`SiLU`, `ReLU`, and `ReLU6`):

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

### 3.2 Operator 1: Conv 1×1 / k×k / FC (`smaqa` 2×2 Blocked, 4× Unrolled)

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

    /* Odd N tail (also serves FC layers with N=1) */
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

### 3.3 Operator 2: Depthwise k×k Conv (`sunpkd820/831` + `kmabb/kmatt`)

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

### 3.4 Operator 3: MaxPool2d (`smax8`)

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
            memset(dst, 0x80, (size_t)C_pad);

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

### 3.5 Operator 4: Residual Add & Fused `Add+ReLU` (`pkbb16/tt16`, `sunpkd820/831`, `sub16`, `kmada`, `maxw`, `sclip32`)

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

### 3.6 Operators 5–7: GlobalAveragePool, Requantize, and Dequantize

```c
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

---

# 4. Fitting 21.17M Parameters into 64 MiB DDR2 and `size_pool`

On Avaota F1, `avaota-f1.dts` reserves **20 MiB** (`0x01400000`) for Allwinner's `ion_size_pool` (VIN camera + VE codec), leaving Linux with **29 MiB `MemTotal`** and **~15 MiB `MemAvailable`**. Attempting `--mode resident` with YOLOv5m's `20.41 MiB` INT8 weights immediately triggers the OOM killer (`Killed process 285 (yolov5m_pext) anon-rss:14756kB`).

Two complementary solutions address this:

- **Software-side compression (zero DTS changes, keeps camera/VE intact)**: Offline liveness interval coloring packs all activations into a **`0.96–1.76 MiB`** arena, 32-pixel tiled `im2col` needs only **`108 KiB`**, and `--mode stream` reuses a single max-layer weight buffer (`2.54 MiB` for YOLOv5m, `2.25 MiB` for ResNet-18) via bulk `pread()`. Peak `VmRSS` stays at **3.3–5.1 MiB**, and `pread()` beats `mmap + MADV_DONTNEED` by ~316 ms on YOLOv5m because it avoids 4 KiB page faults inside GEMM.
- **Shrinking `size_pool` in `avaota-f1.dts`**: For dedicated AI workloads that do not need 1080p VE encoding, reducing both `reserved-memory/size_pool` and `heap_size_pool@0` from `0x01400000` (20 MiB) to `0x00400000` (4 MiB) returns **16 MiB** to Linux (`~31 MiB` available), letting `--mode resident` hold all 20.41 MiB weights in DDR and cut out the `733 ms` TF-card read overhead.

---

# 5. Experimental Evaluation on Avaota F1

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 275" width="920" height="275" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="460" y="24" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Avaota F1 (V821B / A27L2) Pure Compute Latency &amp; Sustained Throughput</text>
  <rect x="260" y="38" width="14" height="10" rx="2" fill="#94a3b8"/>
  <text x="280" y="47" font-size="10.2" fill="var(--endspace-text-secondary, #52525b)">Pure RV32IMAFDC Scalar (2×2 tiled, -mno-ext-dsp)</text>
  <rect x="575" y="38" width="14" height="10" rx="2" fill="#10b981"/>
  <text x="595" y="47" font-size="10.2" fill="#10b981" font-weight="600">Andes P-Ext Kernels (-mext-dsp)</text>
  <text x="18" y="88" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">YOLOv5m (320²)</text>
  <text x="18" y="104" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">21.17M · 6.153 GMACs</text>
  <rect x="165" y="72" width="520" height="16" rx="3" fill="#94a3b8" opacity="0.75"/>
  <text x="692" y="84" font-size="10" fill="var(--endspace-text-secondary, #52525b)">27848 ms (221 MMAC/s)</text>
  <rect x="165" y="93" width="93" height="16" rx="3" fill="#10b981"/>
  <text x="265" y="105" font-size="10.5" font-weight="700" fill="#10b981">4953 ms · 1242 MMAC/s (2.48 GOPS) · 5.62×</text>
  <text x="18" y="156" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">ResNet-18 (224²)</text>
  <text x="18" y="172" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">11.68M · 1.853 GMACs</text>
  <rect x="165" y="140" width="460" height="16" rx="3" fill="#94a3b8" opacity="0.75"/>
  <text x="632" y="152" font-size="10" fill="var(--endspace-text-secondary, #52525b)">8423 ms (220 MMAC/s)</text>
  <rect x="165" y="161" width="80" height="16" rx="3" fill="#10b981"/>
  <text x="252" y="173" font-size="10.5" font-weight="700" fill="#10b981">1459 ms · 1270 MMAC/s (2.54 GOPS) · 5.77×</text>
  <text x="18" y="224" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">MobileNetV2 (224²)</text>
  <text x="18" y="240" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">3.49M · 0.304 GMACs</text>
  <rect x="165" y="208" width="400" height="16" rx="3" fill="#94a3b8" opacity="0.75"/>
  <text x="572" y="220" font-size="10" fill="var(--endspace-text-secondary, #52525b)">1756 ms (173 MMAC/s)</text>
  <rect x="165" y="229" width="103" height="16" rx="3" fill="#3b82f6"/>
  <text x="275" y="241" font-size="10.5" font-weight="700" fill="#3b82f6">450 ms (2.22 FPS) · 677 MMAC/s (1.35 GOPS) · 3.90×</text>
  <text x="165" y="266" font-size="9" fill="var(--endspace-text-secondary, #52525b)">Bars normalized per model against scalar baseline. Bit-exact output diff = 0 bytes on all 3 models.</text>
</svg>
</div>

| Model (Input) | INT8 Size / Arena | Mode | Scalar Total | P-Ext Total (Compute) | Compute Speedup | Throughput | `VmRSS` | Diff Bytes |
|---|---|---|---:|---:|---:|---:|---:|---|
| **YOLOv5m** (`320×320`) | `20.41 MiB` / `1.76 MiB` | `stream` | `28583.20 ms` | **`5685.77 ms`** (`4952.80 ms`) | **`5.62×`** | `1242.4 MMAC/s` | `5.06 MiB` | `0 / 537600` |
| **ResNet-18** (`224×224`) | `11.20 MiB` / `0.96 MiB` | `stream` | `8622.22 ms` | **`1808.04 ms`** (`1459.41 ms`) | **`5.77×`** | `1270.0 MMAC/s` | `3.96 MiB` | `0 / 1008` |
| **MobileNetV2** (`224×224`) | `3.49 MiB` / `1.44 MiB` | `resident` | `1756.52 ms` | **`450.15 ms`** (`449.98 ms`) | **`3.90×`** | `676.5 MMAC/s` | `5.57 MiB` | `0 / 1008` |

On high arithmetic-intensity models (**ResNet-18** `Conv k×k` **6.02×**, **YOLOv5m** `Conv k×k` **5.89×**), our hand-written `smaqa` pipeline sustains **1.24–1.27 GMAC/s (2.48–2.54 GOPS)**—over **96% of the single-layer GEMM ceiling**. On **MobileNetV2**, 17 memory-bound Depthwise 3×3 layers account for 27.6% of total time (`124.36 ms`, **2.87×** over scalar), bringing full `224×224` ImageNet classification down to **450 ms (2.22 FPS)** while staying completely resident in RAM (`5.57 MiB`).

Accuracy matches FP32 ONNX Runtime across all three models:
- **YOLOv5m**: `bus.jpg` detects all 3 people + bus (`0.730–0.912`); `0000004.png` detects all 12 front-row people (`0.710–0.842`).
- **ResNet-18**: `dog.jpg` → Top-1 `Samoyed` (`0.7709`); `bus.jpg` → Top-1 `minibus` (`0.5596`).
- **MobileNetV2**: `dog.jpg` → Top-1 `Samoyed` (`0.6761`); `bus.jpg` → Top-2 `golfcart` / `minibus`.

On-board YOLOv5m visualization saved directly from Avaota F1:

![YOLOv5m on-board detection output on Avaota F1](/images/post/2027-01-01-avaota-f1-v821-andes-pext-onnx-operators/det_bus.png)

---

# 6. End-to-End ONNX Deployment Workflow

Deploying a standard `.onnx` model on Avaota F1 consists of four stages: exporting BN-fused Opset-12 ONNX, offline calibration and `.pnn` serialization, C-level topological graph execution with tiled `im2col`, and cross-compilation for on-board execution. The complete procedure is demonstrated below using **ResNet-18 (`resnet18_224.onnx`)**.

### 6.1 Step 1: Export Fused Opset-12 ONNX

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
# Fuse all (Conv2d, BatchNorm2d) pairs, then export:
torch.onnx.export(net, torch.zeros(1, 3, 224, 224), "resnet18_224.onnx",
                  opset_version=12, input_names=["input"], output_names=["logits"], dynamo=False)
```

### 6.2 Step 2: Calibrate Activations, Repack to NHWC, and Emit `.pnn`

The offline compiler (`tools/compile_classifier_onnx.py` / `tools/compile_yolov5m_onnx.py`) runs ONNX Runtime FP32 on calibration images to record activation ranges, repacks weights into NHWC, folds `zp_in` into `bias_adj`, and builds each layer's 1024-entry activation LUT:

```python
# 1. Repack Conv weights [Cout, Cin, kh, kw] -> NHWC [Cout, kh * kw * Cin_pad]
w_nhwc = np.zeros((Cout, kh, kw, Cin_pad), dtype=np.float32)
w_nhwc[:, :, :, :Cin] = w.transpose(0, 2, 3, 1)
w_flat = w_nhwc.reshape(Cout, kh * kw * Cin_pad)

# 2. Per-channel symmetric INT8 quantization + zero-point bias absorption
w_scale = np.maximum(np.max(np.abs(w_flat), axis=1), 1e-6) / 127.0
w_q = np.clip(np.rint(w_flat / w_scale[:, None]), -127, 127).astype(np.int8)
combined_scale = (s_in * w_scale).astype(np.float32)
bias_adj = (bias - combined_scale * float(zp_in) * w_q.astype(np.int32).sum(axis=1)).astype(np.float32)

# 3. 1024-entry activation LUT (ReLU / ReLU6 / SiLU)
lut_scale = 1023.0 / (hi - lo)
lut_offset = -lo * lut_scale
xs = lo + np.arange(1024, dtype=np.float64) / lut_scale
ys = np.maximum(xs, 0.0)
act_lut = np.clip(np.rint(ys / s_out) + zp_out, -128, 127).astype(np.int8)
```

```bash
python3 tools/compile_classifier_onnx.py \
  --onnx resnet18_224.onnx \
  --calib dog.jpg bus.jpg zidane.jpg \
  --out resnet18_224_int8.pnn
```

### 6.3 Step 3: C Graph Executor, Tiled `im2col`, and `main()`

```c
/* Tiled NHWC im2col: out-of-bounds pixels MUST be filled with zp_in */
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

/* Minimal end-to-end invocation */
PnnModel m;
PnnProfile prof;
ClsTopK topk[5];
int orig_w = 0, orig_h = 0;

if (pnn_load(&m, "/mnt/tf/resnet18_224_int8.pnn", PNN_LOAD_STREAM) != 0) return -1;
cls_load_imagenet_to_input("/mnt/tf/dog.jpg", &m, &orig_w, &orig_h);
pnn_run(&m, &PNN_BACKEND_PEXT, &prof);
cls_decode_topk(&m, &PNN_BACKEND_PEXT, topk, 5, &prof.decode_ms);
printf("Pure compute: %.2f ms (%.1f MMAC/s), Top-1 class=%d prob=%.4f\n",
       prof.total_ms - prof.weight_io_ms,
       (prof.total_macs / 1e6) / ((prof.total_ms - prof.weight_io_ms) / 1e3),
       topk[0].cls_id, topk[0].prob);
pnn_free(&m);
```

### 6.4 Step 4: Cross-Compile and Run on Avaota F1

```bash
make clean && make all verify-disasm

# On Avaota F1:
/tmp/yolov5m_pext --model /mnt/tf/yolov5m_320_int8.pnn     --image /mnt/tf/bus.jpg --backend both --mode stream
/tmp/yolov5m_pext --model /mnt/tf/resnet18_224_int8.pnn    --image /mnt/tf/dog.jpg --labels /mnt/tf/imagenet_classes.txt --backend both --mode stream
/tmp/yolov5m_pext --model /mnt/tf/mobilenetv2_224_int8.pnn --image /mnt/tf/bus.jpg --labels /mnt/tf/imagenet_classes.txt --backend both --mode resident
```

Actual console output on Avaota F1 for ResNet-18:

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
