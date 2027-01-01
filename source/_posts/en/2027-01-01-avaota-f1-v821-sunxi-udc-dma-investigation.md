---
title: 'Root-Causing Allwinner V821 (sun300iw1) sunxi_udc Inner DMA Corruption: The Hidden 0x441005c0 Register in Closed-Source OpenSBI'
date: 2027-01-01 10:20:00
tags: [Allwinner, V821, RISC-V, USB, UDC, DMA, OpenSBI, Linux, Debugging]
---

# Verdict and Symptom

To state the conclusion upfront: the `>= 512 B` USB bulk transfer corruption seen when `sunxi_usb_udc` runs with `dma_enable=1` on Allwinner V821B (`sun300iw1p1`) is **neither a silicon defect nor a RISC-V D-Cache coherency bug**.

It is the result of two interacting details:

1. On V821, the UDC inner DMA addressing-mode register at `0x441005c0` (`USBC_REG_o_DMA_WORDADD_BYPASS`, bit 0 only) resets to **`0` (word-address mode)**. In word-address mode, the UDC DMA hardware shifts the 32-bit address programmed into `USBC_REG_DMA_SDRAM_ADD` **left by 2 bits** before issuing transactions onto MBUS.
2. Allwinner's Linux driver (`sunxi_udc_dma.c`) writes byte addresses directly into `USBC_REG_DMA_SDRAM_ADD` without ever writing `0x441005c0`. It only worked in the factory Tina SDK because Allwinner hid `writel(1, 0x441005c0)` inside a proprietary SBI ecall (`sunxi_usb_ctrl(11, ...)`) in the closed-source `opensbi_sun300iw1p1.bin` binary. Under open-source OpenSBI 1.9, that ecall returns `-ENOSYS`, `0x441005c0` stays `0`, and every `>= 512 B` DMA transfer hits `(dma_addr << 2)` instead of `dma_addr`.

When bringing up FunctionFS ADB on the Avaota F1, short `adb shell` outputs worked fine, while larger outputs or `adb pull` broke with garbage chunks. Earlier pulls leaked consecutive Sv32 page-table entries (`0x20e000cf`, `0x20e004cf`). Reproducing with a deterministic 6,400-byte text file (`/tmp/pat.txt`, 128 lines of 50 bytes) showed lines `0000..0052` intact, followed by an exact 512-byte burst of binary data (32 repetitions of a 16-byte pattern), and then clean text again:

```text
LINE0051:ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789----
LINE0052:ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789----
\x17\x9e\x01\x00 \x03\x2e\x0e\x2d \x67\x03\x0e\x00 \x13\x00\x00\x00
\x17\x9e\x01\x00 \x03\x2e\x4e\x2c \x67\x03\x0e\x00 \x13\x00\x00\x00
... (32 x 16 bytes = 512 bytes) ...
NE0063:ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789----
```

Decoding those 16 bytes as little-endian RV32 instructions yields a standard 4-instruction RISC-V PLT stub (`auipc`, `lw`, `jalr t1, t3, 0`, `nop`). The UDC DMA engine was not scrambling bytes in place—it was reading from an entirely different physical address in DDR2.

---

# Driver Code Walkthrough: The 512-Byte Threshold and Unfinished `dma_wordaddr_bypass`

In `bsp/drivers/usb/sunxi_usb/udc/sunxi_udc.c`, transfers switch from PIO to inner DMA based on `big_req`:

```c
#define big_req(req, ep) ((req->req.length != req->req.actual) \
			? ((req->req.length >= 512) \
			&& ((req->req.length - req->req.actual) \
			>= ep->ep.maxpacket)) \
			: (req->req.length >= ep->ep.maxpacket))
#define is_sunxi_udc_dma_capable(req, ep) (is_udc_support_dma() \
					&& big_req(req, ep) \
					&& ep->num \
					&& (ep->ep.mult != 3) \
					&& is_dma_enable())
```

High-Speed bulk endpoints have `maxpacket = 512`, so requests below 512 bytes use CPU PIO (`pio_write_fifo` / `pio_read_fifo`), while requests `>= 512 B` map the buffer with `dma_map_single()` and program inner DMA via `sunxi_udc_dma_set_config()`.

Inspecting `bsp/drivers/usb/sunxi_usb/include/sunxi_usb_bsp.h` reveals a `sun300iw1`-specific register offset:

```c
#if IS_ENABLED(CONFIG_ARCH_SUN300IW1)
#define USBC_REG_o_DMA_WORDADD_BYPASS	0x05c0	// reference spec
#else
#define USBC_REG_o_DMA_WORDADD_BYPASS	0x0648
#endif
...
#define USBC_BP_DMA_WORDADD_ALIGN	0
#define USBC_BP_DMA_BYTEADD_ALIGN	1
```

