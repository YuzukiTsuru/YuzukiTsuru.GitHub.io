---
title: 全志 F101 PSRAM 带宽利用率与多 Master 并发实测
date: 2026-12-21 23:05:00
tags: [Zephyr, RISC-V, Allwinner, F101, PSRAM, MBUS, Benchmark]
---

# 测试背景与硬件环境

YuzukiNeko 搭载全志 F101（`sun252i_f101`）单核 RISC-V SoC，封装内合封 16 MiB PSRAM（F101S3，型号 `APS128M`）。在 Zephyr 4.2.2 RAM 启动模式下，代码段、堆、显示帧缓冲、视频解码参考帧以及 G2D 表面全部落在 `0x40000000` 开始的 16 MiB PSRAM 里。多个硬件主设备（CPU、DE、VE、G2D、DMA/SMHC）共享这一条内存总线。

本次在 Zephyr 下写了一套评测程序 `psram_bw_bench`，通过 MBUS 硬件 PMU 计数器（寄存器基址 `0x0310209c`，与 Linux 侧 `mtop` 对应同一组硬件）直接统计各主设备在不同场景下的吞吐量，评估实际带宽利用率、PSRAM 取指执行效率，以及多 Master 并发争抢时的衰减情况。

硬件与系统参数：

- SoC：全志 `sun252i_f101`，玄铁 C907 单核（`rv32imafdc`），L1 I-Cache / D-Cache 均为 32 KiB
- 内存：16 MiB `APS128M` PSRAM，`dram_clk = 252 MHz`，16-bit DDR，理论峰值带宽 $252 \times 2 \times 2 = 1008\text{ MB/s}$
- 显示：MIPI DSI 面板 `1024×768 @ 59.92 Hz`，RGB565
- 系统：Zephyr 4.2.2，固件链接并加载于 `0x40000000`
- 视频素材：SD 卡上的 `video720p.h264`（1280×720 裸 H.264）与 `video540p.mp4`（960×540 H.264 MP4）

板级设备树 `yuzukineko.dts` 默认配置了一组 MBUS 仲裁参数：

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

DE 拥有最高优先级 `3`，CPU（RISC-V Master 39）默认限流 `500 MB/s`（由于寄存器按 `256 * mbps / 252` 取整，读回实际值为 `499 MB/s`）。后文测试中会在「板级默认限流（`default`）」与「解除限流（`uncapped`，`limit = 0`）」两种状态下对比。

