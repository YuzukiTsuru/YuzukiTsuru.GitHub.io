---
title: 全志 V821（Avaota F1）Buildroot 全链路适配：GC2083 + ISP603 + CedarC 硬编 + UVC/ADB 与独立 SPI NOR 启动
date: 2027-01-01 09:15:00
tags: [Allwinner, V821, RISC-V, Buildroot, OpenSBI, Camera, ISP, CedarC, UVC, ADB, SPI-NOR]
---

# 硬件平台与整条音视频链路

Avaota F1 搭载全志 V821B（`sun300iw1p1`，`PRCM_ROM_REG` `0x4a000040 = 0x99`），应用核为单核 Andes A27L2（RV32IMAFDC + `xandes`），协处理器为玄铁 E907，板载 64 MiB DDR2（520 MHz）与 16 MiB SPI NOR（`py25q128ha`）。本文记录在 `buildroot-external-yuzukihd` 上从零拉通整套相机与启动栈的过程：GC2083 传感器经全志 VIN 驱动与原厂 ISP603 库（`libAWIspApi.so`）输出 1920×1080 NV12，向上对接 OpenCV 软编 JPEG、全志 CedarC VE 硬编 JPEG / H.264 录像，以及基于 USB Composite Gadget 的 1080p MJPEG UVC 摄像头 + ADB 复合设备。整套固件（DTB、OpenSBI、E907 RTOS、Linux 内核、initrd、SquashFS 根文件系统）装入板载 16 MiB SPI NOR，同时保留 `0x0` 处的 `boot0` 不刷写，方便日常 FEL 调试。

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

# 原厂 musl 工具链与 OpenSBI 缓存代码详解

## 切换到 nds32le-linux-musl-v5d

Tina V821 SDK 附带了 `nds32le-linux-glibc-v5d` 和 `nds32le-linux-musl-v5d` 两套 Andes GCC 10.4.0 工具链。改用 `nds32le-linux-musl-v5d` 并裁剪掉未用到的 `libopencv_gapi.so`（2.7 MiB）后，包含 OpenCV 4、ISP603、CedarC VE 硬编库与 `adbd` 的完整 `rootfs.squashfs` 只有 8.19 MiB，能完整装进 16 MiB SPI NOR 的后半段，同时直接复用 `tina-v821` 提供的 11 个 musl 预编译 ISP 算法静态库。

`nds32le-linux-musl-v5d` 编译时开启了 `--disable-multilib`，仅包含 `-march=rv32imafdcxandes -mabi=ilp32d` 的 `libgcc.a`。SyterKit 原本固定传入 `-mabi=ilp32`，链接 64 位整数除法辅助函数时会报 `can't link double-float modules with soft-float modules`。在 `arch/riscv/cpu/a27l2/Makefile` 里按工具链的 multilib 与 target triple 自动切换参数，可同时兼容 glibc、musl 和上游 GCC：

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

## OpenSBI 开启 L1D/L2C 与 Andes PMA 条目 15

关闭 D-Cache（`mcache_ctl.DC_EN=0`）时，内核从 0 秒跑到 `cpufreq_online` 要花 19.5 秒。开启 A27L2 L1D 与 L2C 后同一阶段降到 2.9 秒。全志 Linux 5.4 内核在 `arch/riscv/kernel/setup.c` 中把 `PA[32]=1`（物理地址高位别名 `0x1_0000_0000 ~ 0x1_ffff_ffff`）当作 `ioremap_nocache()` 与 `arch_dma_alloc()` 的非缓存窗口，如果 M-mode 没配对应 PMA 条目，DMA 一致性缓冲就会落进缓存里。

反汇编原厂 `opensbi_sun300iw1p1.bin` 可以确认，它在开缓存前把 Andes PMA 条目 15 配成了 NAPOT Memory Non-Cacheable Bufferable。在 `platform/generic/allwinner/sun300iw1.c` 里补充 `sun300iw1_setup_pma()`：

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

