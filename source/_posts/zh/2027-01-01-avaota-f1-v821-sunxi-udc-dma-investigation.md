---
title: 全志 V821（sun300iw1）UDC 内部 DMA 大包损坏专项排查：不是芯片缺陷，是被藏进闭源 OpenSBI 的 0x441005c0
date: 2027-01-01 10:20:00
tags: [Allwinner, V821, RISC-V, USB, UDC, DMA, OpenSBI, Linux, Debugging]
---

# 结论与现象

先给结论：全志 V821B（`sun300iw1p1`）上 `sunxi_usb_udc` 开启内部 DMA（`dma_enable=1`）时 `>= 512 B` 传输数据损坏，**不是芯片硬件缺陷，也不是 RISC-V D-Cache 一致性问题**。

真正的原因是两件事叠加在一起：

1. V821 的 UDC 内部 DMA 地址模式寄存器 `0x441005c0`（`USBC_REG_o_DMA_WORDADD_BYPASS`，仅 bit 0 可写）硬件复位默认值为 `0`（字地址模式）。在该模式下，DMA 硬件会把写入 `USBC_REG_DMA_SDRAM_ADD` 的 32 位地址**左移 2 位**后再发往总线。
2. 原厂 Linux 驱动 `sunxi_udc_dma.c` 直接向 `USBC_REG_DMA_SDRAM_ADD` 写入字节地址，却没有写 `0x441005c0`。原厂固件能正常工作，是因为全志把 `writel(1, 0x441005c0)` 藏进了闭源 `opensbi_sun300iw1p1.bin` 的私有 SBI 调用 `sunxi_usb_ctrl(11, ...)` 中。切换到开源 OpenSBI 1.9 后，该私有 ecall 返回 `-ENOSYS`，`0x441005c0` 停留在 `0`，于是所有大包 DMA 读写全部发生地址乘 4 越界。

在 Avaota F1 上适配 USB ADB 时，这一现象表现得很有迷惑性：`adb shell` 执行短命令一切正常，但只要输出超过 512 字节或执行 `adb pull`，主机收到的就会是夹杂着内核内存的乱码。在早期抓取的 `adb pull` 数据块里能直接看到 `0x20e000cf`、`0x20e004cf` 样式的连续 Sv32 页表项。后来用固定文本 `/tmp/pat.txt`（128 行，每行 50 字节）复现，前 53 行完好无损，从第 54 行开始突然插入整整 512 字节的二进制内容（32 组 16 字节重复结构），紧接着又恢复正常文本：

```text
LINE0051:ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789----
LINE0052:ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789----
\x17\x9e\x01\x00 \x03\x2e\x0e\x2d \x67\x03\x0e\x00 \x13\x00\x00\x00
\x17\x9e\x01\x00 \x03\x2e\x4e\x2c \x67\x03\x0e\x00 \x13\x00\x00\x00
... (共 32 组 × 16 字节 = 512 字节) ...
NE0063:ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789----
```

把这 16 字节按 RISC-V 小端指令解码，正是标准 4 指令 PLT 跳转桩：

- `0x00019e17`：`auipc t3, 0x19`
- `0x2d0e2e03`：`lw t3, ...`
- `0x000e0367`：`jalr t1, t3, 0`
- `0x00000013`：`nop`

也就是说，UDC 内部 DMA 并没有把原始缓冲区的数据"算坏"，而是从另一块完全不同的物理内存里把 RISC-V 可执行代码段读出来发给了 USB 主机。

---

# 驱动源码分析：为什么只在大包触发，以及半截 `dma_wordaddr_bypass`

在 `bsp/drivers/usb/sunxi_usb/udc/sunxi_udc.c` 里，决定一次传输走 PIO 还是走内部 DMA 的条件写在 `big_req` 宏里：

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

High-Speed Bulk 端点的 `maxpacket` 是 512 字节。小于 512 字节的控制应答和短命令全走 `pio_write_fifo()` / `pio_read_fifo()`（CPU 直接读写 FIFO 寄存器），因此短命令正常。一旦 `req->req.length >= 512`，驱动就会切到 `dma_write_fifo()` / `dma_read_fifo()`，先通过 `dma_map_single()` 拿到物理地址 `req->req.dma`，再交给 `sunxi_udc_dma_set_config()`。