F101 片上各主设备通过 MBUS 仲裁器共享 16 MiB PSRAM 的硬件拓扑如下：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 320" width="920" height="320" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-mbus-zh" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-mbus-zh-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-mbus-zh-a" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#d97706"/>
    </marker>
  </defs>

  <!-- Left: Bus Masters -->
  <rect x="14" y="14" width="248" height="292" rx="8" fill="rgba(59,130,246,0.04)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="138" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">片上总线主设备 (MBUS Masters)</text>

  <rect x="28" y="48" width="220" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="138" y="67" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">玄铁 C907 CPU (rv_sys, M39)</text>
  <text x="138" y="83" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">32K I$ / 32K D$ · 默认限流 500 MB/s</text>

  <rect x="28" y="100" width="220" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="138" y="119" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">VE 硬件视频解码器 (ve)</text>
  <text x="138" y="135" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">H.264 码流读取 + 2D 参考帧/NV12 写回</text>

  <rect x="28" y="152" width="220" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="138" y="171" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">G2D 2D 图形加速 (g2d)</text>
  <text x="138" y="187" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">300 MHz · Fill / Copy / CSC / 旋转 / Blend</text>

  <rect x="28" y="204" width="220" height="44" rx="6" fill="rgba(245,158,11,0.08)" stroke="#d97706" stroke-width="1.4"/>
  <text x="138" y="223" text-anchor="middle" font-size="11.5" font-weight="600" fill="#d97706">DE 显示引擎 (de, M16)</text>
  <text x="138" y="239" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1024×768@60Hz · 最高优先级 prio=3</text>

  <rect x="28" y="256" width="220" height="38" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#64748b" stroke-width="1.2"/>
  <text x="138" y="279" text-anchor="middle" font-size="11" font-weight="600" fill="#64748b">SMHC0 / DMA 外设通道 (mahb)</text>

  <!-- Arrows Masters -> MBUS -->
  <line x1="248" y1="70" x2="318" y2="118" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-mbus-zh-b)"/>
  <line x1="248" y1="122" x2="318" y2="138" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-mbus-zh)"/>
  <line x1="248" y1="174" x2="318" y2="158" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-mbus-zh)"/>
  <line x1="248" y1="226" x2="318" y2="178" stroke="#d97706" stroke-width="1.5" marker-end="url(#arr-mbus-zh-a)"/>
  <line x1="248" y1="275" x2="318" y2="196" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" stroke-dasharray="4 2" marker-end="url(#arr-mbus-zh)"/>

  <!-- Middle: MBUS Arbiter & PMU -->
  <rect x="322" y="44" width="240" height="232" rx="8" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1.4"/>
  <text x="442" y="68" text-anchor="middle" font-size="12.5" font-weight="700" fill="#10b981">MBUS 仲裁器 &amp; PMU</text>
  <text x="442" y="85" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">基址 0x03102000 · 时钟 252 MHz</text>

  <rect x="338" y="98" width="208" height="72" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="442" y="118" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">QoS 仲裁与限流 (MSC / BWLR)</text>
  <text x="442" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">• DE (M16): priority = 3 优先保显示</text>
  <text x="442" y="152" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">• CPU (M39): BWLR = 500 MB/s 或 0</text>
  <text x="442" y="165" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">限流寄存器 = 256 × MB/s / 252</text>

  <rect x="338" y="182" width="208" height="80" rx="6" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="442" y="201" text-anchor="middle" font-size="11" font-weight="600" fill="#3b82f6">硬件带宽监控 PMU (+0x9c)</text>
  <text x="442" y="218" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">16 组 32-bit 自由累加字节计数器</text>
  <text x="442" y="234" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">rv_sys / ve / g2d / de / mahb ...</text>
  <text x="442" y="250" text-anchor="middle" font-size="9.5" fill="#d97706">注：F101 硬件 TOTAL=0，软件求和</text>

  <!-- Arrow MBUS -> PSRAM -->
  <line x1="562" y1="160" x2="626" y2="160" stroke="#10b981" stroke-width="2.2" marker-end="url(#arr-mbus-zh)"/>
  <text x="594" y="148" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">16-bit DDR</text>
  <text x="594" y="176" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1008 MB/s</text>

  <!-- Right: 16 MiB PSRAM -->
  <rect x="630" y="14" width="276" height="292" rx="8" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="768" y="37" text-anchor="middle" font-size="12.5" font-weight="700" fill="#8b5cf6">16 MiB APS128M PSRAM</text>
  <text x="768" y="54" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">0x40000000 ~ 0x40FFFFFF · 252 MHz DDR</text>

  <rect x="648" y="68" width="240" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="768" y="87" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">Zephyr 镜像 (.text / .rodata / .bss)</text>
  <text x="768" y="103" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">~2.25 MiB（含 227 KiB I-Cache 压测代码）</text>

  <rect x="648" y="120" width="240" height="42" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.2"/>
  <text x="768" y="138" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">DE 显示帧缓冲 (Framebuffer)</text>
  <text x="768" y="154" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1024×768 RGB565 = 1.50 MiB（G2D 复用）</text>

  <rect x="648" y="170" width="240" height="58" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="768" y="190" text-anchor="middle" font-size="10.5" font-weight="600" fill="#8b5cf6">VE 解码缓冲与 DPB 参考帧池</text>
  <text x="768" y="206" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">720p H.264 约 8~9 MiB / 540p 约 4.5 MiB</text>
  <text x="768" y="220" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">no_cache_ops=true 避免 CPU 刷 Cache 污染</text>

  <rect x="648" y="236" width="240" height="54" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="768" y="256" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">动态堆区（按场景申请 / 用完即释）</text>
  <text x="768" y="272" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">G2D 表面 · CPU 2×2 MiB · 512 KiB 码流窗</text>
  <text x="768" y="284" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">64 B 对齐（匹配 C907 Cache Line）</text>
</svg>
</div>

---

# 评测程序设计

评测程序放在 `zephyr-components/examples/psram_bw_bench/`，包含 8 类测试场景，全部通过 Zephyr Shell 触发。为了在多 Master 并发与 CPU 满载下依然保持采样准确，程序对线程优先级做了显式分级，并采用「预热 + 连续多窗口差分」机制：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 295" width="920" height="295" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-flow-zh" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-flow-zh-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>

  <!-- Top Section: Thread Priority & Scheduling -->
  <rect x="14" y="12" width="892" height="122" rx="8" fill="rgba(59,130,246,0.04)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="32" y="33" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">线程优先级分级与任务协作（防止 CPU 满载循环饿死主控与采样）</text>

  <rect x="30" y="48" width="160" height="70" rx="6" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.4"/>
  <text x="110" y="68" text-anchor="middle" font-size="11" font-weight="700" fill="#ef4444">mtop_sampler</text>
  <text x="110" y="84" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Priority = 1（最高）</text>
  <text x="110" y="100" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">定时唤醒读 PMU 寄存器</text>
  <text x="110" y="112" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">控制 in_window / done</text>

  <line x1="190" y1="83" x2="220" y2="83" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-flow-zh)"/>

  <rect x="224" y="48" width="168" height="70" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="308" y="68" text-anchor="middle" font-size="11" font-weight="700" fill="#8b5cf6">主控 / VE 解码线程</text>
  <text x="308" y="84" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Priority = 5（临时提升）</text>
  <text x="308" y="100" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">SD 读码流 → vdec_feed</text>
  <text x="308" y="112" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">解码完成送 DE 显示</text>

  <line x1="392" y1="83" x2="422" y2="83" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-flow-zh)"/>

  <rect x="426" y="48" width="152" height="70" rx="6" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.3"/>
  <text x="502" y="68" text-anchor="middle" font-size="11" font-weight="700" fill="#10b981">conc_g2d 线程</text>
  <text x="502" y="84" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Priority = 6</text>
  <text x="502" y="100" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">持续提交 g2d_blit</text>
  <text x="502" y="112" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">硬件中断唤醒零轮询</text>

  <line x1="578" y1="83" x2="608" y2="83" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-flow-zh)"/>

  <rect x="612" y="48" width="152" height="70" rx="6" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="688" y="68" text-anchor="middle" font-size="11" font-weight="700" fill="#3b82f6">conc_cpu 线程</text>
  <text x="688" y="84" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Priority = 10</text>
  <text x="688" y="100" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">全速 memcpy / 取指</text>
  <text x="688" y="112" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">填满剩余总线周期</text>

  <line x1="764" y1="83" x2="794" y2="83" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" stroke-dasharray="3 2" marker-end="url(#arr-flow-zh)"/>

  <rect x="798" y="48" width="92" height="70" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#64748b" stroke-width="1.2"/>
  <text x="844" y="72" text-anchor="middle" font-size="10.5" font-weight="600" fill="#64748b">Shell</text>
  <text x="844" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Prio = 14</text>
  <text x="844" y="104" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">结束恢复</text>

  <!-- Bottom Section: Sampling Timeline Simulation -->
  <rect x="14" y="150" width="892" height="133" rx="8" fill="rgba(16,185,129,0.04)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="32" y="171" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">稳态多窗口采样时序（排除冷启动与文件打开抖动）</text>

  <!-- Timeline axis -->
  <line x1="36" y1="242" x2="884" y2="242" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-flow-zh)"/>

  <!-- Warmup -->
  <rect x="44" y="186" width="150" height="44" rx="5" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1.3"/>
  <text x="119" y="205" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">预热阶段 (Warmup)</text>
  <text x="119" y="221" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1000 ms · 不计入统计</text>
  <text x="44" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 0s</text>

  <!-- Window 1 -->
  <rect x="204" y="186" width="166" height="44" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.3"/>
  <text x="287" y="205" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">采样窗口 #1</text>
  <text x="287" y="221" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1000 ms · Δbytes / Δms</text>
  <text x="204" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 1s</text>

  <!-- Window 2 -->
  <rect x="380" y="186" width="166" height="44" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.3"/>
  <text x="463" y="205" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">采样窗口 #2</text>
  <text x="463" y="221" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1000 ms · 统计帧/ops</text>
  <text x="380" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 2s</text>

  <!-- Window 3 -->
  <rect x="556" y="186" width="166" height="44" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.3"/>
  <text x="639" y="205" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">采样窗口 #3</text>
  <text x="639" y="221" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1000 ms · 更新 Min/Max</text>
  <text x="556" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 3s</text>
  <text x="714" y="258" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">t = 4s</text>

  <!-- Output -->
  <rect x="738" y="186" width="146" height="44" rx="5" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="811" y="205" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">汇总报告 + CSV</text>
  <text x="811" y="221" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Avg/Min/Max · Util%</text>

  <text x="463" y="274" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">in_window = 1（仅在窗口内累加业务帧率与操作次数，保证业务吞吐与 PMU 采样严格对齐）</text>
