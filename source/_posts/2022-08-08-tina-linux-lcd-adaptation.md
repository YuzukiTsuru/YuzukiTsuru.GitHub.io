---
title: 'LCD Panel Adaptation Under the Tina Linux Framework'
tags: [Linux, Allwinner, 'Tina Linux']
date: 2022-08-08 00:00:00
---

Tina Linux provides a complete display driver stack that supports RGB, MIPI DSI, eDP, LVDS, and E-Ink panels, as well as low-resolution SPI and I2C panels. Specific panel driver support depends on the target SoC.

This article introduces the LCD drivers in Linux Kernel 4.9 and Linux Kernel 5.4 and explains the basic procedure for configuring a display panel driver.

## LCD Driver Architecture

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-10-13-05-image.png)

The display driver stack is divided into three layers: the driver layer, the framework layer, and the low-level layer. The low-level layer interfaces directly with the display hardware, converting functional parameters configured in upper layers into hardware-specific parameters and writing them to the corresponding registers.

The display framework layer abstracts the low-level layer into modular functional components. The driver layer exposes functional interfaces externally, providing device nodes and unified APIs to user space through the kernel.

At the driver layer, there are three main drivers: the `framebuffer` driver, the `display` driver, and the `LCD&HDMI` driver. The `framebuffer` driver interfaces with `framebuffer core` to implement the standard Linux `framebuffer` interface. The `display` driver is the core module of the entire display subsystem; all interfaces, including the `lcd` interfaces, are provided by the `display` driver.

## LCD Configuration

### U-Boot

#### U-Boot Configuration

For the U-Boot platform, it is generally recommended to modify the `config` file directly, located at:

```c
lichee/brandy-2.0/u-boot-2018/configs/xxx_defconfig
```

Here, `xxx` is the software codename of the SoC, which can be found in `BoardConfig.mk`. For example, the `BoardConfig.mk` file for the `D1-H` chip is located at:

```c
device/config/chips/d1-h/configs/default/BoardConfig.mk
```

Note that in addition to `BoardConfig.mk` inside the `default` directory, individual project directories may also contain their own `BoardConfig.mk`. In such cases, modify the `BoardConfig.mk` inside the project directory, as project-specific configurations take precedence.

> Here, the `evb1` directory is the project directory corresponding to the `f133-evb1` development board.

> `default` is the fallback directory; if a configuration file is not found in the project directory, the build system searches the `default` directory.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-11-01-35-image.png)

Open the `BoardConfig.mk` configuration file:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-11-02-10-image.png)

As shown, this chip uses the `sun20iw1p1_defconfig` configuration file, which can be found in U-Boot's `configs` directory.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-11-03-22-image.png)

Open it and locate the section after `SUNXI LOGO DISPLAY` to see the following two groups of options:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-11-06-09-image.png)

The section highlighted in red corresponds to the `DISP` driver, with the key options as follows:

```shell
CONFIG_CMD_SUNXI_BMP=y          # Boot logo BMP parser
CONFIG_LZMA=y                   # LZMA compression/decompression tool for boot logo
CONFIG_DISP2_SUNXI=y            # DISP driver
CONFIG_HDMI2_DISP2_SUNXI=y      # HDMI DISP driver
CONFIG_AW_PHY=y                 # DISP driver uses Allwinner proprietary PHY peripherals
```

If you want to disable U-Boot's LCD DISP output, comment out `CONFIG_DISP2_SUNXI=y`.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-11-09-36-image.png)

Disabling the HDMI DISP driver works the same way—just comment out its line.

### Linux

In Tina Linux, the LCD drivers for Kernel 4.9 and 5.4 share the same architecture; low-level differences are abstracted away, so no extra code modifications are needed and the configuration steps are identical. Below, **V853 on Linux 4.9** is used as an example.

#### Kernel Configuration

Run `make kernel_menuconfig` to enter the kernel configuration menu and locate `Video support for sunxi`:

```c
Device Drivers > Graphics support > Frame buffer Devices > Video support for sunxi
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-10-28-57-image.png)

The primary option in the display driver section is `<*> DISP Driver Support(sunxi-disp2)`. Once enabled, additional options become visible, including driver support, debug interfaces, and `LCD panels select`.

Entering `LCD panels select` reveals a list of pre-adapted panels ready for selection.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-10-34-14-image.png)

#### Device Tree Configuration

Like other peripherals, the display driver uses two Device Tree files. The first defines display controller base addresses, clocks, and other SoC-level parameters in `kernel/linux-4.9/arch/arm/boot/dts/sun8iw21p1.dtsi`; generally, these parameters **do not need modification** and can remain at their defaults. The second file, located at `device/config/chips/v853/configs/vision/board.dts`, contains two configuration nodes: the `display` node, which configures display properties and features, and the `lcd` node, which configures the LCD panel driver and timing parameters.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-10-49-24-image.png)

The driver configuration here is quite detailed; refer to the _Linux LCD Development Guide_ (vendor SDK documentation) for the exact meaning of each property, as this post will not cover every field exhaustively.

#### LCD Drivers

Unlike other peripheral drivers, LCD panels come in a wide variety of types, interfaces, and timing parameters. Therefore, each LCD panel driver is organized as a standalone module under:

```c
lichee/linux-4.9/drivers/video/fbdev/sunxi/disp2/disp/lcd
```

For Tina Linux 5.0 and later, the driver files are located at:

```c
kernel/linux-4.9/drivers/video/fbdev/sunxi/disp2/disp/lcd
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-11-01-46-image.png)

Categorized by interface, LCD panels include RGB, LVDS, MIPI DSI, I8080, eDP, SPI, and I2C panels. Below is an overview of the most common interfaces.

**(1) RGB Interface**

On Allwinner platforms, the RGB interface is also called the HV interface (Horizontal Sync and Vertical Sync). Some RGB panels support advanced features such as gamma and pixel format configuration, but the RGB protocol itself only carries image data and cannot transmit configuration commands over the RGB pins. Consequently, an RGB panel either requires no initialization commands at all, or exposes extra pins (such as SPI or I2C) to the SoC for initialization. RGB panels also support various bit widths and clock cycle configurations, as summarized below:

| Bit Width | Clock Cycles | Colors and Format    | Parallel / Serial RGB |
| --------- | ------------ | -------------------- | --------------------- |
| 24 bits   | 1 cycle      | 16.7M colors, RGB888 | Parallel              |
| 18 bits   | 1 cycle      | 262K colors, RGB666  | Parallel              |
| 16 bits   | 1 cycle      | 65K colors, RGB565   | Parallel              |
| 6 bits    | 3 cycles     | 262K colors, RGB666  | Serial                |
| 6 bits    | 3 cycles     | 65K colors, RGB565   | Serial                |

Serial RGB is defined in contrast to parallel RGB—it does not mean data is sent over a single wire. Rather, any RGB interface that takes multiple clock cycles to transmit one pixel's data is classified as serial RGB.

**(2) MIPI DSI Interface**

MIPI-DSI stands for Mobile Industry Processor Interface Display Serial Interface. MIPI DSI operates in two modes:

1. Command mode: similar to an MPU interface, requiring internal GRAM in the panel IC for frame buffering.