继续往 `bsp/drivers/usb/sunxi_usb/include/sunxi_usb_bsp.h` 与 `sunxi_udc_dma.c` 里追查，可以看到几处残留线索。头文件专门为 `CONFIG_ARCH_SUN300IW1` 定义了 `0x05c0` 寄存器偏移：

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

在 `sunxi_udc.c` 的资源初始化阶段（第 4065 行），驱动也会读取设备树里的 `aw,dma_wordaddr_bypass` 属性并一路传进 `struct dma_config_t`：

```c
retval = device_property_read_u32(&pdev->dev, "aw,dma_wordaddr_bypass",
				  &dma_wordaddr_bypass);
if (retval == 0)
	sunxi_udc_io->dma_wordaddr_bypass = dma_wordaddr_bypass;
else
	sunxi_udc_io->dma_wordaddr_bypass = (__u32)DMA_ADDR_INVALID;
```

但在真正配置硬件寄存器的 `sunxi_dma_set_config()`（`sunxi_udc_dma.c` 第 134–188 行）里，只写了通道配置、SDRAM 地址、传输字节数和中断使能，`pcfg->dma_wordaddr_bypass` 除了在调试开关打开时打一行日志外，**从未写进 `USBC_REG_DMA_WORDADD_BYPASS`**。板级 `sun300iw1p1.dtsi` 的 `udc-controller@44100000` 节点里也同样没有配置 `aw,dma_wordaddr_bypass`。开机日志里可以直接看到这一状态：

```text
[    0.091804] sunxi_usb_udc 44100000.udc-controller: UDC Inner DMA Feature - wordaddr: -1, extend: disabled
```

---

# 实板寄存器抓包与地址移位验证

打开 `dma_enable=1` 复现上述 `/tmp/pat.txt` 乱码后，通过串口用 `devmem` 直接读出 `44100000.udc-controller` 的内部 DMA 通道 0 寄存器：

```text
0x44100540 (DMA_CHAN_CFN0)    = 0x02000002   # burst=512 (0x200), dir=0 (TX), ep=2
0x44100544 (DMA_SDRAM_ADD0)   = 0x80D37400   # 驱动写入的缓冲区物理地址
0x44100548 (DMA_BC0)          = 0x00000200   # 传输长度 512 字节
0x4410054c (DMA_RESIDUAL_BC0) = 0x00000000   # 剩余 0 字节，硬件认为传输已正常完成
0x441005c0 (WORDADD_BYPASS)   = 0x00000000   # 仍处于硬件复位默认值 0
```

按 `USBC_BP_DMA_WORDADD_ALIGN = 0` 的含义推算：如果硬件把 `0x80D37400` 当作 32 位字地址左移 2 位，得到的总线地址是 `0x2_034D_D000`。Avaota F1 板载 64 MiB DDR2（物理范围 `0x80000000 ~ 0x83FFFFFF`），DRAM 控制器按 64 MiB 取模回卷后，实际命中的物理地址应该是：

```text
((0x80D37400 << 2) & 0x03FFFFFF) | 0x80000000 = 0x834DD000
```

马上在串口上用 `devmem` 分别读取 `0x80D37400` 和 `0x834DD000` 处的物理内存，结果一锤定音：

```text
0x80D37400: 0xC0936400 0x33353030 0x4342413A 0x47464544
                        ^^^^^^^^   ^^^^^^^^   ^^^^^^^^
                        "0053"     ":ABC"     "DEFG"  <- 正是 LINE0053:ABCDEFG...

0x834DD000: 0x00019E17 0x2D0E2E03 0x000E0367 0x00000013
            ^^^^^^^^^^ ^^^^^^^^^^ ^^^^^^^^^^ ^^^^^^^^^^
            \x17\x9e\x01\x00 \x03.\x0e- g\x03\x0e\x00 \x13\x00\x00\x00 <- 与 USB 收到的数据逐字节一致
```

`0x80D37400` 首字 `0xC0936400` 是 `kfree` 释放后 SLUB 写入的空闲链表指针，后面紧跟 `0053:ABCDEFG...`，证明 `0x80D37400` 确系本次 `adbd` 发包缓冲。而 `0x834DD000` 读出的 16 字节与主机 USB 抓到的乱码逐位相等。这也顺带解释了早期为什么会看到 `0x20e000cf` 这种 Sv32 页表项：那次 `req->req.dma << 2` 回卷后刚好落在了内核页表页里。

