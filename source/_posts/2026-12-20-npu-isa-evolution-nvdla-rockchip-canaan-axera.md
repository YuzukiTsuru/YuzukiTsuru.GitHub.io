---
title: 'Edge and On-Device NPU Architecture and ISA Survey: NVDLA, Rockchip, Canaan K230, VeriSilicon VIP9000, AXERA AX8850, and Huawei DaVinci'
date: 2026-12-20 12:30:00
tags: [NPU, ISA, NVDLA, Rockchip, K230, VIP9000, AX8850, DaVinci, Survey]
mathjax: true
---

As edge artificial intelligence workloads shift from convolutional neural networks (CNNs) toward Vision Transformers, multimodal models (VLMs), and on-device large language models (LLMs), the hardware control models and instruction set architectures (ISAs) of neural processing units (NPUs) are undergoing structural divergence. Early fixed-function dataflow accelerators deliver exceptional energy efficiency on convolution operators, yet expose severe scheduling and memory bandwidth bottlenecks when confronted with dynamic matrix multiplications, global reductions (Softmax, RMSNorm), and low-bit mixed precision (W4A16, FP8).

Using the open-source **NVDLA** architecture as a baseline reference and drawing upon mainline Linux drivers, the Mesa open-source stack, GitHub compiler repositories, HuggingFace model benchmarks, and official technical documentation, this report presents a systematic analysis of **Rockchip RKNPU (RK3588 / RK3576)**, **Canaan Kendryte K230 (KPU + RVV 1.0)**, **VeriSilicon (Vivante VIP8000 / VIP9000)**, **AXERA AX650N / AX8850 (AXNeutron)**, and **Huawei Ascend DaVinci (Ascend AI Core)**, anchored against **Arm Ethos-U85** as an ultra-low-power MicroNPU lower bound. It concludes with decision matrices covering **SoC selection**, **commercial IP licensing**, and **in-house NPU/ISA architecture planning**.

## 1. Edge NPU Control Paradigms and ISA Evolution Taxonomy

Modern NPUs are frequently referred to as "NPUs with an ISA," yet an NPU ISA differs fundamentally from a conventional scalar RISC CPU instruction set. Constrained by extreme arithmetic density requirements, the NPU control plane has evolved along four distinct generational tiers:

1. **Direct-Register State Machine (ISA-less)**: Exemplified by standard open-source NVDLA. Three-dimensional tensor (Data Cube) sliding windows, strides, and channel loops are hardwired into silicon state machines; the host CPU writes dual shadow register groups over the Configuration Space Bus (CSB) and asserts an enable bit to trigger single-layer execution.
2. **Binary Register Command Stream (`regcmd` / Command Processor)**: Exemplified by Rockchip RK3588/RK3576. The core compute pipeline retains NVDLA's fixed state machine, while a front-end Command Processor (`PC`) fetches precompiled 64-bit register command packets directly from memory and dispatches them automatically, eliminating per-layer CPU MMIO writes and frequent interrupts.
3. **Dedicated Tensor Array + Virtual Machine Bytecode + Standard Vector Core**: Exemplified by Canaan K230. Rather than forcing a general-purpose instruction decoder into the KPU hardware, the open-source `nncase` compiler partitions non-standard operators into stack-based virtual machine bytecode (`stackvm`), executed at high speed by an on-chip big core featuring the RISC-V Vector 1.0 (RVV 1.0) extension.
4. **Intra-Core Heterogeneous Execution Units + Mixed-Precision Macro ISA**: Exemplified by AXERA AX650N/AX8850 (AXNeutron) and Huawei DaVinci. A single NPU core integrates parallel matrix engines (MAU / Cube), vector engines (VNP / Vector), and data-repacking/transfer engines (DMA / MTE). Coarse-grained tensor macro-instructions (where a single instruction triggers an entire tiled matrix multiply or vector reduction) paired with shared on-chip SRAM (OCM / UB) enable high on-chip execution closure for Transformer operators.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 264" width="920" height="264" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="20" width="204" height="214" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#64748b" stroke-width="1.4"/>
  <text x="116" y="42" text-anchor="middle" font-size="11" font-weight="600" fill="#475569">Gen 1: Fixed State Machine</text>
  <text x="116" y="60" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">Standard NVDLA</text>
  <rect x="28" y="74" width="176" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="116" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Direct CSB Regs (No ISA)</text>
  <rect x="28" y="120" width="176" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="116" y="139" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">CMAC + SDP + PDP</text>
  <text x="116" y="154" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Hardwired 3D Cube Window</text>
  <text x="116" y="190" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Non-std ops fallback to Host</text>
  <text x="116" y="208" text-anchor="middle" font-size="9" fill="#64748b">Lowest ctrl cost / least flex</text>
  <rect x="244" y="20" width="204" height="214" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="346" y="42" text-anchor="middle" font-size="11" font-weight="600" fill="#3b82f6">Gen 2: Register Cmd Stream</text>
  <text x="346" y="60" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">Rockchip RKNPU</text>
  <rect x="258" y="74" width="176" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="346" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">PC fetches 64b regcmd</text>
  <rect x="258" y="120" width="176" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="346" y="139" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">CNA + CORE + DPU (Multi-core)</text>
  <text x="346" y="154" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">NVDLA lineage, no RUBIK</text>
  <text x="346" y="190" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Mainline rocket / ggml-rocket</text>
  <text x="346" y="208" text-anchor="middle" font-size="9" fill="#3b82f6">No per-layer MMIO / CPU pack</text>
  <rect x="474" y="20" width="204" height="214" rx="8" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1.4"/>
  <text x="576" y="42" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">Gen 3: VM Bytecode + RVV</text>
  <text x="576" y="60" text-anchor="middle" font-size="12" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">Canaan K230 (nncase v2)</text>
  <rect x="488" y="74" width="176" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1"/>
  <text x="576" y="96" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">KPU Cmds + stackvm Bytecode</text>
  <rect x="488" y="120" width="176" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1"/>
  <text x="576" y="139" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">KPU + XuanTie C908 (RVV 1.0)</text>
  <text x="576" y="154" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">.kmodel zero-copy partition</text>
  <text x="576" y="190" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">OSS compiler &amp; runtime</text>
  <text x="576" y="208" text-anchor="middle" font-size="9" fill="#10b981">RVV runs reduce &amp; nonlinear</text>
  <rect x="704" y="20" width="202" height="214" rx="8" fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="805" y="42" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">Gen 4: Multi-EU Macro ISA</text>
  <text x="805" y="60" text-anchor="middle" font-size="12" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">AXERA AX650N / AX8850</text>
  <rect x="718" y="74" width="174" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="805" y="96" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">AXNeutron ISA + vNPU</text>
  <rect x="718" y="120" width="174" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="805" y="139" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">MAU + VNP + Repack EU</text>
  <text x="805" y="154" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Native INT4/INT8/W8A16 mixed</text>
  <text x="805" y="190" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Pulsar2 (.axmodel) / ax-llm</text>
  <text x="805" y="208" text-anchor="middle" font-size="9" fill="#8b5cf6">High on-chip closure for LLM</text>
  <line x1="218" y1="127" x2="242" y2="127" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.5" marker-end="url(#arr-e1)"/>
  <line x1="448" y1="127" x2="472" y2="127" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.5" marker-end="url(#arr-e1)"/>
  <line x1="678" y1="127" x2="702" y2="127" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.5" marker-end="url(#arr-e1)"/>
  <text x="460" y="254" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Increasing control granularity &amp; operator generality: Fixed 3D Conv FSM → Dual Matrix/Vector Engines</text>
</svg>
</div>

## 2. Baseline Reference: Hardware Boundaries and Cost Structure of Standard NVDLA

As NVIDIA's open-source deep learning accelerator reference design, NVDLA (`nv_small` to `nv_full`) represents the PPA (power, performance, area) limit of first-generation pure-dataflow CNN accelerators:

- **Power and area advantages**: By omitting instruction fetch, decode, register renaming, and dynamic dependency checking found in general-purpose processors, nearly the entire silicon die area goes directly into the `CMAC` multiply-accumulate array and `CBUF` on-chip SRAM. Hardware DMA natively understands $(W, H, C)$ 3D tensor strides, zero padding, and sliding-window loops, leaving software compilers to handle only graph planning and register table generation with minimal development complexity.
- **Four structural bottlenecks on modern workloads**:
  1. **Absence of cross-dimension global reduction circuits**: Cannot natively execute `Softmax` (row maximum and exponential sum) or `LayerNorm`/`RMSNorm` (mean and variance statistics);
  2. **Lack of dynamic tensor transpose and repacking**: Although standard NVDLA specifies a `RUBIK` reshape unit, most commercial derivatives strip it to save area, forcing dynamic $K, V$ Feature-to-Weight Cube conversion in Transformers onto the CPU;
  3. **No low-bit or asymmetric mixed-precision support**: Native precision covers only INT8 / INT16 / FP16, lacking on-the-fly hardware dequantization for W4A16 (4-bit weights, 16-bit activations) needed by memory-bound LLM decoding;
  4. **Overly fine-grained per-layer submission**: Without a hardware command processor, dozens of sub-tasks created by CBUF tiling rely on the CPU for sequential register writes and interrupt handling, creating significant scheduling bubbles.

Subsequent commercial NPU evolutions represent distinct engineering trade-offs around these four bottlenecks.

## 3. Rockchip RKNPU (RK3588 / RK3576): Limits and Trade-Offs of the Commercial NVDLA Lineage

Thanks to the mainline Linux `accel/rocket` DRM driver (initiated by Tomeu Vizoso), the Mesa `Teflon/rocket` user-space stack, and detailed community hardware reverse-engineering documentation ([`gregordinary/rockchip-npu-notes`](https://github.com/gregordinary/rockchip-npu-notes)), Rockchip RKNPU is currently the most thoroughly documented commercial edge NPU at the hardware register level.

### 3.1 Hardware Specifications, Module Lineage, and `regcmd` Streams

Both RK3588 and RK3576 advertise **6 TOPS (INT8)** peak NPU compute, though their core topologies differ: RK3588 uses a **3-core architecture** (1024 INT8 MACs per core, ~2 TOPS/core at ~1 GHz), while RK3576 uses an updated **2-core architecture**. Each core houses **384 KB of on-chip `CBUF` SRAM** and follows a fixed **`CNA → CORE → DPU`** pipeline whose register space maps directly onto NVDLA:

| RKNPU Module           | Register Base       | Core Responsibility                                                           | NVDLA Counterpart     |
| :--------------------- | :------------------ | :---------------------------------------------------------------------------- | :-------------------- |
| **`PC`**               | `0x0xxx`            | Command Processor: fetches 64-bit `regcmd` streams from memory and dispatches | **Added by Rockchip** |
| **`CNA`**              | `0x1xxx`            | Loads features/weights into 384 KB `CBUF` and feeds the MAC array             | `CDMA` + `CSC`        |
| **`CORE`**             | `0x3xxx`            | INT8/FP16 MAC array (1024 MACs/core) and wide accumulators                    | `CMAC` + `CACC`       |
| **`DPU`**              | `0x4xxx`            | BS/BN/EW post-processing, LUT lookup, requantization, writeback DMA           | `SDP`                 |
| **`DPU_RDMA`**         | `0x5xxx`            | Auxiliary DPU read DMA (Bias / EW / Offline mode)                             | `SDP_RDMA`            |
| **`PPU` / `PPU_RDMA`** | `0x6xxx` / `0x7xxx` | 2D planar pooling and its read DMA                                            | `PDP` / `PDP_RDMA`    |
| **`DDMA` / `SDMA`**    | `0x8xxx` / `0x9xxx` | External DRAM interface (QoS/arbitration) and on-chip SRAM interface          | `MCIF` / `SRAMIF`     |
| **`GLB`**              | `0xF008`            | Global enable register (`OPERATION_ENABLE`)                                   | Global Register File  |

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 278" width="920" height="278" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e2-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="186" height="162" rx="8" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="107" y="38" text-anchor="middle" font-size="11" font-weight="600" fill="#3b82f6">User Space / OSS Stack</text>
  <rect x="28" y="50" width="158" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="107" y="71" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">rknpu2 / Mesa rocket</text>
  <rect x="28" y="92" width="158" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="107" y="113" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">ggml-rocket (LLM Prefill)</text>
  <rect x="28" y="134" width="158" height="34" rx="5" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1"/>
  <text x="107" y="155" text-anchor="middle" font-size="10" font-weight="600" fill="#3b82f6">Build 64b regcmd stream</text>
  <rect x="234" y="16" width="672" height="162" rx="8" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="248" y="36" font-size="11" font-weight="600" fill="#10b981">Per-Core RKNPU Pipeline (RK3588 × 3 Cores / RK3576 × 2 Cores, 6 TOPS INT8 Total)</text>
  <rect x="248" y="52" width="112" height="110" rx="6" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1.4"/>
  <text x="304" y="80" text-anchor="middle" font-size="12" font-weight="700" fill="#d97706">PC (0x0xxx)</text>
  <text x="304" y="98" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Cmd Processor</text>
  <text x="304" y="116" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Async regcmd fetch</text>
  <text x="304" y="132" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Auto reg dispatch</text>
  <text x="304" y="148" text-anchor="middle" font-size="9" font-weight="600" fill="#d97706">Trigger GLB 0xF008</text>
  <rect x="388" y="52" width="112" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="444" y="76" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CNA (0x1xxx)</text>
  <text x="444" y="94" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">≈ CDMA + CSC</text>
  <text x="444" y="108" text-anchor="middle" font-size="9" fill="#10b981">CBUF (384 KB)</text>
  <rect x="524" y="52" width="110" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="579" y="76" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CORE (0x3xxx)</text>
  <text x="579" y="94" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">≈ CMAC + CACC</text>
  <text x="579" y="108" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">1024 MAC / core</text>
  <rect x="658" y="52" width="110" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="713" y="76" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DPU (0x4xxx)</text>
  <text x="713" y="94" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">≈ SDP (BS/BN/EW)</text>
  <text x="713" y="108" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">LUT + Output CVT</text>
  <rect x="790" y="52" width="102" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.2"/>
  <text x="841" y="76" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PPU (0x6xxx)</text>
  <text x="841" y="94" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">≈ PDP</text>
  <text x="841" y="108" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Planar Pooling</text>
  <rect x="388" y="128" width="504" height="34" rx="5" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.1" stroke-dasharray="4 2"/>
  <text x="640" y="149" text-anchor="middle" font-size="9.5" font-weight="600" fill="#ef4444">Removed vs NVDLA: no RUBIK (HW repack), no CDP, no BDMA → CPU handles pack/transpose</text>
  <rect x="14" y="196" width="892" height="66" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="460" y="218" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DRAM Physical Memory (regcmd Task Buffer / Feature &amp; Weight Tensors / DDMA 0x8xxx)</text>
  <text x="460" y="238" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Linux accel/rocket submits GEM buffers via drm_rocket_submit → PC replays ping-pong reg groups, single IRQ</text>
  <line x1="200" y1="107" x2="246" y2="107" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-e2-b)"/>
  <line x1="360" y1="84" x2="386" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e2)"/>
  <line x1="500" y1="84" x2="522" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e2)"/>
  <line x1="634" y1="84" x2="656" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e2)"/>
  <line x1="768" y1="84" x2="788" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e2)"/>
  <line x1="304" y1="196" x2="304" y2="164" stroke="#d97706" stroke-width="1.4" marker-end="url(#arr-e2)"/>
