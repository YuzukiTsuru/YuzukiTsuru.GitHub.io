---
title: 'Allwinner V821 (Avaota F1) Buildroot Bring-up: GC2083 + ISP603 + CedarC VE + UVC/ADB and Standalone SPI NOR Boot'
date: 2027-01-01 09:15:00
tags: [Allwinner, V821, RISC-V, Buildroot, OpenSBI, Camera, ISP, CedarC, UVC, ADB, SPI-NOR]
---

# Hardware Platform and End-to-End Media Pipeline

The Avaota F1 runs an Allwinner V821B (`sun300iw1p1`, `PRCM_ROM_REG` `0x4a000040 = 0x99`) pairing a single-core Andes A27L2 application processor (RV32IMAFDC + `xandes`) with a XuanTie E907 coprocessor, 64 MiB of DDR2 (520 MHz), and 16 MiB of SPI NOR (`py25q128ha`). This post documents bringing up the full camera, hardware encoder, USB gadget, and standalone SPI NOR boot stack in `buildroot-external-yuzukihd`: RAW capture from a 2-lane MIPI CSI GC2083 sensor through Allwinner's VIN driver and vendor ISP603 library (`libAWIspApi.so`), software JPEG encoding via OpenCV 4, hardware JPEG and H.264 encoding via Allwinner CedarC VE (`libcedarc`), a composite USB Gadget exposing both a 1080p MJPEG UVC webcam and FunctionFS ADB, and a self-contained 16 MiB SPI NOR payload that leaves `boot0` at `0x0` untouched for frictionless FEL debugging.

Platform configuration:

- SoC: Allwinner V821B (`sun300iw1p1`), Andes A27L2 (16 KiB L1I / 16 KiB L1D, 64 B cache line, Andes L2C) + E907 AMP
- Memory & storage: 64 MiB DDR2, 16 MiB SPI NOR (Quad IO DTR 100 MHz), external 32 GB FAT32 TF card (`/dev/mmcblk0p1 -> /mnt/tf`)
- Camera: GC2083 (2-lane MIPI CSI, 27 MHz MCLK, `TWI0` 7-bit address `0x37`, reset on `PA2`)
- Toolchain: Tina V821 vendor `nds32le-linux-musl-v5d` (GCC 10.4.0, `rv32imafdcxandes`, `ilp32d`)
- Software stack: Linux 5.4.220 + Allwinner BSP + OpenSBI 1.9 + SyterKit + `libAWIspApi` + `libcedarc` + OpenCV 4