两种地址模式下的总线寻址路径对比如下：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 270" width="920" height="270" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-udc-zh-r" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#ef4444"/>
    </marker>
    <marker id="arr-udc-zh-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-udc-zh-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
  </defs>
  <rect x="16" y="84" width="194" height="96" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="113" y="109" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">DMA_SDRAM_ADD0</text>
  <text x="113" y="129" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #52525b)">寄存器 0x44100544</text>
  <text x="113" y="149" text-anchor="middle" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">0x80D37400</text>
  <text x="113" y="167" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">dma_map_single() 字节地址</text>
  <line x1="210" y1="110" x2="262" y2="66" stroke="#ef4444" stroke-width="1.6" stroke-dasharray="4 3" marker-end="url(#arr-udc-zh-r)"/>
  <line x1="210" y1="154" x2="262" y2="196" stroke="#10b981" stroke-width="1.7" marker-end="url(#arr-udc-zh-g)"/>
  <rect x="266" y="18" width="298" height="96" rx="8" fill="rgba(239,68,68,0.10)" stroke="#ef4444" stroke-width="1.4"/>
  <text x="415" y="41" text-anchor="middle" font-size="11" font-weight="700" fill="#ef4444">0x441005c0 = 0（复位默认：字地址模式）</text>
  <text x="415" y="62" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">硬件左移 2 位：0x80D37400 &lt;&lt; 2 = 0x2_034D_D000</text>
  <text x="415" y="81" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">64 MiB DDR2 回卷：0x80000000 | 0x034DD000</text>
  <text x="415" y="100" text-anchor="middle" font-size="10" font-weight="700" fill="#ef4444">实际访问 0x834DD000（越界！）</text>
  <line x1="564" y1="66" x2="610" y2="66" stroke="#ef4444" stroke-width="1.6" marker-end="url(#arr-udc-zh-r)"/>
  <rect x="614" y="18" width="290" height="96" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="759" y="41" text-anchor="middle" font-size="10.8" font-weight="700" fill="#ef4444">读出错误内存 / 静默写坏内核</text>
  <text x="759" y="62" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Bulk IN 读到 0x00019E17 ... 0x00000013</text>
  <text x="759" y="80" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">（RISC-V PLT 指令或 Sv32 页表项）</text>
  <text x="759" y="99" text-anchor="middle" font-size="9.5" fill="#ef4444">Bulk OUT 会直接覆写任意内核 RAM</text>
  <rect x="266" y="148" width="298" height="96" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="415" y="171" text-anchor="middle" font-size="11" font-weight="700" fill="#10b981">0x441005c0 = 1（WORDADD_BYPASS：字节模式）</text>
  <text x="415" y="192" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">旁路左移逻辑，直接输出 32 位字节地址</text>
  <text x="415" y="211" text-anchor="middle" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">bus_addr = reg_val = 0x80D37400</text>
  <text x="415" y="230" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">精准命中目标 USB 缓冲区</text>
  <line x1="564" y1="196" x2="610" y2="196" stroke="#10b981" stroke-width="1.7" marker-end="url(#arr-udc-zh-g)"/>
  <rect x="614" y="148" width="290" height="96" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#10b981" stroke-width="1.3"/>
  <text x="759" y="171" text-anchor="middle" font-size="10.8" font-weight="700" fill="#10b981">双向大包与 UVC 全部 bit-exact</text>
  <text x="759" y="192" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">读到 0x33353030 0x4342413A ("0053:ABC")</text>
  <text x="759" y="210" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">1 MiB / 4 MiB ADB 双向 MD5 100% 一致</text>
  <text x="759" y="229" text-anchor="middle" font-size="9.5" fill="#10b981">1080p UVC 推流 17.26 fps · 零错帧</text>
</svg>
</div>

顺便测了一下 `0x441005c0` 的可写位宽：写入 `0xFFFFFFFF` 后读回 `0x00000001`，说明硬件只实现了 bit 0，是一个全局开关位。而且这件事比单纯读错数据更危险：Bulk IN 只是把内核内存泄漏到 USB 上，如果带着 `0x441005c0 = 0` 执行 Bulk OUT（比如 `adb push`），UDC DMA 会把主机发来的文件直接覆写到 `0x80000000 | ((dma_addr << 2) & 0x03FFFFFF)` 处的任意内核 RAM，轻则程序崩溃，重则静默损坏文件系统。

---