</svg>
</div>

### 3.2 Toolchain Ecosystem, Measured Performance, and Engineering Risks

- **Official closed stack vs. mainline open stack**: Rockchip provides `RKNN-Toolkit2` (vision models → `.rknn`) and `RKLLM` (LLMs → `.rkllm`, supporting W8A8/mixed quantization). In parallel, the open-source community has completed a fully blob-free stack built on **Linux `accel/rocket` + Mesa `Teflon` + [`gregordinary/ggml-rocket`](https://github.com/gregordinary/ggml-rocket)**, capable of offloading `llama.cpp` and Whisper prefill layers directly to the RK3588 NPU.
- **LLM measurements and bottlenecks**: Deploying Qwen2.5 (0.5B–3B) on RK3588/RK3576 typically yields **4–10+ tokens/s** during decoding, bounded by LPDDR4/LPDDR5 bandwidth, the missing `RUBIK` hardware repacker, and the low arithmetic intensity of autoregressive GEMV decoding. Prefill achieves substantial NPU acceleration, whereas dynamic repacking and normalization still rely heavily on the Cortex-A76/A55 CPU cores.
- **Cross-generation silicon divergence**: Community reverse-engineering notes report that RK3576 and RK3588 are not fully register-compatible at the low level (for instance, RK3576 introduces `CNA_CBUF_CON0` dynamic bank counters in place of NVDLA's implicit release flags, alongside specific hardware constraints on dual-core concurrency and wide writeback), requiring strict SoC-specific verification for custom open-source drivers.

## 4. Canaan Kendryte K230: Dedicated KPU + `stackvm` Bytecode + RVV 1.0 Co-Design

Canaan took a fundamentally different path on the Kendryte K230: **keeping a dedicated KPU decoupled from a standard RISC-V vector core in hardware, while open-sourcing the compiler framework and system SDK** ([`kendryte/nncase`](https://github.com/kendryte/nncase), [`kendryte/k230_sdk`](https://github.com/kendryte/k230_sdk), [`kendryte/k230_docs`](https://github.com/kendryte/k230_docs)). Its open-source boundary should be noted precisely: the K230 **KPU RTL (Verilog), low-level proprietary ISA, and `nncase-kpu` target codegen backend remain closed-source** (distributed as precompiled plugins and the on-device static library `libnncase.rt_modules.k230.a`). What is open source is `nncase v2`'s C#/.NET compiler framework (Neutral IR / TIR / quantization / graph partitioning / `stackvm` bytecode), the C++ `stackvm` runtime, and the Asymmetric Multiprocessing (AMP) Linux + RT-Smart system stack.

### 4.1 Heterogeneous Hardware Specifications and Dual-Core AMP

K230 pairs an asymmetric dual-core dual-OS (AMP) subsystem with a dedicated KPU:

1. **Third-generation KPU**: ~**6 TOPS** equivalent compute, natively supporting **INT8** and **INT16** multi-precision arithmetic, achieving **>70% MAC utilization** on representative vision networks (MobileNet, ResNet, YOLO) and synchronizing with the big core via PLIC interrupts.
2. **Dual-core XuanTie C908 RISC-V processors**:
   - `CPU0` (little core, 800 MHz, no vector extension): runs Linux (device tree in `src/little/linux/arch/riscv/boot/dts/kendryte/k230.dtsi`), handling networking, peripherals, and system management;
   - `CPU1` (big core, up to 1.6 GHz): runs **RT-Smart** RTOS, directly managing MPP, the KPU, and the `nncase` runtime, with full **RISC-V Vector (RVV) 1.0** support (including `Zvfh` half-precision floating-point vector extension) and **`VLEN = 128-bit`**.
3. **Memory and MMZ contiguous pool**: Paired with LPDDR4 / LPDDR4X (LPDDR3/DDR3L on the cost-reduced K230D), inference tensors reside in the contiguous physical memory zone **MMZ** defined in `k230_sdk/Kconfig.memory`, mapped via `kd_mpi_sys_mmap` with explicit cache maintenance at CPU/KPU handoffs.

### 4.2 `nncase v2` Compiler Stack and `stackvm` Bytecode Mechanism

`nncase v2` offers a compelling open-source compiler reference for edge NPUs. Its compilation pipeline lowers ONNX/TFLite graphs through **Neutral IR** into **TIR (Tensor Intermediate Representation)**—performing loop scheduling, tiling, and on-chip SRAM lifetime planning—followed by heterogeneous graph partitioning into a zero-copy Flatbuffer **`.kmodel`** (see diagram below):

- **KPU subgraphs**: lowered by KPU Codegen into native KPU configuration commands targeting hardware buffers and dataflows;
- **Non-KPU subgraphs (reductions, dynamic shapes, nonlinearities, glue ops)**: compiled by `stackvm` Codegen into lightweight **stack-based virtual machine bytecode** (covering control and memory opcodes such as `LDLOCAL`, `STLOCAL`, `LDC_I4`, and `EXTCALL`, alongside tensor primitives like `softmax`, `layer_norm`, and `gather`). On-device, the `stackvm` interpreter dispatches these bytecodes to underlying operator kernels optimized with C908 **RVV 1.0 vector instructions**.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 276" width="920" height="276" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e3-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-e3-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="388" height="244" rx="8" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="208" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Host Open-Source Compiler (kendryte/nncase v2)</text>
  <rect x="30" y="54" width="110" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="85" y="75" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">ONNX / TFLite</text>
  <text x="85" y="91" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Neutral IR → TIR</text>
  <rect x="164" y="54" width="104" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="216" y="75" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PTQ &amp; Sched</text>
  <text x="216" y="91" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">INT8/INT16 + Mem Plan</text>
  <rect x="292" y="54" width="96" height="46" rx="5" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="340" y="75" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">Partition</text>
  <text x="340" y="91" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Hetero Split</text>
  <rect x="30" y="132" width="166" height="50" rx="5" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.2"/>
  <text x="113" y="153" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">KPU Codegen</text>
  <text x="113" y="170" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Tiling + SRAM + KPU Cmds</text>
  <rect x="218" y="132" width="170" height="50" rx="5" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="303" y="153" text-anchor="middle" font-size="10.5" font-weight="600" fill="#8b5cf6">stackvm Codegen</text>
  <text x="303" y="170" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Bytecode (LD/ST/EXTCALL/Ops)</text>
  <rect x="76" y="204" width="264" height="40" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#d97706" stroke-width="1.3"/>
  <text x="208" y="222" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">Output .kmodel (Zero-Copy Flatbuffer)</text>
  <text x="208" y="236" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Bundles KPU Subgraph + stackvm Bytecode</text>
  <rect x="444" y="16" width="462" height="244" rx="8" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="675" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">On-Device K230 Heterogeneous Runtime (Linux / RT-Smart)</text>
  <rect x="466" y="56" width="194" height="122" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="563" y="80" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">Gen-3 KPU (6 TOPS eq.)</text>
  <text x="563" y="102" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Dense Conv / Pool / Act</text>
  <text x="563" y="122" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">INT8 / INT16 Multi-Prec</text>
  <text x="563" y="142" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Typical CNN Util &gt; 70%</text>
  <rect x="690" y="56" width="196" height="122" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="788" y="80" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">C908 Big Core (1.6 GHz)</text>
  <text x="788" y="102" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Runs stackvm Interpreter</text>
  <rect x="706" y="116" width="164" height="48" rx="5" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="788" y="136" text-anchor="middle" font-size="10" font-weight="600" fill="#8b5cf6">RVV 1.0 + Zvfh (VLEN=128b)</text>
  <text x="788" y="153" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Accel Softmax/Norm/Gather</text>
  <rect x="466" y="200" width="420" height="44" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.1"/>
  <text x="676" y="219" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LPDDR4 / LPDDR4X Shared Memory (Zero-Copy .kmodel Mapping)</text>
  <text x="676" y="235" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">New ops only extend stackvm &amp; RVV kernels; no proprietary VPU backend needed</text>
  <line x1="140" y1="77" x2="162" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-e3)"/>
  <line x1="268" y1="77" x2="290" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-e3)"/>
  <path d="M 320 100 L 320 116 L 113 116 L 113 130" fill="none" stroke="#10b981" stroke-width="1.3" marker-end="url(#arr-e3-g)"/>
  <path d="M 340 100 L 340 116 L 303 116 L 303 130" fill="none" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-e3-p)"/>
  <line x1="113" y1="182" x2="160" y2="202" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e3)"/>
  <line x1="303" y1="182" x2="256" y2="202" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e3)"/>
  <line x1="340" y1="224" x2="464" y2="224" stroke="#d97706" stroke-width="1.5" marker-end="url(#arr-e3)"/>