2. Video mode: similar to an RGB interface, with no GRAM, requiring continuous data streaming to the panel. Video mode is further divided into three sub-modes:
   1. Non-burst mode with sync pulses

   2. Non-burst mode with sync events

   3. Burst mode: achieves a higher active-data ratio and higher transmission efficiency.

MIPI-DSI pins are differential and fall into two categories: clock lanes and data lanes. The number of data lanes is variable and measured in `lane`s, where each `lane` is a differential pair consisting of two physical wires. In LCD datasheets, the specified `lane` count refers only to data lanes and excludes the clock lane. For example, a `4-lane MIPI-DSI` panel has `(4 + 1) * 2` physical signal pins in total.

**(3) LVDS Interface**

LVDS (Low Voltage Differential Signaling) is a low-voltage differential signaling interface.

Because LVDS cannot transmit non-image data, the panel side typically requires no initialization; only the SoC side needs to be initialized.

**(4) I8080 Interface**

The Intel 8080 interface (also known as the MCU interface) is an older protocol generally used on low-resolution panels.

There are 6 types of control/data signals:

1. CS: Chip Select signal, determining whether the panel IC is active.
2. RS: Register Select signal; low selects the index or status register, and high selects the control/data register. In practice, it is typically connected to the SoC's `LCD_DE` pin (Data Enable).
3. WR: Write signal (active low) distinguishing data/commands, i.e., the write clock, typically connected to the SoC's `LCD_CLK` pin.
4. RD: Read signal (active low), i.e., the read clock, typically connected to the SoC's `LCD_HSYNC` pin.
5. RESET: Resets the LCD (via a fixed `0-1-0` pulse sequence).
6. Data: Bidirectional data bus.

I8080 supports 8/9/16/18-bit data bus widths. Even with the same bit width, pin mapping depends on the chosen RGB format:

1. RGB565: 65K colors total.
2. RGB666: 262K colors total.
3. 9-bit: fixed at 262K colors.

**(5) SPI Panels**

SPI LCDs transfer image data over the SPI bus and are only found on very low-resolution displays. They usually require initialization commands before enabling the display. SPI LCDs generally do not use the DISP framework and instead use standalone drivers such as `FBTFT`.

## Adapting an LCD Panel in Linux Kernel

### Adaptation Workflow

1. Ensure the Allwinner display framework is enabled in the kernel configuration.

2. Gather the required documentation and tools beforehand:
   1. Panel datasheet: describes basic panel specs and electrical characteristics (request from the panel vendor).
   2. Driver IC datasheet: details the panel IC registers and commands, useful for customizing initialization (request from the panel vendor).
   3. Panel timing parameters (request from the panel vendor).
   4. Panel initialization sequence (request from the panel vendor). DSI and I8080 panels generally require initialization commands.
   5. Multimeter: measuring supply and control voltages is unavoidable during bring-up.

3. Using the vendor documentation from step 2, identify the panel interface type, pick an existing driver of the same type as a template, and either add a new driver or modify it directly.

4. Update `panel.c` and `panel.h` in the panel driver directory: add the newly created `struct __lcd_panel` pointer to the global `panel_array` in `panel.c`, and declare it in `panel.h`.

5. Update the `Makefile` in the parent directory of the panel drivers by adding the new panel driver `.o` target to `disp-objs`.

6. Update the `lcd0` node in `board.dts`.

7. Build and test.

#### Disabling U-Boot Display to Speed Up Debugging

Before adapting a panel in Linux, you can disable U-Boot's display driver and keep only the kernel driver to simplify debugging.

Open the U-Boot config file:

```c
brandy/brandy-2.0/u-boot-2018/configs/sun8iw21p1_defconfig
```

Comment out `CONFIG_DISP2_SUNXI=y`:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-11-21-12-image.png)

### Adapting an RGB Panel

This section outlines how to port an RGB panel using the V853 development board and the `D500T7009VC` panel, which requires no initialization. It connects via a 40-pin FPC cable in RGB666 mode (notice the bodge wire on the board's RGB LCD connector, explained below).

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-14-43-02-lQDPJxaJmKYB5pXNA-jNBTawD_2BAMdUn8gC4oEJxQB4AA_1334_1000.jpg)

Because this RGB panel requires no initialization, the `default_lcd` driver can be used directly. `default_lcd` is enabled by default in the kernel, so only Device Tree changes are required.

#### Hardware Connections

The hardware connections from the schematic and panel datasheet are shown below:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-10-18-53-image.png)

In the panel datasheet, pin 31 is `DISP`, which defaults to LOW (display output disabled). On the development board's LCD connector, the `DISP` pin is left floating. Without a jumper wire pulling it high, the panel keeps its display output off. Note that some panels do not require a `DISP` control signal—check your panel's datasheet.

#### Device Tree Configuration

First, add the `rgb18_pins` pinmux definitions inside the `&pio` node to bind the LCD pins:

```c
&pio {
    rgb18_pins_a: rgb18@0 {
        allwinner,pins = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "PD8", "PD9", \
        "PD10", "PD11", "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", "PD18", "PD19", \
        "PD20", "PD21";
        allwinner,pname = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "PD8", "PD9", \
        "PD10", "PD11", "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", "PD18", "PD19", \
        "PD20", "PD21";
        allwinner,function = "lcd";
        allwinner,muxsel = <2>;
        allwinner,drive = <3>;
        allwinner,pull = <0>;
    };

    rgb18_pins_b: rgb18@1 {
        allwinner,pins = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "PD8", "PD9", \
        "PD10", "PD11", "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", "PD18", "PD19", \
        "PD20", "PD21";
        allwinner,pname = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "PD8", "PD9", \
        "PD10", "PD11", "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", "PD18", "PD19", \
        "PD20", "PD21";
        allwinner,function = "rgb18_suspend";
        allwinner,muxsel = <0xf>;
        allwinner,drive = <1>;
        allwinner,pull = <0>;
    };
};
```

Next, modify the `&lcd0` node. The configuration is split into five parts, explained in detail below with inline comments on key properties:

```c
&lcd0 {
    lcd_used            = <1>;            # Enable LCD

    lcd_driver_name     = "default_lcd";  # Use default_lcd driver
    lcd_if              = <0>;            # 0:rgb 4:dsi

    # Part 1
    lcd_x               = <800>;          # Width (pixels)
    lcd_y               = <480>;          # Height (pixels)
    lcd_width           = <108>;          # Physical screen width (mm)
    lcd_height          = <65>;           # Physical screen height (mm)

    # Part 2
    lcd_pwm_used        = <1>;            # Enable PWM backlight
    lcd_pwm_ch          = <9>;            # Use PWM channel 9
    lcd_pwm_freq        = <50000>;        # PWM frequency (Hz)
    lcd_pwm_pol         = <0>;            # Backlight PWM polarity
    lcd_pwm_max_limit   = <255>;          # Max PWM backlight value (<=255)

    # Part 3
    lcd_dclk_freq       = <24>;           # Pixel clock (MHz)
    lcd_ht              = <816>;          # hsync total cycle(pixel)
    lcd_hbp             = <12>;           # hsync back porch(pixel) + hsync pulse width(pixel)
    lcd_hspw            = <4>;            # hsync pulse width(pixel)
    lcd_vt              = <496>;          # vsync total cycle(line)
    lcd_vbp             = <12>;           # vsync back porch(line) + vsync pulse width(line)
    lcd_vspw            = <4>;            # vsync pulse width(line)

    # Part 4
    lcd_lvds_if         = <0>;
    lcd_lvds_colordepth = <1>;
    lcd_lvds_mode       = <0>;
    lcd_frm             = <0>;            # 0:disabled; 1:rgb666 dithering; 2:rgb656 dithering
    lcd_io_phase        = <0x0000>;
    lcd_gamma_en        = <0>;
    lcd_bright_curve_en = <0>;
    lcd_cmap_en         = <0>;
    deu_mode            = <0>;
    lcdgamma4iep        = <22>;
    smart_color         = <90>;

    # Part 5
    pinctrl-0 = <&rgb18_pins_a>;
    pinctrl-1 = <&rgb18_pins_b>;
};
```

