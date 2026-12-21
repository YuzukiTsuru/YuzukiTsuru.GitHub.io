---
title: 'Allwinner F101 PSRAM Bandwidth Utilization and Multi-Master Concurrency Benchmark'
date: 2026-12-21 23:05:00
tags: [Zephyr, RISC-V, Allwinner, F101, PSRAM, MBUS, Benchmark]
---

# Background and Test Platform

YuzukiNeko is built around the Allwinner F101 (`sun252i_f101`), a single-core RISC-V SoC with 16 MiB of SiP PSRAM (`APS128M` on F101S3). In Zephyr 4.2.2 RAM-boot mode, code, heap, display framebuffers, video decoder reference frames, and G2D surfaces all live inside the 16 MiB PSRAM window starting at `0x40000000`. Every bus master—CPU, DE, VE, G2D, and DMA/SMHC—shares this single memory bus.

To quantify real PSRAM bandwidth utilization, code execution efficiency from PSRAM, and multi-master contention, I wrote a Zephyr benchmark suite (`psram_bw_bench`) that reads the hardware MBUS PMU counters (`0x0310209c`, the same hardware counters used by `mtop` on Allwinner Linux) directly through the `mbus_sunxi` driver.

Hardware and software setup:

- SoC: Allwinner `sun252i_f101`, single XuanTie C907 (`rv32imafdc`), 32 KiB L1 I-Cache and 32 KiB L1 D-Cache
- Memory: 16 MiB `APS128M` PSRAM, `dram_clk = 252 MHz`, 16-bit DDR, theoretical peak bandwidth $252 \times 2 \times 2 = 1008\text{ MB/s}$
- Display: MIPI DSI panel `1024×768 @ 59.92 Hz`, RGB565
- OS: Zephyr 4.2.2, linked and loaded at `0x40000000`
- Video clips on SD card: `video720p.h264` (1280×720 raw H.264) and `video540p.mp4` (960×540 H.264 MP4)

The board devicetree (`yuzukineko.dts`) sets default MBUS arbitration rules:

```dts
&mbus {
	status = "okay";

	display-engine@10 {
		reg = <SUN252I_F101_MBUS_MASTER_DE>;
		priority = <3>;
	};

	cpu@27 {
		reg = <SUN252I_F101_MBUS_MASTER_RISCV>;
		bandwidth-limit-mbps = <500>;
	};
};
```

DE runs at top priority (`3`), and the CPU (RISC-V master 39) is capped at `500 MB/s` (integer truncation of `256 * mbps / 252` reads back as `499 MB/s`). The benchmarks below compare both `default` (499 MB/s CPU cap) and `uncapped` (`limit = 0`).