</svg>
</div>

---

# 单场景带宽实测（场景 1–6）

每项测试预热 `1 s`，连续采样 `3 × 1000 ms` 窗口取均值，理论峰值基准按 `1008 MB/s` 计算利用率。

先看 **CPU 限流前后** 与 **G2D 各类 2D 算子** 的单 Master 带宽表现：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 318" width="920" height="318" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <!-- Left Panel: CPU default vs uncapped -->
  <rect x="14" y="10" width="440" height="298" rx="8" fill="rgba(59,130,246,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="234" y="34" text-anchor="middle" font-size="12" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">CPU 四种访存模式：默认限流 vs 解除限流</text>

  <!-- Legend Left -->
  <rect x="116" y="45" width="11" height="10" rx="2" fill="#93c5fd"/>
  <text x="132" y="54" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">default (499 MB/s)</text>
  <rect x="248" y="45" width="11" height="10" rx="2" fill="#2563eb"/>
  <text x="264" y="54" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">uncapped (不限流)</text>

  <!-- Y axis: y=268 (0) to y=74 (1008 MB/s), height=194 => 0.19246 px per MB/s -->
  <line x1="56" y1="74" x2="56" y2="268" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="56" y1="268" x2="436" y2="268" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <!-- 1008 peak line -->
  <line x1="56" y1="74" x2="436" y2="74" stroke="#ef4444" stroke-width="1.2" stroke-dasharray="4 3"/>
  <text x="50" y="78" text-anchor="end" font-size="9" font-weight="600" fill="#ef4444">1008</text>
  <!-- 500 cap line: 268 - 500*0.19246 = 171.8 -->
  <line x1="56" y1="172" x2="436" y2="172" stroke="#3b82f6" stroke-width="1" stroke-dasharray="4 3"/>
  <text x="50" y="175" text-anchor="end" font-size="9" fill="#3b82f6">500</text>
  <text x="50" y="271" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">0</text>

  <!-- cpu_read: 498.7 (h=96, y=172), 896.4 (h=172.5, y=95.5) -->
  <rect x="78" y="172" width="28" height="96" rx="2" fill="#93c5fd"/>
  <text x="92" y="167" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">499</text>
  <rect x="110" y="96" width="28" height="172" rx="2" fill="#2563eb"/>
  <text x="124" y="90" text-anchor="middle" font-size="9" font-weight="700" fill="#2563eb">896</text>
  <text x="108" y="285" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">seq_read</text>

  <!-- cpu_write: 499.0 (h=96, y=172), 955.1 (h=183.8, y=84.2) -->
  <rect x="170" y="172" width="28" height="96" rx="2" fill="#93c5fd"/>
  <text x="184" y="167" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">499</text>
  <rect x="202" y="84" width="28" height="184" rx="2" fill="#2563eb"/>
  <text x="216" y="79" text-anchor="middle" font-size="9" font-weight="700" fill="#2563eb">955</text>
  <text x="200" y="285" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">seq_write</text>

  <!-- cpu_copy: 498.8 (h=96, y=172), 902.1 (h=173.6, y=94.4) -->
  <rect x="262" y="172" width="28" height="96" rx="2" fill="#93c5fd"/>
  <text x="276" y="167" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">499</text>
  <rect x="294" y="94" width="28" height="174" rx="2" fill="#2563eb"/>
  <text x="308" y="89" text-anchor="middle" font-size="9" font-weight="700" fill="#2563eb">902</text>
  <text x="292" y="285" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">memcpy</text>

  <!-- cpu_stride64: 498.7 (h=96, y=172), 881.0 (h=169.5, y=98.5) -->
  <rect x="354" y="172" width="28" height="96" rx="2" fill="#93c5fd"/>
  <text x="368" y="167" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">499</text>
  <rect x="386" y="98" width="28" height="170" rx="2" fill="#2563eb"/>
  <text x="400" y="93" text-anchor="middle" font-size="9" font-weight="700" fill="#2563eb">881</text>
  <text x="384" y="285" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">stride64</text>

  <!-- Right Panel: G2D 5 operators -->
  <rect x="466" y="10" width="440" height="298" rx="8" fill="rgba(16,185,129,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="686" y="34" text-anchor="middle" font-size="12" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">G2D 五种 2D 算子实测带宽 (MB/s)</text>
  <text x="686" y="52" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">单 Master 压测（DE 关闭，G2D_FLAG_NO_CACHE_OPS）</text>

  <line x1="508" y1="74" x2="508" y2="268" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="508" y1="268" x2="888" y2="268" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="508" y1="74" x2="888" y2="74" stroke="#ef4444" stroke-width="1.2" stroke-dasharray="4 3"/>
  <text x="502" y="78" text-anchor="end" font-size="9" font-weight="600" fill="#ef4444">1008</text>
  <line x1="508" y1="172" x2="888" y2="172" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <text x="502" y="175" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">500</text>
  <text x="502" y="271" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">0</text>

  <!-- g2d_copy: 878.8 (h=169, y=99) -->
  <rect x="528" y="99" width="44" height="169" rx="3" fill="#10b981"/>
  <text x="550" y="93" text-anchor="middle" font-size="9.5" font-weight="700" fill="#10b981">878.8</text>
  <text x="550" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">copy</text>
  <text x="550" y="298" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">87.2%</text>

  <!-- g2d_fill: 820.7 (h=158, y=110) -->
  <rect x="602" y="110" width="44" height="158" rx="3" fill="#10b981"/>
  <text x="624" y="104" text-anchor="middle" font-size="9.5" font-weight="700" fill="#10b981">820.7</text>
  <text x="624" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">fill</text>
  <text x="624" y="298" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">81.4%</text>

  <!-- g2d_blend: 757.4 (h=146, y=122) -->
  <rect x="676" y="122" width="44" height="146" rx="3" fill="#059669"/>
  <text x="698" y="116" text-anchor="middle" font-size="9.5" font-weight="700" fill="#059669">757.4</text>
  <text x="698" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">blend</text>
  <text x="698" y="298" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">75.1%</text>

  <!-- g2d_yuv2rgb: 611.9 (h=118, y=150) -->
  <rect x="750" y="150" width="44" height="118" rx="3" fill="#0d9488"/>
  <text x="772" y="144" text-anchor="middle" font-size="9.5" font-weight="700" fill="#0d9488">611.9</text>
  <text x="772" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">yuv2rgb</text>
  <text x="772" y="298" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #4b5563)">60.7%</text>

  <!-- g2d_rot90: 408.6 (h=79, y=189) -->
  <rect x="824" y="189" width="44" height="79" rx="3" fill="#d97706"/>
  <text x="846" y="183" text-anchor="middle" font-size="9.5" font-weight="700" fill="#d97706">408.6</text>
  <text x="846" y="285" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">rot90</text>
  <text x="846" y="298" text-anchor="middle" font-size="8.5" fill="#d97706">40.5%</text>