**Part 1**

This section sets the panel's pixel resolution and physical dimensions, all of which can be found in the vendor datasheet. Round fractional millimeter values to the nearest integer.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-15-03-58-image.png)

**Part 2**

This section configures backlight properties using PWM for dynamic brightness adjustment. From the schematic, `LCD-PWM` connects to PWM9, so set `lcd_pwm_ch = <9>;`.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-15-26-15-image.png)

**Part 3**

This is the most critical section—whether the LCD lights up properly depends on these timing parameters.

Open the panel datasheet and locate the timing specification table:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-15-28-55-image.png)

(1) DCLK

First is DCLK. The datasheet lists a typical DCLK of 25 MHz, but setting `lcd_dclk_freq = <25>;` directly causes the actual frequency to become 48 MHz. When DCLK is below 48 MHz, it is divided down from a 288 MHz main clock. Because 25 MHz does not divide cleanly, the driver falls back to the next valid divider step—48 MHz—overclocking the panel.

Here is how the clock divider and resulting frequency are calculated:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-09-31-42-image.png)

At boot, when using an RGB panel, you will see log output similar to:

```c
disp 0, clk: pll(144000000),clk(144000000),dclk(24000000) dsi_rate(144000000)
     clk real:pll(288000000),clk(288000000),dclk(48000000) dsi_rate(0)
```

The SoC's LCD clock is derived by dividing down a PLL clock. The driver multiplies `dclk(24000000)` (24 MHz) by the multiplier factor `6` to request `pll(144000000)` (144 MHz). It requests the closest available PLL rate, which resolves to `real:pll(288000000)` (288 MHz). The divider is then computed as `(int)(real:pll / pll)` using integer division (truncated downward), yielding `288 MHz / 144 MHz = 2`. Dividing the actual PLL clock by the product of the divider and multiplier gives `288 MHz / (2 * 6) = 24 MHz`.

If we instead specify 25 MHz, `288 / (25 * 6) = 1.92`, which truncates to a divider of 1, resulting in `288 MHz / (1 * 6) = 48 MHz`.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-09-57-00-image.png)

Because the Display framework supports not only RGB panels but also MIPI-DSI, LVDS, and other interfaces—and different frequency ranges use different multipliers—the multiplier factor should not be modified arbitrarily.

The best approach here is simply to pick the closest valid DCLK value from the available divider steps:

| 1     | 2     | 3     | 4     | 5    | 6    | 7    |
| ----- | ----- | ----- | ----- | ---- | ---- | ---- |
| 48MHz | 24MHz | 16MHz | 12MHz | 8MHz | 6MHz | 4MHz |

For panels requiring more than 48 MHz, a different clock source is used with finer divider granularity, so this adjustment is unnecessary.

(2) HT (Hsync Total)

From the datasheet, HT is 816. Enter this value directly.

(3) HBP (Hsync Back Porch)

From the datasheet, HBP is 8. However, on Allwinner platforms `lcd_hbp` represents `HBP + HSPW`, so add HSPW: `8 + 4 = 12`.

(4) HSPW (Hsync Pulse Width)

From the datasheet, HSPW is 4. Enter this value directly.

(5) VT (Vsync Total)

From the datasheet, VT is 496. Enter this value directly.

(6) VBP (Vsync Back Porch)

From the datasheet, VBP is 8. Like HBP, Allwinner's `lcd_vbp` represents `VBP + VSPW`, so add VSPW: `8 + 4 = 12`.

(7) VSPW (Vsync Pulse Width)

From the datasheet, VSPW is 4. Enter this value directly.

Note that the datasheet also lists HFP (Hsync Front Porch) and VFP (Vsync Front Porch). These do not need to be entered, as the driver computes them automatically from total, back porch, pulse width, and active resolution.

**Part 4**

This section configures extended LCD features (color enhancement, gamma, dithering, etc.) according to the documentation.

**Part 5**

This section binds the two RGB pinctrl states created earlier. For GPIO and pinctrl details, refer to [GPIO - V853](https://v853.docs.aw-ol.com/soft/dev_gpio/).

#### Enabling the Kernel Driver

An RGB LCD that requires no initialization only needs `Video support for sunxi` enabled:

```c
Device Drivers > Graphics support > Frame buffer Devices > Video support for sunxi
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-28-10-28-57-image.png)

#### Testing the Display

Compile, package, and flash the firmware image.

First, run `ls /dev/` to verify that the `fb0` node is present:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-10-25-14-image.png)

Once `fb0` is confirmed, run a quick noise-pattern test:

```shell
cat /dev/urandom > /dev/fb0
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-10-27-41-image.png)

This command is expected to fail with `cat: write error: No space left on device`. Because `fb0` acts like a fixed-size framebuffer memory, writing stops with `No space left on device` once the buffer is full. If the command hangs or does not return that error, check the underlying display driver configuration.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-11-23-39-lQDPJxaKPiYuWRjNC9DND8CwpcNMHGHqtAsC45AxYwD3AA_4032_3024.jpg)

You can also run the built-in `colorbar` test:

```shell
echo 8 > /sys/class/disp/disp/attr/colorbar
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-11-00-03-lQDPJxaKQp1l66DNC9DND8CwF8sNc9VJWPQC45eC98AtAA_4032_3024.jpg)

And inspect display layer information, frame rate, and timing status via:

```shell
cat /sys/class/disp/disp/attr/sys
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-11-02-37-image.png)

### Adapting an RGB + SPI-Initialized Panel

Some RGB panels require initialization over SPI to configure gamma, brightness, operating mode, and other registers before RGB image data can be displayed.

#### Preparation

The board used in this example is the [YuzukiRuler Pro Portable Linux Ruler](https://oshwhub.com/gloomyghost/yuzukirulerpro), with the following hardware connections:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-11-45-image.png)

The panel is `TL032FWV01-I1440A`, driven by the ST7701S IC. The vendor provided three reference files:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-11-45-58-image.png)

**lcd.h**

Defines the panel timing parameters.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-37-26-image.png)

**TL032FWV01-I1440A_specification(3).pdf**

Defines the physical dimensions, resolution, and electrical specs.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-11-49-51-image.png)

**TL032FWV01-I1440A_ST7701S(SPI9bit+RGB16bit)G2.2_V1.0(1).INI**

Defines the SPI initialization sequence, where `W_C` means write command, `W_D` means write data, and `Delay` indicates a delay.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-11-55-52-image.png)