In `sunxi_udc.c` (line 4065), the driver parses `aw,dma_wordaddr_bypass` from the device tree and copies it into `struct dma_config_t`:

```c
retval = device_property_read_u32(&pdev->dev, "aw,dma_wordaddr_bypass",
				  &dma_wordaddr_bypass);
if (retval == 0)
	sunxi_udc_io->dma_wordaddr_bypass = dma_wordaddr_bypass;
else
	sunxi_udc_io->dma_wordaddr_bypass = (__u32)DMA_ADDR_INVALID;
```

Yet `sunxi_dma_set_config()` in `sunxi_udc_dma.c` only prints `pcfg->dma_wordaddr_bypass` when debug logging is enabled—it **never writes `USBC_REG_DMA_WORDADD_BYPASS`**, and `sun300iw1p1.dtsi` never defines `aw,dma_wordaddr_bypass`. Boot logs confirm:

```text
[    0.091804] sunxi_usb_udc 44100000.udc-controller: UDC Inner DMA Feature - wordaddr: -1, extend: disabled
```

---

# Live Silicon Evidence: `0x80D37400` Shifting to `0x834DD000`

Right after reproducing the `/tmp/pat.txt` corruption with `dma_enable=1`, dumping channel 0 of the UDC inner DMA registers over the serial console showed:

```text
0x44100540 (DMA_CHAN_CFN0)    = 0x02000002   # burst=512 (0x200), dir=0 (TX), ep=2
0x44100544 (DMA_SDRAM_ADD0)   = 0x80D37400   # byte address programmed by driver
0x44100548 (DMA_BC0)          = 0x00000200   # 512 bytes
0x4410054c (DMA_RESIDUAL_BC0) = 0x00000000   # transfer finished cleanly in HW
0x441005c0 (WORDADD_BYPASS)   = 0x00000000   # still at hardware reset default 0
```

If hardware shifts `0x80D37400` left by 2 bits (`0x2_034D_D000`), wrapping modulo the board's 64 MiB DDR2 (`0x04000000`) lands at:

```text
((0x80D37400 << 2) & 0x03FFFFFF) | 0x80000000 = 0x834DD000
```

Inspecting both physical addresses directly with `devmem` confirmed the match down to the exact byte:

```text
0x80D37400: 0xC0936400 0x33353030 0x4342413A 0x47464544
                        ^^^^^^^^   ^^^^^^^^   ^^^^^^^^
                        "0053"     ":ABC"     "DEFG"  <- LINE0053:ABCDEFG...

0x834DD000: 0x00019E17 0x2D0E2E03 0x000E0367 0x00000013
            ^^^^^^^^^^ ^^^^^^^^^^ ^^^^^^^^^^ ^^^^^^^^^^
            \x17\x9e\x01\x00 \x03.\x0e- g\x03\x0e\x00 \x13\x00\x00\x00 <- byte-exact match!
```