</svg>
</div>

再看 **显示与视频解码通路**（场景 1、2、3、5）各 Master 的带宽分解：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 294" width="920" height="294" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="10" width="892" height="274" rx="8" fill="rgba(139,92,246,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="34" y="34" font-size="12" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">显示与视频解码通路各 Master 带宽分解（MB/s，标尺 0 ~ 600 MB/s）</text>

  <!-- Legend -->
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

  <!-- Plot x=216..732 (width=516 => 600 MB/s, scale=0.86 px per MB/s) -->
  <line x1="216" y1="48" x2="216" y2="254" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="388" y1="48" x2="388" y2="254" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <line x1="560" y1="48" x2="560" y2="254" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <line x1="732" y1="48" x2="732" y2="254" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <text x="216" y="270" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">0</text>
  <text x="388" y="270" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">200</text>
  <text x="560" y="270" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">400</text>
  <text x="732" y="270" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">600 MB/s</text>

  <!-- 1. VE 720p solo: ve 492.23 (423), cpu 4.89 (4), mahb 0.72 (1) => 497.85 -->
  <text x="208" y="69" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE 720p 纯解码 (DE关)</text>
  <rect x="216" y="55" width="423" height="19" rx="2" fill="#8b5cf6"/>
  <rect x="639" y="55" width="5" height="19" fill="#3b82f6"/>
  <text x="742" y="69" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">497.9 MB/s · 36.9 fps</text>

  <!-- 2. VE+G2D+DE 720p: de 94.24 (81), ve 268.76 (231), g2d 60.01 (52), cpu 3.3 (3) => 426.68 -->
  <text x="208" y="98" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE+G2D+DE (720p)</text>
  <rect x="216" y="84" width="81" height="19" fill="#d97706"/>
  <rect x="297" y="84" width="231" height="19" fill="#8b5cf6"/>
  <rect x="528" y="84" width="52" height="19" fill="#10b981"/>
  <rect x="580" y="84" width="3" height="19" fill="#3b82f6"/>
  <text x="742" y="98" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">426.7 MB/s · 20.6 fps</text>

  <!-- 3. VE+G2D+DE 540p: de 94.24 (81), ve 240.46 (207), g2d 70.43 (61), cpu 8.16 (7) => 413.86 -->
  <text x="208" y="127" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE+G2D+DE (540p)</text>
  <rect x="216" y="113" width="81" height="19" fill="#d97706"/>
  <rect x="297" y="113" width="207" height="19" fill="#8b5cf6"/>
  <rect x="504" y="113" width="61" height="19" fill="#10b981"/>
  <rect x="565" y="113" width="7" height="19" fill="#3b82f6"/>
  <text x="742" y="127" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">413.9 MB/s · 29.9 fps</text>

  <!-- 4. VE+DE 720p: de 82.79 (71), ve 249.63 (215), cpu 4.22 (4) => 337.01 -->
  <text x="208" y="156" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE+DE 直出 (720p)</text>
  <rect x="216" y="142" width="71" height="19" fill="#d97706"/>
  <rect x="287" y="142" width="215" height="19" fill="#8b5cf6"/>
  <rect x="502" y="142" width="4" height="19" fill="#3b82f6"/>
  <text x="742" y="156" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">337.0 MB/s · 19.0 fps</text>

  <!-- 5. disp_ui_refresh: de 94.24 (81), cpu 198.33 (171) => 292.57 -->
  <text x="208" y="185" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DE + UI 整屏刷新</text>
  <rect x="216" y="171" width="81" height="19" fill="#d97706"/>
  <rect x="297" y="171" width="171" height="19" rx="2" fill="#3b82f6"/>
  <text x="742" y="185" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">292.6 MB/s · 59.9 fps</text>

  <!-- 6. disp_rgb_static: de 94.24 (81) -->
  <text x="208" y="214" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DE 静态 RGB565</text>
  <rect x="216" y="200" width="81" height="19" rx="2" fill="#d97706"/>
  <text x="742" y="214" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">94.2 MB/s · 60 Hz</text>

  <!-- 7. disp_yuv_static: de 82.77 (71) -->
  <text x="208" y="243" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DE 静态 720p NV12</text>
  <rect x="216" y="229" width="71" height="19" rx="2" fill="#d97706"/>
  <text x="742" y="243" font-size="10" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">82.8 MB/s · 60 Hz</text>
</svg>
</div>

完整实测明细如下表：

| 场景 | 子测试 / 码流 | 限流模式 | 帧率 / 吞吐 | VE (MB/s) | G2D (MB/s) | DE (MB/s) | RV_SYS (MB/s) | MAHB (MB/s) | Total (MB/s) | 利用率 |
| :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **1. VE 解码** | `video720p.h264` (DE 关) | default | 36.92 fps | 492.23 | 0.00 | 0.00 | 4.89 | 0.72 | **497.85** | **49.39%** |
| **2. VE + 显示** | `video720p.h264` (NV12 直出) | default | 18.96 fps | 249.63 | 0.00 | 82.79 | 4.22 | 0.36 | **337.01** | **33.43%** |
| **3. VE+G2D+显示** | `video720p.h264` → RGB565 | default | 20.62 fps | 268.76 | 60.01 | 94.24 | 3.30 | 0.36 | **426.68** | **42.32%** |
| **3. VE+G2D+显示** | `video540p.mp4` → RGB565 | default | 29.94 fps | 240.46 | 70.43 | 94.24 | 8.16 | 0.55 | **413.86** | **41.05%** |
| **4. CPU 占用** | `cpu_read` (2 MiB 顺序读) | default | 222.22 pass/s | 0.00 | 0.00 | 0.00 | 498.73 | 0.00 | **498.73** | **49.47%** |
| **4. CPU 占用** | `cpu_write` (2 MiB 顺序写) | default | 238.52 pass/s | 0.00 | 0.00 | 0.00 | 498.95 | 0.00 | **498.95** | **49.49%** |
| **4. CPU 占用** | `cpu_copy` (2 MiB memcpy) | default | 118.76 pass/s | 0.00 | 0.00 | 0.00 | 498.75 | 0.00 | **498.75** | **49.47%** |
| **4. CPU 占用** | `cpu_stride64` (64B 跨行) | default | 118.76 pass/s | 0.00 | 0.00 | 0.00 | 498.70 | 0.00 | **498.70** | **49.47%** |
| **4. CPU 占用** | `cpu_read` (2 MiB 顺序读) | uncapped | 420.49 pass/s | 0.00 | 0.00 | 0.00 | 896.36 | 0.00 | **896.36** | **88.92%** |
| **4. CPU 占用** | `cpu_write` (2 MiB 顺序写) | uncapped | 456.75 pass/s | 0.00 | 0.00 | 0.00 | 955.06 | 0.00 | **955.06** | **94.74%** |
| **4. CPU 占用** | `cpu_copy` (2 MiB memcpy) | uncapped | 214.90 pass/s | 0.00 | 0.00 | 0.00 | 902.12 | 0.00 | **902.12** | **89.49%** |
| **4. CPU 占用** | `cpu_stride64` (64B 跨行) | uncapped | 209.91 pass/s | 0.00 | 0.00 | 0.00 | 880.95 | 0.00 | **880.95** | **87.39%** |
| **5. 显示场景** | `disp_rgb_static` (RGB565) | default | 60 Hz | 0.00 | 0.00 | 94.24 | 0.00 | 0.00 | **94.24** | **9.35%** |
| **5. 显示场景** | `disp_yuv_static` (720p NV12) | default | 60 Hz | 0.00 | 0.00 | 82.77 | 0.00 | 0.00 | **82.77** | **8.21%** |
| **5. 显示场景** | `disp_ui_refresh` (整屏刷新) | default | 59.88 fps | 0.00 | 0.00 | 94.24 | 198.33 | 0.00 | **292.57** | **29.02%** |
| **6. G2D 场景** | `g2d_fill` (ARGB8888 1024×600) | default | 333.66 ops/s | 0.00 | 820.69 | 0.00 | 6.21 | 0.00 | **826.90** | **82.03%** |
| **6. G2D 场景** | `g2d_copy` (ARGB8888 1024×600) | default | 178.64 ops/s | 0.00 | 878.77 | 0.00 | 3.51 | 0.00 | **882.28** | **87.53%** |
| **6. G2D 场景** | `g2d_yuv2rgb` (720p→1024×600) | default | 234.19 ops/s | 0.00 | 611.86 | 0.00 | 5.25 | 0.00 | **617.11** | **61.22%** |
| **6. G2D 场景** | `g2d_rot90` (RGB565 旋转 90°) | default | 165.39 ops/s | 0.00 | 408.60 | 0.00 | 3.13 | 0.00 | **411.73** | **40.85%** |
| **6. G2D 场景** | `g2d_blend` (ARGB8888 800×480) | default | 164.33 ops/s | 0.00 | 757.35 | 0.00 | 3.30 | 0.00 | **760.65** | **75.46%** |

几组实测数字可以和物理计算直接对上：

- **DE 扫描基线**：`1024 × 768 × 2 B × 59.918 Hz = 94.24 MB/s`，与 `disp_rgb_static` 测得的 `94.24 MB/s` 一致；720p NV12 理论值 `1280 × 720 × 1.5 B × 59.918 Hz = 82.83 MB/s`，实测 `82.77 MB/s`。
- **单 Master 物理上限**：解除 CPU 限流后，`cpu_write` 跑到 `955.06 MB/s`（94.74%），`g2d_copy` 跑到 `878.77 MB/s`（87.18%）。板级默认的 `500 MB/s` 限流把 CPU 4 种模式都稳定压在 `498.7–498.95 MB/s`。
- **G2D 旋转衰减**：`g2d_rot90` 只有 `408.60 MB/s`（40.53%），不到线性拷贝 `g2d_copy` 的一半，原因在于 90° 旋转产生跨行非连续访存，PSRAM Burst 效率下降。
- **VE+G2D+DE 实测日志**（720p）：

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

这里 `ve_disp`（18.96 fps）与 `ve_g2d_disp`（20.62 fps）帧率低于纯解码（36.92 fps），是因为同步显示等待了 VSync 节拍；G2D 单帧读 1.38 MB（720p NV12）+ 写 1.57 MB（1024×768 RGB565）= 2.95 MB，`2.95 × 20.62 ≈ 60.8 MB/s`，与 `g2d = 60.01 MB/s` 吻合。

---

# 代码执行效率（场景 7）

F101 固件直接从 PSRAM 取指执行，为了测出 I-Cache 失效对代码执行速度与总线带宽的影响，程序用宏展开生成了 256 个独立的 `noinline` 函数（总代码体积约 227 KiB，远超 C907 的 32 KiB L1 I-Cache）：

- `code_icache_hit`：连续调用同一个函数 256 次（指令 100% 命中 L1 I-Cache）
- `code_icache_miss`：按顺序调用全部 256 个不同函数（相同 ALU 计算量，持续从 PSRAM 取指）
- `code_mem_mix`：对 1 MiB PSRAM 数组做原地 FNV-1a 哈希（计算与数据读写混合）

| 子测试 | 限流模式 | 执行吞吐 | 相对命中效率 | RV_SYS (MB/s) | 利用率 |
| :--- | :--- | :--- | ---: | ---: | ---: |
| `code_icache_hit` | default / uncapped | **4017.96 sweeps/s** | **100.0%** | 0.00 | 0.00% |
| `code_icache_miss` | default / uncapped | **1311.70 sweeps/s** | **32.6%** | 279.31 | 27.71% |
| `code_mem_mix` | default (499 MB/s) | **237.52 passes/s** | — | 498.47 | 49.45% |
| `code_mem_mix` | uncapped | **325.34 passes/s** | **+37.0%** | 682.88 | 67.74% |

相同计算量下，一旦热路径超出 32 KiB L1 I-Cache，单核执行速度直接降到命中时的 `32.6%`（降速 3.06 倍），同时纯指令拉取就会占掉 `279.31 MB/s`（27.71%）的 PSRAM 带宽。在叠加多 Master 并发后，这种衰减还会进一步放大，见下文对照图：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 236" width="920" height="236" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="12" width="892" height="212" rx="8" fill="rgba(59,130,246,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="34" y="36" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">PSRAM 代码执行效率阶梯衰减（相同 ALU 计算量，256 块调用 / sweep）</text>
  <text x="886" y="36" text-anchor="end" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">单位：sweeps/s（越高越快）</text>

  <!-- Row 1: I-Cache Hit -->
  <text x="34" y="76" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">L1 I-Cache 命中 (solo)</text>
  <text x="34" y="92" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">RV_SYS = 0.00 MB/s</text>
  <rect x="228" y="60" width="540" height="30" rx="5" fill="#10b981"/>
  <text x="778" y="80" font-size="11.5" font-weight="700" fill="#10b981">4018.0 (100.0%)</text>

  <!-- Row 2: I-Cache Miss solo -->
  <text x="34" y="132" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PSRAM 取指 (solo)</text>
  <text x="34" y="148" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">RV_SYS = 279.3 MB/s</text>
  <rect x="228" y="116" width="176" height="30" rx="5" fill="#3b82f6"/>
  <rect x="404" y="116" width="364" height="30" rx="5" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1" stroke-dasharray="4 3"/>
  <text x="586" y="135" text-anchor="middle" font-size="10" fill="#3b82f6">降速 3.06×（受 PSRAM 取指延迟约束）</text>
  <text x="778" y="136" font-size="11.5" font-weight="700" fill="#3b82f6">1311.7 (32.6%)</text>

  <!-- Row 3: I-Cache Miss under 4-master contention -->
  <text x="34" y="188" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">4-Master 并发取指</text>
  <text x="34" y="204" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">VE+G2D+DE 满载 · 63.2 MB/s</text>
  <rect x="228" y="172" width="31" height="30" rx="4" fill="#ef4444"/>
  <rect x="259" y="172" width="509" height="30" rx="5" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1" stroke-dasharray="4 3"/>
  <text x="514" y="191" text-anchor="middle" font-size="10" fill="#ef4444">降速 17.3×（相对单跑取指再跌 5.6×，总线争抢阻塞取指）</text>
  <text x="778" y="192" font-size="11.5" font-weight="700" fill="#ef4444">232.7 (5.8%)</text>
</svg>
</div>

---

# 多 Master 满载并发与总线争抢（场景 8）

串行管线（如上面的 `ve_g2d_disp`）无法把多个 Master 同时压满。场景 8 启用独立线程，让 DE、VE（`/SD:/video540p.mp4`，`nonblock = true` 不等 VSync）、G2D（后台线程连续 `640×480` 或 `800×480` RGB565 拷贝）和 CPU（后台线程全速 `memcpy` 或持续 I-Cache Miss 取指）同时冲击 PSRAM。

以下堆叠图将单场景极限与多 Master 并发场景放在同一条 `0 ~ 1008 MB/s` 标尺上对比：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 436" width="920" height="436" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="10" width="892" height="416" rx="8" fill="rgba(59,130,246,0.03)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="34" y="34" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">单 Master 极限 vs 多 Master 满载并发 PSRAM 带宽堆叠对比（理论峰值 1008 MB/s）</text>

  <!-- Legend -->
  <rect x="34" y="46" width="12" height="10" rx="2" fill="#3b82f6"/>
  <text x="51" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">RV_SYS (CPU)</text>
  <rect x="142" y="46" width="12" height="10" rx="2" fill="#8b5cf6"/>
  <text x="159" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">VE (解码)</text>
  <rect x="226" y="46" width="12" height="10" rx="2" fill="#10b981"/>
  <text x="243" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">G2D (2D)</text>
  <rect x="314" y="46" width="12" height="10" rx="2" fill="#d97706"/>
  <text x="331" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">DE (显示)</text>
  <rect x="404" y="46" width="12" height="10" rx="2" fill="#64748b"/>
  <text x="421" y="55" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">MAHB (SD)</text>

  <!-- Plot area: x=214..780 (width=566 => 1008 MB/s, scale=0.5615 px per MB/s) -->
  <!-- Gridlines: 0, 250, 500 (cap), 750, 1008 (peak) -->
  <line x1="214" y1="68" x2="214" y2="394" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <line x1="354" y1="68" x2="354" y2="394" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <line x1="495" y1="68" x2="495" y2="394" stroke="#3b82f6" stroke-width="1.1" stroke-dasharray="4 3"/>
  <line x1="635" y1="68" x2="635" y2="394" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.8" stroke-dasharray="3 3"/>
  <line x1="780" y1="68" x2="780" y2="394" stroke="#ef4444" stroke-width="1.4" stroke-dasharray="5 3"/>

  <text x="214" y="410" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">0</text>
  <text x="354" y="410" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">250</text>
  <text x="495" y="410" text-anchor="middle" font-size="9.5" font-weight="600" fill="#3b82f6">500 (CPU 限流线)</text>
  <text x="635" y="410" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">750</text>
  <text x="780" y="410" text-anchor="middle" font-size="9.5" font-weight="600" fill="#ef4444">1008 MB/s (峰值)</text>

  <!-- Row 1: cpu_write uncapped (955.06) -->
  <text x="206" y="88" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">cpu_write (uncapped)</text>
  <rect x="214" y="74" width="536" height="20" rx="3" fill="#3b82f6"/>
  <text x="788" y="88" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">955.1 (94.7%)</text>

  <!-- Row 2: g2d_copy (g2d 878.8 + cpu 3.5 = 882.3) -->
  <text x="206" y="120" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">g2d_copy (单路)</text>
  <rect x="214" y="106" width="493" height="20" rx="3" fill="#10b981"/>
  <rect x="707" y="106" width="2" height="20" fill="#3b82f6"/>
  <text x="788" y="120" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">882.3 (87.5%)</text>

  <!-- Row 3: conc_g2d_cpu_de uncapped (de 94.3 + g2d 321.7 + cpu 343.3 = 759.2) -->
  <text x="206" y="152" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3路: DE+G2D+CPU (不限)</text>
  <rect x="214" y="138" width="53" height="20" fill="#d97706"/>
  <rect x="267" y="138" width="181" height="20" fill="#10b981"/>
  <rect x="448" y="138" width="193" height="20" rx="2" fill="#3b82f6"/>
  <text x="788" y="152" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">759.2 (75.3%)</text>

  <!-- Row 4: conc_g2d_cpu_de default (de 94.3 + g2d 399.2 + cpu 259.3 = 752.7) -->
  <text x="206" y="184" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3路: DE+G2D+CPU (默认)</text>
  <rect x="214" y="170" width="53" height="20" fill="#d97706"/>
  <rect x="267" y="170" width="224" height="20" fill="#10b981"/>
  <rect x="491" y="170" width="146" height="20" rx="2" fill="#3b82f6"/>
  <text x="788" y="184" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">752.7 (74.7%)</text>

  <!-- Row 5: conc_ve_g2d_de (de 46.6 + ve 209.2 + g2d 357.7 + cpu 14.3 = 628.3) -->
  <text x="206" y="216" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3路: VE+G2D+DE (540p)</text>
  <rect x="214" y="202" width="26" height="20" fill="#d97706"/>
  <rect x="240" y="202" width="118" height="20" fill="#8b5cf6"/>
  <rect x="358" y="202" width="201" height="20" fill="#10b981"/>
  <rect x="559" y="202" width="8" height="20" rx="2" fill="#3b82f6"/>
  <text x="788" y="216" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">628.3 (62.3%)</text>

  <!-- Row 6: conc_all_mem uncapped (de 46.6 + ve 155.0 + g2d 212.3 + cpu 211.6 = 626.0) -->
  <text x="206" y="248" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">4路全满载 (uncapped)</text>
  <rect x="214" y="234" width="26" height="20" fill="#d97706"/>
  <rect x="240" y="234" width="87" height="20" fill="#8b5cf6"/>
  <rect x="327" y="234" width="119" height="20" fill="#10b981"/>
  <rect x="446" y="234" width="119" height="20" rx="2" fill="#3b82f6"/>
  <text x="788" y="248" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">626.0 (62.1%)</text>

  <!-- Row 7: cpu_write default (499.0) -->
  <text x="206" y="280" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">cpu_write (默认限流)</text>
  <rect x="214" y="266" width="280" height="20" rx="3" fill="#3b82f6"/>
  <text x="788" y="280" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">499.0 (49.5%)</text>

  <!-- Row 8: ve 720p solo (ve 492.2 + cpu 4.9 + mahb 0.7 = 497.9) -->
  <text x="206" y="312" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE 720p 纯解码 (DE关)</text>
  <rect x="214" y="298" width="276" height="20" rx="3" fill="#8b5cf6"/>
  <rect x="490" y="298" width="3" height="20" fill="#3b82f6"/>
  <text x="788" y="312" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">497.9 (49.4%)</text>

  <!-- Row 9: ve_g2d_disp 720p (de 94.2 + ve 268.8 + g2d 60.0 + cpu 3.3 = 426.7) -->
  <text x="206" y="344" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VE+G2D+DE (720p 串行)</text>
  <rect x="214" y="330" width="53" height="20" fill="#d97706"/>
  <rect x="267" y="330" width="151" height="20" fill="#8b5cf6"/>
  <rect x="418" y="330" width="34" height="20" fill="#10b981"/>
  <rect x="452" y="330" width="2" height="20" fill="#3b82f6"/>
  <text x="788" y="344" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">426.7 (42.3%)</text>

  <!-- Row 10: disp_rgb_static (de 94.2) -->
  <text x="206" y="376" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DE 静态 RGB565 扫描</text>
  <rect x="214" y="362" width="53" height="20" rx="3" fill="#d97706"/>
  <text x="788" y="376" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">94.2 (9.4%)</text>
</svg>
</div>

| 并发场景 | 限流模式 | 各路业务吞吐（3 s 窗口） | VE (MB/s) | G2D (MB/s) | DE (MB/s) | RV_SYS (MB/s) | MAHB (MB/s) | Total (MB/s) | 利用率 |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `conc_g2d_cpu_de`（3-Master） | default | G2D 259.5 ops/s, CPU 120 pass/s | 0.00 | 399.16 | 94.25 | 259.26 | 0.00 | **752.68** | **74.67%** |
| `conc_g2d_cpu_de`（3-Master） | uncapped | G2D 209.6 ops/s, CPU 161 pass/s | 0.00 | 321.66 | 94.25 | 343.30 | 0.00 | **759.22** | **75.31%** |
| `conc_ve_g2d_de`（3-Master） | default | VE 26.28 fps, G2D 291.7 ops/s | 209.23 | 357.68 | 46.62 | 14.27 | 0.47 | **628.29** | **62.33%** |
| `conc_ve_g2d_de`（3-Master） | uncapped | VE 25.94 fps, G2D 292.0 ops/s | 209.27 | 358.25 | 46.63 | 14.35 | 0.47 | **628.97** | **62.39%** |
| `conc_all_mem`（4-Master 全满载） | default | VE 20.26 fps, G2D 191.4 ops/s, CPU 151 pass/s | 162.91 | 235.45 | 46.64 | 170.97 | 0.36 | **616.36** | **61.14%** |
| `conc_all_mem`（4-Master 全满载） | uncapped | VE 19.26 fps, G2D 172.8 ops/s, CPU 190 pass/s | 154.99 | 212.34 | 46.64 | 211.61 | 0.36 | **625.95** | **62.09%** |
| `conc_all_code`（4-Master+取指） | default / uncapped | VE 23.26 fps, G2D 252 ops/s, CPU **232.7 sweeps/s** | 188.80 | 308.80 | 46.63 | 63.22 | 0.42 | **607.90** | **60.30%** |

4-Master 全满载实测串口输出（`uncapped`）：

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

从这组并发数据里能看出三个直接结论：

1. **多 Master 并发会拉低 PSRAM 有效总带宽**。单 Master 顺序写能打到 `955 MB/s`（94.7%），但 `DE + G2D + CPU` 三路线性并发时总带宽停在 `759 MB/s`（75.3%），损失约 20%；再叠加 VE 的 2D 参考帧随机访存后，四路全满载总带宽上限进一步落到 `626 MB/s`（62.1%）。这部分差值来自多主设备交替访问造成的 PSRAM 行切换（Row Miss）与读写翻转开销。
2. **DE 最高优先级与 CPU 限流的作用很明确**。在全部 3/4 Master 满载测试里，DE 带宽始终锁死在 `94.25 MB/s`（RGB565）和 `46.63 MB/s`（540p NV12），没有出现一次抖动。而解除 CPU `500 MB/s` 限流后，`conc_g2d_cpu_de` 与 `conc_all_mem` 的总带宽只多出不到 1%，代价是 CPU 抢走 G2D 约 19% 的吞吐和 VE 约 5% 的帧率。板级默认的 CPU 限流对视频播放和 UI 合成是有效的。
3. **总线争抢下，PSRAM 取指的代价会被进一步放大**。`code_icache_miss` 单跑时是 `1311.7 sweeps/s`，在 `conc_all_code`（VE + G2D + DE 满载背景）下掉到 `232.7 sweeps/s`（单跑的 `17.7%`，I-Cache 命中的 `5.8%`）。在 F101 上写音视频或协议栈热循环时，控制函数体积留在 32 KiB L1 I-Cache 内比单纯做指令微调收益大得多。

---

# 复现方式

```sh
# 1. 编译
. ./env.sh
west build -b yuzukineko -d build/psram_bw_bench zephyr-components/examples/psram_bw_bench

# 2. FEL 初始化 PSRAM 并运行
xfel write 0x20000 out/syterkit-efex/init_psram_efex.bin && xfel exec 0x20000
xfel write 0x40000000 build/psram_bw_bench/zephyr/zephyr.bin && xfel exec 0x40000000

# 3. 串口 Shell 常用指令
bench ls                           # 列出 /SD: 文件
bench file /SD:/video540p.mp4      # 切换视频（支持 .mp4 / .h264）
bench limit both                   # 切换 default / uncapped / both
bench dur 1 5                      # 设置预热 1s、采样 5s
bench run all                      # 依次跑完全部 8 类场景
```