</svg>
</div>

From an architectural standpoint, the elegance of K230 lies in **replacing a proprietary NPU vector engine with an industry-standard open vector ISA (RVV 1.0)**, dramatically lowering compiler R&D and ecosystem maintenance cost. The trade-off is that the KPU and C908 still reside in separate hardware domains, so high-frequency heterogeneous switching crosses main memory, making K230 well suited to mid-scale vision models and lightweight Transformers rather than high-throughput large-parameter LLMs.

### 4.3 Custom Operator Extension Paths and Hybrid RVV 1.0 Execution

`nncase v2` does not expose a dynamic plugin API such as TVM's `register_custom_op` to end users. Adding unsupported operators on K230 follows three practical engineering paths:

1. **Sub-model splitting + on-device C++ RVV 1.0 hybrid execution (most common)**: Split the model at the custom operator into two `.kmodel` segments, map the intermediate MMZ tensor in the big-core C++ runtime, invoke an RVV 1.0 kernel written with `<riscv_vector.h>`, and synchronize D-Cache before passing it to the second segment:

```cpp
#include <riscv_vector.h>
#include <nncase/runtime/interpreter.h>
#include <nncase/runtime/runtime_tensor.h>
#include <nncase/runtime/util.h>

using namespace nncase::runtime;

void rvv_custom_op_kernel(const float *src, float *dst, size_t n) {
    size_t vl;
    for (size_t i = 0; i < n; i += vl) {
        vl = __riscv_vsetvl_e32m8(n - i);
        vfloat32m8_t vx = __riscv_vle32_v_f32m8(src + i, vl);
        vfloat32m8_t vy = __riscv_vfadd_vf_f32m8(__riscv_vfmul_vf_f32m8(vx, 2.0f, vl), 1.0f, vl);
        __riscv_vse32_v_f32m8(dst + i, vy, vl);
    }
}

void run_hybrid(interpreter &interp1, interpreter &interp2) {
    interp1.run().expect("part1 failed");
    auto mid = interp1.output_tensor(0).expect("get output failed");
    hrt::sync(mid, sync_op_t::sync_invalidate, true).expect("inv failed");
    auto mapped = host_runtime_tensor::map(mid, map_access::read_write).expect("map failed");
    float *ptr = reinterpret_cast<float *>(mapped.buffer().data());
    rvv_custom_op_kernel(ptr, ptr, mid.shape().prod());
    hrt::sync(mid, sync_op_t::sync_write_back, true).expect("wb failed");
    interp2.input_tensor(0, mid).expect("set input failed");
    interp2.run().expect("part2 failed");
}
```

2. **Source-level `stackvm` native operator extension**: Implement a 5-step extension across the `kendryte/nncase` source tree—define the Op Schema in `Nncase.IR`, add ONNX/TFLite import mapping in `Nncase.Importer`, implement shape inference and evaluation in `Nncase.Evaluator`, lower to bytecode in `Nncase.CodeGen/StackVM`, and write the C++/RVV 1.0 kernel in `src/Native/src/runtime/stackvm/`. This embeds the new operator seamlessly inside a single `.kmodel`, though it still runs exclusively on the `stackvm`/RVV side without modifying the closed `nncase-kpu` backend.
3. **Pre-export algebraic decomposition**: Rewrite custom operators during PyTorch/ONNX export into combinations of primitives natively supported by `nncase`, letting the compiler partition across KPU and `stackvm` automatically.

## 5. AXERA AX650N / AX8850: AXNeutron Mixed-Precision Multi-Core Heterogeneity and `Pulsar2`

AXERA deploys its proprietary multi-threaded, multi-core heterogeneous **AXNeutron** NPU on the **AX650N** (18 TOPS @ INT8, 72 TOPS @ INT4, 64-bit LPDDR4x-4266) and the edge-accelerator-oriented **AX8850** (Lambert architecture, ~24 TOPS @ INT8, octa-core Cortex-A55 + 8 GB LPDDR4x, supporting PCIe/M.2 cards via `AXCL`).

### 5.1 Hardware Architecture and the `Pulsar2` / `llm_build2` Toolchain