#### Writing the Panel Driver

Panels requiring initialization need a dedicated panel driver module.

For Kernel 4.9, panel drivers reside in:

```shell
lichee/linux-4.9/drivers/video/fbdev/sunxi/disp2/disp/lcd
```

For Kernel 5.4, panel drivers reside in:

```shell
lichee/linux-5.4/drivers/video/fbdev/sunxi/disp2/disp/lcd
```

**Starting from an Existing Driver**

Since this is an RGB + SPI panel, look for an existing driver with the same interface in the `lcd` directory. Here we start from `st7789v.c`, which uses bit-banged `spi` initialization:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-00-01-image.png)

SPI communication is implemented by bit-banging GPIOs rather than using a hardware SPI peripheral. This allows any available GPIOs to be used and released once initialization finishes.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-01-43-image.png)

Copy the `st7789v` driver files and rename them to `TL032FWV01`:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-05-37-image.png)

Replace all occurrences of `st7789v` in the source file with `TL032FWV01`:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-04-51-image.png)

Do not forget to update the header file as well:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-05-24-image.png)

**Configuring the Panel Driver**

The first section is `LCD_cfg_panel_info`, which generally requires no changes and can be kept as is:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-40-35-image.png)

The second section handles LCD power-on and power-off sequencing; keep the defaults:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-41-51-image.png)

The third section handles display enable/disable and backlight control; no modification is needed for this panel:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-42-40-image.png)

The fourth section implements software-emulated SPI. Update the timing and clock edges to match the ST7701S datasheet:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-51-24-image.png)

Specifically, add delays because the ST7701S SPI interface runs at a lower clock rate, and adjust the rising/falling clock edge sequence accordingly:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-47-38-image.png)

```c
//three line 9bit mode
static void TL032FWV01_spi_write_cmd(u32 value)
{
    int i;
    spi_cs_0;
    spi_sdi_0;
    spi_scl_0;
    sunxi_lcd_delay_us(10);
    spi_scl_1;
    for (i = 0; i < 8; i++) {
        sunxi_lcd_delay_us(10);
        if (value & 0x80)
            spi_sdi_1;
        else
            spi_sdi_0;
        spi_scl_0;
        sunxi_lcd_delay_us(10);
        spi_scl_1;
        value <<= 1;
    }
    sunxi_lcd_delay_us(10);
    spi_cs_1;
}

static void TL032FWV01_spi_write_data(u32 value)
{
    int i;
    spi_cs_0;
    spi_sdi_1;
    spi_scl_0;
    sunxi_lcd_delay_us(10);
    spi_scl_1;
    for (i = 0; i < 8; i++) {
        sunxi_lcd_delay_us(10);
        if (value & 0x80)
            spi_sdi_1;
        else
            spi_sdi_0;
        value <<= 1;
        sunxi_lcd_delay_us(10);
        spi_scl_0;
        spi_scl_1;
    }
    sunxi_lcd_delay_us(10);
    spi_cs_1;
}
```

The `SPI` pin macros are defined at the top of the driver, where indices `1`, `2`, and `3` in `sunxi_lcd_gpio_set_value` map to `lcd_gpio_1`, `lcd_gpio_2`, and `lcd_gpio_3` in the Device Tree.

For example, if the Device Tree sets `lcd_gpio_1 = <&pio PG 13 GPIO_ACTIVE_HIGH>;` (meaning `PG13` defaults high at power-on), then `sunxi_lcd_gpio_set_value(0, 1, 1)` drives `PG13` high and `sunxi_lcd_gpio_set_value(0, 1, 0)` drives `PG13` low.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-09-08-image.png)

The fifth section contains the panel init/exit callbacks. The template driver reads panel ID registers during init, which we do not need here and can remove, leaving `LCD_panel_init` to call the SPI initialization routine:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-12-56-14-image.png)

```c
static void LCD_panel_init(u32 sel)
{
    lcd_panel_TL032FWV01_init();
    return;
}

static void LCD_panel_exit(u32 sel)
{
    return;
}
```

Next is the most important part: translating the vendor's SPI initialization sequence line by line into `lcd_panel_TL032FWV01_init`:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-01-36-image.png)