The complete capture, encoding, storage, and USB composite pipeline:

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 940 310" width="940" height="310" style="width: 100%; max-width: 940px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-pipe-en-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-pipe-en-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-pipe-en-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
    <marker id="arr-pipe-en-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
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
  <line x1="148" y1="99" x2="180" y2="99" stroke="#3b82f6" stroke-width="1.6" marker-end="url(#arr-pipe-en-b)"/>
  <rect x="184" y="18" width="166" height="162" rx="8" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="267" y="42" text-anchor="middle" font-size="12" font-weight="700" fill="#3b82f6">VIN + ISP603</text>
  <text x="267" y="66" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">vin_io · gc2083_mipi</text>
  <text x="267" y="86" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">vin_v4l2 -> /dev/video0</text>
  <text x="267" y="106" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">libAWIspApi.so 3A</text>
  <text x="267" y="126" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">V4L2 MPLANE NV12</text>
  <text x="267" y="154" text-anchor="middle" font-size="9.5" font-weight="600" fill="#f59e0b">16-line align (1080->1088)</text>
  <line x1="350" y1="62" x2="388" y2="62" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-pipe-en-g)"/>
  <line x1="350" y1="138" x2="388" y2="138" stroke="#f59e0b" stroke-width="1.6" marker-end="url(#arr-pipe-en-o)"/>
  <rect x="392" y="18" width="222" height="76" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="503" y="39" text-anchor="middle" font-size="11.5" font-weight="700" fill="#10b981">CedarC VE (/dev/cedar_dev)</text>
  <text x="503" y="59" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">--hw-jpeg: 19.97 ms (28x faster)</text>
  <text x="503" y="77" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">--h264: 17.0 ms/f · 15.8 fps · LBC 2.5x</text>
  <rect x="392" y="106" width="222" height="74" rx="8" fill="rgba(245,158,11,0.10)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="503" y="127" text-anchor="middle" font-size="11.5" font-weight="700" fill="#f59e0b">OpenCV SW &amp; UVC Daemon</text>
  <text x="503" y="147" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">OpenCV NV12->BGR->JPEG (558 ms)</text>
  <text x="503" y="165" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">--uvc: idle on /dev/video1, on-demand</text>
  <line x1="614" y1="56" x2="652" y2="56" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-pipe-en-g)"/>
  <line x1="614" y1="143" x2="652" y2="143" stroke="#8b5cf6" stroke-width="1.6" marker-end="url(#arr-pipe-en-p)"/>
  <rect x="656" y="18" width="128" height="76" rx="8" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.3"/>
  <text x="720" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#10b981">TF Card (FAT32)</text>
  <text x="720" y="59" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">/mnt/tf/camera/</text>
  <text x="720" y="77" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">.jpg / .h264</text>
  <line x1="784" y1="56" x2="812" y2="56" stroke="#8b5cf6" stroke-width="1.5" marker-end="url(#arr-pipe-en-p)"/>
  <rect x="656" y="106" width="272" height="74" rx="8" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="792" y="127" text-anchor="middle" font-size="11.5" font-weight="700" fill="#8b5cf6">USB Composite Gadget (18d1:d002)</text>
  <text x="792" y="147" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">01_uvc.usb0: ep3-iso 1024B · 1080p @ 17.2 fps</text>
  <text x="792" y="165" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">02_ffs.adb: ep1/ep2-bulk · UDC Inner DMA (0x5c0=1)</text>
  <rect x="816" y="18" width="112" height="76" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="872" y="42" text-anchor="middle" font-size="11" font-weight="700" fill="#8b5cf6">Host PC</text>
  <text x="872" y="61" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">adb pull</text>
  <text x="872" y="78" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">/dev/videoN</text>
  <rect x="12" y="202" width="916" height="94" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1.2"/>
  <text x="470" y="224" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Platform Foundation: Caches, Standalone SPI NOR Boot, and 64 MiB DDR2 Budget</text>
  <rect x="28" y="236" width="282" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="169" y="255" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">OpenSBI L1/L2C + PMA15</text>
  <text x="169" y="272" text-anchor="middle" font-size="9.3" fill="var(--endspace-text-secondary, #52525b)">pmacfg3=0x0f · pmaaddr15=0x5fffffff (PA[32]=1 NC)</text>
  <rect x="326" y="236" width="288" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.1"/>
  <text x="470" y="255" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">16 MiB SPI NOR Boot (boot0 Untouched)</text>
  <text x="470" y="272" text-anchor="middle" font-size="9.3" fill="var(--endspace-text-secondary, #52525b)">43 KiB SyterKit loads all payloads in 995 ms</text>
  <rect x="630" y="236" width="282" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.1"/>
  <text x="771" y="255" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">20 MiB ION size_pool</text>
  <text x="771" y="272" text-anchor="middle" font-size="9.3" fill="var(--endspace-text-secondary, #52525b)">Fits VIN + ISP + VE H.264 with 16 MiB free RAM</text>
</svg>
</div>

---

# Vendor musl Toolchain and OpenSBI Cache Walkthrough

## Switching to nds32le-linux-musl-v5d

Switching `yuzukihd_avaota-f1_defconfig` from `glibc` to the vendor `nds32le-linux-musl-v5d` toolchain and stripping the unused `libopencv_gapi.so` (2.7 MiB) keeps the complete `rootfs.squashfs`—including OpenCV 4, ISP603, CedarC VE libraries, and `adbd`—at **8.19 MiB**, leaving 1.43 MiB free inside the 16 MiB SPI NOR while matching the 11 prebuilt musl ISP static libraries shipped in `tina-v821`.