1. **Multi-execution-unit (EU) and on-chip OCM collaboration**: Within each core, matrix acceleration (`MAU`), vector/neural processing (`VNP`, handling wide Softmax, LayerNorm, GeLU, and complex math), and tensor repacking are decoupled into parallel EUs exchanging intermediate tensors through on-chip shared memory (OCM) to curb LPDDR4x traffic.
2. **Native mixed precision and `vNPU` virtualization**: Supports **INT4 / INT8 / W4A16 / W8A16 / FP8 (`fp8_e4m3`)** mixed precision with per-layer quantization policies to protect sensitive Transformer layers, alongside hardware-level **`vNPU`** partitioning (`--npu_mode`) for concurrent multi-model deployment.
3. **Dedicated LLM compilation pipeline (`llm_build2`)**: Starting in `Pulsar2 v8.0+`, the `llm_build2` tool compiles HuggingFace `.safetensors` directly into `.axmodel` binaries (supporting `--chip AX650/LAMBERT`, `-w s4/s8`, `--max_context`, and `--kv_cache_len`), packing weights into a contiguous physical memory pool (CMM) to eliminate runtime fragmentation. AXERA maintains precompiled Qwen2.5/Qwen3, DeepSeek-R1-Distill, MiniCPM, SmolVLM, and Whisper models across GitHub ([`AXERA-TECH`](https://github.com/AXERA-TECH): `ax-llm`, `ax-samples`, `axdiffusion.cpp`) and HuggingFace ([`AXERA-TECH`](https://huggingface.co/AXERA-TECH)).

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 278" width="920" height="278" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e4" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e4-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="322" height="246" rx="8" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="175" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">Pulsar2 / llm_build2 Offline Compiler</text>
  <rect x="30" y="54" width="290" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="175" y="76" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">ONNX / HuggingFace (.safetensors)</text>
  <rect x="30" y="102" width="290" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="175" y="121" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Mixed-Prec Calib (W4A16 / W8A16 / FP8)</text>
  <text x="175" y="137" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Static --kv_cache_len / --max_context plan</text>
  <rect x="30" y="158" width="290" height="40" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="175" y="177" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">OCM Tiling + CMM Pack + --npu_mode</text>
  <text x="175" y="191" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Emit proprietary hetero instruction stream</text>
  <rect x="30" y="210" width="290" height="36" rx="6" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="175" y="232" text-anchor="middle" font-size="10.5" font-weight="600" fill="#8b5cf6">Output .axmodel (axengine / AXCL / ax-llm)</text>
  <rect x="374" y="16" width="532" height="246" rx="8" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="640" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">AX650N / AX8850 AXNeutron Architecture (with vNPU Virtualization)</text>
  <rect x="392" y="52" width="496" height="32" rx="5" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.1"/>
  <text x="640" y="72" text-anchor="middle" font-size="10" font-weight="600" fill="#d97706">HW Virtualization (vNPU Partitioning): Multi-Model Concurrency &amp; PCIe AXCL</text>
  <rect x="392" y="96" width="154" height="94" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="469" y="119" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">MAU (Matrix EU)</text>
  <text x="469" y="139" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Mixed GEMM / Conv</text>
  <text x="469" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">AX650N: 18T INT8 / 72T INT4</text>
  <text x="469" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">AX8850: ~24T INT8</text>
  <rect x="563" y="96" width="154" height="94" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="640" y="119" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">VNP (Vector EU)</text>
  <text x="640" y="139" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Non-Conv / Transformer</text>
  <text x="640" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Large Softmax / LayerNorm</text>
  <text x="640" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">GeLU / Elementwise Fusion</text>
  <rect x="734" y="96" width="154" height="94" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="811" y="119" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">DMA &amp; Repack EU</text>
  <text x="811" y="139" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Tensor Layout / Decomp</text>
  <text x="811" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">64-bit LPDDR4x-4266</text>
  <text x="811" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Peak BW ~34.1 GB/s</text>
  <rect x="392" y="204" width="496" height="44" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.3"/>
  <text x="640" y="223" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">On-Chip Shared SRAM (OCM) + CMM Weight Pool + IVE Vision Subsystem</text>
  <text x="640" y="239" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">W4A16 reduces weight reads, approaching physical LPDDR4x bandwidth ceiling</text>
  <line x1="175" y1="90" x2="175" y2="100" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e4)"/>
  <line x1="175" y1="146" x2="175" y2="156" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e4)"/>
  <line x1="175" y1="198" x2="175" y2="208" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e4)"/>
  <line x1="320" y1="228" x2="372" y2="150" stroke="#8b5cf6" stroke-width="1.5" marker-end="url(#arr-e4-p)"/>
</svg>
</div>

### 5.2 Measured Edge LLM Throughput and Memory Bandwidth Roofline Verification

Public benchmarks running Qwen2.5 models on AX650N / AX8850 via `ax-llm` report decoding speeds of **~25–30+ tokens/s for Qwen2.5-0.5B (W8A16)**, **~12–17+ tokens/s for Qwen2.5-1.5B (W4A16, 2.3–2.8 GB memory footprint)**, and **~10 tokens/s for Qwen2.5-3B**.

A Roofline calculation quantitatively confirms the physical bottleneck: 64-bit LPDDR4x-4266 offers a theoretical peak bandwidth of $64 / 8 \times 4.266 \approx 34.1\text{ GB/s}$, or roughly $22 \sim 24\text{ GB/s}$ effective after protocol and refresh overhead. Because autoregressive decoding reads the full model weights per generated token (~0.9–1.0 GB for a 1.5B model in W4A16, plus KV-Cache traffic), the physical bandwidth ceiling is approximately $24 / 1.1 \approx 21\text{ tokens/s}$. Reaching 12–17+ tokens/s indicates that **AXNeutron's W4A16 hardware dequantization and OCM scheduling sustain 60%–80% of the physical memory bandwidth limit**, demonstrating that **native W4A16 support and high LPDDR bandwidth matter far more for edge LLMs than headline INT8 TOPS**.

## 6. VeriSilicon (VIP8000 / VIP9000): GPU Lineage and Programmable Shader Heterogeneous IP

In the third-party NPU IP licensing market, VeriSilicon's (Vivante) **VIP8000 / VIP9000** family is among the most widely deployed commercial architectures, integrated into SoCs from NXP (i.MX8M Plus), Amlogic (A311D / S905D3), and T-Head (TH1520). Its signature architectural trait is its **evolution from mobile GPUs (Vivante GC series), natively retaining programmable shader cores as a fallback engine for non-standard operators**.

### 6.1 Hardware Microarchitecture: NN + TP + PPU/SH Tri-Engine Collaboration

VIP8000 / VIP9000 integrates three execution engine classes interconnected via on-chip SRAM (see diagram below):

