---
title: 全志 V821 影像链路、硬件编码与独立启动实现
date: 2027-01-01 09:15:00
tags: [Allwinner, V821, RISC-V, Buildroot, OpenSBI, Camera, ISP, CedarC, UVC, ADB, SPI-NOR]
---

# 1. 硬件平台与系统架构

Avaota F1 开发板采用全志 V821B（`sun300iw1p1`，`PRCM_ROM_REG` `0x4a000040 = 0x99`）异构双核处理器，应用核为单核 Andes A27L2（RV32IMAFDC + `xandes`），协处理器为玄铁 E907，板载 64 MiB DDR2（520 MHz）与 16 MiB SPI NOR（`py25q128ha`）。本文针对 `buildroot-external-yuzukihd` 系统工程，阐述影像采集、硬件视频编码、USB 复合外设及独立 SPI NOR 启动链路的完整构建方法。前端 GC2083 图像传感器经由全志 VIN 驱动与原厂 ISP603 算法库（`libAWIspApi.so`）输出 1920×1080 NV12 视频帧，后端分别接入 OpenCV 软件 JPEG 编码、CedarC VE 硬件 JPEG/H.264 编码及基于 USB Composite Gadget 的 1080p MJPEG UVC + ADB 复合通道。整套固件（DTB、OpenSBI、E907 RTOS、Linux 内核、initrd 与 SquashFS 根文件系统）部署于 16 MiB SPI NOR，同时保留 `0x0` 起始的 64 KiB `boot0` 区域不予擦写，以维持 USB FEL 调试能力。

平台配置参数：

- SoC：全志 V821B（`sun300iw1p1`），A27L2（16 KiB L1I / 16 KiB L1D，64 B cache line，Andes L2C）+ E907 AMP
- 内存与存储：64 MiB DDR2，16 MiB SPI NOR（Quad IO DTR 100 MHz），32 GB FAT32 TF 卡（`/dev/mmcblk0p1 -> /mnt/tf`）
- 摄像头：GC2083（2-lane MIPI CSI，27 MHz MCLK，`TWI0` 7-bit 地址 `0x37`，复位脚 `PA2`）
- 工具链：Tina V821 原厂 `nds32le-linux-musl-v5d`（GCC 10.4.0，`rv32imafdcxandes`，`ilp32d`）
- 内核与多媒体栈：Linux 5.4.220 + Allwinner BSP + OpenSBI 1.9 + SyterKit + `libAWIspApi` + `libcedarc` + OpenCV 4

整条采集、编码、存储与 USB 复合输出链路如下：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 940 310" width="940" height="310" style="width: 100%; max-width: 940px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-pipe-zh-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-pipe-zh-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-pipe-zh-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
    <marker id="arr-pipe-zh-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="12" y="18" width="136" height="162" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="80" y="42" text-anchor="middle" font-size="12" font-weight="700" fill="#3b82f6">GC2083</text>
  <text x="80" y="66" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">MIPI CSI 2-Lane</text>
  <text x="80" y="86" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">TWI0 @ 0x37</text>
  <text x="80" y="106" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">MCLK 27 MHz</text>
  <text x="80" y="126" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">RST PA2</text>
  <text x="80" y="154" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">RAW10 1080p</text>
  <line x1="148" y1="99" x2="180" y2="99" stroke="#3b82f6" stroke-width="1.6" marker-end="url(#arr-pipe-zh-b)"/>
  <rect x="184" y="18" width="166" height="162" rx="8" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="267" y="42" text-anchor="middle" font-size="12" font-weight="700" fill="#3b82f6">VIN + ISP603</text>
  <text x="267" y="66" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">vin_io · gc2083_mipi</text>
  <text x="267" y="86" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">vin_v4l2 -> /dev/video0</text>
  <text x="267" y="106" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">libAWIspApi.so 3A 调优</text>
  <text x="267" y="126" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">V4L2 MPLANE NV12</text>
  <text x="267" y="154" text-anchor="middle" font-size="9.5" font-weight="600" fill="#f59e0b">16 行对齐 (1080->1088)</text>
  <line x1="350" y1="62" x2="388" y2="62" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-pipe-zh-g)"/>
  <line x1="350" y1="138" x2="388" y2="138" stroke="#f59e0b" stroke-width="1.6" marker-end="url(#arr-pipe-zh-o)"/>
  <rect x="392" y="18" width="222" height="76" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="503" y="39" text-anchor="middle" font-size="11.5" font-weight="700" fill="#10b981">CedarC VE 硬编 (/dev/cedar_dev)</text>
  <text x="503" y="59" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">--hw-jpeg: 19.97 ms (28x 提速)</text>
  <text x="503" y="77" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">--h264: 17.0 ms/帧 · 15.8 fps · LBC 2.5x</text>
  <rect x="392" y="106" width="222" height="74" rx="8" fill="rgba(245,158,11,0.10)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="503" y="127" text-anchor="middle" font-size="11.5" font-weight="700" fill="#f59e0b">OpenCV 软编 &amp; UVC 守护进程</text>
  <text x="503" y="147" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">OpenCV NV12->BGR->JPEG (558 ms)</text>
  <text x="503" y="165" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">--uvc: 空闲监听 /dev/video1，按需拉流</text>
  <line x1="614" y1="56" x2="652" y2="56" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-pipe-zh-g)"/>
  <line x1="614" y1="143" x2="652" y2="143" stroke="#8b5cf6" stroke-width="1.6" marker-end="url(#arr-pipe-zh-p)"/>
  <rect x="656" y="18" width="128" height="76" rx="8" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.3"/>
  <text x="720" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#10b981">TF 卡 (FAT32)</text>
  <text x="720" y="59" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">/mnt/tf/camera/</text>
  <text x="720" y="77" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">.jpg / .h264</text>
  <line x1="784" y1="56" x2="812" y2="56" stroke="#8b5cf6" stroke-width="1.5" marker-end="url(#arr-pipe-zh-p)"/>
  <rect x="656" y="106" width="272" height="74" rx="8" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="792" y="127" text-anchor="middle" font-size="11.5" font-weight="700" fill="#8b5cf6">USB Composite Gadget (18d1:d002)</text>
  <text x="792" y="147" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">01_uvc.usb0: ep3-iso 1024B · 1080p @ 17.2 fps</text>
  <text x="792" y="165" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">02_ffs.adb: ep1/ep2-bulk · UDC 内部 DMA (0x5c0=1)</text>
  <rect x="816" y="18" width="112" height="76" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="872" y="42" text-anchor="middle" font-size="11" font-weight="700" fill="#8b5cf6">主机侧</text>
  <text x="872" y="61" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">adb pull</text>
  <text x="872" y="78" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">/dev/videoN</text>
  <rect x="12" y="202" width="916" height="94" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1.2"/>
  <text x="470" y="224" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">底层支撑：缓存、独立 SPI NOR 启动与 64 MiB DDR2 预算</text>
  <rect x="28" y="236" width="282" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="169" y="255" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">OpenSBI L1/L2C + PMA15</text>
  <text x="169" y="272" text-anchor="middle" font-size="9.3" fill="var(--endspace-text-secondary, #52525b)">pmacfg3=0x0f · pmaaddr15=0x5fffffff (PA[32]=1 NC)</text>
  <rect x="326" y="236" width="288" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.1"/>
  <text x="470" y="255" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">16 MiB SPI NOR 独立启动 (boot0 保留)</text>
  <text x="470" y="272" text-anchor="middle" font-size="9.3" fill="var(--endspace-text-secondary, #52525b)">43 KiB SyterKit 加载全套固件 995 ms + SquashFS</text>
  <rect x="630" y="236" width="282" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.1"/>
  <text x="771" y="255" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">ION size_pool 20 MiB 协同</text>
  <text x="771" y="272" text-anchor="middle" font-size="9.3" fill="var(--endspace-text-secondary, #52525b)">同时容纳 VIN + ISP + VE H.264，剩余 16 MiB RAM</text>