Because `nds32le-linux-musl-v5d` is compiled with `--disable-multilib`, its `libgcc.a` only provides `-march=rv32imafdcxandes -mabi=ilp32d`. Detecting multilib availability and the target triple in SyterKit's `arch/riscv/cpu/a27l2/Makefile` keeps glibc, musl, and upstream GCC builds compatible:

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

## Enabling L1D/L2C and Andes PMA Entry 15

With D-Cache disabled (`mcache_ctl.DC_EN=0`), kernel boot takes 19.5 s just to reach `cpufreq_online`; turning on A27L2 L1D and L2C drops that stage to 2.9 s. Allwinner's Linux 5.4 kernel maps `ioremap_nocache()` and `arch_dma_alloc()` through the `PA[32]=1` (`pa_msb`) physical alias window (`0x1_0000_0000 ~ 0x1_ffff_ffff`). Disassembling vendor `opensbi_sun300iw1p1.bin` shows it programs Andes PMA entry 15 as NAPOT Memory Non-Cacheable Bufferable before enabling caches. Adding `sun300iw1_setup_pma()` in `platform/generic/allwinner/sun300iw1.c` reproduces the exact configuration:

```c
static void sun300iw1_setup_pma(void)
{
	unsigned long pmacfg3;

	/* CSR 0xbc3 = pmacfg3, top byte configures PMA entry 15:
	 * 0x0f = ETYP(3, NAPOT) | MTYP(3, Memory Non-Cacheable Bufferable) */
	__asm__ volatile("csrr %0, 0xbc3" : "=r"(pmacfg3));
	pmacfg3 = (pmacfg3 & 0x00ffffffUL) | 0x0f000000UL;
	__asm__ volatile("csrw 0xbc3, %0" : : "r"(pmacfg3) : "memory");

	/* CSR 0xbdf = pmaaddr15 (physical address >> 2 in NAPOT encoding):
	 * 0x5fffffff has 29 trailing 1s -> size = 2^(29 + 3) = 4 GiB,
	 * base = (0x40000000 << 2) = 0x1_0000_0000 (PA[32]=1 window) */
	__asm__ volatile("csrw 0xbdf, %0" : : "r"(0x5fffffffUL) : "memory");
	__asm__ volatile("fence iorw, iorw" : : : "memory");
}
```

At fixed 0.92 V `vdd-cpu`, we also disable `opp@1000000000` and `opp@1008000000` in `avaota-f1.dts` and set `CONFIG_CPU_FREQ_DEFAULT_GOV_USERSPACE=y` so `cpufreq_online` does not jump straight to 1 GHz during boot.

---

# Standalone 16 MiB SPI NOR Boot and 64 MiB DDR2 Layout

