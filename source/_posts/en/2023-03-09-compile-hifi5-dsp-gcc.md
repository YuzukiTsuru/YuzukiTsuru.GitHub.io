---
title: 'Building a GCC Toolchain for the HiFi 5 DSP'
tags: [SoC, Toolchain]
date: 2023-03-09 00:00:00
---

## HiFi 5 DSP

Based on the Cadence Xtensa HiFi 5 DSP, this core provides:

- 8 32x32-bit multiplier-accumulators (MACs) per cycle with 72-bit accumulators
- Up to 16 16x16-bit MACs per cycle under specific conditions
- A 5-slot Very Long Instruction Word (VLIW) architecture capable of issuing two 128-bit loads per cycle
- A vector floating-point unit delivering up to 16 single-precision IEEE floating-point MACs per cycle

## About XCC and Xtensa Xplorer

As described in `xtensa_xcc_compiler_ug.pdf`:

> The Xtensa C and C++ Compiler (XCC) is an advanced optimizing compiler for all Xtensa processors. XCC extends the standard Xtensa GNU software development toolchain, assembler, linker, debugger, libraries, and binary utilities. While XCC operates similarly to standard GNU C and C++ compilers (GCC), it provides support for TIE (Tensilica Instruction Extension language), superior execution performance, and smaller compiled code size through improved optimization and code generation techniques.

Meanwhile, Xtensa Xplorer is an Eclipse-based IDE designed for convenient debugging.

Since XCC is based on GCC, it is possible to drop the proprietary TIE and SIMD acceleration instructions and use the HiFi 5 simply as a standard Xtensa LX7 core.

## Building GCC for HiFi 5 from Source

To build the cross-compilation toolchain, two components are required:

- The target core's `xtensa-config-overlay.tar.gz` configuration file
- https://github.com/crosstool-ng/crosstool-ng

`config-overlay` is a tar archive containing modified processor configuration files needed by toolchain components such as binutils, gcc, and gdb, while `crosstool-ng` serves as the build framework for compiling the cross-toolchain.

Because HiFi 5 uses an Xtensa LX7 base architecture, you can either look for a matching [ESP32-S3 configuration file](https://github.com/espressif/xtensa-overlays/tree/master/xtensa_esp32s3) or obtain the `xtensa-config-overlay.tar.gz` specific to HiFi 5 from an FTP mirror. A download link is provided here: [xtensa-config-overlay.tar.gz](https://github.com/YuzukiHD/R128Module/blob/main/Misc/HIFI5DSP/xtensa-config-overlay.tar.gz)

### Converting the Overlay

Next, convert the overlay archive into the corresponding directory tree using the [make-overlay.sh](https://github.com/foss-xtensa/xtensa-config/blob/master/make-overlay.sh) script:

```
wget https://raw.githubusercontent.com/foss-xtensa/xtensa-config/master/make-overlay.sh; chmod a+x make-overlay.sh
```

Run the script with the arguments `./make-overlay.sh <core-name> <source-configuration-overlay> <result-directory>`:

```
./make-overlay.sh hifi5-dsp xtensa-config-overlay.tar.gz .
```

This generates the converted `xtensa_hifi5-dsp.tar.gz` file.

### Building the Cross-Compilation Toolchain

First, install `crosstool-ng` following the official documentation at https://crosstool-ng.github.io/docs/install/, and place the converted `xtensa_hifi5-dsp.tar.gz` inside the `/root/xtensa-hifi5-dsp` directory.

Then run `ct-ng menuconfig` and configure the following options. Here we use Espressif's `newlib` fork as the C library:

```
Target options  --->
	Target Architecture (xtensa)  --->
	Target Architecture Variant (Custom Xtensa processor configuration)  --->
	(hifi5-dsp) Custom processor configuration name
	(/root/xtensa-hifi5-dsp) Full path to custom configuration (overlay)
Toolchain options  --->
	(hifi5) Tuple's vendor string
Operating System  --->
	Target OS (bare-metal)  --->
C-library  --->
	C library (newlib)  --->
	Source of newlib (Vendor/custom repository)  --->
	VCS type (Git)  --->
	(https://github.com/espressif/newlib-esp32.git) Repository URL
	(esp-4.1.0_20230208) Branch/tag to check out
```

Start the build with `ct-ng build`:

```
~# ct-ng build
[INFO ]  Performing some trivial sanity checks
[INFO ]  Build started 20230309.120257
[INFO ]  Building environment variables
[EXTRA]  Preparing working directories
[EXTRA]  Installing user-supplied crosstool-NG configuration
[EXTRA]  =================================================================
[EXTRA]  Dumping internal crosstool-NG configuration
[EXTRA]    Building a toolchain for:
[EXTRA]      build  = x86_64-pc-linux-gnu
[EXTRA]      host   = x86_64-pc-linux-gnu
[EXTRA]      target = xtensa-hifi5-elf
[EXTRA]  Dumping internal crosstool-NG configuration: done in 0.08s (at 00:01)
[INFO ]  =================================================================
[INFO ]  Retrieving needed toolchain components' tarballs
[EXTRA]    Retrieving 'newlib-git-ff0b7d93'
[EXTRA]    Checking out 'newlib-git-ff0b7d93' (git https://github.com/espressif/newlib-esp32.git, branch esp-4.1.0_20230208)
[EXTRA]    Saving 'newlib-git-ff0b7d93.tar.bz2' to local storage
[INFO ]  Retrieving needed toolchain components' tarballs: done in 17.37s (at 00:19)
[INFO ]  =================================================================
[INFO ]  Extracting and patching toolchain components
[EXTRA]    Extracting binutils-2.36.1
[EXTRA]    Patching binutils-2.36.1
[EXTRA]    Extracting gcc-11.1.0
[EXTRA]    Patching gcc-11.1.0
[EXTRA]    Extracting newlib-git-ff0b7d93
[EXTRA]    Patching newlib-git-ff0b7d93
[EXTRA]    Extracting gdb-9.2
[EXTRA]    Patching gdb-9.2
[INFO ]  Extracting and patching toolchain components: done in 39.76s (at 00:59)
[INFO ]  =================================================================
[INFO ]  Installing ncurses for build
[EXTRA]    Configuring ncurses
[EXTRA]    Building ncurses
[EXTRA]    Installing ncurses
[INFO ]  Installing ncurses for build: done in 17.54s (at 01:16)
[INFO ]  =================================================================
```

Wait for the build to complete.