1. **NN (Neural Network Engine)**: A dedicated dense neural engine heavily optimized for $1 \times 1$, $N \times 1$, $1 \times N$, and depthwise convolutions plus matrix multiplication, supporting INT8 / INT16 / FP16 / BF16 with **hardware sparsity acceleration (Zero-Skipping and weight compression)** to boost effective TOPS/W.
2. **TP (Tensor Processing / Tensor Fabric)**: A high-throughput tensor datapath and transformation fabric responsible for slicing, layout transformation, and scheduling multidimensional tensors between on-chip SRAM and compute engines to reduce external DDR traffic.
3. **PPU / SH (Parallel Processing Unit / Programmable Shader Core)**: A **128-bit programmable vector processing unit** descended from Vivante GPUs, equipped with the **Enhanced Vision Instruction Set (EVIS)** and natively compatible with **OpenCL** and **OpenVX**. Any custom layer, complex post-processing, classical CV operator, or Transformer reduction that cannot be expressed on the fixed `NN` engine compiles directly into PPU/SH shaders inside the NPU without falling back to the host CPU.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 274" width="920" height="274" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e6" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e6-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="276" height="242" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="152" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">VeriSilicon Stack &amp; OSS Ecosystem</text>
  <rect x="28" y="54" width="248" height="42" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="152" y="73" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Acuity SDK (Offline Quant &amp; Compile)</text>
  <text x="152" y="88" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">ONNX / TF → NBG (Network Binary Graph)</text>
  <rect x="28" y="108" width="248" height="44" rx="5" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.2"/>
  <text x="152" y="128" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">VeriSilicon/TIM-VX (Open Source)</text>
  <text x="152" y="144" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">TFLite / NNAPI / TVM / MLIR</text>
  <rect x="28" y="164" width="248" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="152" y="186" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Vivante OpenVX / OpenCL Stack</text>
  <rect x="28" y="210" width="248" height="34" rx="5" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1" stroke-dasharray="4 2"/>
  <text x="152" y="231" text-anchor="middle" font-size="9.5" font-weight="600" fill="#d97706">OSS Exploration: etnaviv / Mesa</text>
  <rect x="328" y="16" width="578" height="242" rx="8" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="617" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">Vivante VIP8000 / VIP9000 NPU IP Microarchitecture</text>
  <rect x="346" y="54" width="542" height="34" rx="5" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.1"/>
  <text x="617" y="75" text-anchor="middle" font-size="10" font-weight="600" fill="#d97706">Command Front-End (FE): Parses Vivante cmd buffers &amp; dispatches to 3 EUs</text>
  <rect x="346" y="102" width="172" height="92" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="432" y="124" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">NN Engine</text>
  <text x="432" y="143" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Conv / DWConv / GEMM</text>
  <text x="432" y="160" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">INT8/INT16/FP16/BF16</text>
  <text x="432" y="176" text-anchor="middle" font-size="9" fill="#3b82f6">HW Zero-Skip &amp; Wt Compress</text>
  <rect x="531" y="102" width="166" height="92" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="614" y="124" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">TP (Tensor Fabric)</text>
  <text x="614" y="143" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">High-BW Tensor Fabric</text>
  <text x="614" y="160" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Slicing / Layout Xform</text>
  <text x="614" y="176" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">On-Chip Data Reuse</text>
  <rect x="710" y="102" width="178" height="92" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="799" y="124" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">PPU / SH (Shader Core)</text>
  <text x="799" y="143" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">128-bit Prog Vector EU</text>
  <text x="799" y="160" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">EVIS Vision ISA</text>
  <text x="799" y="176" text-anchor="middle" font-size="9" fill="#8b5cf6">OpenCL / OpenVX Custom Ops</text>
  <rect x="346" y="206" width="542" height="38" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="617" y="229" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VIP-SRAM (On-Chip Shared Buffer) + AXI System Bus (Zero-Copy NBG Exec)</text>
  <line x1="152" y1="96" x2="152" y2="106" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e6)"/>
  <line x1="152" y1="152" x2="152" y2="162" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e6)"/>
  <line x1="276" y1="130" x2="344" y2="71" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-e6-b)"/>
</svg>
</div>

### 6.2 Toolchain Ecosystem and Decision Profile

- **Software stack**: Offline quantization and compilation rely on the closed-source **Acuity SDK** (emitting NBG binary graphs); the runtime layer **[`VeriSilicon/TIM-VX`](https://github.com/VeriSilicon/TIM-VX)** is open-sourced on GitHub, bridging TFLite, Android NNAPI, PyTorch, TVM, and MLIR. Because Vivante GPUs and NPUs share underlying register and command-stream ancestry, open-source `etnaviv` (Linux/Mesa) also provides an exploratory foundation for open drivers on selected VIP cores.
- **Key trade-offs**: Compared with fixed-function state machines like NVDLA, VIP9000's **PPU/SH programmable shaders** effectively prevent long-tail custom operators from falling back to the host CPU, making it ideal for chipmakers seeking to **license mature NPU IP rapidly into custom SoCs**. Its drawback is a heavier GPU-heritage OpenCL/OpenVX software stack and less aggressive W4A16 memory-bandwidth saturation for large LLMs compared with LLM-targeted mixed-precision NPUs.

## 7. Huawei Ascend DaVinci (Ascend AI Core): Tri-Engine Async Macro ISA and Ascend C

The **DaVinci architecture (AI Core)** deployed across Huawei Ascend processors (Ascend 310 / 310B / 910 series) represents the industry's benchmark implementation of **programmable macro-ISA + explicit multi-level on-chip memory + asynchronous multi-queue pipelining** (newer generations further support decoupling the AI Core into standalone `AIC` matrix cores and `AIV` vector cores).

### 7.1 Three Compute Units, Explicit Storage Hierarchy, and Three MTE Engines

The DaVinci AI Core is cleanly structured across three orthogonal planes—compute, storage, and data movement (see diagram below):

1. **Three concurrent compute units**:
   - **Cube Unit (matrix engine)**: A systolic array core (typically $16 \times 16 \times 16$) delivering 4096 FP16 MACs or 8192 INT8 MACs per cycle for dense GEMM and convolution;
   - **Vector Unit (vector engine)**: Typically **2048 bits wide**, supporting FP32 / FP16 / INT32 / INT8 across elementwise activations, pooling, Softmax/LayerNorm reductions, and complex ops such as NMS/ROI;
   - **Scalar Unit (control core)**: An embedded RISC-like controller handling instruction fetch, loop control, branching, and address calculation, dispatching asynchronous macro-instructions to Cube, Vector, and MTE queues.
2. **Software-managed explicit on-chip memory hierarchy**:
   - **L1 Buffer** (~1 MB): large general-purpose on-chip scratchpad supporting on-chip transformations such as `Img2Col`;
   - **L0A / L0B / L0C** (~64 KB each): Cube-adjacent buffers supplying left/right matrix operands and capturing high-precision accumulation outputs;
   - **Unified Buffer (UB, ~256 KB)**: high-speed scratchpad dedicated to Vector and Scalar units.
3. **Three dedicated Memory Transfer Engines (MTE1 / MTE2 / MTE3)**:
   - **MTE1**: handles intra-core transfers from `L1 Buffer → L0A / L0B`;
   - **MTE2**: handles input transfers from `Global Memory (HBM/DDR/L2) → L1 / UB`, supporting **on-the-fly format conversion, padding, and transposition**;
   - **MTE3**: handles output writeback from `UB / L0C → Global Memory`.

Hardware maintains **independent asynchronous instruction queues** for Cube, Vector, and each MTE engine, enforcing correctness via hardware event synchronization primitives so global memory latency is fully hidden behind matrix and vector execution.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 310" width="920" height="310" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e7" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e7-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-e7-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="892" height="224" rx="10" fill="rgba(59,130,246,0.03)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="460" y="34" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Huawei Ascend DaVinci AI Core (3 Compute Units + Explicit Multi-Level SRAM + 3 MTE Queues)</text>
  <rect x="28" y="46" width="864" height="34" rx="5" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1.2"/>
  <text x="460" y="67" text-anchor="middle" font-size="10" font-weight="600" fill="#d97706">Scalar Ctrl Core (Fetch / Loop / Addr) → Dispatches Macro ISA to Cube / Vector / MTE Queues (Event Sync)</text>
  <rect x="28" y="94" width="128" height="128" rx="6" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.2"/>
  <text x="92" y="116" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">MTE2 (Input DMA)</text>
  <text x="92" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">GM → L1 / UB</text>
  <text x="92" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">On-the-fly Layout</text>
  <text x="92" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Padding / Transpose</text>
  <text x="92" y="196" text-anchor="middle" font-size="9" font-weight="600" fill="#10b981">Ascend C: CopyIn</text>
  <rect x="184" y="94" width="120" height="58" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="244" y="117" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">L1 Buffer</text>
  <text x="244" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">~1 MB (Img2Col)</text>
  <rect x="330" y="94" width="104" height="58" rx="5" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="382" y="115" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">MTE1 → L0A/B</text>
  <text x="382" y="134" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">64 KB Matrix Buf</text>
  <rect x="460" y="94" width="144" height="58" rx="6" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="532" y="116" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">Cube (16×16×16)</text>
  <text x="532" y="134" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">4096 FP16 / 8192 INT8</text>
  <rect x="630" y="94" width="102" height="58" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="681" y="117" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">L0C Buffer</text>
  <text x="681" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Hi-Prec Accum</text>
  <rect x="184" y="166" width="250" height="56" rx="5" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="309" y="189" text-anchor="middle" font-size="10.5" font-weight="600" fill="#8b5cf6">Unified Buffer (UB, ~256 KB)</text>
  <text x="309" y="207" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Vector &amp; Scalar Scratchpad (TQue Ping-Pong)</text>
  <rect x="460" y="166" width="272" height="56" rx="6" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="596" y="189" text-anchor="middle" font-size="11" font-weight="700" fill="#8b5cf6">Vector Unit (2048-bit Wide Vector ISA)</text>
  <text x="596" y="207" text-anchor="middle" font-size="9" fill="var(--endspace-text-primary, #1f2937)">Act / Softmax / RMSNorm / RoPE / Custom Ops</text>
  <rect x="764" y="94" width="128" height="128" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="828" y="116" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">MTE3 (Output DMA)</text>
  <text x="828" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">UB / L0C → GM</text>
  <text x="828" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Async Writeback</text>
  <text x="828" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Overlap Next Tile</text>
  <text x="828" y="196" text-anchor="middle" font-size="9" font-weight="600" fill="#d97706">Ascend C: CopyOut</text>
  <rect x="14" y="252" width="892" height="44" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="460" y="279" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Global Memory (HBM / LPDDR / L2 Cache) — CANN / Ascend C Runtime Scheduling</text>
  <line x1="156" y1="123" x2="182" y2="123" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-e7-g)"/>
  <line x1="156" y1="194" x2="182" y2="194" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-e7-g)"/>
  <line x1="304" y1="123" x2="328" y2="123" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-e7-b)"/>
  <line x1="434" y1="123" x2="458" y2="123" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-e7-b)"/>
  <line x1="604" y1="123" x2="628" y2="123" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-e7-b)"/>
  <line x1="732" y1="123" x2="762" y2="123" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e7)"/>
  <line x1="434" y1="194" x2="458" y2="194" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e7)"/>
  <line x1="732" y1="194" x2="762" y2="194" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e7)"/>
  <line x1="92" y1="252" x2="92" y2="224" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-e7-g)"/>
  <line x1="828" y1="222" x2="828" y2="250" stroke="#d97706" stroke-width="1.4" marker-end="url(#arr-e7)"/>