```c
static void lcd_panel_TL032FWV01_init(void)
{
    sunxi_lcd_delay_ms(100);

    TL032FWV01_spi_write_cmd(0xFF);
    TL032FWV01_spi_write_data(0x77);
    TL032FWV01_spi_write_data(0x01);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x13);

    TL032FWV01_spi_write_cmd(0xEF);
    TL032FWV01_spi_write_data(0x08);

    TL032FWV01_spi_write_cmd(0xFF);
    TL032FWV01_spi_write_data(0x77);
    TL032FWV01_spi_write_data(0x01);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x10);

    TL032FWV01_spi_write_cmd(0xC0);
    TL032FWV01_spi_write_data(0xE5);
    TL032FWV01_spi_write_data(0x02);

    TL032FWV01_spi_write_cmd(0xC1);
    TL032FWV01_spi_write_data(0x0C);
    TL032FWV01_spi_write_data(0x0A);

    TL032FWV01_spi_write_cmd(0xC2);
    TL032FWV01_spi_write_data(0x07);
    TL032FWV01_spi_write_data(0x0F);

    TL032FWV01_spi_write_cmd(0xC3);
    TL032FWV01_spi_write_data(0x02);

    TL032FWV01_spi_write_cmd(0xCD);
    TL032FWV01_spi_write_data(0x08);

    TL032FWV01_spi_write_cmd(0xB0);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x08);
    TL032FWV01_spi_write_data(0x51);
    TL032FWV01_spi_write_data(0x0D);
    TL032FWV01_spi_write_data(0xCE);
    TL032FWV01_spi_write_data(0x06);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x08);
    TL032FWV01_spi_write_data(0x08);
    TL032FWV01_spi_write_data(0x1D);
    TL032FWV01_spi_write_data(0x02);
    TL032FWV01_spi_write_data(0xD0);
    TL032FWV01_spi_write_data(0x0F);
    TL032FWV01_spi_write_data(0x6F);
    TL032FWV01_spi_write_data(0x36);
    TL032FWV01_spi_write_data(0x3F);

    TL032FWV01_spi_write_cmd(0xB1);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x10);
    TL032FWV01_spi_write_data(0x4F);
    TL032FWV01_spi_write_data(0x0C);
    TL032FWV01_spi_write_data(0x11);
    TL032FWV01_spi_write_data(0x05);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x07);
    TL032FWV01_spi_write_data(0x07);
    TL032FWV01_spi_write_data(0x1F);
    TL032FWV01_spi_write_data(0x05);
    TL032FWV01_spi_write_data(0xD3);
    TL032FWV01_spi_write_data(0x11);
    TL032FWV01_spi_write_data(0x6E);
    TL032FWV01_spi_write_data(0x34);
    TL032FWV01_spi_write_data(0x3F);

    TL032FWV01_spi_write_cmd(0xFF);
    TL032FWV01_spi_write_data(0x77);
    TL032FWV01_spi_write_data(0x01);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x11);

    TL032FWV01_spi_write_cmd(0xB0);
    TL032FWV01_spi_write_data(0x4D);

    TL032FWV01_spi_write_cmd(0xB1);
    TL032FWV01_spi_write_data(0x1C);

    TL032FWV01_spi_write_cmd(0xB2);
    TL032FWV01_spi_write_data(0x87);

    TL032FWV01_spi_write_cmd(0xB3);
    TL032FWV01_spi_write_data(0x80);

    TL032FWV01_spi_write_cmd(0xB5);
    TL032FWV01_spi_write_data(0x47);

    TL032FWV01_spi_write_cmd(0xB7);
    TL032FWV01_spi_write_data(0x85);

    TL032FWV01_spi_write_cmd(0xB8);
    TL032FWV01_spi_write_data(0x21);

    TL032FWV01_spi_write_cmd(0xB9);
    TL032FWV01_spi_write_data(0x10);

    TL032FWV01_spi_write_cmd(0xC1);
    TL032FWV01_spi_write_data(0x78);

    TL032FWV01_spi_write_cmd(0xC2);
    TL032FWV01_spi_write_data(0x78);

    TL032FWV01_spi_write_cmd(0xD0);
    TL032FWV01_spi_write_data(0x88);

    sunxi_lcd_delay_ms(100);

    TL032FWV01_spi_write_cmd(0xE0);
    TL032FWV01_spi_write_data(0x80);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x02);

    TL032FWV01_spi_write_cmd(0xE1);
    TL032FWV01_spi_write_data(0x04);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x05);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x60);
    TL032FWV01_spi_write_data(0x60);

    TL032FWV01_spi_write_cmd(0xE2);
    TL032FWV01_spi_write_data(0x30);
    TL032FWV01_spi_write_data(0x30);
    TL032FWV01_spi_write_data(0x60);
    TL032FWV01_spi_write_data(0x60);
    TL032FWV01_spi_write_data(0x3C);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x3D);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);

    TL032FWV01_spi_write_cmd(0xE3);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x33);
    TL032FWV01_spi_write_data(0x33);

    TL032FWV01_spi_write_cmd(0xE4);
    TL032FWV01_spi_write_data(0x44);
    TL032FWV01_spi_write_data(0x44);

    TL032FWV01_spi_write_cmd(0xE5);
    TL032FWV01_spi_write_data(0x06);
    TL032FWV01_spi_write_data(0x3E);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x08);
    TL032FWV01_spi_write_data(0x40);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x0A);
    TL032FWV01_spi_write_data(0x42);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x0C);
    TL032FWV01_spi_write_data(0x44);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0xA0);

    TL032FWV01_spi_write_cmd(0xE6);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x33);
    TL032FWV01_spi_write_data(0x33);

    TL032FWV01_spi_write_cmd(0xE7);
    TL032FWV01_spi_write_data(0x44);
    TL032FWV01_spi_write_data(0x44);

    TL032FWV01_spi_write_cmd(0xE8);
    TL032FWV01_spi_write_data(0x07);
    TL032FWV01_spi_write_data(0x3F);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x09);
    TL032FWV01_spi_write_data(0x41);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x0B);
    TL032FWV01_spi_write_data(0x43);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0x0D);
    TL032FWV01_spi_write_data(0x45);
    TL032FWV01_spi_write_data(0xA0);
    TL032FWV01_spi_write_data(0xA0);

    TL032FWV01_spi_write_cmd(0xEB);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x01);
    TL032FWV01_spi_write_data(0x4E);
    TL032FWV01_spi_write_data(0x4E);
    TL032FWV01_spi_write_data(0xEE);
    TL032FWV01_spi_write_data(0x44);
    TL032FWV01_spi_write_data(0x00);

    TL032FWV01_spi_write_cmd(0xED);
    TL032FWV01_spi_write_data(0xFF);
    TL032FWV01_spi_write_data(0xFF);
    TL032FWV01_spi_write_data(0x04);
    TL032FWV01_spi_write_data(0x56);
    TL032FWV01_spi_write_data(0x72);
    TL032FWV01_spi_write_data(0xFF);
    TL032FWV01_spi_write_data(0xFF);
    TL032FWV01_spi_write_data(0xFF);
    TL032FWV01_spi_write_data(0xFF);
    TL032FWV01_spi_write_data(0xFF);
    TL032FWV01_spi_write_data(0xFF);
    TL032FWV01_spi_write_data(0x27);
    TL032FWV01_spi_write_data(0x65);
    TL032FWV01_spi_write_data(0x40);
    TL032FWV01_spi_write_data(0xFF);
    TL032FWV01_spi_write_data(0xFF);

    TL032FWV01_spi_write_cmd(0xEF);
    TL032FWV01_spi_write_data(0x10);
    TL032FWV01_spi_write_data(0x0D);
    TL032FWV01_spi_write_data(0x04);
    TL032FWV01_spi_write_data(0x08);
    TL032FWV01_spi_write_data(0x3F);
    TL032FWV01_spi_write_data(0x1F);

    TL032FWV01_spi_write_cmd(0xFF);
    TL032FWV01_spi_write_data(0x77);
    TL032FWV01_spi_write_data(0x01);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x13);

    TL032FWV01_spi_write_cmd(0xE8);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x0E);

    TL032FWV01_spi_write_cmd(0xFF);
    TL032FWV01_spi_write_data(0x77);
    TL032FWV01_spi_write_data(0x01);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);

    TL032FWV01_spi_write_cmd(0x11);

    sunxi_lcd_delay_ms(120);

    TL032FWV01_spi_write_cmd(0xFF);
    TL032FWV01_spi_write_data(0x77);
    TL032FWV01_spi_write_data(0x01);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x13);

    TL032FWV01_spi_write_cmd(0xE8);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x0C);

    sunxi_lcd_delay_ms(10);

    TL032FWV01_spi_write_cmd(0xE8);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);

    TL032FWV01_spi_write_cmd(0xFF);
    TL032FWV01_spi_write_data(0x77);
    TL032FWV01_spi_write_data(0x01);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);
    TL032FWV01_spi_write_data(0x00);

    TL032FWV01_spi_write_cmd(0x3A);
    TL032FWV01_spi_write_data(0x66);

    TL032FWV01_spi_write_cmd(0x36);
    TL032FWV01_spi_write_data(0x00);

    TL032FWV01_spi_write_cmd(0x35);
    TL032FWV01_spi_write_data(0x00);

    TL032FWV01_spi_write_cmd(0x29);
    return;
}
```

The final section defines custom user operations and the `struct __lcd_panel` descriptor. Leave the user operations empty if none are required, and update the struct fields to match the new driver name:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-02-41-image.png)

**Registering the Panel Driver in the Kernel**

Once the driver file is ready, register it with the kernel build system.

Open the `Kconfig` file in the panel driver directory:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-06-06-image.png)

Add a new Kconfig entry named `LCD_SUPPORT_TL032FWV01`:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-17-36-image.png)

```makefile
config LCD_SUPPORT_TL032FWV01
    bool "LCD support TL032FWV01 panel"
    default n
    ---help---
        If you want to support TL032FWV01 panel for display driver, select it.
```

In the same directory, edit `panel.c` and `panel.h`. In `panel.c`, add the panel pointer guarded by `#ifdef` so the driver is only linked when enabled. Ensure the identifier matches the declaration in the header file:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-21-57-image.png)

