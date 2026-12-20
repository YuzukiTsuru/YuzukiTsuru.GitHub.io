---
title: 'Tuning the Camera ISP on TinyVision Using TigerISP'
tags: [Allwinner, Arm, Camera]
date: 2024-01-14 00:00:00
---

ISP tuning on TinyVision allows you to adjust camera parameters and optimize image quality.

The ISP (Image Signal Processor) module processes RAW data output from the image sensor. Its core functions include black level correction, defective pixel correction, lens shading correction, 2D/3D noise reduction, color enhancement, digital wide dynamic range (WDR), and 3A (AE/AWB/AF) algorithms.

The ISP pipeline consists of both hardware logic and a software algorithm library: the hardware block integrated into the SoC is referred to as Tiger ISP, while the software service driving the ISP hardware is called the ISP Server.

Resource download: https://github.com/YuzukiHD/YuzukiHD.github.io/releases/tag/20240114

![image-20240117001242335](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240117001242335.png)

## Preparation

Use PhoenixCard to flash the following firmware image onto a TF card:

![image-20240115165928841](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115165928841.png)

If you do not have PhoenixCard installed, use `dd` or `win32diskmgr` to flash the following image instead:

![image-20240115170940341](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115170940341.png)

Connect the camera module to the board and connect the board to your PC via USB. Power on the board and use `adb shell` to verify that the system has finished booting.

![image-20240115171046044](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115171046044.png)

## Initial TigerISP Setup

Launch TigerISP and select the `V85x` IC.

![image-20240115171151949](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115171151949.png)

Select `Adb via USB`, and leave the remaining settings as shown below.

![image-20240115171217710](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115171217710.png)

Connect to the SoC to initialize the ISP tuning environment.

![image-20240115171316388](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115171316388.png)

Once initialization completes, you can begin tuning the ISP.

![image-20240115171340787](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115171340787.png)

First, verify that the camera is functioning properly by clicking `Extra Tools` and entering the `RAW` view.

![image-20240115171707157](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115171707157.png)

Click the `dump` option under `Online Analyzing`.

![image-20240115171756530](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115171756530.png)

This enables the camera and lets you inspect the captured frames directly in the preview window.

![image-20240115171904416](../images/post/2024-01-14-tinyvision-tigerisp-camera/image-20240115171904416.png)