The F101 bus topology connecting all masters through the MBUS arbiter to the 16 MiB PSRAM is shown below:

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 320" width="920" height="320" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-mbus-en" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-mbus-en-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-mbus-en-a" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#d97706"/>
    </marker>
  </defs>

  <!-- Left: Bus Masters -->
  <rect x="14" y="14" width="248" height="292" rx="8" fill="rgba(59,130,246,0.04)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="138" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">On-Chip MBUS Masters</text>

  <rect x="28" y="48" width="220" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="138" y="67" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">XuanTie C907 CPU (rv_sys, M39)</text>
  <text x="138" y="83" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">32K I$ / 32K D$ · Default cap 500 MB/s</text>

  <rect x="28" y="100" width="220" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="138" y="119" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">VE Video Decoder (ve)</text>
  <text x="138" y="135" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">H.264 bitstream + 2D DPB / NV12 writeback</text>

  <rect x="28" y="152" width="220" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="138" y="171" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">G2D 2D Accelerator (g2d)</text>
  <text x="138" y="187" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">300 MHz · Fill / Copy / CSC / Rot90 / Blend</text>

  <rect x="28" y="204" width="220" height="44" rx="6" fill="rgba(245,158,11,0.08)" stroke="#d97706" stroke-width="1.4"/>
  <text x="138" y="223" text-anchor="middle" font-size="11.5" font-weight="600" fill="#d97706">Display Engine (de, M16)</text>
  <text x="138" y="239" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1024×768@60Hz · Top priority prio=3</text>

  <rect x="28" y="256" width="220" height="38" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#64748b" stroke-width="1.2"/>
  <text x="138" y="279" text-anchor="middle" font-size="11" font-weight="600" fill="#64748b">SMHC0 / DMA Peripherals (mahb)</text>

  <!-- Arrows -->
  <line x1="248" y1="70" x2="318" y2="118" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-mbus-en-b)"/>
  <line x1="248" y1="122" x2="318" y2="138" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-mbus-en)"/>
  <line x1="248" y1="174" x2="318" y2="158" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-mbus-en)"/>
  <line x1="248" y1="226" x2="318" y2="178" stroke="#d97706" stroke-width="1.5" marker-end="url(#arr-mbus-en-a)"/>
  <line x1="248" y1="275" x2="318" y2="196" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" stroke-dasharray="4 2" marker-end="url(#arr-mbus-en)"/>

  <!-- Middle: MBUS Arbiter & PMU -->
  <rect x="322" y="44" width="240" height="232" rx="8" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1.4"/>
  <text x="442" y="68" text-anchor="middle" font-size="12.5" font-weight="700" fill="#10b981">MBUS Arbiter &amp; PMU</text>
  <text x="442" y="85" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Base 0x03102000 · Clock 252 MHz</text>

  <rect x="338" y="98" width="208" height="72" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="442" y="118" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">QoS &amp; Bandwidth Cap (MSC/BWLR)</text>
  <text x="442" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">• DE (M16): priority = 3</text>
  <text x="442" y="152" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">• CPU (M39): BWLR = 500 MB/s or 0</text>
  <text x="442" y="165" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">reg = 256 × MB/s / 252</text>

  <rect x="338" y="182" width="208" height="80" rx="6" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="442" y="201" text-anchor="middle" font-size="11" font-weight="600" fill="#3b82f6">Hardware PMU (+0x9c)</text>
  <text x="442" y="218" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">16 × 32-bit free-running byte counters</text>
  <text x="442" y="234" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">rv_sys / ve / g2d / de / mahb ...</text>
  <text x="442" y="250" text-anchor="middle" font-size="9.5" fill="#d97706">Note: HW TOTAL=0, summed in SW</text>

  <!-- Arrow MBUS -> PSRAM -->
  <line x1="562" y1="160" x2="626" y2="160" stroke="#10b981" stroke-width="2.2" marker-end="url(#arr-mbus-en)"/>
  <text x="594" y="148" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">16-bit DDR</text>
  <text x="594" y="176" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1008 MB/s</text>

  <!-- Right: 16 MiB PSRAM -->
  <rect x="630" y="14" width="276" height="292" rx="8" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="768" y="37" text-anchor="middle" font-size="12.5" font-weight="700" fill="#8b5cf6">16 MiB APS128M PSRAM</text>
  <text x="768" y="54" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">0x40000000 ~ 0x40FFFFFF · 252 MHz DDR</text>

  <rect x="648" y="68" width="240" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="768" y="87" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">Zephyr Image (.text / .rodata / .bss)</text>
  <text x="768" y="103" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">~2.25 MiB (incl. 227 KiB I-Cache test code)</text>

  <rect x="648" y="120" width="240" height="42" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.2"/>
  <text x="768" y="138" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">Display Framebuffer</text>
  <text x="768" y="154" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1024×768 RGB565 = 1.50 MiB (reused by G2D)</text>

  <rect x="648" y="170" width="240" height="58" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="768" y="190" text-anchor="middle" font-size="10.5" font-weight="600" fill="#8b5cf6">VE Bitstream &amp; DPB Frame Pool</text>
  <text x="768" y="206" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">720p ~8–9 MiB / 540p ~4.5 MiB</text>
  <text x="768" y="220" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">no_cache_ops=true avoids cache-flush noise</text>

  <rect x="648" y="236" width="240" height="54" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="768" y="256" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">Dynamic Heap (alloc per scenario)</text>
  <text x="768" y="272" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">G2D surfaces · 2×2 MiB CPU · 512 KiB ring</text>
  <text x="768" y="284" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">64 B aligned (C907 cache line)</text>
</svg>
</div>

---

# Benchmark Architecture

The application lives in `zephyr-components/examples/psram_bw_bench/`, exposing 8 scenarios via Zephyr Shell. Thread priorities are staged explicitly so the sampler and multimedia submitters stay responsive under full CPU saturation, and every run uses a warmup period followed by consecutive sampling windows:

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 295" width="920" height="295" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-flow-en" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>

  <!-- Top Section -->
  <rect x="14" y="12" width="892" height="122" rx="8" fill="rgba(59,130,246,0.04)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="32" y="33" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Thread Priority Hierarchy (prevents background CPU loops from starving control &amp; sampling)</text>

  <rect x="30" y="48" width="160" height="70" rx="6" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.4"/>
  <text x="110" y="68" text-anchor="middle" font-size="11" font-weight="700" fill="#ef4444">mtop_sampler</text>
  <text x="110" y="84" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Priority = 1 (Top)</text>
  <text x="110" y="100" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Periodic PMU counter read</text>
  <text x="110" y="112" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Drives in_window / done</text>

  <line x1="190" y1="83" x2="220" y2="83" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-flow-en)"/>

  <rect x="224" y="48" width="168" height="70" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="308" y="68" text-anchor="middle" font-size="11" font-weight="700" fill="#8b5cf6">Controller / VE Thread</text>
  <text x="308" y="84" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Priority = 5 (Boosted)</text>
  <text x="308" y="100" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">SD read → vdec_feed</text>
  <text x="308" y="112" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Present decoded frame to DE</text>

  <line x1="392" y1="83" x2="422" y2="83" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-flow-en)"/>

  <rect x="426" y="48" width="152" height="70" rx="6" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.3"/>
  <text x="502" y="68" text-anchor="middle" font-size="11" font-weight="700" fill="#10b981">conc_g2d Worker</text>
  <text x="502" y="84" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Priority = 6</text>
  <text x="502" y="100" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Continuous g2d_blit loop</text>
  <text x="502" y="112" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">IRQ-driven completion</text>

  <line x1="578" y1="83" x2="608" y2="83" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-flow-en)"/>

  <rect x="612" y="48" width="152" height="70" rx="6" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="688" y="68" text-anchor="middle" font-size="11" font-weight="700" fill="#3b82f6">conc_cpu Worker</text>
  <text x="688" y="84" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Priority = 10</text>
  <text x="688" y="100" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Full-throttle memcpy / I-fetch</text>
  <text x="688" y="112" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Fills remaining bus cycles</text>

  <line x1="764" y1="83" x2="794" y2="83" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" stroke-dasharray="3 2" marker-end="url(#arr-flow-en)"/>

  <rect x="798" y="48" width="92" height="70" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#64748b" stroke-width="1.2"/>
  <text x="844" y="72" text-anchor="middle" font-size="10.5" font-weight="600" fill="#64748b">Shell</text>
  <text x="844" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Prio = 14</text>
  <text x="844" y="104" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Restored</text>

  <!-- Bottom Section: Timeline -->
  <rect x="14" y="150" width="892" height="133" rx="8" fill="rgba(16,185,129,0.04)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="32" y="171" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Steady-State Multi-Window Sampling Timeline (excludes cold start &amp; SD open jitter)</text>

  <line x1="36" y1="242" x2="884" y2="242" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-flow-en)"/>

  <rect x="44" y="186" width="150" height="44" rx="5" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1.3"/>
  <text x="119" y="205" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">Warmup</text>
  <text x="119" y="221" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1000 ms · excluded</text>
  <text x="44" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 0s</text>

  <rect x="204" y="186" width="166" height="44" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.3"/>
  <text x="287" y="205" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">Window #1</text>
  <text x="287" y="221" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1000 ms · Δbytes / Δms</text>
  <text x="204" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 1s</text>

  <rect x="380" y="186" width="166" height="44" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.3"/>
  <text x="463" y="205" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">Window #2</text>
  <text x="463" y="221" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1000 ms · count frames/ops</text>
  <text x="380" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 2s</text>

  <rect x="556" y="186" width="166" height="44" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.3"/>
  <text x="639" y="205" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">Window #3</text>
  <text x="639" y="221" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1000 ms · update Min/Max</text>
  <text x="556" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 3s</text>
  <text x="714" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 4s</text>

  <rect x="738" y="186" width="146" height="44" rx="5" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="811" y="205" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">Table + CSV</text>
  <text x="811" y="221" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Avg/Min/Max · Util%</text>

  <text x="463" y="274" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">in_window = 1 (frame/op counters only increment inside active windows to stay aligned with PMU readings)</text>