</svg>
</div>

---

# 2. musl 工具链适配与 OpenSBI 缓存配置

## 2.1 `nds32le-linux-musl-v5d` 工具链集成

Tina V821 SDK 提供 `nds32le-linux-glibc-v5d` 与 `nds32le-linux-musl-v5d` 两套 Andes GCC 10.4.0 交叉工具链。采用 `nds32le-linux-musl-v5d` 并裁除未使用的 `libopencv_gapi.so`（2.7 MiB）后，集成 OpenCV 4、ISP603、CedarC VE 及 `adbd` 的完整 `rootfs.squashfs` 体积压缩至 8.19 MiB，可直接容纳于 16 MiB SPI NOR 高地址分区，同时与 `tina-v821` 提供的 11 个 musl 预编译 ISP 算法静态库保持 ABI 一致。

`nds32le-linux-musl-v5d` 在构建时启用了 `--disable-multilib`，其 `libgcc.a` 仅针对 `-march=rv32imafdcxandes -mabi=ilp32d` 编译。原 SyterKit 构建脚本固定传入 `-mabi=ilp32`，链接 64 位整数除法辅助符号时触发 `can't link double-float modules with soft-float modules` 错误。在 `arch/riscv/cpu/a27l2/Makefile` 中依据工具链的 multilib 输出与 target triple 动态选择架构参数，可同时兼容 glibc、musl 及上游 GCC：

```makefile
A27L2_MULTILIB := $(shell $(CROSS_COMPILE)gcc --print-multi-lib 2>/dev/null)
A27L2_MACHINE := $(shell $(CROSS_COMPILE)gcc -dumpmachine 2>/dev/null)
ifneq ($(findstring rv32imacxandes,$(A27L2_MULTILIB)),)
A27L2_ARCH_FLAGS := -march=rv32imacxandes -mabi=ilp32
else ifeq ($(A27L2_MACHINE),riscv32-linux-musl)
A27L2_ARCH_FLAGS := -march=rv32imafdcxandes -mabi=ilp32d
else
A27L2_ARCH_FLAGS := -march=rv32imafc_zicsr_zifencei -mabi=ilp32
endif
```

## 2.2 OpenSBI L1D/L2C 缓存与 Andes PMA 条目 15 配置

实测表明，禁用数据缓存（`mcache_ctl.DC_EN=0`）时，内核从启动至 `cpufreq_online` 需耗时 19.5 s；启用 A27L2 L1D 与 L2C 后，该阶段缩短至 2.9 s。全志 Linux 5.4 内核在 `arch/riscv/kernel/setup.c` 中将 `PA[32]=1` 对应的高位物理地址别名空间（`0x1_0000_0000 ~ 0x1_ffff_ffff`）作为 `ioremap_nocache()` 与 `arch_dma_alloc()` 的非缓存窗口。若 M-mode 未配置对应的物理内存属性（PMA）条目，一致性 DMA 缓冲区将被错误映射至可缓存空间。

对原厂 `opensbi_sun300iw1p1.bin` 的反汇编分析表明，固件在使能缓存前将 Andes PMA 条目 15 配置为 NAPOT Memory Non-Cacheable Bufferable。据此在 `platform/generic/allwinner/sun300iw1.c` 中实现 `sun300iw1_setup_pma()`：

```c
static void sun300iw1_setup_pma(void)
{
	unsigned long pmacfg3;

	/* CSR 0xbc3 = pmacfg3，高 8 位对应第 15 条 PMA 配置：
	 * 0x0f = ETYP(3, NAPOT) | MTYP(3, Memory Non-Cacheable Bufferable) */
	__asm__ volatile("csrr %0, 0xbc3" : "=r"(pmacfg3));
	pmacfg3 = (pmacfg3 & 0x00ffffffUL) | 0x0f000000UL;
	__asm__ volatile("csrw 0xbc3, %0" : : "r"(pmacfg3) : "memory");

	/* CSR 0xbdf = pmaaddr15：右移 2 位的 NAPOT 编码
	 * 0x5fffffff -> 二进制 0101_1111...1111（尾部连续 29 个 1）
	 * 窗口大小 = 2^(29 + 3) = 4 GiB，基址 = (0x40000000 << 2) = 0x1_0000_0000 */
	__asm__ volatile("csrw 0xbdf, %0" : : "r"(0x5fffffffUL) : "memory");
	__asm__ volatile("fence iorw, iorw" : : : "memory");
}
```