```c
#ifdef CONFIG_LCD_SUPPORT_TL032FWV01
    &TL032FWV01_panel,
#endif
```

In `panel.h`, add the corresponding `extern` declaration:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-24-13-image.png)

```c
#ifdef CONFIG_LCD_SUPPORT_TL032FWV01
extern struct __lcd_panel TL032FWV01_panel;
#endif
```

Finally, open the `Makefile` in the parent directory and add the build rule:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-25-57-image.png)

```makefile
disp-$(CONFIG_LCD_SUPPORT_TL032FWV01) += lcd/TL032FWV01.o
```

The panel driver is now integrated into the kernel.

**Kernel Configuration**

Run `make kernel_menuconfig`, navigate to `Device Drivers > Graphics support > Frame buffer Devices > Video support for sunxi > LCD panels select`, and select the newly added panel:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-29-35-image.png)

During compilation, verify from the build log that the driver object is compiled:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-33-40-image.png)

#### Device Tree Configuration

First, add the `rgb18_pins` pinmux nodes under `&pio` for the LCD pins:

```c
rgb18_pins_a: rgb18@0 {
    pins = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", \
        "PD6", "PD7", "PD8", "PD9", "PD10", "PD11", \
        "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", \
        "PD18", "PD19", "PD20", "PD21";
    function = "lcd0";
    drive-strength = <30>;
    bias-disable;
};

rgb18_pins_b: rgb18@1 {
    pins = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", \
        "PD6", "PD7", "PD8", "PD9", "PD10", "PD11", \
        "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", \
        "PD18", "PD19", "PD20", "PD21";
    function = "io_disabled";
    bias-disable;
};
```

Fill in `&lcd0` using the timing parameters from the vendor datasheet. Make sure `lcd_driver_name` matches `.name = "TL032FWV01"` in the driver:

![](</images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-42-40-1659937356(1).png>)

#### Testing the Display

Once flashed and booted, the display lights up automatically:

![fa478e70-0bbb-47b9-850d-3304c7e9330b-771C24FE75B3C393F7290ED173626211.png](/images/post/2022-08-08-tina-linux-lcd-adaptation/1658563661740-fa478e70-0bbb-47b9-850d-3304c7e9330b-771c24fe75b3c393f7290ed173626211-resized.png)

### Adapting a MIPI DSI Panel

Adapting a MIPI DSI panel is straightforward—it only requires timing parameters and an initialization table. Some MIPI panels (such as OLED panels) include additional features like DCS backlight dimming that must be implemented in the driver, which are omitted here as we only cover basic panel bring-up.

The target board is the [Yuzuki RV Router (D1s-based Side Router with Display)](https://oshwhub.com/gloomyghost/yuzuki-rv-router), paired with the `D310T9362V1` 2-lane MIPI DSI panel. The hardware connections are shown below:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-17-22-image.png)

#### Preparation

Request the panel documentation from the vendor. The provided files are:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-33-46-image.png)

This includes a datasheet and an initialization code file.

From the datasheet, the panel uses the ST7701S driver IC with a resolution of 800x320:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-28-02-image.png)

The initialization code defines the MIPI timing, brightness, gamma curves, and register configuration:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-34-57-image.png)

#### Writing the Panel Driver

Since this is a MIPI DSI panel based on ST7701S, use `ST7701s.c` as the starting point. Copy the driver files, rename them to `d310t9362v1`, and globally replace `st7701s` with `d310t9362v1`:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-42-39-image.png)

Next, edit `d310t9362v1.c`. Only the sections that require modification are shown below; leave the remaining sections unchanged.

**(1) Power-On / Power-Off Sequence**

Configure the power-on and reset sequence according to the datasheet. The ST7701S takes relatively long to initialize, so appropriate delays are required:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-01-41-image.png)

```c
static s32 lcd_open_flow(u32 sel)
{
    LCD_OPEN_FUNC(sel, lcd_power_on, 10);
    LCD_OPEN_FUNC(sel, lcd_panel_init, 120);
    LCD_OPEN_FUNC(sel, sunxi_lcd_tcon_enable, 120);
    LCD_OPEN_FUNC(sel, lcd_bl_open, 0);
    return 0;
}

static s32 lcd_close_flow(u32 sel)
{
    LCD_CLOSE_FUNC(sel, lcd_bl_close, 0);
    LCD_CLOSE_FUNC(sel, sunxi_lcd_tcon_disable, 0);
    LCD_CLOSE_FUNC(sel, lcd_panel_exit, 200);
    LCD_CLOSE_FUNC(sel, lcd_power_off, 500);
    return 0;
}

static void lcd_power_on(u32 sel)
{
    sunxi_lcd_pin_cfg(sel, 1);
    sunxi_lcd_delay_ms(50);
    panel_reset(sel, 1);
    sunxi_lcd_delay_ms(5);
    panel_reset(sel, 0);
    sunxi_lcd_delay_ms(10);
    panel_reset(sel, 1);
    sunxi_lcd_delay_ms(120);
}

static void lcd_power_off(u32 sel)
{
    sunxi_lcd_pin_cfg(sel, 0);
    sunxi_lcd_delay_ms(20);
    panel_reset(sel, 0);
    sunxi_lcd_delay_ms(5);
}
```

**(2) Panel Initialization Table**

This is the most important part. First, ensure two sentinel values **not used as real panel commands** are defined for `REGFLAG_DELAY` and `REGFLAG_END_OF_TABLE`.

Then write the initialization table based on the vendor's initialization sequence:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-37-06-image.png)

Unlike the SPI driver where commands could be copied line by line, each DSI write command (or delay) must be grouped into a single `LCM_setting_table` entry corresponding to the vendor sequence:

(1) Command with no data payload:

```c
{DSICMDCMD,0x01},  -----> {0x01, 1, {0x00}},
```

(2) Command with data bytes:

```c
{DSICMD_CMD,0xFF},
{DSICMD_DATA,0x77},
{DSICMD_DATA,0x01},
{DSICMD_DATA,0x00}, -----> {0xFF, 5, {0x77, 0x01, 0x00, 0x00, 0x11}},
{DSICMD_DATA,0x00},
{DSICMD_DATA,0x11},
```

Each entry follows the format:

```c
{0xFF,    5,         {0x77,      0x01, 0x00, 0x00, 0x11}},
^ Cmd     ^ Data cnt ^ 1st data  ^ 2nd data ...
```

(3) Delay:

```c
{CMDDELAY_MS,120}, -----> {REGFLAG_DELAY, REGFLAG_DELAY, {120}},
```

The converted initialization table is as follows:

```c
static struct LCM_setting_table lcm_initialization_setting[] = {
    {0x01, 1, {0x00} },
    {REGFLAG_DELAY, REGFLAG_DELAY, {120} },

    {0x11, 1, {0x00} },
    {REGFLAG_DELAY, REGFLAG_DELAY, {120} },

    {0xff, 5, {0x77, 0x01, 0x00, 0x00, 0x11} },
    {0xd1, 1, {0x11} },
    {0x55, 1, {0xb0} },

    {0xff, 5, {0x77, 0x01, 0x00, 0x00, 0x10} },
    {0xc0, 2, {0x63, 0x00} }, // SCNL = (0x63 + 1) * 8 = 800
    {0xc1, 2, {0x09, 0x02} }, // VFB=0x09  VBF=0x02
    {0xc2, 2, {0x37, 0x08} }, // PCLK= 512 + (0x08 * 16) = 640

    {0xc7, 1, {0x00} }, // x-dir  rotate 0 : 0x00     rotate 180 :0x04

    {0xcc, 1, {0x38} },

    {0xb0, 16, {0x00, 0x11, 0x19, 0x0c, 0x10, 0x06, 0x07, 0x0a, 0x09, 0x22,
           0x04, 0x10, 0x0e, 0x28, 0x30, 0x1c} },

    {0xb1, 16, {0x00, 0x12, 0x19, 0x0d, 0x10, 0x04, 0x06, 0x07, 0x08, 0x23,
            0x04, 0x12, 0x11, 0x28, 0x30, 0x1c} },

    {0xff, 5, {0x77, 0x01, 0x00, 0x00, 0x11} }, //  enable  bk fun of  command 2  BK1
    {0xb0, 1, {0x4d} },
    {0xb1, 1, {0x5b} }, // 0x56  0x4a  0x5b
    {0xb2, 1, {0x07} },
    {0xb3, 1, {0x80} },
    {0xb5, 1, {0x47} },
    {0xb7, 1, {0x8a} },
    {0xb8, 1, {0x21} },
    {0xc1, 1, {0x78} },
    {0xc2, 1, {0x78} },
    {0xd0, 1, {0x88} },
    {REGFLAG_DELAY, REGFLAG_DELAY, {100} },

    {0xe0, 3, {0x00, 0x00, 0x02} },
    {0xe1, 11, {0x01, 0xa0, 0x03, 0xa0, 0x02, 0xa0, 0x04, 0xa0, 0x00, 0x44,
            0x44} },
    {0xe2, 12, {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00} },
    {0xe3, 4, {0x00, 0x00, 0x33, 0x33} },
    {0xe4, 2, {0x44, 0x44} },
    {0xe5, 16, {0x01, 0x26, 0xa0, 0xa0, 0x03, 0x28, 0xa0, 0xa0, 0x05, 0x2a,
            0xa0, 0xa0, 0x07, 0x2c, 0xa0, 0xa0} },
    {0xe6, 4, {0x00, 0x00, 0x33, 0x33} },
    {0xe7, 2, {0x44, 0x44} },
    {0xe8, 16, {0x02, 0x26, 0xa0, 0xa0, 0x04, 0x28, 0xa0, 0xa0, 0x06, 0x2a,
            0xa0, 0xa0, 0x08, 0x2c, 0xa0, 0xa0} },
    {0xeb, 7, {0x00, 0x01, 0xe4, 0xe4, 0x44, 0x00, 0x40} },
    {0xed, 16, {0xff, 0xf7, 0x65, 0x4f, 0x0b, 0xa1, 0xcf, 0xff, 0xff, 0xfc,
            0x1a, 0xb0, 0xf4, 0x56, 0x7f, 0xff} },

    {0xff, 5, {0x77, 0x01, 0x00, 0x00, 0x00} },
    {0x36, 1, {0x00} }, // U&D  Y-DIR  rotate 0: 0x00 : rotate 180 :0x10
    {0x3a, 1, {0x55} },
    {0x29, 1, {0x00} },
    {REGFLAG_END_OF_TABLE, REGFLAG_END_OF_TABLE, {} }
};
```

**(3) Panel Init and Exit Functions**

No changes are required here; keep the defaults:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-16-04-image.png)

**(4) Panel Descriptor Definition**

Defines the user operations and panel name:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-17-14-image.png)

**Registering the Panel Driver in the Kernel**

As before, edit `Kconfig` in the panel driver directory to add an entry:

```c
config LCD_SUPPORT_D310T9362V1
    bool "LCD support D310T9362V1 panel"
    default n
    ---help---
        If you want to support D310T9362V1 panel for display driver, select it.
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-20-41-image.png)

Edit `panel.c` in the same directory to add the panel struct pointer:

```c
#ifdef CONFIG_LCD_SUPPORT_D310T9362V1
    &d310t9362v1_panel,
#endif
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-35-39-image.png)

Edit `panel.h` in the same directory to declare the panel struct:

```c
#ifdef CONFIG_LCD_SUPPORT_D310T9362V1
extern struct __lcd_panel d310t9362v1_panel;
#endif
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-23-42-image.png)

Edit `Makefile` in the parent directory to add the compilation rule:

```makefile
disp-$(CONFIG_LCD_SUPPORT_D310T9362V1) += lcd/d310t9362v1.o
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-25-14-image.png)

**Kernel Configuration**

Run `make kernel_menuconfig`, navigate to `Device Drivers > Graphics support > Frame buffer Devices > Video support for sunxi > LCD panels select`, and select the panel:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-28-49-image.png)

Verify during compilation that the driver is built:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-39-10-image.png)

#### Device Tree Configuration

First, add the `dsi2lane_pins` pinctrl nodes under `&pio` for the DSI pins:

```c
dsi2lane_pins_a: dsi2lane@0 {
    pins = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5";
    function = "dsi";
    drive-strength = <30>;
    bias-disable;
};

dsi2lane_pins_b: dsi2lane@1 {
    pins = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5";
    function = "io_disabled";
    bias-disable;
};
```

Populate `&lcd0` using the vendor timing parameters, ensuring `lcd_driver_name` matches `.name = "d310t9362v1"` in the driver:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-34-56-image.png)

```c
&lcd0 {
    lcd_used            = <1>;

    lcd_driver_name     = "d310t9362v1";
    lcd_backlight       = <50>;
    lcd_if              = <4>;

    lcd_x               = <480>;
    lcd_y               = <800>;
    lcd_width           = <40>;
    lcd_height          = <67>;

    lcd_pwm_used        = <1>;
    lcd_pwm_ch          = <2>;
    lcd_pwm_freq        = <1000>;
    lcd_pwm_pol         = <0>;
    lcd_pwm_max_limit   = <255>;

    lcd_dclk_freq       = <34>;
    lcd_hbp             = <120>;
    lcd_ht              = <624>;
    lcd_hspw            = <48>;
    lcd_vbp             = <28>;
    lcd_vt              = <908>;
    lcd_vspw            = <12>;

    lcd_dsi_if          = <0>;
    lcd_dsi_lane        = <2>;

    deu_mode            = <0>;
    lcdgamma4iep        = <22>;
    smart_color         = <90>;

    lcd_gpio_0 =  <&pio PD 9 GPIO_ACTIVE_HIGH>;
    pinctrl-0 = <&dsi2lane_pins_a>;
    pinctrl-1 = <&dsi2lane_pins_b>;
};
```

#### Testing the Display

The panel lights up on boot. The last section of this guide explains how to display the Linux console on the screen.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/UF7yMsL2GG5TRmLEoX08pLsfSj1ab2hVOCwrlMMb.jpeg)

## Porting the Panel Driver to U-Boot

U-Boot requires minor type adjustments to the panel driver. Using the `TL032FWV01` driver ported above as an example, here is how to port a Linux panel driver to U-Boot. Locate the U-Boot panel driver directory:

```shell
brandy-2.0/u-boot-2018/drivers/video/sunxi/disp2/disp/lcd
```