这里有两处位编码细节：`pmacfg3` 的 `[31:24]` 控制条目 15，低 2 位 `11` 表示 NAPOT 模式，高 4 位 `0011` 表示 Non-Cacheable Bufferable，合起来是 `0x0f`。`pmaaddr15` 中最低一位 `0` 在 bit 29，其右 29 个全 `1` 表示 `2^(29+3) = 4 GiB` 覆盖范围，而高位 `01` 对应 `PA[32]=1`，刚好罩住内核 `pa_msb` 的全部 4 GiB 非缓存别名区间。

## 固定 0.92V 供电下的 CPU OPP 与调频策略

Avaota F1 的 `vdd-cpu` 由固定 0.92V DC-DC 供电。`sun300iw1p1-vf-v821b.dtsi` 默认启用了 `1000 MHz`，配合内核默认的 `CONFIG_CPU_FREQ_DEFAULT_GOV_PERFORMANCE=y`，开机到 `cpufreq_online` 会立刻把 CPU 拉到最高频，在 FEL 引导下容易直接锁死。在 `avaota-f1.dts` 里禁用 `1000 MHz` 和 `1008 MHz` 两档，并把默认 governor 改为 `CONFIG_CPU_FREQ_DEFAULT_GOV_USERSPACE=y` 后，上百次冷重启都未再复现。

---

# 16 MiB SPI NOR 独立启动与 64 MiB DDR2 规划

把整套系统都装进板载 16 MiB SPI NOR 时，需要满足两个要求：一是**绝不改写 `0x000000 ~ 0x00ffff` 的 `boot0`**，保证板子随时能进 USB FEL 调试，不会因为误刷成砖。二是 64 MiB DDR2 要同时容纳 Linux、OpenSBI、E907、VIN 采集缓冲、ISP 3DNR 和 CedarC VE 编码器。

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

## ION size_pool 必须上下对齐的教训

只跑 OpenCV 软编拍照时，我曾把 `avaota-f1.dts` 里的 `reserved-memory/size_pool` 从 20 MiB 缩到 14 MiB，但当时漏改了 `heap_size_pool@0` 节点里的 `heap-size = <0x01400000>`。只跑 VIN（3 帧 1080p NV12 + ISP 约 11.5 MiB）时没越界，一加上 CedarC VE H.264 编码器（再向 ION 申请 4.2 MiB LBC 参考帧 + 1 MiB VBV 码流缓冲 + 3 MiB 输入帧），ION 分配器直接越过 14 MiB 边界写进了 `0x82e00000 ~ 0x83400000` 的 Linux 内核内存，触发整机硬锁死。

把 `reserved-memory/size_pool` 和 `heap_size_pool@0` 统一恢复成 `0x01400000`（20 MiB，`sizes = <0 20480>`）后，因为根文件系统放在 SPI NOR 而不占 RAM，Linux 启动后仍有 16 MiB 可用内存，同时满足 1080p VIN + ISP + VE H.264 / UVC MJPEG 与 OpenCV 软编全部场景。

## 打开 sunxi-spif 的 SPI NOR 与打包脚本

内核默认打开了 `CONFIG_AW_MTD_SPINAND=y`，而 `bsp/drivers/mtd/controllers/sunxi-spif.c` 在编译期二选一：开了 `SPINAND` 就不会注册 SPI NOR。我们在 `linux-avaota-f1.fragment` 里关闭 `CONFIG_AW_MTD_SPINAND`，同时显式开启 `CONFIG_MTD=y`、`CONFIG_MTD_BLOCK=y`、`CONFIG_AW_MTD_SPI_NOR_5_4=y` 和 `CONFIG_OVERLAY_FS=y`，内核即可在 100 MHz Quad IO DTR 下识别 `py25q128ha`（16384 KiB）。

`post-image-nor.sh` 会自动生成四个文件：