寄存器位编码机制如下：`pmacfg3` 的 `[31:24]` 控制条目 15，低 2 位 `11` 表示 NAPOT 模式，高 4 位 `0011` 表示 Non-Cacheable Bufferable，组合值为 `0x0f`。`pmaaddr15` 中最低位 `0` 位于 bit 29，其右侧连续 29 个 `1` 对应 `2^(29+3) = 4 GiB` 覆盖范围，高位 `01` 对应 `PA[32]=1`，精确覆盖内核 `pa_msb` 所使用的全部 4 GiB 非缓存别名区间。

## 2.3 固定 0.92 V 供电约束下的 CPU OPP 配置

Avaota F1 的 `vdd-cpu` 轨采用固定 0.92 V DC-DC 供电。`sun300iw1p1-vf-v821b.dtsi` 默认包含 `1000 MHz` 频点，在内核默认 `CONFIG_CPU_FREQ_DEFAULT_GOV_PERFORMANCE=y` 策略下，系统于 `cpufreq_online` 阶段将频率直接拉升至上限，导致供电裕量不足并引发死锁。在 `avaota-f1.dts` 中禁用 `1000 MHz` 与 `1008 MHz` 两个操作点并将默认调频策略切换为 `CONFIG_CPU_FREQ_DEFAULT_GOV_USERSPACE=y` 后，连续百余次冷重启测试均未出现异常。

---

# 3. 16 MiB SPI NOR 独立启动与 64 MiB DDR2 内存规划

将完整系统部署至 16 MiB SPI NOR 需同时满足两项约束：其一，保留 `0x000000 ~ 0x00ffff` 处的 `boot0` 不予刷写，以维持 USB FEL 恢复入口；其二，64 MiB DDR2 须同时容纳 Linux 内核、OpenSBI、E907 RTOS、VIN 采集缓冲区、ISP 3DNR 缓冲区与 CedarC VE 编码器。

64 MiB DDR2 与 16 MiB SPI NOR 的实际地址划分如下：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 940 315" width="940" height="315" style="width: 100%; max-width: 940px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="470" y="22" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">64 MiB DDR2 运行内存布局（0x80000000 ~ 0x84000000）</text>
  <rect x="20" y="36" width="52" height="66" rx="4" fill="rgba(100,116,139,0.14)" stroke="#64748b" stroke-width="1.2"/>
  <text x="46" y="64" text-anchor="middle" font-size="9.5" font-weight="600" fill="#64748b">低 4M</text>
  <text x="46" y="81" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">保留</text>
  <rect x="76" y="36" width="136" height="66" rx="4" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="144" y="60" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">Linux Kernel</text>
  <text x="144" y="76" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">0x80400000</text>
  <text x="144" y="92" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">7.66 MiB</text>
  <rect x="216" y="36" width="70" height="66" rx="4" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="251" y="60" text-anchor="middle" font-size="9.8" font-weight="600" fill="#8b5cf6">OpenSBI</text>
  <text x="251" y="76" text-anchor="middle" font-size="8.3" fill="var(--endspace-text-secondary, #52525b)">0x80FC0000</text>
  <text x="251" y="92" text-anchor="middle" font-size="8.3" fill="var(--endspace-text-secondary, #52525b)">+ eFuse</text>
  <rect x="290" y="36" width="106" height="66" rx="4" fill="rgba(245,158,11,0.12)" stroke="#f59e0b" stroke-width="1.2"/>
  <text x="343" y="60" text-anchor="middle" font-size="10" font-weight="600" fill="#f59e0b">E907 AMP</text>
  <text x="343" y="76" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">0x81000000</text>
  <text x="343" y="92" text-anchor="middle" font-size="8.3" fill="var(--endspace-text-secondary, #52525b)">RTOS + rpmsg</text>
  <rect x="400" y="36" width="128" height="66" rx="4" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.3"/>
  <text x="464" y="60" text-anchor="middle" font-size="10.2" font-weight="600" fill="#10b981">Linux 可用内存</text>
  <text x="464" y="76" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">OverlayFS + 缓存</text>
  <text x="464" y="92" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">空闲 ~16 MiB</text>
  <rect x="532" y="36" width="276" height="66" rx="4" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="670" y="60" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">ION size_pool（VIN + ISP + CedarC VE）</text>
  <text x="670" y="76" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">0x82000000 · 20 MiB (0x01400000)</text>
  <text x="670" y="92" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">reserved-memory 与 heap_size_pool 必须严格一致</text>
  <rect x="812" y="36" width="108" height="66" rx="4" fill="rgba(6,182,212,0.12)" stroke="#06b6d4" stroke-width="1.2"/>
  <text x="866" y="60" text-anchor="middle" font-size="10" font-weight="600" fill="#06b6d4">CMA + 高端</text>
  <text x="866" y="76" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">0x83400000</text>
  <text x="866" y="92" text-anchor="middle" font-size="8.3" fill="var(--endspace-text-secondary, #52525b)">boot_nor + CMA</text>
  <text x="20" y="120" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x80000000</text>
  <text x="216" y="120" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x80FC0000</text>
  <text x="532" y="120" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x82000000</text>
  <text x="920" y="120" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x84000000 (64 MiB)</text>
  <line x1="20" y1="142" x2="920" y2="142" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1" stroke-dasharray="4 4"/>
  <text x="470" y="166" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">16 MiB SPI NOR（py25q128ha）独立启动分区表（boot0 @ 0x0 不刷写）</text>
  <rect x="20" y="182" width="60" height="72" rx="4" fill="rgba(100,116,139,0.16)" stroke="#64748b" stroke-width="1.3" stroke-dasharray="3 2"/>
  <text x="50" y="206" text-anchor="middle" font-size="9.5" font-weight="700" fill="#64748b">boot0</text>
  <text x="50" y="222" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">64 KiB</text>
  <text x="50" y="238" text-anchor="middle" font-size="8.2" fill="#ef4444">保留不写</text>
  <rect x="84" y="182" width="58" height="72" rx="4" fill="rgba(6,182,212,0.12)" stroke="#06b6d4" stroke-width="1.2"/>
  <text x="113" y="206" text-anchor="middle" font-size="9.5" font-weight="600" fill="#06b6d4">DTB</text>
  <text x="113" y="222" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">0x010000</text>
  <text x="113" y="238" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">47 KiB</text>
  <rect x="146" y="182" width="70" height="72" rx="4" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="181" y="206" text-anchor="middle" font-size="9.5" font-weight="600" fill="#8b5cf6">OpenSBI</text>
  <text x="181" y="222" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">0x020000</text>
  <text x="181" y="238" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">130 KiB</text>
  <rect x="220" y="182" width="90" height="72" rx="4" fill="rgba(245,158,11,0.12)" stroke="#f59e0b" stroke-width="1.2"/>
  <text x="265" y="206" text-anchor="middle" font-size="9.5" font-weight="600" fill="#f59e0b">amp_rv0.gz</text>
  <text x="265" y="222" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">0x050000</text>
  <text x="265" y="238" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">646 KiB</text>
  <rect x="314" y="182" width="174" height="72" rx="4" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="401" y="206" text-anchor="middle" font-size="10.2" font-weight="600" fill="#3b82f6">Image.gz (AF1G)</text>
  <text x="401" y="223" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">0x110000 (4416 KiB 槽)</text>
  <text x="401" y="239" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">4.03 MiB -> 7.66 MiB</text>
  <rect x="492" y="182" width="92" height="72" rx="4" fill="rgba(6,182,212,0.12)" stroke="#06b6d4" stroke-width="1.2"/>
  <text x="538" y="206" text-anchor="middle" font-size="9.5" font-weight="600" fill="#06b6d4">initrd-nor</text>
  <text x="538" y="222" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">0x560000</text>
  <text x="538" y="238" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">777 KiB</text>
  <rect x="588" y="182" width="276" height="72" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.4"/>
  <text x="726" y="206" text-anchor="middle" font-size="10.5" font-weight="700" fill="#10b981">rootfs.squashfs (XZ)</text>
  <text x="726" y="223" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">0x660000 (9856 KiB 槽)</text>
  <text x="726" y="239" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">已用 8.19 MiB (含 OpenCV + ISP + CedarC)</text>
  <rect x="868" y="182" width="52" height="72" rx="4" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1.2"/>
  <text x="894" y="213" text-anchor="middle" font-size="9" font-weight="600" fill="var(--endspace-text-secondary, #52525b)">空闲</text>
  <text x="894" y="230" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">1.43M</text>
  <text x="20" y="274" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x000000</text>
  <text x="314" y="274" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x110000</text>
  <text x="588" y="274" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x660000</text>
  <text x="920" y="274" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x1000000 (16 MiB)</text>
  <text x="470" y="300" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">日常调试流程：一次性 xfel spinor write 0x010000 nor_payload.bin -> 每次开机仅需 xfel exec 42.6 KiB boot_nor_dram.bin</text>