Packing the full boot chain into the 16 MiB SPI NOR satisfies two constraints: **`boot0` (`0x000000..0x00ffff`) is never overwritten** so USB FEL remains available on every power cycle, and 64 MiB DDR2 stays balanced between Linux, OpenSBI, E907, VIN, ISP, and CedarC VE.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 940 315" width="940" height="315" style="width: 100%; max-width: 940px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="470" y="22" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">64 MiB DDR2 Runtime Memory Map (0x80000000 ~ 0x84000000)</text>
  <rect x="20" y="36" width="52" height="66" rx="4" fill="rgba(100,116,139,0.14)" stroke="#64748b" stroke-width="1.2"/>
  <text x="46" y="64" text-anchor="middle" font-size="9.5" font-weight="600" fill="#64748b">Low 4M</text>
  <text x="46" y="81" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">Reserved</text>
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
  <text x="464" y="60" text-anchor="middle" font-size="10.2" font-weight="600" fill="#10b981">Linux RAM</text>
  <text x="464" y="76" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">OverlayFS + Cache</text>
  <text x="464" y="92" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">~16 MiB available</text>
  <rect x="532" y="36" width="276" height="66" rx="4" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="670" y="60" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">ION size_pool (VIN + ISP + CedarC VE)</text>
  <text x="670" y="76" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">0x82000000 · 20 MiB (0x01400000)</text>
  <text x="670" y="92" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">reserved-memory and heap_size_pool must match</text>
  <rect x="812" y="36" width="108" height="66" rx="4" fill="rgba(6,182,212,0.12)" stroke="#06b6d4" stroke-width="1.2"/>
  <text x="866" y="60" text-anchor="middle" font-size="10" font-weight="600" fill="#06b6d4">CMA + High</text>
  <text x="866" y="76" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">0x83400000</text>
  <text x="866" y="92" text-anchor="middle" font-size="8.3" fill="var(--endspace-text-secondary, #52525b)">boot_nor + CMA</text>
  <text x="20" y="120" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x80000000</text>
  <text x="216" y="120" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x80FC0000</text>
  <text x="532" y="120" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x82000000</text>
  <text x="920" y="120" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x84000000 (64 MiB)</text>
  <line x1="20" y1="142" x2="920" y2="142" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1" stroke-dasharray="4 4"/>
  <text x="470" y="166" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">16 MiB SPI NOR (py25q128ha) Standalone Layout (boot0 @ 0x0 Untouched)</text>
  <rect x="20" y="182" width="60" height="72" rx="4" fill="rgba(100,116,139,0.16)" stroke="#64748b" stroke-width="1.3" stroke-dasharray="3 2"/>
  <text x="50" y="206" text-anchor="middle" font-size="9.5" font-weight="700" fill="#64748b">boot0</text>
  <text x="50" y="222" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">64 KiB</text>
  <text x="50" y="238" text-anchor="middle" font-size="8.2" fill="#ef4444">Untouched</text>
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
  <text x="401" y="223" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">0x110000 (4416 KiB slot)</text>
  <text x="401" y="239" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">4.03 MiB -> 7.66 MiB</text>
  <rect x="492" y="182" width="92" height="72" rx="4" fill="rgba(6,182,212,0.12)" stroke="#06b6d4" stroke-width="1.2"/>
  <text x="538" y="206" text-anchor="middle" font-size="9.5" font-weight="600" fill="#06b6d4">initrd-nor</text>
  <text x="538" y="222" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">0x560000</text>
  <text x="538" y="238" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">777 KiB</text>
  <rect x="588" y="182" width="276" height="72" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.4"/>
  <text x="726" y="206" text-anchor="middle" font-size="10.5" font-weight="700" fill="#10b981">rootfs.squashfs (XZ)</text>
  <text x="726" y="223" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">0x660000 (9856 KiB slot)</text>
  <text x="726" y="239" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">8.19 MiB (OpenCV + ISP + CedarC)</text>
  <rect x="868" y="182" width="52" height="72" rx="4" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1.2"/>
  <text x="894" y="213" text-anchor="middle" font-size="9" font-weight="600" fill="var(--endspace-text-secondary, #52525b)">Free</text>
  <text x="894" y="230" text-anchor="middle" font-size="8.2" fill="var(--endspace-text-secondary, #52525b)">1.43M</text>
  <text x="20" y="274" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x000000</text>
  <text x="314" y="274" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x110000</text>
  <text x="588" y="274" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x660000</text>
  <text x="920" y="274" text-anchor="end" font-size="9" fill="var(--endspace-text-secondary, #52525b)">0x1000000 (16 MiB)</text>
  <text x="470" y="300" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">Workflow: flash nor_payload.bin @ 0x010000 once -> boot any time via xfel exec 42.6 KiB boot_nor_dram.bin</text>
</svg>
</div>

## Keeping `reserved-memory/size_pool` and `heap_size_pool@0` Identical