- `initrd-nor.cpio.gz`（777 KiB）：精简 `busybox` + `musl`（将 `ld-musl-riscv32.so.1` 软链到 `libc.so` 省去一半体积），启动后用 `losetup -o 6684672` 挂载 `0x660000` 处的只读 SquashFS，再叠 16 MiB `tmpfs` OverlayFS 执行 `switch_root`。
- `nor_payload.bin`（14.56 MiB）：从 `0x010000` 开始拼装的整包，其中未压缩载荷带 16 字节 `AF1B` 头，gzip 压缩载荷（`amp_rv0.bin.gz`、`Image.gz`）带 16 字节 `AF1G` 头（记录魔数、压缩长度与解压后长度）。
- `boot_nor_dram.bin`（42.6 KiB）：新增的 SyterKit DRAM 启动器（链接地址 `0x83400000`），通过 `xfel` 下载执行，替代原来每次启动都要经 USB 传输 10+ MiB 镜像的流程。
- `flash-nor-payload.sh` / `boot-nor-fel.sh`：一键烧录与一键冷启动脚本。

## SyterKit `boot_nor` 加载与解压代码详解

在 SyterKit 新增的 `boards/avaota-f1/app_dram/boot_nor/main.c` 中，`nor_load_blob()` 负责从 SPIF 控制器读出每个槽位。如果是 `AF1G` 压缩格式，先读到临时缓冲区 `CONFIG_TMP_READ_ADDR`，再调用基于 Mark Adler `puff` 实现的无堆 RFC 1952 解压器 `gunzip_buffer()` 直接展开到目标运行地址：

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

实测冷启动串口输出如下，4.22 MB 的 `Image.gz` 从 SPI NOR 读出仅耗 53 ms（约 79.7 MB/s），整套固件读取加解压共 995 ms：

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

如果后续要做成完全脱离 USB FEL 的量产独立 NOR 启动，只需把 SyterKit 的 SPI NOR `boot0` 写进 `0x000000` 即可，其余 `0x010000` 之后的分区表完全不用动。

---

# VIN、ISP603 与 NV12 对齐代码详解

开机脚本 `S20vin` 依次加载 `vin_io`、`gc2083_mipi`、`vin_v4l2` 与 `sunxi_ve`，注册 `/dev/video0` 和 `/dev/cedar_dev`。`package/libawispapi` 引入 `tina-v821` 的 GC2083 调优参数和预编译静态库，编出 `/usr/lib/libAWIspApi.so`（1.4 MiB）。

在 `camera-capture.cpp` 解析 VIN 输出的 V4L2 多平面 NV12 帧时，遇到两处全志驱动特有的行为：

1. **单平面 `bytesperline = 2880`**：第二次运行 `VIDIOC_S_FMT` 时，VIN 对单平面 NV12 上报 `bytesperline = 1920 × 12 / 8 = 2880`，但内存里每行 Y 实际步长仍是 `1920`。如果直接按 `2880` 校验帧长，会算出 `4,665,600 > 3,133,440` 而误判缓冲截断。
2. **Y 平面 16 行对齐导致的顶部紫边**：请求 `1920×1080` 时，内核打印 `height is towards 16 alignment`，底层按 `1920 × 1088` 分配 Y 平面（总长 `3,133,440` 字节），UV 平面放在 `y_plane + 1920 × 1088`，而 `VIDIOC_G_FMT` 返回的逻辑高度仍是 `1080`。如果按 `1920 × 1080` 算 UV 起点，Y 平面底部的 8 行填充会被误读为画面顶部 16 行的色度，在照片顶部出现紫红色条纹。

`dequeue_v4l2_frame()` 中的兼容处理如下：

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

软编拍照路径还针对 64 MiB 内存做了减负：申请 3 个 V4L2 缓冲（VIN 驱动强制要求 `req.count >= 3`），前 14 帧 ISP 3A 预热期间只做 `DQBUF` / `QBUF`，末帧拷贝完后立刻停流并释放 V4L2/ISP 缓冲，再调 `cv::cvtColor` 和 `cv::imwrite`。

---

# CedarC VE 硬编（JPEG / H.264）适配与代码详解