</svg>
</div>

### 7.2 Ascend C Three-Stage Pipeline Programming Model

Unlike NVDLA's fixed register configuration, **Ascend C** (a C/C++ extension) exposes DaVinci's explicit memory hierarchy and asynchronous queues directly to kernel developers. Operators follow the three-stage **`CopyIn (MTE2) → Compute (Cube/Vector) → CopyOut (MTE3)`** pattern, using `TQue` queues and `LocalTensor` objects for automatic double buffering:

```cpp
// Ascend C vector operator three-stage pipeline (mapped to MTE2 / Vector / MTE3 async queues)
class KernelCustomOp {
public:
    __aicore__ inline void Process() {
        for (int32_t i = 0; i < tileNum; i++) {
            CopyIn(i);    // Drive MTE2 to transfer tile i from GM to UB (inQueueX)
            Compute(i);   // Drive Vector unit on UB and enqueue result into outQueueY
            CopyOut(i);   // Drive MTE3 to asynchronously write UB back to GM
        }
    }
private:
    __aicore__ inline void CopyIn(int32_t idx) {
        LocalTensor<half> xLocal = inQueueX.AllocTensor<half>();
        DataCopy(xLocal, xGm[idx * tileLen], tileLen);   // Async MTE2 transfer
        inQueueX.EnQue(xLocal);
    }
    __aicore__ inline void Compute(int32_t idx) {
        LocalTensor<half> xLocal = inQueueX.DeQue<half>();
        LocalTensor<half> yLocal = outQueueY.AllocTensor<half>();
        // Invoke 2048-bit Vector ISA primitives (e.g., Mul / Exp / ReduceSum)
        VecComputeKernel(yLocal, xLocal, tileLen);
        outQueueY.EnQue<half>(yLocal);
        inQueueX.FreeTensor(xLocal);
    }
    __aicore__ inline void CopyOut(int32_t idx) {
        LocalTensor<half> yLocal = outQueueY.DeQue<half>();
        DataCopy(yGm[idx * tileLen], yLocal, tileLen);   // Async MTE3 writeback
        outQueueY.FreeTensor(yLocal);
    }
};
```

This design marks the upper bound of current NPU architectural programmability, yet sustaining it requires hundreds of person-years invested in the CANN compiler, graph optimizer, and operator libraries—a path impractical for small or mid-sized silicon teams to replicate directly.

## 8. Ultra-Low-Power Lower Bound (Arm Ethos-U85) and Transformer Execution Comparison

At the opposite end from DaVinci, **Arm Ethos-U85** establishes the ultra-low-power MicroNPU PPA floor: scalable from 128 to 2048 MACs, tightly bound to the **TOSA** operator set and the open-source `Vela` compiler, deliberately omitting heavyweight Vector ISA queues in favor of compact command streams, hardware weight compression, and tight host-CPU coupling to handle tiny vision and micro-Transformer workloads within minimal silicon area.