</svg>
</div>

## 3.1 ION `size_pool` 设备树一致性约束

在仅运行软件编码拍照的早期配置中，`avaota-f1.dts` 曾将 `reserved-memory/size_pool` 缩减至 14 MiB，但 `heap_size_pool@0` 节点的 `heap-size` 仍保留为 `0x01400000`（20 MiB）。仅启用 VIN（3 帧 1080p NV12 及 ISP 约占 11.5 MiB）时尚未越界；同时启用 CedarC VE H.264 编码器后（额外申请 4.2 MiB LBC 参考帧、1 MiB VBV 码流缓冲及 3 MiB 输入缓冲），ION 分配器越过 14 MiB 物理上界，覆写 `0x82e00000 ~ 0x83400000` 区间内的内核内存并导致系统锁死。

将 `reserved-memory/size_pool` 与 `heap_size_pool@0` 同步配置为 `0x01400000`（20 MiB，`sizes = <0 20480>`）后，由于只读 SquashFS 根文件系统驻留于 SPI NOR 而非 RAM，Linux 启动后仍保留约 16 MiB 可用内存，满足 1080p VIN、ISP、VE H.264/UVC 及 OpenCV 软件编码的并发内存需求。

## 3.2 `sunxi-spif` SPI NOR 驱动启用与镜像打包

默认内核配置启用了 `CONFIG_AW_MTD_SPINAND=y`，而 `bsp/drivers/mtd/controllers/sunxi-spif.c` 在编译期以互斥宏控制 SPI NAND 与 SPI NOR 注册。在 `linux-avaota-f1.fragment` 中关闭 `CONFIG_AW_MTD_SPINAND` 并启用 `CONFIG_MTD=y`、`CONFIG_MTD_BLOCK=y`、`CONFIG_AW_MTD_SPI_NOR_5_4=y` 及 `CONFIG_OVERLAY_FS=y` 后，驱动可在 100 MHz Quad IO DTR 模式下识别 `py25q128ha`（16384 KiB）。

打包脚本 `post-image-nor.sh` 生成以下四类输出文件：

- `initrd-nor.cpio.gz`（777 KiB）：包含精简 `busybox` 与 `musl`（将 `ld-musl-riscv32.so.1` 符号链接至 `libc.so` 以削减体积），引导阶段通过 `losetup -o 6684672` 挂载 `0x660000` 处的只读 SquashFS，叠加 16 MiB `tmpfs` 构成 OverlayFS 后执行 `switch_root`。
- `nor_payload.bin`（14.56 MiB）：自 `0x010000` 起连续封装的固件整包。未压缩分区采用 16 字节 `AF1B` 头部，gzip 压缩分区（`amp_rv0.bin.gz`、`Image.gz`）采用 16 字节 `AF1G` 头部（记录魔数、压缩长度与原始长度）。
- `boot_nor_dram.bin`（42.6 KiB）：新增的 SyterKit DRAM 引导程序（链接地址 `0x83400000`），经 `xfel` 下载执行，取代以往每次冷启动均需通过 USB 传输逾 10 MiB 镜像的方式。
- `flash-nor-payload.sh` / `boot-nor-fel.sh`：固件烧录与冷启动自动化脚本。

## 3.3 SyterKit `boot_nor` 加载与解压实现