OpenCV 在单核 A27L2 上软编一张 1920×1080 JPEG 要 558 ms，无法胜任实时录像或 UVC 推流。我们在 `package/libcedarc` 移植了 `tina-v821` 的 `libcedarc_mpp`（`sun300iw1` 平台代码，生成 `libMemAdapter.so`、`libVE.so`、`libvencoder.so`、`libvenc_base.so`、`libvenc_common.so`、`libvenc_jpeg.so`、`libvenc_h264.so`），并在 `camera-capture` 中增加 `--hw-jpeg` 和 `--h264` 两种硬编模式。

## 为什么必须设 `bOnlineMode = 1`

首次调用 `VencQueueInputBuf()` 后，`VencDequeueOutputBuf()` 一直返回 `5`（`BITSTREAM_IS_EMPTY`）。排查 `libcedarc_mpp` 源码后，发现 V821 内部启用了 VCU（`VencInit()` 强制将 `bVcuOn = 1`）并引入了 `VeCoreScheduler` 调度器：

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

在 V821 上即使输入来自用户态内存（而非硬件直连通道），也要设置 `baseConfig.bOnlineMode = 1; baseConfig.bOnlineChannel = 0;`，让编码线程进入 `OnlineThreadProcess_new` 启动 VCU 调度器。同时 `EventHandler` 对未接管的 `VencEvent_UpdateIspToVeParam` 返回 `-1`，避免 `vencoder.c` 把结构清零。

## VE 硬编 JPEG 与 H.264 核心代码

硬编 JPEG（`encode_hw_jpeg()`）还有三处细节：

- 设 `jpeg_mode = 1`，跳过未配置缩略图尺寸时挂死的 `JpegEncThumbFrame` 路径
- `nInputWidth = 1920`、`nInputHeight = 1080`（而不是 16 对齐后的 `1088`），`nStride = 1920`，避免 VE 认为需要 `1088 -> 1080` 缩放而把底部 8 行 padding 吃进画面
- 将 `vbv_size` 设为 `3 * 1024 * 1024`，消除 `BitStreamFreeBufferSize is too small` 告警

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

H.264 录像（`encode_hw_h264_stream()`）面向 1080p @ 15 fps / 2 Mbps CBR，重点是开启 2.5× 帧存有损压缩（`LBC_MODE_2_5X`）节省 ION 内存，并用 `ForceConfWin` 告诉解码器裁掉底部 8 行 16 对齐填充。在循环写帧前先通过 `VencGetParameter(VENC_IndexParamH264SPSPPS)` 写出 Annex-B 序列头：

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

拉回主机校验 `capture.h264`（30 帧，504,840 B），完整包含 32 个 Annex-B NAL 单元：1 个 SPS（High@L4.1）、1 个 PPS、1 个 IDR 关键帧（42.3 KiB）与 29 个 P 帧，单帧 VE 编码耗时 17.00 ms，实测 15.8 fps 实时落盘。

---

# USB Composite Gadget：UVC 摄像头 + ADB 复合设备

打开 `CONFIG_USB_CONFIGFS_F_UVC=y`、`CONFIG_USB_F_UVC=y` 与 `CONFIG_VIDEOBUF2_VMALLOC=y` 后，我们在 `S80adbd` 中把 `44100000.udc-controller` 配置为 IAD 复合设备（`bDeviceClass=0xef / 0x02 / 0x01`，VID:PID 保持 `18d1:d002`），同时挂接 `01_uvc.usb0` 与 `02_ffs.adb`。

## UDC 端点与 `f_uvc` 激活机制

全志 V821 的 `sunxi_udc` 硬件端点资源刚好能放下两个功能：`ep1-bulk` / `ep2-bulk` 给 FunctionFS ADB，`ep3-iso`（1024 B FIFO）给 UVC High-Speed 同步视频流，`ep4-int` 给 UVC 控制接口。因此在 ConfigFS 里把 UVC 流参数设为 `streaming_maxpacket=1024`、`streaming_interval=1`（每 125 µs 微帧传 1024 B，理论带宽 8.192 MB/s，足以跑 1080p 15–17 fps MJPEG）。