Copy the verified Linux panel driver files into this U-Boot directory:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-51-15-image.png)

### Modifying Driver Source Code

In the header file `TL032FWV01.h`, change:

```c
extern struct __lcd_panel_t TL032FWV01_panel;
```

to:

```c
extern __lcd_panel_t TL032FWV01_panel;
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-52-39-image.png)

In the source file `TL032FWV01.c`, change:

```c
static void LCD_cfg_panel_info(struct panel_extend_para *info)
```

to:

```c
static void LCD_cfg_panel_info(panel_extend_para *info)
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-54-56-image.png)

At the end of the source file, change:

```c
struct __lcd_panel TL032FWV01_panel = {
```

to:

```c
__lcd_panel_t TL032FWV01_panel = {
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-56-02-image.png)

### Adding U-Boot Build Entries

Open `Kconfig` in the same panel driver directory and add the entry:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-57-54-image.png)

```c
config LCD_SUPPORT_TL032FWV01
    bool "LCD support TL032FWV01 panel"
    default n
    ---help---
        If you want to support TL032FWV01 panel for display driver, select it.
```

Open `panel.c` in the same directory and add the panel pointer:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-13-59-03-image.png)

```c
#ifdef CONFIG_LCD_SUPPORT_TL032FWV01
    &TL032FWV01_panel,
#endif
```

Open `panel.h` in the same directory and add the `extern` declaration:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-00-11-image.png)

```c
#ifdef CONFIG_LCD_SUPPORT_TL032FWV01
extern __lcd_panel_t TL032FWV01_panel;
#endif
```

Open `Makefile` in the parent directory and add the build target:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-01-48-image.png)

```makefile
disp-$(CONFIG_LCD_SUPPORT_TL032FWV01) += lcd/TL032FWV01.o
```

### Enabling the Panel Driver

Open the U-Boot `defconfig` file and add:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-03-40-image.png)

```c
CONFIG_LCD_SUPPORT_TL032FWV01=y
```

### Configuring the U-Boot Device Tree

Open the project's `uboot-board.dts` and apply the same LCD and pinctrl configuration used in Linux:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-05-16-image.png)

### Compiling and Testing

Run `muboot` to build U-Boot and confirm the driver compiles cleanly:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-14-08-32-image.png)

## Boot Logo

The boot logo is displayed by U-Boot, so U-Boot's display driver must be enabled and configured.

First, verify that the display driver is enabled in U-Boot's defconfig:

```c
brandy-2.0/u-boot-2018/configs/sun8iw21p1_defconfig
```

Uncomment `CONFIG_DISP2_SUNXI=y`:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-11-24-27-image.png)

Then update U-Boot's Device Tree in the same way as the kernel Device Tree:

```c
device/config/chips/v853/configs/vision/uboot-board.dts
```

```c
&pio {
    rgb18_pins_a: rgb18@0 {
        allwinner,pins = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "PD8", "PD9", \
        "PD10", "PD11", "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", "PD18", "PD19", \
        "PD20", "PD21";
        allwinner,pname = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "PD8", "PD9", \
        "PD10", "PD11", "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", "PD18", "PD19", \
        "PD20", "PD21";
        allwinner,function = "lcd";
        allwinner,muxsel = <2>;
        allwinner,drive = <3>;
        allwinner,pull = <0>;
    };

    rgb18_pins_b: rgb18@1 {
        allwinner,pins = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "PD8", "PD9", \
        "PD10", "PD11", "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", "PD18", "PD19", \
        "PD20", "PD21";
        allwinner,pname = "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "PD8", "PD9", \
        "PD10", "PD11", "PD12", "PD13", "PD14", "PD15", "PD16", "PD17", "PD18", "PD19", \
        "PD20", "PD21";
        allwinner,function = "rgb18_suspend";
        allwinner,muxsel = <0xf>;
        allwinner,drive = <1>;
        allwinner,pull = <0>;
    };
};

&lcd0 {
    lcd_used            = <1>;

    lcd_driver_name     = "default_lcd";
    lcd_if              = <0>;
    lcd_x               = <800>;
    lcd_y               = <480>;
    lcd_width           = <108>;
    lcd_height          = <64>;
    lcd_dclk_freq       = <24>;

    lcd_pwm_used        = <1>;
    lcd_pwm_ch          = <9>;
    lcd_pwm_freq        = <50000>;
    lcd_pwm_pol         = <0>;
    lcd_pwm_max_limit   = <255>;

    lcd_ht              = <816>;
    lcd_hbp             = <12>;
    lcd_hspw            = <4>;
    lcd_vt              = <496>;
    lcd_vbp             = <12>;
    lcd_vspw            = <4>;

    lcd_lvds_if         = <0>;
    lcd_lvds_colordepth = <1>;
    lcd_lvds_mode       = <0>;
    lcd_frm             = <0>;
    lcd_io_phase        = <0x0000>;
    lcd_gamma_en        = <0>;
    lcd_bright_curve_en = <0>;
    lcd_cmap_en         = <0>;

    deu_mode            = <0>;
    lcdgamma4iep        = <22>;
    smart_color         = <90>;
    pinctrl-0 = <&rgb18_pins_a>;
    pinctrl-1 = <&rgb18_pins_b>;
};
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-11-27-31-lQDPJxaKRoT30BzNC9DND8CwVUte5NSrp4sC453oqMDNAA_4032_3024.jpg)

### Replacing the Boot Logo Image

To customize the boot logo, replace the logo file at the corresponding path:

**For Tina Linux 4.0 (chips prior to V853, such as D1 and D1s)**

```c
device/config/chips/d1-h/configs/nezha/configs
```

**For Tina Linux 5.0 (V853 and later chips)**

```c
openwrt/target/v853/v853-common/boot-resource/boot-resource/bootlogo.bmp
```

Keep the image size modest to avoid slow loading; the file must be a 24-bit depth BMP image.

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-13-41-48-image.png)

Repackage and flash the image—replacing `bootlogo.bmp` does not require recompiling:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-07-29-13-41-27-lQDPJxaKWSobpBjNA-jNBTawhNYaqC5x2kkC47x1HcAyAA_1334_1000.jpg)

## Displaying the Console on the Screen

**This section applies only to Kernel 5.4 and is not applicable to Kernel 4.9.**

Linux includes the `FBCON` driver, allowing the system console to be rendered directly on the LCD screen.

### Configuring Kernel Options

Run `make kernel_menuconfig` and enable the following options:

(1) Enable Virtual Terminal (TTY):

```c
Device Drivers > Character devices
    [*]   Virtual terminal
```

(2) Enable FBCON:

```c
Device Drivers > Graphics support > Console display driver support
    [*] VGA text console
    [*] Framebuffer Console support
```

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-45-35-image.png)

(3) Configure the boot `console` parameter:

Open `env.cfg` in the project directory and add `console=tty0` before `console=${console}` in the corresponding `setargs` entry (`setargs_mmc` for MMC boot, `setargs_nand` for NAND boot, etc.):

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/2022-08-08-15-48-04-image.png)

The console will now appear on the LCD upon boot:

![](/images/post/2022-08-08-tina-linux-lcd-adaptation/UF7yMsL2GG5TRmLEoX08pLsfSj1ab2hVOCwrlMMb.jpeg)