SyterKit 新增模块 `boards/avaota-f1/app_dram/boot_nor/main.c` 中的 `nor_load_blob()` 负责从 SPIF 控制器读取各分区。针对 `AF1G` 压缩格式，该函数先将密文读入临时缓冲区 `CONFIG_TMP_READ_ADDR`，再调用基于 Mark Adler `puff` 实现的无堆 RFC 1952 解压例程 `gunzip_buffer()` 直接展开至目标运行地址：

```c
static int nor_load_blob(spif_nor_t *nor, const char *name, uint32_t slot_off,
			 uint32_t slot_max, uint8_t *dst, uint32_t dst_cap,
			 uint32_t *out_size)
{
	struct nor_blob_hdr hdr;
	unsigned long t0 = time_ms();

	if (nor_read_exact(nor, name, slot_off, (uint8_t *)&hdr, sizeof(hdr)) != 0)
		return -1;
	if (hdr.magic != NOR_MAGIC_RAW && hdr.magic != NOR_MAGIC_GZIP)
		return -1;
	if (hdr.payload_size == 0 || hdr.payload_size + sizeof(hdr) > slot_max)
		return -1;
	if (hdr.uncomp_size == 0 || hdr.uncomp_size > dst_cap)
		return -1;

	if (hdr.magic == NOR_MAGIC_RAW) {
		if (nor_read_exact(nor, name, slot_off + sizeof(hdr),
				   dst, hdr.payload_size) != 0)
			return -1;
		if (out_size)
			*out_size = hdr.payload_size;
		return 0;
	}

	uint8_t *tmp = (uint8_t *)(uintptr_t)CONFIG_TMP_READ_ADDR;
	size_t inflated = 0;
	unsigned long t_read;

	if (nor_read_exact(nor, name, slot_off + sizeof(hdr),
			   tmp, hdr.payload_size) != 0)
		return -1;
	t_read = time_ms();

	if (gunzip_buffer(dst, dst_cap, tmp, hdr.payload_size, &inflated) != 0 ||
	    inflated != hdr.uncomp_size)
		return -1;
	pr_info("SPI NOR: %-10s 0x%06x -> 0x%08x (%u -> %u B, read %lu ms, gunzip %lu ms)\n",
		name, slot_off, (unsigned int)(uintptr_t)dst,
		hdr.payload_size, (unsigned int)inflated,
		t_read - t0, time_ms() - t_read);
	if (out_size)
		*out_size = (uint32_t)inflated;
	return 0;
}
```

冷启动串口日志如下所示：4.22 MB 的 `Image.gz` 从 SPI NOR 读取耗时 53 ms（有效带宽约 79.7 MB/s），整套固件读取与解压总耗时 995 ms。若需进一步切换为完全脱离 USB FEL 的独立冷启动模式，仅需将 SyterKit 的 SPI NOR `boot0` 写入 `0x000000`，`0x010000` 之后的分区布局无需调整。

```text
[    0.089399][I] Avaota F1 standalone SPI NOR boot (boot0 @ 0x0 untouched)
[    0.767801][I] SPI NOR: detected flash ID 0x00852018, 16384 KiB
[    0.778322][I] SPI NOR: dtb        0x010000 -> 0x81fe0000 (48122 B)
[    0.791199][I] SPI NOR: opensbi    0x020000 -> 0x80fc0000 (133544 B, 6 ms)
[    0.924594][I] SPI NOR: amp_rv0    0x050000 -> 0x81244000 (661775 -> 1094504 B, read 12 ms, gunzip 113 ms)
[    1.737281][I] SPI NOR: Image.gz   0x110000 -> 0x80400000 (4225546 -> 8035372 B, read 53 ms, gunzip 749 ms)
[    1.761368][I] SPI NOR: initrd     0x560000 -> 0x81700000 (796068 B, 14 ms)
[    1.769007][I] SPI NOR: all payloads loaded in 995 ms
[    1.782777][I] RTOS: amp_rv0.bin entry 0x81001c00 (1 segment(s)), starting E907
[    1.807479][I] initrd: 0x81700000 - 0x817c25a4 (796068 bytes)
```

---

# 4. VIN、ISP603 与 NV12 对齐处理

开机脚本 `S20vin` 依次加载 `vin_io`、`gc2083_mipi`、`vin_v4l2` 与 `sunxi_ve`，注册 `/dev/video0` 与 `/dev/cedar_dev`。`package/libawispapi` 集成 `tina-v821` 的 GC2083 调优参数及预编译静态库，生成 `/usr/lib/libAWIspApi.so`（1.4 MiB）。

在 `camera-capture.cpp` 解析 VIN 输出的 V4L2 多平面 NV12 帧时，需处理全志驱动的两项特定行为：

1. **单平面 `bytesperline = 2880`**：第二次执行 `VIDIOC_S_FMT` 时，VIN 对单平面 NV12 上报 `bytesperline = 1920 × 12 / 8 = 2880`，而内存中 Y 平面实际行步长仍为 `1920`。若直接依据 `2880` 校验帧长度，将得出 `4,665,600 > 3,133,440` 并误判缓冲区截断。
2. **Y 平面 16 行对齐引起的色度偏移**：请求 `1920×1080` 时，内核按 16 行对齐分配 `1920 × 1088` 像素的 Y 平面（总长 `3,133,440` B），UV 平面起始于 `y_plane + 1920 × 1088`，但 `VIDIOC_G_FMT` 返回的逻辑高度仍为 `1080`。若按 `1920 × 1080` 计算 UV 偏移，Y 平面末端的 8 行填充数据将被误解析为画面顶部的色度分量，导致图像上沿出现紫色条纹。

`dequeue_v4l2_frame()` 中的对齐兼容逻辑如下：