</svg>
</div>

---

# Single-Scenario Results (Scenarios 1–6)

Each test ran with a `1 s` warmup and `3 × 1000 ms` sampling windows. Utilization is computed against the `1008 MB/s` theoretical peak.

First, single-master saturation for **CPU (default cap vs uncapped)** and **G2D operators**:

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 318" width="920" height="318" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <!-- Left Panel: CPU default vs uncapped -->
  <rect x="14" y="10" width="440" height="298" rx="8" fill="rgba(59,130,246,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="234" y="34" text-anchor="middle" font-size="12" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">CPU Access Patterns: Default Cap vs Uncapped</text>

  <rect x="112" y="45" width="11" height="10" rx="2" fill="#93c5fd"/>
  <text x="128" y="54" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">default (499 MB/s)</text>
  <rect x="248" y="45" width="11" height="10" rx="2" fill="#2563eb"/>
  <text x="264" y="54" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">uncapped (0 cap)</text>

  <line x1="56" y1="74" x2="56" y2="268" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="56" y1="268" x2="436" y2="268" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="56" y1="74" x2="436" y2="74" stroke="#ef4444" stroke-width="1.2" stroke-dasharray="4 3"/>
  <text x="50" y="78" text-anchor="end" font-size="9" font-weight="600" fill="#ef4444">1008</text>
  <line x1="56" y1="172" x2="436" y2="172" stroke="#3b82f6" stroke-width="1" stroke-dasharray="4 3"/>
  <text x="50" y="175" text-anchor="end" font-size="9" fill="#3b82f6">500</text>
  <text x="50" y="271" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">0</text>

  <rect x="78" y="172" width="28" height="96" rx="2" fill="#93c5fd"/>
  <text x="92" y="167" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">499</text>
  <rect x="110" y="96" width="28" height="172" rx="2" fill="#2563eb"/>
  <text x="124" y="90" text-anchor="middle" font-size="9" font-weight="700" fill="#2563eb">896</text>
  <text x="108" y="285" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">seq_read</text>

  <rect x="170" y="172" width="28" height="96" rx="2" fill="#93c5fd"/>
  <text x="184" y="167" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">499</text>
  <rect x="202" y="84" width="28" height="184" rx="2" fill="#2563eb"/>
  <text x="216" y="79" text-anchor="middle" font-size="9" font-weight="700" fill="#2563eb">955</text>
  <text x="200" y="285" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">seq_write</text>

  <rect x="262" y="172" width="28" height="96" rx="2" fill="#93c5fd"/>
  <text x="276" y="167" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">499</text>
  <rect x="294" y="94" width="28" height="174" rx="2" fill="#2563eb"/>
  <text x="308" y="89" text-anchor="middle" font-size="9" font-weight="700" fill="#2563eb">902</text>
  <text x="292" y="285" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">memcpy</text>

  <rect x="354" y="172" width="28" height="96" rx="2" fill="#93c5fd"/>
  <text x="368" y="167" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">499</text>
  <rect x="386" y="98" width="28" height="170" rx="2" fill="#2563eb"/>
  <text x="400" y="93" text-anchor="middle" font-size="9" font-weight="700" fill="#2563eb">881</text>
  <text x="384" y="285" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">stride64</text>

  <!-- Right Panel: G2D 5 operators -->
  <rect x="466" y="10" width="440" height="298" rx="8" fill="rgba(16,185,129,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="686" y="34" text-anchor="middle" font-size="12" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">G2D 2D Accelerator Bandwidth (MB/s)</text>
  <text x="686" y="52" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Single-master stress (DE blanked, G2D_FLAG_NO_CACHE_OPS)</text>

  <line x1="508" y1="74" x2="508" y2="268" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="508" y1="268" x2="888" y2="268" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="508" y1="74" x2="888" y2="74" stroke="#ef4444" stroke-width="1.2" stroke-dasharray="4 3"/>
  <text x="502" y="78" text-anchor="end" font-size="9" font-weight="600" fill="#ef4444">1008</text>
  <line x1="508" y1="172" x2="888" y2="172" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <text x="502" y="175" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">500</text>
  <text x="502" y="271" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">0</text>

  <rect x="528" y="99" width="44" height="169" rx="3" fill="#10b981"/>
  <text x="550" y="93" text-anchor="middle" font-size="9.5" font-weight="700" fill="#10b981">878.8</text>
  <text x="550" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">copy</text>
  <text x="550" y="298" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">87.2%</text>

  <rect x="602" y="110" width="44" height="158" rx="3" fill="#10b981"/>
  <text x="624" y="104" text-anchor="middle" font-size="9.5" font-weight="700" fill="#10b981">820.7</text>
  <text x="624" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">fill</text>
  <text x="624" y="298" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">81.4%</text>

  <rect x="676" y="122" width="44" height="146" rx="3" fill="#059669"/>
  <text x="698" y="116" text-anchor="middle" font-size="9.5" font-weight="700" fill="#059669">757.4</text>
  <text x="698" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">blend</text>
  <text x="698" y="298" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">75.1%</text>

  <rect x="750" y="150" width="44" height="118" rx="3" fill="#0d9488"/>
  <text x="772" y="144" text-anchor="middle" font-size="9.5" font-weight="700" fill="#0d9488">611.9</text>
  <text x="772" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">yuv2rgb</text>
  <text x="772" y="298" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">60.7%</text>

  <rect x="824" y="189" width="44" height="79" rx="3" fill="#d97706"/>
  <text x="846" y="183" text-anchor="middle" font-size="9.5" font-weight="700" fill="#d97706">408.6</text>
  <text x="846" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">rot90</text>
  <text x="846" y="298" text-anchor="middle" font-size="8.5" fill="#d97706">40.5%</text>
