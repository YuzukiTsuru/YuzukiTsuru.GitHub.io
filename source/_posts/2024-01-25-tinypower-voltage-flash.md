---
title: 'TinyPower Voltage Flashing'
tags: [Hardware, SoC]
date: 2024-01-25 00:00:00
---

TinyPower is an AXP-series power module. AXP-series PMUs support configuring voltages over I2C, as well as setting the default boot voltage by flashing eFUSE.

## Flashing Firmware to the AXP Prog Programmer

Prerequisites:

- STM32 ST-LINK Utility v4.1.0 setup.exe

- ST-Link
- AXP Prog

First, connect to the AXP Prog using DuPont jumper wires:

![EB51A6BB224FAA5CB867514BAD9F83B1](../images/post/2024-01-25-tinypower-voltage-flash/EB51A6BB224FAA5CB867514BAD9F83B1.png)

Open STM32 ST-LINK Utility and connect to the programmer:

![image-20240125194132503](../images/post/2024-01-25-tinypower-voltage-flash/image-20240125194132503.png)

Open the firmware file:

![image-20240125194149079](../images/post/2024-01-25-tinypower-voltage-flash/image-20240125194149079.png)

Start flashing:

![image-20240125194204956](../images/post/2024-01-25-tinypower-voltage-flash/image-20240125194204956.png)

Once flashing is complete, plug in the USB cable and a new device will be detected:

![image-20240125194253359](../images/post/2024-01-25-tinypower-voltage-flash/image-20240125194253359.png)