```cpp
size_t plane0_len = planes[0].bytesused ? planes[0].bytesused : planes[0].length;
unsigned int y_stride = g_fmt.fmt.pix_mp.plane_fmt[0].bytesperline;
if (y_stride < width)
	y_stride = width;
/* 全志 VIN 单平面 NV12 会把 bytesperline 报成 width * 12 / 8 (2880)，
 * 用总缓冲长度反推，超出 plane0_len 时回退到真实步长 width (1920) */
if (!is_mplane_2p &&
    (size_t)y_stride * height + (size_t)y_stride * (height / 2) > plane0_len &&
    (size_t)width * height + (size_t)width * (height / 2) <= plane0_len) {
	y_stride = width;
}

/* 当逻辑高度不是 16 的倍数且缓冲长度容纳 align16(height) 时，
 * UV 平面从 y_stride * align16(height) 处开始 */
unsigned int y_height = height;
unsigned int aligned_h = (height + 15u) & ~15u;
if (!is_mplane_2p && aligned_h != height &&
    plane0_len >= (size_t)y_stride * aligned_h +
                  (size_t)uv_stride * (aligned_h / 2)) {
	y_height = aligned_h;
}
uv_plane = y_plane + (size_t)y_stride * y_height;
```

软件编码路径同样针对 64 MiB 内存约束进行了峰值控制：向 VIN 申请 3 帧 V4L2 缓冲（驱动强制要求 `req.count >= 3`），前 14 帧用于 ISP 3A 收敛，仅在末帧完成拷贝并释放 V4L2/ISP 缓冲后再调用 `cv::cvtColor` 与 `cv::imwrite`。

---

# 5. CedarC VE 硬件编码实现（JPEG / H.264）

在单核 A27L2 上执行 OpenCV 软件 1080p JPEG 编码耗时 558 ms，难以满足连续录像与实时视频推流需求。工程在 `package/libcedarc` 中移植了 `tina-v821` 的 `libcedarc_mpp`（`sun300iw1` 平台，生成 `libMemAdapter.so`、`libVE.so`、`libvencoder.so`、`libvenc_base.so`、`libvenc_common.so`、`libvenc_jpeg.so` 与 `libvenc_h264.so`），并在 `camera-capture` 中实现了 `--hw-jpeg` 与 `--h264` 两种硬件编码模式。

## 5.1 `bOnlineMode = 1` 调度约束分析

初始调试阶段调用 `VencQueueInputBuf()` 后，`VencDequeueOutputBuf()` 持续超时并返回 `5`（`BITSTREAM_IS_EMPTY`）。源码分析表明，V821 平台的 `VencInit()` 内部强制置位 `bVcuOn = 1` 并启用 `VeCoreScheduler` 调度器：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 230" width="920" height="230" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-ve-zh-r" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#ef4444"/>
    </marker>
    <marker id="arr-ve-zh-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-ve-zh-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
  </defs>
  <rect x="16" y="68" width="166" height="90" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="99" y="96" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">VencQueueInputBuf()</text>
  <text x="99" y="116" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">NV12 拷贝到 VE ION</text>
  <text x="99" y="134" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">bNeedFlushCache = 1</text>
  <line x1="182" y1="92" x2="232" y2="56" stroke="#ef4444" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#arr-ve-zh-r)"/>
  <line x1="182" y1="132" x2="232" y2="164" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-ve-zh-g)"/>
  <rect x="236" y="18" width="320" height="78" rx="8" fill="rgba(239,68,68,0.09)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="396" y="40" text-anchor="middle" font-size="11" font-weight="700" fill="#ef4444">bOnlineMode = 0 -> OfflineThreadProcess</text>
  <text x="396" y="60" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">从未调用 vcsStart(pVcS, 1)，bIsExcuting 恒为 0</text>
  <text x="396" y="78" text-anchor="middle" font-size="9.5" fill="#ef4444">doOfflineEncode 持续跳过帧 -> Dequeue 返回 5 超时</text>
  <rect x="236" y="122" width="320" height="86" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="396" y="144" text-anchor="middle" font-size="11" font-weight="700" fill="#10b981">bOnlineMode = 1 -> OnlineThreadProcess_new</text>
  <text x="396" y="164" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">调用 vcsStart(pVcS, 1) 拉起 VCU 核心调度</text>
  <text x="396" y="182" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">离线内存帧照常送入 VE 硬件流水线编码</text>
  <line x1="556" y1="165" x2="604" y2="165" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-ve-zh-g)"/>
  <rect x="608" y="114" width="296" height="102" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="756" y="137" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">VE 硬件产出 (JPEG / H.264)</text>
  <text x="756" y="158" text-anchor="middle" font-size="9.6" fill="var(--endspace-text-secondary, #52525b)">VencDequeueOutputBuf() 取出码流分片</text>
  <text x="756" y="177" text-anchor="middle" font-size="9.6" fill="var(--endspace-text-secondary, #52525b)">InputBufferDone 回调释放输入缓冲</text>
  <text x="756" y="197" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">JPEG 19.97 ms · H.264 17.00 ms/帧</text>
  <rect x="608" y="18" width="296" height="78" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1.2"/>
  <text x="756" y="40" text-anchor="middle" font-size="10.8" font-weight="700" fill="var(--endspace-text-primary, #18181b)">EventHandler 回调细节</text>
  <text x="756" y="60" text-anchor="middle" font-size="9.4" fill="var(--endspace-text-secondary, #52525b)">未处理 VencEvent_UpdateIspToVeParam 时</text>
  <text x="756" y="78" text-anchor="middle" font-size="9.4" fill="var(--endspace-text-secondary, #52525b)">必须返回 -1，避免 vencoder 清零 ISP2VE 参数</text>
</svg>
</div>

在 V821 上，即便输入帧源自用户态内存缓冲区（而非硬件直连通道），仍须设置 `baseConfig.bOnlineMode = 1` 与 `baseConfig.bOnlineChannel = 0`，以使编码线程进入 `OnlineThreadProcess_new` 并启动 VCU 调度器。同时，`EventHandler` 回调对未接管的 `VencEvent_UpdateIspToVeParam` 事件必须返回 `-1`，防止 `vencoder.c` 将内部 ISP2VE 参数清零。

## 5.2 VE 硬件 JPEG 与 H.264 编码配置

硬件 JPEG 编码（`encode_hw_jpeg()`）需满足三项参数约束：

