---
title: 'Allwinner D1s MangoPi: Blinking an LED Without Documentation'
tags: [Linux, Embedded, RISC-V]
date: 2021-12-14 00:00:00
---

## Preparation

- `20211210_rgb800480_uart3.img` image file
- `adb`
- 1x schematic

## Flashing the SD Card

Open PhoenixCard, select the firmware, choose Boot Card, and flash it.

![image](/images/post/2021-12-14-allwinner-d1s-mangopi-led/1.jpg)

Flashing complete.

![image](/images/post/2021-12-14-allwinner-d1s-mangopi-led/2.jpg)

## Starting TTY

Insert the SD card, connect to the PC, and start `adb`:

```
adb shell
```

That opens the TTY shell.

![image](/images/post/2021-12-14-allwinner-d1s-mangopi-led/4.jpg)

## Checking the Schematic

According to the schematic, the target LED is connected to `PD22`.

![image](/images/post/2021-12-14-allwinner-d1s-mangopi-led/5.jpg)

## Blinking the LED

First, check which GPIO number `PD22` maps to:

```
cat /sys/kernel/debug/pinctrl/2000000.pinctrl/pinmux-pins
```

![image](/images/post/2021-12-14-allwinner-d1s-mangopi-led/6.jpg)

It is pin 118. Export this pin:

```
echo 118 > /sys/class/gpio/export
```

Toggle the LED:

```
cd /sys/class/gpio/gpio118

echo out > direction
echo 1 > value  # LED off
echo 0 > value  # LED on
```

The LED lit up, completing the bring-up.

![image](/images/post/2021-12-14-allwinner-d1s-mangopi-led/7.jpg)

Done for now.