Shrinking `reserved-memory/size_pool` to 14 MiB while leaving `heap_size_pool@0`'s `heap-size` at 20 MiB worked for VIN alone (~11.5 MiB), but launching CedarC VE H.264 pushed ION allocations past 14 MiB straight into live Linux kernel memory (`0x82e00000..0x83400000`), hanging the SoC. Restoring both nodes to `0x01400000` (20 MiB, `sizes = <0 20480>`) leaves ~16 MiB of available Linux RAM (since SquashFS resides in SPI NOR) while fitting simultaneous 1080p VIN, ISP603, and CedarC VE H.264 / MJPEG.

## SyterKit `boot_nor` Loader and `post-image-nor.sh`

Disabling `CONFIG_AW_MTD_SPINAND` and enabling `CONFIG_AW_MTD_SPI_NOR_5_4=y` in `linux-avaota-f1.fragment` registers the full 16 MiB `py25q128ha` at 100 MHz Quad IO DTR. `post-image-nor.sh` packages the entire boot set into `nor_payload.bin` (starting at `0x010000`, using 16-byte `AF1B` raw / `AF1G` gzip headers) alongside a 777 KiB `initrd-nor.cpio.gz` that mounts SquashFS at `0x660000` + a 16 MiB tmpfs OverlayFS and calls `switch_root`.

Our 42.6 KiB SyterKit DRAM launcher (`boards/avaota-f1/app_dram/boot_nor/main.c`) reads each slot through `spif_nor_read()` and inflates gzip payloads with a heap-free RFC 1952 decompressor (`gunzip_buffer()`):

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

Cold-boot serial timings on real hardware (4.22 MB `Image.gz` read in 53 ms ≈ 79.7 MB/s; all payloads loaded and inflated in 995 ms):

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

# VIN, ISP603, and NV12 Alignment Walkthrough

`S20vin` loads `vin_io`, `gc2083_mipi`, `vin_v4l2`, and `sunxi_ve`, creating `/dev/video0` and `/dev/cedar_dev`. `package/libawispapi` packages GC2083 ISP603 tuning headers and prebuilt musl static libraries into `/usr/lib/libAWIspApi.so` (1.4 MiB).

Two Allwinner VIN driver quirks surfaced in `camera-capture.cpp`:

1. **`bytesperline = 2880` on single-plane NV12**: Repeated `VIDIOC_S_FMT` calls report `width * 12 / 8 = 2880` even though the actual Y row stride in memory is `1920`.
2. **16-line vertical alignment (`1080 -> 1088`)**: VIN logs `height is towards 16 alignment` and places the UV plane at `y_plane + 1920 * 1088` while keeping `fmt.height = 1080`. Reading UV at `1920 * 1080` turns 8 padded Y rows into a 16-row magenta strip along the top edge.

`dequeue_v4l2_frame()` handles both cleanly:

```cpp
size_t plane0_len = planes[0].bytesused ? planes[0].bytesused : planes[0].length;
unsigned int y_stride = g_fmt.fmt.pix_mp.plane_fmt[0].bytesperline;
if (y_stride < width)
	y_stride = width;
if (!is_mplane_2p &&
    (size_t)y_stride * height + (size_t)y_stride * (height / 2) > plane0_len &&
    (size_t)width * height + (size_t)width * (height / 2) <= plane0_len) {
	y_stride = width;
}

unsigned int y_height = height;
unsigned int aligned_h = (height + 15u) & ~15u;
if (!is_mplane_2p && aligned_h != height &&
    plane0_len >= (size_t)y_stride * aligned_h +
                  (size_t)uv_stride * (aligned_h / 2)) {
	y_height = aligned_h;
}
uv_plane = y_plane + (size_t)y_stride * y_height;
```

---

# CedarC VE Hardware JPEG and H.264 Walkthrough

Software JPEG encoding via OpenCV on the single-core A27L2 takes ~558 ms per 1080p frame. Porting `libcedarc_mpp` (`sun300iw1`) from `tina-v821` into `package/libcedarc` enables VE hardware encoding for `--hw-jpeg` and `--h264`.

## Why `bOnlineMode = 1` Is Required on V821