- 设置 `jpeg_mode = 1`，规避未配置缩略图尺寸时在 `JpegEncThumbFrame` 中阻塞；
- 将 `nInputWidth` 与 `nInputHeight` 设为 `1920` 与 `1080`（而非 16 对齐后的 `1088`），`nStride = 1920`，避免触发 VE 内部 `1088 -> 1080` 垂直缩放并将底部 8 行填充卷入有效画面；
- 设置 `vbv_size = 3 * 1024 * 1024`，消除高画质编码时的 `BitStreamFreeBufferSize is too small` 告警。

```cpp
unsigned int vbv_size = 3 * 1024 * 1024;
int jpeg_mode = 1;

VencSetParameter(pEnc, VENC_IndexParamSetVbvSize, &vbv_size);
VencSetParameter(pEnc, VENC_IndexParamJpegEncMode, &jpeg_mode);
VencSetParameter(pEnc, VENC_IndexParamJpegQuality, &quality);

baseConfig.memops = memops;
baseConfig.bOnlineMode = 1;
baseConfig.bOnlineChannel = 0;
baseConfig.nInputWidth = width;     /* 1920，不传 1088 避免触发 0.99x 缩放 */
baseConfig.nInputHeight = height;   /* 1080 */
baseConfig.nStride = ALIGN16(width);
baseConfig.nDstWidth = width;
baseConfig.nDstHeight = height;
baseConfig.eInputFormat = is_nv21 ? VENC_PIXEL_YVU420SP : VENC_PIXEL_YUV420SP;
baseConfig.eOutputFormat = VENC_OUTPUT_SAME_AS_INPUT;
baseConfig.nBsFrmBufNum = 8;
```

H.264 编码（`encode_hw_h264_stream()`）面向 1080p @ 15 fps / 2 Mbps CBR，启用 2.5× 帧存有损压缩（`LBC_MODE_2_5X`）以降低 ION 占用，并通过 `ForceConfWin` 在 SPS 中声明裁除底部 8 行 16 对齐填充。在主编码循环前，经 `VencGetParameter(VENC_IndexParamH264SPSPPS)` 写入 Annex-B 序列参数头：

```cpp
prodMode.eProductMode = PRODUCT_STATIC_IPC;
prodMode.nDstWidth = width;
prodMode.nDstHeight = height;
prodMode.nBitrate = bitrate;
prodMode.nFrameRate = fps;
VencSetParameter(pEnc, VENC_IndexParamProductCase, &prodMode);

if (w_al != width || h_al != height) {
	confWin.en_force_conf = 1;
	confWin.bottom_offset = h_al - height; /* 1088 - 1080 = 8 */
	VencSetParameter(pEnc, VENC_IndexParamForceConfWin, &confWin);
}

baseConfig.bOnlineMode = 1;
baseConfig.bOnlineChannel = 0;
baseConfig.nInputWidth = w_al;
baseConfig.nInputHeight = h_al;
baseConfig.nStride = w_al;
baseConfig.nDstWidth = w_al;
baseConfig.nDstHeight = h_al;
baseConfig.rec_lbc_mode = LBC_MODE_2_5X;
baseConfig.nBsFrmBufNum = 16;

VencInit(pEnc, &baseConfig);
VencGetParameter(pEnc, VENC_IndexParamH264SPSPPS, &sps_pps);
fwrite(sps_pps.pBuffer, 1, sps_pps.nLength, fp);
```

主机端码流分析证实，`capture.h264`（30 帧，504,840 B）包含 32 个完整 Annex-B NAL 单元（1 个 High@L4.1 SPS、1 个 PPS、1 个 42.3 KiB IDR 关键帧及 29 个 P 帧），单帧 VE 硬件编码均值 17.00 ms，持续录盘帧率 15.8 fps。

---

# 6. USB Composite Gadget：UVC 与 ADB 复合外设

在内核中启用 `CONFIG_USB_CONFIGFS_F_UVC=y`、`CONFIG_USB_F_UVC=y` 与 `CONFIG_VIDEOBUF2_VMALLOC=y` 后，启动脚本 `S80adbd` 将 `44100000.udc-controller` 配置为 IAD 复合设备（`bDeviceClass=0xef / 0x02 / 0x01`，VID:PID `18d1:d002`），同时绑定 `01_uvc.usb0` 与 `02_ffs.adb`。

## 6.1 UDC 端点分配与 `f_uvc` 激活流程

全志 V821 的 `sunxi_udc` 硬件端点资源满足复合功能映射需求：`ep1-bulk` 与 `ep2-bulk` 分配给 FunctionFS ADB，`ep3-iso`（1024 B FIFO）分配给 UVC High-Speed 同步视频流，`ep4-int` 分配给 UVC 控制接口。ConfigFS 将 UVC 流参数设为 `streaming_maxpacket=1024`、`streaming_interval=1`（每 125 µs 微帧传输 1024 B，理论带宽 8.192 MB/s），可承载 1080p 15–17 fps MJPEG 视频流。

Linux `f_uvc` 在 `bind()` 阶段默认保持 deactivated 状态，须待用户态进程打开 UVC V4L2 输出节点（`/dev/video1`）后方调用 `usb_function_activate()` 触发枚举。因此 `S80adbd` 在绑定 UDC 后于后台启动 `/usr/bin/camera-capture --uvc`，随后触发 `*usbc0*/usb_device` 切换至 Device 模式：

```sh
if echo "$udc" > "$G/UDC" 2>/dev/null; then
	/usr/bin/camera-capture --uvc >/tmp/uvc.log 2>&1 &
	echo $! > "$UVC_PID"
	usleep 200000
	for usbc in /sys/devices/platform/soc@2002000/*usbc0*; do
		[ -r "$usbc/usb_device" ] && cat "$usbc/usb_device" >/dev/null 2>&1 || true
	done
fi
```

早期调试中，`sunxi_udc` 在默认 `dma_enable=1` 下出现 `>= 512 B` 数据损坏，曾临时通过 `dma_enable=0` 退回 PIO 模式规避。后续寄存器级分析确认，根本原因在于 `0x441005c0`（`USBC_REG_o_DMA_WORDADD_BYPASS`）复位默认为字地址模式，而原厂将该寄存器初始化置于闭源 OpenSBI 的私有调用中。通过内核补丁与设备树 `aw,dma_wordaddr_bypass = <1>;` 修复后，系统已稳定启用原生 UDC 内部 DMA，详细分析见《全志 V821 UDC 内部 DMA 地址偏移故障分析》。

