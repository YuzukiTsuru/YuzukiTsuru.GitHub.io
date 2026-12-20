---
title: 'Buildroot and Raspberry Pi'
cover: /images/post/2020-02-02-buildroot-raspberry-pi/cover.jpg
date: 2020-02-02 00:00:00
tags: [Linux, SoC]
---

> Buildroot is a tool that simplifies and automates the process of building a complete Linux system for an embedded system using cross-compilation.
>
> To achieve this, Buildroot can generate a cross-compilation toolchain, a root filesystem, a Linux kernel image, and a bootloader for your target. Buildroot can also be used independently in any combination (for example, you can use an existing cross-compilation toolchain and use Buildroot only to build your root filesystem).

## Download the Buildroot Source Code

Open the [Buildroot - Making Embedded Linux Easy](https://buildroot.org/download.html) website and find the version you need. Here I am using version `2019.11.1`, which is the latest release at the time of writing.

Run these commands in the terminal:

```bash
wget -o buildroot.tar.gz https://buildroot.org/downloads/buildroot-2019.11.1.tar.gz
tar xvf buildroot.tar.gz
```

## Start Building

First, install the base toolchain:

```bash
sudo apt-get install build-essential
```

Then run:

```bash
make list-defconfigs
```

to check the available target configurations. In the output, you will see:

```bash
raspberrypi2_defconfig - Build for raspberrypi2
raspberrypi3_defconfig - Build for raspberrypi3
raspberrypi4_defconfig - Build for raspberrypi4
raspberrypi_defconfig - Build for raspberrypi
```

I am using a Raspberry Pi 3B+, so I select the `raspberrypi3_defconfig` option:

```bash
make raspberrypi3_defconfig
```

Next, use Buildroot to build the required toolchain and compile the system:

```bash
make all
```

Grab a cup of tea 🍵 and wait patiently.

The output files are located in the `output` folder.

> Reference:
>
> https://blog.csdn.net/bin_zhang1/article/details/80734466.