Writing `0xFFFFFFFF` to `0x441005c0` and reading it back returned `0x00000001`, confirming that only bit 0 is implemented as a global word-address bypass bit. Notably, while Bulk IN merely leaked kernel memory over USB, Bulk OUT (`adb push`) with `0x441005c0 = 0` would silently overwrite arbitrary kernel RAM at `0x80000000 | ((dma_addr << 2) & 0x03FFFFFF)`.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 270" width="920" height="270" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-udc-en-r" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#ef4444"/>
    </marker>
    <marker id="arr-udc-en-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="16" y="84" width="194" height="96" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="113" y="109" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">DMA_SDRAM_ADD0</text>
  <text x="113" y="129" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">Reg 0x44100544</text>
  <text x="113" y="149" text-anchor="middle" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">0x80D37400</text>
  <text x="113" y="167" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">dma_map_single() byte addr</text>
  <line x1="210" y1="110" x2="262" y2="66" stroke="#ef4444" stroke-width="1.6" stroke-dasharray="4 3" marker-end="url(#arr-udc-en-r)"/>
  <line x1="210" y1="154" x2="262" y2="196" stroke="#10b981" stroke-width="1.7" marker-end="url(#arr-udc-en-g)"/>
  <rect x="266" y="18" width="298" height="96" rx="8" fill="rgba(239,68,68,0.10)" stroke="#ef4444" stroke-width="1.4"/>
  <text x="415" y="41" text-anchor="middle" font-size="11" font-weight="700" fill="#ef4444">0x441005c0 = 0 (Reset Default: Word-Addr)</text>
  <text x="415" y="62" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">HW shifts left by 2: 0x80D37400 &lt;&lt; 2 = 0x2_034D_D000</text>
  <text x="415" y="81" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">64 MiB DDR2 wrap: 0x80000000 | 0x034DD000</text>
  <text x="415" y="100" text-anchor="middle" font-size="10" font-weight="700" fill="#ef4444">Hits 0x834DD000 (Out of Bounds!)</text>
  <line x1="564" y1="66" x2="610" y2="66" stroke="#ef4444" stroke-width="1.6" marker-end="url(#arr-udc-en-r)"/>
  <rect x="614" y="18" width="290" height="96" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="759" y="41" text-anchor="middle" font-size="10.8" font-weight="700" fill="#ef4444">Wrong Read / Silent Kernel Corruption</text>
  <text x="759" y="62" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Bulk IN leaks 0x00019E17 ... 0x00000013</text>
  <text x="759" y="80" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">(RISC-V PLT code or Sv32 PTE pages)</text>
  <text x="759" y="99" text-anchor="middle" font-size="9.5" fill="#ef4444">Bulk OUT overwrites arbitrary kernel RAM</text>
  <rect x="266" y="148" width="298" height="96" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="415" y="171" text-anchor="middle" font-size="11" font-weight="700" fill="#10b981">0x441005c0 = 1 (WORDADD_BYPASS: Byte-Addr)</text>
  <text x="415" y="192" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">Bypasses &lt;&lt; 2 shift; issues raw byte address</text>
  <text x="415" y="211" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">bus_addr = reg_val = 0x80D37400</text>
  <text x="415" y="230" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">Hits exact USB request buffer</text>
  <line x1="564" y1="196" x2="610" y2="196" stroke="#10b981" stroke-width="1.7" marker-end="url(#arr-udc-en-g)"/>
  <rect x="614" y="148" width="290" height="96" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#10b981" stroke-width="1.3"/>
  <text x="759" y="171" text-anchor="middle" font-size="10.8" font-weight="700" fill="#10b981">Bidirectional Bulk &amp; UVC Bit-Exact</text>
  <text x="759" y="192" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Reads 0x33353030 0x4342413A ("0053:ABC")</text>
  <text x="759" y="210" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">1 MiB / 4 MiB ADB pull &amp; push 100% MD5 match</text>
  <text x="759" y="229" text-anchor="middle" font-size="9.5" fill="#10b981">1080p UVC streaming @ 17.26 fps, 0 errors</text>
</svg>
</div>

---

# Disassembling Closed-Source `opensbi_sun300iw1p1.bin`

How did Allwinner's official Tina V821 firmware work if `sunxi_udc_dma.c` never wrote `0x441005c0`?

Line 3444 of `sunxi_udc.c` inside `sunxi_udc_enable()` holds the clue:

```c
	/* new features of dma, choose which mode to use here, you can refer to the spec.*/
	sunxi_usb_ctrl(11, (u32)dev);
```

`sunxi_usb_ctrl()` is defined in `arch/riscv/andesv5/sbi.c` as a proprietary SBI ecall:

```c
int sunxi_usb_ctrl(int id, u32 data)
{
	struct sbiret ret;
	ret = sbi_ecall(SBI_EXT_AWBASE, id, data, 0, 0, 0, 0, 0);
	return ret.value;
}
```

Disassembling Allwinner's closed-source `device/config/chips/v821/bin/opensbi_sun300iw1p1.bin` and decoding the 6-entry jump table at `0x80fce3e4` maps `sunxi_usb_ctrl(id=11)` directly to `0x80fc68b8`:

```asm
80fc68b8:  0140000f    fence  w,o
80fc68bc:  441007b7    lui    a5,0x44100
80fc68c0:  4705        c.li   a4,1
80fc68c2:  5c078793    addi   a5,a5,1472    # 0x441005c0 (USBC_REG_o_DMA_WORDADD_BYPASS)
80fc68c6:  c398        c.sw   a4,0(a5)      # writel(1, 0x441005c0)
...
80fc68e2:  b7b9        c.j    0x80fc6830    # -> 0x80fc64bc eFuse 0x43006200 & USB VID check
```