## 6.2 按需拉流与停流竞态防护

为避免 UVC 守护进程独占采集硬件而影响命令行 `--h264` 或 `--hw-jpeg` 调用，`--uvc` 采用事件驱动的按需启停策略：空闲状态下仅监听 `/dev/video1` 的 `POLLPRI` 事件，不占用 `/dev/video0`、ISP 与 VE；收到 `UVC_EVENT_STREAMON` 后初始化采集与编码管线，收到 `UVC_EVENT_STREAMOFF` 或断开事件后立即释放全部资源。

实现过程中解决了两类典型边界条件问题：

1. **视频设备节点误匹配**：早期 `find_uvc_output_device()` 直接顺序打开 `/dev/video0..15`，在 UVC 节点尚未完成注册时会误触 `/dev/video0`（VIN）引发冗余上电。改进实现先读取 `/sys/class/video4linux/video*/name` 过滤 `vin_video*`，并在 3 s 超时窗口内轮询等待 `g_uvc` 节点就绪。
2. **停流瞬间 `VIDIOC_QBUF` 竞态异常**：主机发送 `SET_INTERFACE(alt=0)` 关闭 ISOC 端点时，`camera-capture --uvc` 可能正处于耗时约 20 ms 的 VE 编码调用中。若编码返回后直接调用 `VIDIOC_QBUF`，Linux 5.4 的 `uvcg_video_pump()` 会向已禁用端点提交请求并引发空指针解引用。在 `VIDIOC_QBUF` 之前增加零超时 `poll(POLLPRI, 0)` 检测，若存在挂起控制事件则立即丢弃当前帧并优先处理 `STREAMOFF`：

```cpp
size_t jpg_len = uvc_pipeline_encode_frame(
	&pipe, (uint8_t *)uvc_bufs[ubuf.index].start,
	uvc_bufs[ubuf.index].length, (int64_t)frame_cnt * 66666LL);

/* 编码耗时 ~20 ms，入队前检查主机是否已发 STREAMOFF/DISCONNECT */
struct pollfd pri_chk = { uvc_fd, POLLPRI, 0 };
if (poll(&pri_chk, 1, 0) > 0 && (pri_chk.revents & POLLPRI))
	continue;

ubuf.bytesused = (jpg_len > 0) ? (uint32_t)jpg_len : 0;
if (ioctl(uvc_fd, VIDIOC_QBUF, &ubuf) < 0)
	stop_uvc_stream();
```

修改后经反复启停 `/dev/video2` 1080p MJPEG 推流测试，内核日志无异常告警，`/dev/video0` 释放及时，随后可直接执行本地 H.264 录像与静态拍照。

---

# 7. 实验结果与性能评估

冷启动上电阶段仅通过 `boot-nor-fel.sh` 下发 42.6 KiB 的 `boot_nor_dram.bin`，其余全部镜像自 SPI NOR 加载。系统于 6.7 s 内进入 Buildroot，并同步枚举出 ADB 设备 `AvaotaF1-20080411` 与 UVC 设备 `/dev/video2`（`Avaota F1 ADB+UVC: UVC Camera`）。

四种工作模式在同一冷启动实例上的实测指标：

| 模式 | 分辨率与格式 | 编码引擎 | 实测耗时 / 帧率 | 产物大小 |
|---|---|---|---|---|
| 软编拍照 (`camera-capture`) | 1920×1080 JPEG q=90 | CPU OpenCV 4 | 558.40 ms/帧 | 327.2 ~ 388.8 KiB |
| 硬编拍照 (`--hw-jpeg`) | 1920×1080 JPEG q=90 | CedarC VE | **19.97 ms/帧（提速 28×）** | 308.0 ~ 316.5 KiB |
| 硬编录像 (`--h264`) | 1920×1080 H.264 High@L4.1 2 Mbps | CedarC VE (LBC 2.5×) | **17.00 ms/帧 · 15.8 fps** | 30 帧 486.0 KiB |
| USB UVC 推流 (`--uvc`) | 1920×1080 MJPEG q=75 | CedarC VE + `f_uvc` ISOC | **17.24 fps（20 帧 1.16 s）** | 平均 98.6 KiB/帧 |

主机侧通过 V4L2 读取 `/dev/video2` 的实测输出：

```text
Negotiated: 1920x1080 fourcc=MJPG
Received 20 frames in 1.160s (17.24 fps), avg=100983B, last=79937B, SOI=ffd8 EOI=ffd9
HOST_UVC_CLEAN_CLOSE_OK
```

UVC 停止后不重启任何服务，直接经 ADB 连续执行 H.264 录像、VE 硬编拍照与 OpenCV 软编拍照：

```text
VE HW H.264 saved /mnt/tf/camera/post_uvc.h264 (1920x1080, 30 frames, 497615 bytes, avg VE 17.00 ms/frame, wall 1.90 s / 15.8 fps)
VE HW JPEG saved /mnt/tf/camera/post_uvc_hw.jpg (1920x1080, quality=90, 315362 bytes, 19.97 ms)
saved /mnt/tf/camera/post_uvc_sw.jpg (1920x1080, 564.09 ms)
```

实拍 1920×1080 样张对比（依次为 OpenCV 软编、CedarC VE 硬编 19.97 ms、以及主机 USB UVC 实采帧）：

![Avaota F1 GC2083 ISP603 OpenCV 软编样张](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/capture.jpg)

![Avaota F1 GC2083 ISP603 CedarC VE 硬编 JPEG 样张（19.97 ms）](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/capture_hw.jpg)

![Avaota F1 USB UVC 1080p MJPEG 实采帧（17.24 fps）](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/uvc_frame.jpg)

上述补丁、Buildroot 软件包及打包脚本均已合入 `buildroot-external-yuzukihd`，通过 `yuzukihd_avaota-f1_defconfig` 可构建完整的 `nor_payload.bin`、`boot_nor_dram.bin` 及配套烧录脚本。关于 `sunxi_udc` 内部 DMA 的寄存器与 OpenSBI 反汇编分析，详见《全志 V821 UDC 内部 DMA 地址偏移故障分析》。