</svg>
</div>

Next, per-master bandwidth breakdown across the **display and video decode pipelines** (Scenarios 1, 2, 3, and 5):

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 294" width="920" height="294" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="10" width="892" height="274" rx="8" fill="rgba(139,92,246,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="34" y="34" font-size="12" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">Display &amp; Video Pipeline Bandwidth Breakdown (MB/s, scale 0–600 MB/s)</text>

  <rect x="520" y="24" width="11" height="10" rx="2" fill="#8b5cf6"/>
  <text x="536" y="33" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">VE</text>
  <rect x="566" y="24" width="11" height="10" rx="2" fill="#10b981"/>
  <text x="582" y="33" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">G2D</text>
  <rect x="618" y="24" width="11" height="10" rx="2" fill="#d97706"/>
  <text x="634" y="33" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">DE</text>
  <rect x="664" y="24" width="11" height="10" rx="2" fill="#3b82f6"/>
  <text x="680" y="33" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">RV_SYS</text>
  <rect x="734" y="24" width="11" height="10" rx="2" fill="#64748b"/>
  <text x="750" y="33" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">MAHB</text>

  <line x1="216" y1="48" x2="216" y2="254" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="388" y1="48" x2="388" y2="254" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <line x1="560" y1="48" x2="560" y2="254" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <line x1="732" y1="48" x2="732" y2="254" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <text x="216" y="270" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">0</text>
  <text x="388" y="270" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">200</text>
  <text x="560" y="270" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">400</text>
  <text x="732" y="270" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">600 MB/s</text>

  <text x="208" y="69" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE 720p decode (DE off)</text>
  <rect x="216" y="55" width="423" height="19" rx="2" fill="#8b5cf6"/>
  <rect x="639" y="55" width="5" height="19" fill="#3b82f6"/>
  <text x="742" y="69" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">497.9 MB/s · 36.9 fps</text>

  <text x="208" y="98" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE+G2D+DE (720p)</text>
  <rect x="216" y="84" width="81" height="19" fill="#d97706"/>
  <rect x="297" y="84" width="231" height="19" fill="#8b5cf6"/>
  <rect x="528" y="84" width="52" height="19" fill="#10b981"/>
  <rect x="580" y="84" width="3" height="19" fill="#3b82f6"/>
  <text x="742" y="98" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">426.7 MB/s · 20.6 fps</text>

  <text x="208" y="127" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE+G2D+DE (540p)</text>
  <rect x="216" y="113" width="81" height="19" fill="#d97706"/>
  <rect x="297" y="113" width="207" height="19" fill="#8b5cf6"/>
  <rect x="504" y="113" width="61" height="19" fill="#10b981"/>
  <rect x="565" y="113" width="7" height="19" fill="#3b82f6"/>
  <text x="742" y="127" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">413.9 MB/s · 29.9 fps</text>

  <text x="208" y="156" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE+DE direct (720p)</text>
  <rect x="216" y="142" width="71" height="19" fill="#d97706"/>
  <rect x="287" y="142" width="215" height="19" fill="#8b5cf6"/>
  <rect x="502" y="142" width="4" height="19" fill="#3b82f6"/>
  <text x="742" y="156" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">337.0 MB/s · 19.0 fps</text>

  <text x="208" y="185" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DE + UI Full Refresh</text>
  <rect x="216" y="171" width="81" height="19" fill="#d97706"/>
  <rect x="297" y="171" width="171" height="19" rx="2" fill="#3b82f6"/>
  <text x="742" y="185" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">292.6 MB/s · 59.9 fps</text>

  <text x="208" y="214" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DE Static RGB565</text>
  <rect x="216" y="200" width="81" height="19" rx="2" fill="#d97706"/>
  <text x="742" y="214" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">94.2 MB/s · 60 Hz</text>

  <text x="208" y="243" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DE Static 720p NV12</text>
  <rect x="216" y="229" width="71" height="19" rx="2" fill="#d97706"/>
  <text x="742" y="243" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">82.8 MB/s · 60 Hz</text>
</svg>
</div>

Full measurement breakdown:

| Scenario | Sub-test / Clip | Limit Mode | Throughput | VE (MB/s) | G2D (MB/s) | DE (MB/s) | RV_SYS (MB/s) | MAHB (MB/s) | Total (MB/s) | Util |
| :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **1. VE Decode** | `video720p.h264` (DE off) | default | 36.92 fps | 492.23 | 0.00 | 0.00 | 4.89 | 0.72 | **497.85** | **49.39%** |
| **2. VE + Display** | `video720p.h264` (NV12 direct) | default | 18.96 fps | 249.63 | 0.00 | 82.79 | 4.22 | 0.36 | **337.01** | **33.43%** |
| **3. VE+G2D+Disp** | `video720p.h264` → RGB565 | default | 20.62 fps | 268.76 | 60.01 | 94.24 | 3.30 | 0.36 | **426.68** | **42.32%** |
| **3. VE+G2D+Disp** | `video540p.mp4` → RGB565 | default | 29.94 fps | 240.46 | 70.43 | 94.24 | 8.16 | 0.55 | **413.86** | **41.05%** |
| **4. CPU Load** | `cpu_read` (2 MiB seq) | default | 222.22 pass/s | 0.00 | 0.00 | 0.00 | 498.73 | 0.00 | **498.73** | **49.47%** |
| **4. CPU Load** | `cpu_write` (2 MiB seq) | default | 238.52 pass/s | 0.00 | 0.00 | 0.00 | 498.95 | 0.00 | **498.95** | **49.49%** |
| **4. CPU Load** | `cpu_copy` (2 MiB memcpy) | default | 118.76 pass/s | 0.00 | 0.00 | 0.00 | 498.75 | 0.00 | **498.75** | **49.47%** |
| **4. CPU Load** | `cpu_stride64` (64B stride) | default | 118.76 pass/s | 0.00 | 0.00 | 0.00 | 498.70 | 0.00 | **498.70** | **49.47%** |
| **4. CPU Load** | `cpu_read` (2 MiB seq) | uncapped | 420.49 pass/s | 0.00 | 0.00 | 0.00 | 896.36 | 0.00 | **896.36** | **88.92%** |
| **4. CPU Load** | `cpu_write` (2 MiB seq) | uncapped | 456.75 pass/s | 0.00 | 0.00 | 0.00 | 955.06 | 0.00 | **955.06** | **94.74%** |
| **4. CPU Load** | `cpu_copy` (2 MiB memcpy) | uncapped | 214.90 pass/s | 0.00 | 0.00 | 0.00 | 902.12 | 0.00 | **902.12** | **89.49%** |
| **4. CPU Load** | `cpu_stride64` (64B stride) | uncapped | 209.91 pass/s | 0.00 | 0.00 | 0.00 | 880.95 | 0.00 | **880.95** | **87.39%** |
| **5. Display** | `disp_rgb_static` (RGB565) | default | 60 Hz | 0.00 | 0.00 | 94.24 | 0.00 | 0.00 | **94.24** | **9.35%** |
| **5. Display** | `disp_yuv_static` (720p NV12) | default | 60 Hz | 0.00 | 0.00 | 82.77 | 0.00 | 0.00 | **82.77** | **8.21%** |
| **5. Display** | `disp_ui_refresh` (@VSync) | default | 59.88 fps | 0.00 | 0.00 | 94.24 | 198.33 | 0.00 | **292.57** | **29.02%** |
| **6. G2D** | `g2d_fill` (ARGB8888 1024×600) | default | 333.66 ops/s | 0.00 | 820.69 | 0.00 | 6.21 | 0.00 | **826.90** | **82.03%** |
| **6. G2D** | `g2d_copy` (ARGB8888 1024×600) | default | 178.64 ops/s | 0.00 | 878.77 | 0.00 | 3.51 | 0.00 | **882.28** | **87.53%** |
| **6. G2D** | `g2d_yuv2rgb` (720p→1024×600) | default | 234.19 ops/s | 0.00 | 611.86 | 0.00 | 5.25 | 0.00 | **617.11** | **61.22%** |
| **6. G2D** | `g2d_rot90` (RGB565 90° rot) | default | 165.39 ops/s | 0.00 | 408.60 | 0.00 | 3.13 | 0.00 | **411.73** | **40.85%** |
| **6. G2D** | `g2d_blend` (ARGB8888 800×480) | default | 164.33 ops/s | 0.00 | 757.35 | 0.00 | 3.30 | 0.00 | **760.65** | **75.46%** |

The numbers line up cleanly with the hardware math:

- **DE scanout**: `1024 × 768 × 2 B × 59.918 Hz = 94.24 MB/s` matches `disp_rgb_static` (`94.24 MB/s`); 720p NV12 `1280 × 720 × 1.5 B × 59.918 Hz = 82.83 MB/s` matches `disp_yuv_static` (`82.77 MB/s`).
- **Single-master ceiling**: Uncapped `cpu_write` reaches `955.06 MB/s` (94.74%), and `g2d_copy` reaches `878.77 MB/s` (87.18%). Under the default `500 MB/s` cap, all four CPU patterns hold steady at `498.7–498.95 MB/s`.
- **G2D 90° rotation penalty**: `g2d_rot90` drops to `408.60 MB/s` (40.53%), less than half of `g2d_copy`, due to non-contiguous column accesses reducing PSRAM burst efficiency.
- **Sample serial output for 720p `ve_g2d_disp`**:

```text
=== [ve_g2d_disp] VE H.264 -> G2D NV12->RGB565 -> DE (MBUS: default, CPU cap=499 MB/s) ===
Elapsed: 3.00 s | Throughput: 62 frames (20.62 frames/s) | Peak Ref: 1008 MB/s
Master      Avg(MB/s)  Min(MB/s)  Max(MB/s)    Util(%)
---------- ---------- ---------- ---------- ----------
rv_sys           3.30       2.52       4.80      0.32%
mahb             0.36       0.00       1.09      0.03%
ve             268.76     261.31     273.74     26.66%
g2d             60.01      59.02      61.97      5.95%
de              94.24      94.24      94.24      9.34%
total          426.68     420.49     432.49     42.32%
```

---

# Code Execution Efficiency (Scenario 7)

Because Zephyr executes directly from PSRAM on F101, I added a code-fetch benchmark using 256 macro-generated `noinline` functions (~227 KiB total code footprint, well above the 32 KiB L1 I-Cache on C907):

- `code_icache_hit`: calls one hot function 256 times (100% L1 I-Cache hit)
- `code_icache_miss`: sweeps all 256 distinct functions (identical ALU work, continuous PSRAM instruction fetch)
- `code_mem_mix`: in-place FNV-1a hash over a 1 MiB PSRAM array (mixed compute + read/write)

| Sub-test | Limit Mode | Throughput | Relative to Hit | RV_SYS (MB/s) | Util |
| :--- | :--- | :--- | ---: | ---: | ---: |
| `code_icache_hit` | default / uncapped | **4017.96 sweeps/s** | **100.0%** | 0.00 | 0.00% |
| `code_icache_miss` | default / uncapped | **1311.70 sweeps/s** | **32.6%** | 279.31 | 27.71% |
| `code_mem_mix` | default (499 MB/s) | **237.52 passes/s** | — | 498.47 | 49.45% |
| `code_mem_mix` | uncapped | **325.34 passes/s** | **+37.0%** | 682.88 | 67.74% |

Spilling out of the 32 KiB L1 I-Cache cuts execution throughput to `32.6%` (3.06× slower) while consuming `279.31 MB/s` (27.71%) of PSRAM bandwidth purely for instruction fetches. Under 4-master contention the slowdown compounds further:

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 236" width="920" height="236" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="12" width="892" height="212" rx="8" fill="rgba(59,130,246,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="34" y="36" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">PSRAM Code Execution Efficiency Drop (identical ALU work, 256 calls / sweep)</text>
  <text x="886" y="36" text-anchor="end" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">sweeps/s (higher is faster)</text>

  <text x="34" y="76" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">L1 I-Cache Hit (solo)</text>
  <text x="34" y="92" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">RV_SYS = 0.00 MB/s</text>
  <rect x="228" y="60" width="540" height="30" rx="5" fill="#10b981"/>
  <text x="778" y="80" font-size="11.5" font-weight="700" fill="#10b981">4018.0 (100.0%)</text>

  <text x="34" y="132" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PSRAM I-Fetch (solo)</text>
  <text x="34" y="148" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">RV_SYS = 279.3 MB/s</text>
  <rect x="228" y="116" width="176" height="30" rx="5" fill="#3b82f6"/>
  <rect x="404" y="116" width="364" height="30" rx="5" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1" stroke-dasharray="4 3"/>
  <text x="586" y="135" text-anchor="middle" font-size="10" fill="#3b82f6">3.06× slower (PSRAM instruction-fetch latency)</text>
  <text x="778" y="136" font-size="11.5" font-weight="700" fill="#3b82f6">1311.7 (32.6%)</text>

  <text x="34" y="188" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">4-Master Concurrent</text>
  <text x="34" y="204" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">VE+G2D+DE active · 63.2 MB/s</text>
  <rect x="228" y="172" width="31" height="30" rx="4" fill="#ef4444"/>
  <rect x="259" y="172" width="509" height="30" rx="5" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1" stroke-dasharray="4 3"/>
  <text x="514" y="191" text-anchor="middle" font-size="10" fill="#ef4444">17.3× slower (5.6× extra drop from MBUS contention)</text>
  <text x="778" y="192" font-size="11.5" font-weight="700" fill="#ef4444">232.7 (5.8%)</text>
</svg>
</div>

---

# Multi-Master Concurrency and Bus Contention (Scenario 8)

Sequential pipelines cannot saturate multiple masters at once. Scenario 8 launches concurrent worker threads so DE, VE (`/SD:/video540p.mp4`, `nonblock = true`), G2D (`640×480` or `800×480` RGB565 copy loop), and CPU (`memcpy` or `code_icache_miss`) hammer PSRAM simultaneously.

The stacked bar chart below places single-master peaks and multi-master contention scenarios on the same `0–1008 MB/s` scale:

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 436" width="920" height="436" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="10" width="892" height="416" rx="8" fill="rgba(59,130,246,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="34" y="34" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">Single-Master Peak vs Multi-Master Concurrent PSRAM Bandwidth (Peak Ref: 1008 MB/s)</text>

  <rect x="34" y="46" width="12" height="10" rx="2" fill="#3b82f6"/>
  <text x="51" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">RV_SYS (CPU)</text>
  <rect x="142" y="46" width="12" height="10" rx="2" fill="#8b5cf6"/>
  <text x="159" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">VE (Decode)</text>
  <rect x="236" y="46" width="12" height="10" rx="2" fill="#10b981"/>
  <text x="253" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">G2D (2D)</text>
  <rect x="322" y="46" width="12" height="10" rx="2" fill="#d97706"/>
  <text x="339" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">DE (Display)</text>
  <rect x="424" y="46" width="12" height="10" rx="2" fill="#64748b"/>
  <text x="441" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">MAHB (SD)</text>

  <line x1="214" y1="68" x2="214" y2="394" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="354" y1="68" x2="354" y2="394" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <line x1="495" y1="68" x2="495" y2="394" stroke="#3b82f6" stroke-width="1.1" stroke-dasharray="4 3"/>
  <line x1="635" y1="68" x2="635" y2="394" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <line x1="780" y1="68" x2="780" y2="394" stroke="#ef4444" stroke-width="1.4" stroke-dasharray="5 3"/>

  <text x="214" y="410" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">0</text>
  <text x="354" y="410" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">250</text>
  <text x="495" y="410" text-anchor="middle" font-size="9.5" font-weight="600" fill="#3b82f6">500 (CPU cap)</text>
  <text x="635" y="410" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">750</text>
  <text x="780" y="410" text-anchor="middle" font-size="9.5" font-weight="600" fill="#ef4444">1008 MB/s (Peak)</text>

  <text x="206" y="88" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">cpu_write (uncapped)</text>
  <rect x="214" y="74" width="536" height="20" rx="3" fill="#3b82f6"/>
  <text x="788" y="88" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">955.1 (94.7%)</text>

  <text x="206" y="120" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">g2d_copy (solo)</text>
  <rect x="214" y="106" width="493" height="20" rx="3" fill="#10b981"/>
  <rect x="707" y="106" width="2" height="20" fill="#3b82f6"/>
  <text x="788" y="120" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">882.3 (87.5%)</text>

  <text x="206" y="152" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3M: DE+G2D+CPU (uncap)</text>
  <rect x="214" y="138" width="53" height="20" fill="#d97706"/>
  <rect x="267" y="138" width="181" height="20" fill="#10b981"/>
  <rect x="448" y="138" width="193" height="20" rx="2" fill="#3b82f6"/>
  <text x="788" y="152" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">759.2 (75.3%)</text>

  <text x="206" y="184" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3M: DE+G2D+CPU (default)</text>
  <rect x="214" y="170" width="53" height="20" fill="#d97706"/>
  <rect x="267" y="170" width="224" height="20" fill="#10b981"/>
  <rect x="491" y="170" width="146" height="20" rx="2" fill="#3b82f6"/>
  <text x="788" y="184" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">752.7 (74.7%)</text>

  <text x="206" y="216" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3M: VE+G2D+DE (540p)</text>
  <rect x="214" y="202" width="26" height="20" fill="#d97706"/>
  <rect x="240" y="202" width="118" height="20" fill="#8b5cf6"/>
  <rect x="358" y="202" width="201" height="20" fill="#10b981"/>
  <rect x="559" y="202" width="8" height="20" rx="2" fill="#3b82f6"/>
  <text x="788" y="216" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">628.3 (62.3%)</text>

  <text x="206" y="248" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">4M: Full Load (uncapped)</text>
  <rect x="214" y="234" width="26" height="20" fill="#d97706"/>
  <rect x="240" y="234" width="87" height="20" fill="#8b5cf6"/>
  <rect x="327" y="234" width="119" height="20" fill="#10b981"/>
  <rect x="446" y="234" width="119" height="20" rx="2" fill="#3b82f6"/>
  <text x="788" y="248" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">626.0 (62.1%)</text>

  <text x="206" y="280" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">cpu_write (default cap)</text>
  <rect x="214" y="266" width="280" height="20" rx="3" fill="#3b82f6"/>
  <text x="788" y="280" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">499.0 (49.5%)</text>

  <text x="206" y="312" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE 720p decode (DE off)</text>
  <rect x="214" y="298" width="276" height="20" rx="3" fill="#8b5cf6"/>
  <rect x="490" y="298" width="3" height="20" fill="#3b82f6"/>
  <text x="788" y="312" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">497.9 (49.4%)</text>

  <text x="206" y="344" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE+G2D+DE (720p serial)</text>
  <rect x="214" y="330" width="53" height="20" fill="#d97706"/>
  <rect x="267" y="330" width="151" height="20" fill="#8b5cf6"/>
  <rect x="418" y="330" width="34" height="20" fill="#10b981"/>
  <rect x="452" y="330" width="2" height="20" fill="#3b82f6"/>
  <text x="788" y="344" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">426.7 (42.3%)</text>

  <text x="206" y="376" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DE Static RGB565</text>
  <rect x="214" y="362" width="53" height="20" rx="3" fill="#d97706"/>
  <text x="788" y="376" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">94.2 (9.4%)</text>
</svg>
</div>

| Concurrent Scenario | Limit Mode | Per-Workload Throughput (3 s) | VE (MB/s) | G2D (MB/s) | DE (MB/s) | RV_SYS (MB/s) | MAHB (MB/s) | Total (MB/s) | Util |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `conc_g2d_cpu_de` (3-Master) | default | G2D 259.5 ops/s, CPU 120 pass/s | 0.00 | 399.16 | 94.25 | 259.26 | 0.00 | **752.68** | **74.67%** |
| `conc_g2d_cpu_de` (3-Master) | uncapped | G2D 209.6 ops/s, CPU 161 pass/s | 0.00 | 321.66 | 94.25 | 343.30 | 0.00 | **759.22** | **75.31%** |
| `conc_ve_g2d_de` (3-Master) | default | VE 26.28 fps, G2D 291.7 ops/s | 209.23 | 357.68 | 46.62 | 14.27 | 0.47 | **628.29** | **62.33%** |
| `conc_ve_g2d_de` (3-Master) | uncapped | VE 25.94 fps, G2D 292.0 ops/s | 209.27 | 358.25 | 46.63 | 14.35 | 0.47 | **628.97** | **62.39%** |
| `conc_all_mem` (4-Master) | default | VE 20.26 fps, G2D 191.4 ops/s, CPU 151 pass/s | 162.91 | 235.45 | 46.64 | 170.97 | 0.36 | **616.36** | **61.14%** |
| `conc_all_mem` (4-Master) | uncapped | VE 19.26 fps, G2D 172.8 ops/s, CPU 190 pass/s | 154.99 | 212.34 | 46.64 | 211.61 | 0.36 | **625.95** | **62.09%** |
| `conc_all_code` (4-Master+I-fetch) | default / uncapped | VE 23.26 fps, G2D 252 ops/s, CPU **232.7 sweeps/s** | 188.80 | 308.80 | 46.63 | 63.22 | 0.42 | **607.90** | **60.30%** |

Raw serial log for 4-Master `conc_all_mem` (`uncapped`):

```text
[conc_all_mem] VE=58 frames, G2D=520 ops, CPU=573 passes

=== [conc_all_mem] 4-Master: VE + G2D + DE + CPU(512 KiB memcpy) (MBUS: uncapped, CPU cap=0 MB/s) ===
Elapsed: 3.01 s | Throughput: 58 frames (19.26 frames/s) | Peak Ref: 1008 MB/s
Master      Avg(MB/s)  Min(MB/s)  Max(MB/s)    Util(%)
---------- ---------- ---------- ---------- ----------
rv_sys         211.61     211.40     211.88     20.99%
mahb             0.36       0.36       0.37      0.03%
ve             154.99     154.81     155.10     15.37%
g2d            212.34     211.62     213.45     21.06%
de              46.64      46.63      46.64      4.62%
total          625.95     625.17     627.08     62.09%
```

Key takeaways from the concurrency runs:

1. **Multi-master contention lowers effective PSRAM bandwidth**. While single-master sequential writes reach `955 MB/s` (94.7%), 3-master linear contention (`DE + G2D + CPU`) plateaus at `759 MB/s` (75.3%), and 4-master contention with VE's 2D macroblock accesses drops the aggregate ceiling to `626 MB/s` (62.1%) due to PSRAM row conflicts and read/write turnaround overhead.
2. **MBUS QoS works as intended**. Across every 3- and 4-master stress test, DE (`priority = 3`) stayed locked at `94.25 MB/s` (RGB565) or `46.63 MB/s` (540p NV12) with zero underruns. Removing the `500 MB/s` CPU cap increased total bandwidth by less than 1% while cutting G2D throughput by ~19% and VE frame rate by ~5%, confirming that the board's default CPU cap protects multimedia smoothness.
3. **PSRAM instruction fetch suffers heavily under bus contention**. `code_icache_miss` drops from `1311.7 sweeps/s` solo to `232.7 sweeps/s` under 4-master load (`17.7%` of solo, `5.8%` of L1 I-Cache hit). Keeping hot loops inside the 32 KiB L1 I-Cache pays off disproportionately on F101.

---

# Reproducing the Tests

```sh
# 1. Build
. ./env.sh
west build -b yuzukineko -d build/psram_bw_bench zephyr-components/examples/psram_bw_bench

# 2. Initialize PSRAM and RAM-boot via FEL
xfel write 0x20000 out/syterkit-efex/init_psram_efex.bin && xfel exec 0x20000
xfel write 0x40000000 build/psram_bw_bench/zephyr/zephyr.bin && xfel exec 0x40000000

# 3. Shell commands
bench ls                           # List /SD: files
bench file /SD:/video540p.mp4      # Select clip (.mp4 or .h264)
bench limit both                   # default / uncapped / both
bench dur 1 5                      # 1s warmup, 5s sampling
bench run all                      # Run all 8 benchmark scenarios
```