With `baseConfig.bOnlineMode = 0`, `VencDequeueOutputBuf()` timed out with `ret = 5` (`BITSTREAM_IS_EMPTY`). On V821, `VencInit()` forces `bVcuOn = 1` and routes jobs through `VeCoreScheduler`. In `libcedarc_mpp`, `OfflineThreadProcess` never calls `vcsStart(pVcS, 1)`, leaving `bIsExcuting = 0` so `doOfflineEncode()` skips every frame. Setting `baseConfig.bOnlineMode = 1; baseConfig.bOnlineChannel = 0;` routes through `OnlineThreadProcess_new`, which invokes `vcsStart(pVcS, 1)` and drives the VCU offline encoder cleanly. Returning `-1` from `EventHandler` for unhandled `VencEvent_UpdateIspToVeParam` prevents `vencoder.c` from zeroing ISP2VE parameters.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 230" width="920" height="230" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-ve-en-r" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#ef4444"/>
    </marker>
    <marker id="arr-ve-en-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="16" y="68" width="166" height="90" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="99" y="96" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">VencQueueInputBuf()</text>
  <text x="99" y="116" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Copy NV12 to VE ION</text>
  <text x="99" y="134" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">bNeedFlushCache = 1</text>
  <line x1="182" y1="92" x2="232" y2="56" stroke="#ef4444" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#arr-ve-en-r)"/>
  <line x1="182" y1="132" x2="232" y2="164" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-ve-en-g)"/>
  <rect x="236" y="18" width="320" height="78" rx="8" fill="rgba(239,68,68,0.09)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="396" y="40" text-anchor="middle" font-size="11" font-weight="700" fill="#ef4444">bOnlineMode = 0 -> OfflineThreadProcess</text>
  <text x="396" y="60" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Never calls vcsStart(pVcS, 1); bIsExcuting stays 0</text>
  <text x="396" y="78" text-anchor="middle" font-size="9.5" fill="#ef4444">doOfflineEncode skips frames -> Dequeue returns 5</text>
  <rect x="236" y="122" width="320" height="86" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="396" y="144" text-anchor="middle" font-size="11" font-weight="700" fill="#10b981">bOnlineMode = 1 -> OnlineThreadProcess_new</text>
  <text x="396" y="164" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Calls vcsStart(pVcS, 1) to start VCU scheduler</text>
  <text x="396" y="182" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Memory-backed frames enter VE HW pipeline cleanly</text>
  <line x1="556" y1="165" x2="604" y2="165" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-ve-en-g)"/>
  <rect x="608" y="114" width="296" height="102" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="756" y="137" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">VE Hardware Output (JPEG / H.264)</text>
  <text x="756" y="158" text-anchor="middle" font-size="9.6" fill="var(--endspace-text-secondary, #52525b)">VencDequeueOutputBuf() retrieves bitstream</text>
  <text x="756" y="177" text-anchor="middle" font-size="9.6" fill="var(--endspace-text-secondary, #52525b)">InputBufferDone releases input ION buffer</text>
  <text x="756" y="197" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">JPEG 19.97 ms · H.264 17.00 ms/frame</text>
  <rect x="608" y="18" width="296" height="78" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1.2"/>
  <text x="756" y="40" text-anchor="middle" font-size="10.8" font-weight="700" fill="var(--endspace-text-primary, #18181b)">EventHandler Callback Detail</text>
  <text x="756" y="60" text-anchor="middle" font-size="9.4" fill="var(--endspace-text-secondary, #52525b)">Return -1 for unhandled VencEvent_UpdateIspToVeParam</text>
  <text x="756" y="78" text-anchor="middle" font-size="9.4" fill="var(--endspace-text-secondary, #52525b)">so vencoder.c does not zero ISP2VE parameters</text>
</svg>
</div>

## Hardware JPEG and H.264 Setup

For JPEG (`encode_hw_jpeg()`), setting `jpeg_mode = 1` avoids the 0×0 thumbnail hang in `JpegEncThumbFrame`, passing `nInputHeight = 1080` (not `1088`) avoids an unintended vertical scaler pulling in bottom padding rows, and `vbv_size = 3 * 1024 * 1024` eliminates `BitStreamFreeBufferSize is too small` warnings:

```cpp
unsigned int vbv_size = 3 * 1024 * 1024;
int jpeg_mode = 1;

VencSetParameter(pEnc, VENC_IndexParamSetVbvSize, &vbv_size);
VencSetParameter(pEnc, VENC_IndexParamJpegEncMode, &jpeg_mode);
VencSetParameter(pEnc, VENC_IndexParamJpegQuality, &quality);

baseConfig.memops = memops;
baseConfig.bOnlineMode = 1;
baseConfig.bOnlineChannel = 0;
baseConfig.nInputWidth = width;
baseConfig.nInputHeight = height;
baseConfig.nStride = ALIGN16(width);
baseConfig.nDstWidth = width;
baseConfig.nDstHeight = height;
baseConfig.eInputFormat = is_nv21 ? VENC_PIXEL_YVU420SP : VENC_PIXEL_YUV420SP;
baseConfig.eOutputFormat = VENC_OUTPUT_SAME_AS_INPUT;
baseConfig.nBsFrmBufNum = 8;
```

For H.264 (`encode_hw_h264_stream()`), enabling `LBC_MODE_2_5X` trims reference-frame ION usage, `VENC_IndexParamForceConfWin` sets `bottom_offset = 8` for clean 1080p cropping, and `VENC_IndexParamH264SPSPPS` writes the Annex-B headers ahead of the IDR and P frames:

```cpp
prodMode.eProductMode = PRODUCT_STATIC_IPC;
prodMode.nDstWidth = width;
prodMode.nDstHeight = height;
prodMode.nBitrate = bitrate;
prodMode.nFrameRate = fps;
VencSetParameter(pEnc, VENC_IndexParamProductCase, &prodMode);

if (w_al != width || h_al != height) {
	confWin.en_force_conf = 1;
	confWin.bottom_offset = h_al - height;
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

Host inspection of the recorded 30-frame `capture.h264` (504,840 bytes) confirms 32 valid Annex-B NAL units: 1 SPS (High@L4.1), 1 PPS, 1 IDR (42.3 KiB), and 29 P-frames encoded at 17.00 ms/frame (15.8 fps real-time).

---

# Composite USB Gadget: UVC Webcam + ADB

Enabling `CONFIG_USB_CONFIGFS_F_UVC=y`, `CONFIG_USB_F_UVC=y`, and `CONFIG_VIDEOBUF2_VMALLOC=y` lets `S80adbd` expose an IAD composite device (`0xef/0x02/0x01`, `18d1:d002`) combining `01_uvc.usb0` (`ep3-iso` 1024-byte High-Speed ISOC + `ep4-int`) and `02_ffs.adb` (`ep1/ep2-bulk`).

Because Linux `f_uvc` calls `usb_function_activate()` only after userspace opens the UVC V4L2 output node, `S80adbd` launches `/usr/bin/camera-capture --uvc` right after writing the UDC name and then triggers `*usbc0*/usb_device`:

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

During initial bring-up we worked around `>= 512 B` bulk corruption by setting `dma_enable = 0`. A dedicated follow-up investigation traced it to `0x441005c0` (`USBC_REG_o_DMA_WORDADD_BYPASS`) resetting to word-address mode while Allwinner hid `writel(1, 0x441005c0)` inside closed-source OpenSBI. With our kernel patch and `aw,dma_wordaddr_bypass = <1>;` in `avaota-f1.dts`, native UDC inner DMA now runs enabled by default—see the companion UDC DMA deep-dive post for full register traces and OpenSBI disassembly.

While idle, `camera-capture --uvc` holds zero VIN, ISP, or VE resources, so standalone `--h264` and `--hw-jpeg` commands work freely. Two fixes made UVC start/stop reliable:

1. Scanning `/sys/class/video4linux/video*/name` first and skipping `vin_video*` prevents boot-time discovery from opening `/dev/video0`.
2. Running a zero-timeout `poll(POLLPRI, 0)` immediately before `VIDIOC_QBUF` prevents queueing a frame onto a disabled ISOC endpoint when the host sends `STREAMOFF` during the ~20 ms VE encode window:

```cpp
size_t jpg_len = uvc_pipeline_encode_frame(
	&pipe, (uint8_t *)uvc_bufs[ubuf.index].start,
	uvc_bufs[ubuf.index].length, (int64_t)frame_cnt * 66666LL);