Allwinner moved `writel(1, 0x441005c0)` out of the Linux driver and bundled it into their proprietary `SBI_EXT_AWBASE` ecall alongside an eFuse `mark_id` (`0x43006200`) and USB VID (`0x05ac`) gate that halts with `awbase abnormal...[0x%08x]` on failure. On open-source OpenSBI 1.9, `SBI_EXT_AWBASE` simply returns `SBI_ERR_NOT_SUPPORTED`, leaving `0x441005c0` at `0`.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 260" width="920" height="260" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="16" y="18" width="888" height="68" rx="8" fill="rgba(245,158,11,0.09)" stroke="#f59e0b" stroke-width="1.3"/>
  <text x="34" y="42" font-size="11" font-weight="700" fill="#f59e0b">1. Factory Tina Firmware Path</text>
  <text x="34" y="64" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">sunxi_udc_enable() -> sunxi_usb_ctrl(11) -> closed opensbi_sun300iw1p1.bin @ 0x80fc68bc -> writel(1, 0x441005c0) -> DMA OK</text>
  <rect x="16" y="98" width="888" height="68" rx="8" fill="rgba(239,68,68,0.09)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="34" y="122" font-size="11" font-weight="700" fill="#ef4444">2. Open-Source OpenSBI 1.9 (Unpatched)</text>
  <text x="34" y="144" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">sunxi_udc_enable() -> sunxi_usb_ctrl(11) -> -ENOSYS -> 0x441005c0 stays 0 -> DMA shifts addr &lt;&lt; 2 and corrupts data</text>
  <rect x="16" y="178" width="888" height="68" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="34" y="202" font-size="11" font-weight="700" fill="#10b981">3. Clean Fix (No Proprietary SBI Required)</text>
  <text x="34" y="224" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">avaota-f1.dts sets aw,dma_wordaddr_bypass = &lt;1&gt; -> sunxi_udc writes USBC_REG_DMA_WORDADD_BYPASS -> native HW DMA works</text>
</svg>
</div>

---

# Kernel Patch and PIO vs. DMA Benchmark

Since `sunxi_udc.c` already parses `aw,dma_wordaddr_bypass` from the device tree, the cleanest fix is a board- and chip-scoped patch (`board/yuzukihd/avaota-f1/patches/allwinner-bsp/0001-usb-sunxi-udc-program-dma-wordaddr-bypass.patch`, guarded by `CONFIG_ARCH_SUN300IW1`) that writes `USBC_REG_DMA_WORDADD_BYPASS` both in `sunxi_udc_enable()` and in `sunxi_dma_set_config()`:

```c
/* drivers/usb/sunxi_usb/udc/sunxi_udc.c: sunxi_udc_enable() */
	sunxi_usb_ctrl(11, (u32)dev);

#if IS_ENABLED(CONFIG_ARCH_SUN300IW1)
	if (g_sunxi_udc_io.dma_wordaddr_bypass != (__u32)DMA_ADDR_INVALID) {
		USBC_Writel(g_sunxi_udc_io.dma_wordaddr_bypass & 1U,
			USBC_REG_DMA_WORDADD_BYPASS(g_sunxi_udc_io.usb_vbase));
	}
#endif
```

```c
/* drivers/usb/sunxi_usb/udc/sunxi_udc_dma.c: sunxi_dma_set_config() */
#if IS_ENABLED(CONFIG_ARCH_SUN300IW1)
	/* wordaddr bypass (0: word-addr << 2, 1: byte-addr) */
	if (pcfg->dma_wordaddr_bypass != (~(__u32)0)) {
		USBC_Writel(pcfg->dma_wordaddr_bypass & 1U,
			USBC_REG_DMA_WORDADD_BYPASS(pchan->reg_base));
	}
#endif
```

Paired with one line in `avaota-f1.dts` (and removing the `dma_enable = 0` workaround from `S80adbd`):

```dts
&udc {
	aw,dma_wordaddr_bypass = <1>;
	status = "okay";
};
```

## Verification and PIO vs. DMA Comparison

With `0x441005c0 = 1` and `dma_enable = 1`, all three transfer directions pass bit-exact on Avaota F1:

| Benchmark | PIO Mode (`dma_enable=0`) | UDC Inner DMA (`0x441005c0=1, dma_enable=1`) | Delta |
|---|---|---|---|
| 1 MiB & 4 MiB `adb pull` MD5 | Pass | **Pass (100% bit-exact)** | Fixed `<< 2` corruption |
| 1 MiB `adb push` MD5 | Pass | **Pass (100% bit-exact)** | Bulk OUT DMA verified |
| 4 MiB `adb pull` time & throughput | 0.73 s (5.48 MiB/s) | **0.64 s (6.25 MiB/s)** | +14% throughput |
| 2 MiB `adb pull` UDC IRQs (`PLIC 30`) | 5,144 IRQs | **1,567 IRQs** | **-69.5% IRQs (3.28× fewer)** |
| 1080p UVC MJPEG streaming | 17.24 fps (20/20) | **17.26 fps (20/20)** | Zero frame errors |

The V821 UDC inner DMA silicon works cleanly once `0x441005c0` is placed in byte-addressing mode—no closed-source OpenSBI ecall or PIO fallback needed.