# 追查原厂固件怎么能跑通：反汇编闭源 OpenSBI

既然原厂 `sunxi_udc_dma.c` 没写 `0x441005c0`，那 Tina V821 官方固件是怎么让 UDC DMA 正常工作的？

翻到 `sunxi_udc.c` 第 3444 行的 `sunxi_udc_enable()`，有一句不起眼的注释和外部函数调用：

```c
	/* new features of dma, choose which mode to use here, you can refer to the spec.*/
	sunxi_usb_ctrl(11, (u32)dev);
```

全局搜 `sunxi_usb_ctrl`，定义在 `arch/riscv/andesv5/sbi.c` 第 170 行，竟然是一个私有 SBI ecall：

```c
int sunxi_usb_ctrl(int id, u32 data)
{
	struct sbiret ret;
	ret = sbi_ecall(SBI_EXT_AWBASE, id, data, 0, 0, 0, 0, 0);
	return ret.value;
}
```

用工具链反汇编 Tina SDK 自带的闭源固件 `device/config/chips/v821/bin/opensbi_sun300iw1p1.bin`，顺着 `0x80fc679c` 的分发函数和位于 `0x80fce3e4` 的 6 项相对跳转表，找到 `id = 8 ~ 13` 各自的入口：

```text
sunxi_usb_ctrl(id=8)  -> 0x80fc67e4
sunxi_usb_ctrl(id=9)  -> 0x80fc67e4
sunxi_usb_ctrl(id=10) -> 0x80fc6864
sunxi_usb_ctrl(id=11) -> 0x80fc68b8   # sunxi_udc_enable() 调用的入口
sunxi_usb_ctrl(id=12) -> 0x80fc68e4
sunxi_usb_ctrl(id=13) -> 0x80fc6900
```

查看 `0x80fc68b8` 处的反汇编，谜底彻底揭晓：

```asm
80fc68b8:  0140000f    fence  w,o
80fc68bc:  441007b7    lui    a5,0x44100
80fc68c0:  4705        c.li   a4,1
80fc68c2:  5c078793    addi   a5,a5,1472    # 0x441005c0 (USBC_REG_o_DMA_WORDADD_BYPASS)
80fc68c6:  c398        c.sw   a4,0(a5)      # writel(1, 0x441005c0)
...
80fc68e2:  b7b9        c.j    0x80fc6830    # -> 0x80fc64bc 校验 eFuse 0x43006200 与 USB VID
```

全志把原本该写在 Linux 驱动里的 `writel(1, 0x441005c0)` 挪进了闭源 OpenSBI 的 `sunxi_usb_ctrl(11)`，并紧跟着在 `0x80fc64bc` 里做芯片 eFuse `mark_id`（`0x43006200`）与 USB VID（例如 `0x05ac`）的校验，未通过则进入死循环打印 `awbase abnormal...[0x%08x]`。把关键硬件初始化与防篡改检查绑在同一个私有 SBI 调用里，是厂商常用的耦合手法。

但对使用开源 OpenSBI 1.9 的社区 BSP 而言，内核调 `sunxi_usb_ctrl(11)` 时 OpenSBI 直接返回 `SBI_ERR_NOT_SUPPORTED`，且驱动没有检查返回值，`0x441005c0` 就一直保持复位值 `0`：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 260" width="920" height="260" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-sbi-zh-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
    <marker id="arr-sbi-zh-r" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#ef4444"/>
    </marker>
    <marker id="arr-sbi-zh-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="16" y="18" width="888" height="68" rx="8" fill="rgba(245,158,11,0.09)" stroke="#f59e0b" stroke-width="1.3"/>
  <text x="34" y="42" font-size="11" font-weight="700" fill="#f59e0b">1. 原厂闭源固件路径</text>
  <text x="34" y="64" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">sunxi_udc_enable() -> sunxi_usb_ctrl(11) -> 闭源 opensbi_sun300iw1p1.bin @ 0x80fc68bc -> writel(1, 0x441005c0) -> DMA 正常</text>
  <rect x="16" y="98" width="888" height="68" rx="8" fill="rgba(239,68,68,0.09)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="34" y="122" font-size="11" font-weight="700" fill="#ef4444">2. 开源 OpenSBI 1.9 未修补路径</text>
  <text x="34" y="144" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">sunxi_udc_enable() -> sunxi_usb_ctrl(11) -> 返回 -ENOSYS -> 0x441005c0 保持复位值 0 -> DMA 地址左移 2 位数据损坏</text>
  <rect x="16" y="178" width="888" height="68" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="34" y="202" font-size="11" font-weight="700" fill="#10b981">3. 最终修复路径（不依赖闭源 SBI）</text>
  <text x="34" y="224" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">avaota-f1.dts 配 aw,dma_wordaddr_bypass = &lt;1&gt; -> sunxi_udc 驱动直接写 USBC_REG_DMA_WORDADD_BYPASS -> 开源 OpenSBI 原生跑通 DMA</text>