Linux `f_uvc` 在 `bind()` 时默认把 gadget 置为 deactivated，必须等用户态打开 UVC 对应的 V4L2 输出节点（`/dev/video1`）后才调用 `usb_function_activate()` 触发主机枚举。因此 `S80adbd` 在写入 UDC 后会后台启动 `/usr/bin/camera-capture --uvc`，随后读一次 `*usbc0*/usb_device` 切到 Device 模式：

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

联调早期 `sunxi_udc` 在默认 `dma_enable=1` 下会出现 `>= 512 B` 数据损坏，我们最初通过写 `dma_enable=0` 退回 PIO 模式绕过。随后专项排查定位到真正根因是 `0x441005c0`（`USBC_REG_o_DMA_WORDADD_BYPASS`）复位默认为字地址模式，而原厂把它藏进了闭源 OpenSBI 的私有调用里。通过内核补丁和设备树 `aw,dma_wordaddr_bypass = <1>;` 修复后，现已直接启用原生 UDC 内部 DMA，详细排查与反汇编过程见专项文章《全志 V821（sun300iw1）UDC 内部 DMA 大包损坏专项排查》。

## 空闲常驻与无 Oops 停流代码详解

为了不影响平时命令行运行 `camera-capture --h264` 或 `--hw-jpeg`，`--uvc` 守护进程采用按需启停策略：没有主机拉流时只监听 `/dev/video1` 的 `POLLPRI` 事件，不占用 `/dev/video0`、ISP 或 VE。收到 `UVC_EVENT_STREAMON` 时拉起 VIN + ISP603 + VE MJPEG，收到 `UVC_EVENT_STREAMOFF` 或断开时立刻销毁并释放全部硬件资源。

联调中踩过两个很实际的坑：

1. **开机误扫 `/dev/video0`**：早期 `find_uvc_output_device()` 直接遍历 `/dev/video0..15` 并 `open()`，会在 UVC 节点尚未注册完成时先打开 `/dev/video0`（VIN）触发一次不必要的 GC2083 上电。改为先读 `/sys/class/video4linux/video*/name` 跳过 `vin_video*`，并最多重试 3 秒等待 `g_uvc` 出现。
2. **主机停流瞬间触发内核 Oops**：主机发送 `SET_INTERFACE(alt=0)` 关闭 ISOC 端点时，`camera-capture --uvc` 可能正卡在 20 ms 的 VE 硬件编码里。编码返回后若直接对 `uvc_fd` 调 `VIDIOC_QBUF`，Linux 5.4 的 `uvcg_video_pump()` 会把请求提交到已禁用的 `ep3-iso` 端点引发空指针异常。我们在 `VIDIOC_QBUF` 前补一次零超时 `poll(POLLPRI, 0)`，只要检测到待处理的控制事件就立刻丢弃本帧转去消费 `STREAMOFF`：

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

改完后实测从主机反复打开 `/dev/video2` 推流 1080p MJPEG 再关闭，内核 `dmesg` 零 Oops，`/dev/video0` 立刻干净释放，紧接着就能在板端直接运行 H.264 录像与拍照。

---

# 实板测试数据与样张

冷启动上电（仅通过 `boot-nor-fel.sh` 下发 42.6 KiB 的 `boot_nor_dram.bin`，其余固件全部来自 SPI NOR），系统 6.7 秒进入 Buildroot 并同时枚举出主机 ADB 设备 `AvaotaF1-20080411` 与 UVC 摄像头 `/dev/video2`（`Avaota F1 ADB+UVC: UVC Camera`）。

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

全部补丁、包定义与打包脚本均已合入 `buildroot-external-yuzukihd`，通过 `yuzukihd_avaota-f1_defconfig` 即可一次性编出 `nor_payload.bin`、`boot_nor_dram.bin`、`flash-nor-payload.sh` 与 `boot-nor-fel.sh`。关于 `sunxi_udc` 内部 DMA 从早期 `dma_enable=0` 绕过到彻底修复的完整寄存器与 OpenSBI 反汇编分析，详见姊妹篇专项排查记录。