struct pollfd pri_chk = { uvc_fd, POLLPRI, 0 };
if (poll(&pri_chk, 1, 0) > 0 && (pri_chk.revents & POLLPRI))
	continue;

ubuf.bytesused = (jpg_len > 0) ? (uint32_t)jpg_len : 0;
if (ioctl(uvc_fd, VIDIOC_QBUF, &ubuf) < 0)
	stop_uvc_stream();
```

---

# On-Board Verification and Sample Outputs

Cold-booting from SPI NOR via `boot-nor-fel.sh` (uploading only the 42.6 KiB `boot_nor_dram.bin`) brings up Linux, WiFi, VIN, VE, and the composite ADB+UVC gadget in ~6.7 s. Measured performance across all four modes on the same boot instance:

| Mode | Resolution & Format | Encoder | Measured Latency / FPS | Output Size |
|---|---|---|---|---|
| Software JPEG (`camera-capture`) | 1920×1080 JPEG q=90 | CPU OpenCV 4 | 558.40 ms/frame | 327.2 ~ 388.8 KiB |
| Hardware JPEG (`--hw-jpeg`) | 1920×1080 JPEG q=90 | CedarC VE | **19.97 ms/frame (28× faster)** | 308.0 ~ 316.5 KiB |
| Hardware H.264 (`--h264`) | 1920×1080 High@L4.1 2 Mbps | CedarC VE (LBC 2.5×) | **17.00 ms/frame · 15.8 fps** | 486.0 KiB (30 frames) |
| USB UVC Webcam (`--uvc`) | 1920×1080 MJPEG q=75 | CedarC VE + `f_uvc` ISOC | **17.24 fps (20 frames / 1.16 s)** | ~98.6 KiB/frame |

Live host V4L2 capture from `/dev/video2` (`Avaota F1 ADB+UVC: UVC Camera`) with clean `STREAMOFF` and zero kernel Oops:

```text
Negotiated: 1920x1080 fourcc=MJPG
Received 20 frames in 1.160s (17.24 fps), avg=100983B, last=79937B, SOI=ffd8 EOI=ffd9
HOST_UVC_CLEAN_CLOSE_OK
```

Followed immediately (without restarting any service) by H.264 recording, VE hardware JPEG, and OpenCV software JPEG over ADB:

```text
VE HW H.264 saved /mnt/tf/camera/post_uvc.h264 (1920x1080, 30 frames, 497615 bytes, avg VE 17.00 ms/frame, wall 1.90 s / 15.8 fps)
VE HW JPEG saved /mnt/tf/camera/post_uvc_hw.jpg (1920x1080, quality=90, 315362 bytes, 19.97 ms)
saved /mnt/tf/camera/post_uvc_sw.jpg (1920x1080, 564.09 ms)
```

1920×1080 sample frames (OpenCV software JPEG, CedarC VE hardware JPEG at 19.97 ms, and live host-captured USB UVC MJPEG frame):

![Avaota F1 GC2083 ISP603 OpenCV software JPEG sample](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/capture.jpg)

![Avaota F1 GC2083 ISP603 CedarC VE hardware JPEG sample (19.97 ms)](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/capture_hw.jpg)

![Avaota F1 USB UVC 1080p MJPEG live frame (17.24 fps)](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/uvc_frame.jpg)

All packages, patches, and image-assembly scripts are integrated in `buildroot-external-yuzukihd` under `yuzukihd_avaota-f1_defconfig`. For the full root-cause analysis and OpenSBI disassembly behind the `sunxi_udc` inner DMA fix (`0x441005c0`), see the companion UDC DMA investigation post.