Comparing all six architectural classes across a representative Transformer sequence (`QKᵀ → Softmax → PV → RMSNorm`) makes the differences in control flow and off-chip memory traffic immediately clear:

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 264" width="920" height="264" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e5" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="892" height="72" rx="6" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="26" y="34" font-size="11" font-weight="600" fill="#3b82f6">A. NVDLA / Rockchip RKNPU (Fixed Pipeline + No HW Repack/Reduction)</text>
  <rect x="26" y="42" width="124" height="32" rx="4" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1"/>
  <text x="88" y="62" text-anchor="middle" font-size="9.5" font-weight="600" fill="#3b82f6">NPU: QKᵀ (regcmd)</text>
  <rect x="172" y="42" width="146" height="32" rx="4" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-width="1"/>
  <text x="245" y="62" text-anchor="middle" font-size="9" font-weight="600" fill="#ef4444">CPU: Unpack+Softmax+Pack</text>
  <rect x="340" y="42" width="124" height="32" rx="4" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1"/>
  <text x="402" y="62" text-anchor="middle" font-size="9.5" font-weight="600" fill="#3b82f6">NPU: PV (regcmd)</text>
  <rect x="486" y="42" width="136" height="32" rx="4" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-width="1"/>
  <text x="554" y="62" text-anchor="middle" font-size="9.5" font-weight="600" fill="#ef4444">CPU: RMSNorm+Clean</text>
  <text x="764" y="62" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Frequent DRAM &amp; D-Cache sync</text>
  <line x1="150" y1="58" x2="170" y2="58" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <line x1="318" y1="58" x2="338" y2="58" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <line x1="464" y1="58" x2="484" y2="58" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <rect x="14" y="96" width="892" height="72" rx="6" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.2"/>
  <text x="26" y="116" font-size="11" font-weight="600" fill="#10b981">B. Canaan K230 (KPU + stackvm + RVV 1.0) &amp; VeriSilicon VIP9000 (NN + PPU/SH Shader)</text>
  <rect x="26" y="124" width="124" height="32" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="88" y="144" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">KPU/NN: QKᵀ</text>
  <rect x="172" y="124" width="154" height="32" rx="4" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="249" y="144" text-anchor="middle" font-size="9.5" font-weight="600" fill="#8b5cf6">RVV / Shader: Softmax</text>
  <rect x="348" y="124" width="124" height="32" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="410" y="144" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">KPU/NN: PV</text>
  <rect x="494" y="124" width="154" height="32" rx="4" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="571" y="144" text-anchor="middle" font-size="9.5" font-weight="600" fill="#8b5cf6">RVV / Shader: Norm</text>
  <text x="776" y="144" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Vector/Shader handles reduction</text>
  <line x1="150" y1="140" x2="170" y2="140" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <line x1="326" y1="140" x2="346" y2="140" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <line x1="472" y1="140" x2="492" y2="140" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <rect x="14" y="178" width="892" height="72" rx="6" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="26" y="198" font-size="11" font-weight="600" fill="#8b5cf6">C. AXERA AXNeutron / Huawei DaVinci (Intra-Core Multi-EU + Shared OCM/UB On-Chip Loop)</text>
  <rect x="26" y="206" width="600" height="32" rx="5" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="326" y="226" text-anchor="middle" font-size="9.5" font-weight="600" fill="#8b5cf6">On-Chip SRAM Loop: MAU/Cube (QKᵀ) → VNP/Vec (Softmax) → MAU/Cube (PV) → VNP/Vec (RMSNorm)</text>
  <text x="764" y="226" text-anchor="middle" font-size="9.5" fill="#10b981">Minimal CPU &amp; DRAM traffic</text>
</svg>
</div>

## 9. Comprehensive Decision Matrix: SoC Selection, IP Licensing, and In-House Architecture

### 9.1 Comparison Across Seven Architectures

| Dimension                    | Standard NVDLA        | Rockchip RK3588/3576     | Canaan K230               | VeriSilicon VIP8000/9000     | AXERA AX650N/AX8850             | Huawei DaVinci               | Arm Ethos-U85               |
| :--------------------------- | :-------------------- | :----------------------- | :------------------------ | :--------------------------- | :------------------------------ | :--------------------------- | :-------------------------- |
| **Control &amp; ISA**        | CSB direct reg writes | `PC` + 64b `regcmd`      | KPU + `stackvm` + RVV     | FE cmd stream + OpenCL/EVIS  | Proprietary hetero ISA + `vNPU` | Cube/Vec/MTE 3-queue ISA     | Compact cmd stream (TOSA)   |
| **Compute Scale**            | 64–1024 MACs          | 6 TOPS (INT8)            | 6 TOPS eq.                | Configurable commercial IP   | 18–24T INT8 / 72T INT4          | Edge to data-center scalable | 128–2048 MACs               |
| **Native Precision**         | INT8/INT16/FP16       | INT8 / FP16              | INT8 / INT16              | INT8/16/FP16/BF16 + sparsity | **INT4/INT8/W4A16/FP8**         | INT8 / FP16 / BF16           | INT8 / INT16                |
| **On-Chip Buffer**           | CBUF                  | 384 KB CBUF/core         | On-chip SRAM              | VIP-SRAM + TP fabric         | OCM + CMM weight pool           | L1(1M)+UB(256K)+L0           | Constrained SRAM + compress |
| **Non-Std / Reduction**      | Host CPU fallback     | Host CPU fallback        | **C908 RVV 1.0**          | **128b PPU/SH Shader**       | **Intra-core VNP + Repack EU**  | **2048b Vector + Ascend C**  | Lightweight fusion / CPU    |
| **Openness &amp; Ecosystem** | RTL &amp; driver OSS  | `rocket` / Mesa / `ggml` | `nncase` OSS / KPU closed | `TIM-VX` OSS / `etnaviv`     | `Pulsar2` closed / HF models    | CANN closed / Ascend C       | `Vela` OSS                  |

### 9.2 Recommendations for Product SoC Selection and Commercial IP Licensing

1. **Edge LLM / VLM / multimodal products**: Prefer **AXERA AX650N / AX8850** (or higher-tier **Huawei Ascend 310B / 310P**). With native W4A16, 64-bit LPDDR4x bandwidth, `vNPU` multi-model isolation, and ready-made `ax-llm` HuggingFace artifacts, AX8850 offers strong overall efficiency on 1.5B–7B models. For projects demanding extensive custom-operator development (such as complex industrial or scientific operator fusion) with dedicated engineering headcount, **Ascend + Ascend C** provides the most complete explicit on-chip programming control.
2. **Mainline Linux, full open-source control, and general vision SoCs**: Prefer **Rockchip RK3588** (`accel/rocket` + Mesa `Teflon` + `ggml-rocket` form an entirely open-source stack). For projects focused on compiler framework or VM customization and low-power RISC-V RVV 1.0 AIoT, **Canaan K230** is a strong option (bearing in mind that its KPU backend is closed and custom operator extensions live on the `stackvm`/RVV side).
3. **Commercial NPU IP licensing for custom SoCs**: For teams taping out an SoC without building an in-house NPU, **VeriSilicon VIP9000** (for mid-to-high-end vision/multimodal SoCs requiring PPU/SH OpenCL shaders for long-tail ops) and **Arm Ethos-U85** (for ultra-low-power MCU and micro-edge SoCs) represent the most mature commercial IP choices.

### 9.3 Architecture and ISA Guidance for In-House NPU Silicon/IP

When designing an in-house NPU and toolchain, **sustainable compiler team headcount** should serve as the primary architectural constraint:

- **Small teams (compiler investment < 10 person-years, targeting CNN + lightweight ViT)**: Adopt **"NVDLA-derived pipeline + `PC` command stream + targeted hardwired extensions"**—following Rockchip's lead while retaining hardware transpose/repack DMA, an `SDP` streaming reduction bypass, and W4A16 hardware dequantization to achieve high efficiency with minimal control area.
- **Mid-sized teams (compiler investment 10–30 person-years, balancing long-tail operator flexibility)**: Adopt the **Canaan K230 model (dedicated tensor array + standard RISC-V RVV vector core + `stackvm`/MLIR partitioning)** or **VeriSilicon's lightweight shader model**. Leveraging LLVM's mature RVV backend for reductions and dynamic indexing avoids getting bogged down maintaining a proprietary VPU compiler backend.
- **Large teams (compiler investment > 50 person-years, targeting multi-generation high-compute LLMs)**: Adopt the **Huawei DaVinci / AXERA AXNeutron model (Cube/MAU + programmable Vector/VNP + asynchronous multi-queue MTE macro-ISA + explicit shared SRAM)** paired with an explicit pipelined programming model akin to Ascend C, preserving ample hardware programmability for 3–5 years of algorithmic evolution.