</svg>
</div>

---

# 内核补丁修复与实测对比

既然驱动里已经写好了 `aw,dma_wordaddr_bypass` 的设备树解析逻辑，最干净的修法是在板级补丁 `board/yuzukihd/avaota-f1/patches/allwinner-bsp/0001-usb-sunxi-udc-program-dma-wordaddr-bypass.patch` 里按 `CONFIG_ARCH_SUN300IW1` 绑定芯片补齐寄存器写入，既在 `sunxi_udc_enable()` 初始化时写入，也在 `sunxi_dma_set_config()` 每次启动 DMA 前确保生效（防止 USB 总线复位清零该位）：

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

然后在 `avaota-f1.dts` 的 `&udc` 节点中启用该属性，并去掉 `S80adbd` 中关闭 DMA 的临时脚本：

```dts
&udc {
	aw,dma_wordaddr_bypass = <1>;
	status = "okay";
};
```

## 双向大包、UVC 与中断开销实测

将 `0x441005c0` 置为 `1` 并保持 `dma_enable = 1` 后，在 Avaota F1 上依次验证了 Bulk IN、Bulk OUT 与 High-Speed ISOC 三类传输：

1. **Bulk IN（1 MiB & 4 MiB 随机数据 `adb pull`）**：板端与主机 MD5 逐字节一致（1 MiB：`f8003ba6e18812c2873b954450248490`，4 MiB：`bef3e89fac8d3de169f67ddeb4c2d964`）。传输结束后读出 DMA 寄存器确认硬件通道 0 实际参与了 4 KiB 突发搬运：`0x44100540 = 0x02000002`、`0x44100544 = 0x819D7000`、`0x44100548 = 0x00001000`。
2. **Bulk OUT（1 MiB 随机数据 `adb push`）**：推回板端后 MD5 同为 `f8003ba6e18812c2873b954450248490`，寄存器显示 `0x44100540 = 0x02000011`（`dir=1` RX，`ep=1`，`bc=0x1000`）。
3. **High-Speed ISOC（1080p MJPEG UVC 摄像头）**：主机端 V4L2 连续抓取 20 帧耗时 1.159 s（17.26 fps，20/20 帧有效 SOI/EOI），长测 45 帧（45/45 有效）稳定无丢帧、无内核告警。

同一块板子上 PIO 模式与修复后的 UDC 内部 DMA 模式实测对比：

| 测试项 | PIO 模式 (`dma_enable=0`) | UDC DMA (`0x441005c0=1, dma_enable=1`) | 变化 |
|---|---|---|---|
| 1 MiB / 4 MiB `adb pull` MD5 | 通过 | **通过（100% 一致）** | 根除地址左移损坏 |
| 1 MiB `adb push` MD5 | 通过 | **通过（100% 一致）** | Bulk OUT DMA 正常 |
| 4 MiB `adb pull` 耗时与吞吐 | 0.73 s（5.48 MiB/s） | **0.64 s（6.25 MiB/s）** | 吞吐提升 14% |
| 2 MiB `adb pull` UDC 中断次数 (`PLIC 30`) | 5,144 次 | **1,567 次** | **中断减少 69.5%（3.28×）** |
| 1080p UVC MJPEG 推流 | 17.24 fps（20/20） | **17.26 fps（20/20）** | 稳定通过 |

整个排查过程最终给出了明确答案：V821 的 USB UDC 内部 DMA 硅片本身没有问题，只是新平台把 `0x441005c0` 复位值设成了字地址模式，而原厂把它写进了闭源 OpenSBI 的私有 ecall 里。补上 11 行内核代码和 1 行设备树属性后，开源 OpenSBI 1.9 下的 V821 即可完整释放 UDC 硬件 DMA 能力，不再需要退回 PIO 模式。
