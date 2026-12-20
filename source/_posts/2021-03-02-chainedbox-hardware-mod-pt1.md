---
title: 'Chainedbox Hardware Mod & Custom OS Build (Part 1): Teardown and UART'
tags: [Linux, NAS]
date: 2021-03-02 00:00:00
---

First, disassemble the unit to obtain the mainboard.

Front view (heatsink shroud removed and replaced with temporary heatsinks):

![IMG_0862(20210302-150435)](</images/post/2021-03-02-chainedbox-hardware-mod-pt1/IMG_0862(20210302-150435).JPG>)

Back view:

![IMG_0863(20210302-150437)](</images/post/2021-03-02-chainedbox-hardware-mod-pt1/IMG_0863(20210302-150437).JPG>)

Dual DDR3 pads are visible on the back of the mainboard. Referring to the memory chip on the front, `K4B4G1646E-BCMA` is a Samsung single 4 Gbit (512 MB) DDR3 chip.

![IMG_0861](/images/post/2021-03-02-chainedbox-hardware-mod-pt1/IMG_0861.JPG)

The bridge chip is `GL3321G`, a USB 3.0 to SATA 3 bridge controller.
![IMG_0865](/images/post/2021-03-02-chainedbox-hardware-mod-pt1/IMG_0865.JPG)

The current modification plan is: add memory, replace the LEDs, break out the UART interface, improve stability, and replace the OS.

First, add heatsinks and break out the UART pins.

![IMG_0876](/images/post/2021-03-02-chainedbox-hardware-mod-pt1/IMG_0876.JPG)

Connect the `TX` and `RX` data lines, using a common ground point for `GND`.

![IMG_0878](/images/post/2021-03-02-chainedbox-hardware-mod-pt1/IMG_0878.JPG)

After connecting the serial port, read the output at a baud rate of `115200`.

![image-20210302234043248](/images/post/2021-03-02-chainedbox-hardware-mod-pt1/image-20210302234043248.png)
