---
title: 'Booting Mainline Linux 6.7 on TinyVision with SyterKit'
tags: [Linux, Allwinner, Arm]
date: 2023-12-16 00:00:00
---

# SyterKit

SyterKit is a bare-metal framework designed for TinyVision and development boards powered by SoCs such as v851se, v851s, v851s3, and v853. Built with CMake, SyterKit supports multiple applications and peripheral drivers, and also provides bootloader functionality to replace U-Boot for fast startup.

## Getting the SyterKit Source Code

The SyterKit source code is hosted on GitHub and can be cloned as follows:

```shell
git clone https://github.com/YuzukiHD/SyterKit.git
```

## Building SyterKit from Scratch

Building SyterKit is straightforward and only requires installing the toolchain on Linux. SyterKit depends on the following packages:

- `gcc-arm-none-eabi`
- `CMake`

On Ubuntu systems, install them with:

```shell
sudo apt-get update
sudo apt-get install gcc-arm-none-eabi cmake build-essential -y
```

Create a build directory and change into it:

```shell
mkdir build
cd build
```

Configure and compile SyterKit:

```shell
cmake ..
make
```

![image-20231216174136154](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216174136154.png)

The compiled binaries are placed under `build/app`, which contains various SyterKit applications.

![image-20231216173846369](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216173846369.png)

Here we use `syter_boot` as the bootloader. Inside the `syter_boot` directory, you will find the following output files:

![image-20231216174210790](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216174210790.png)

Since TinyVision boots from a TF card, we need `syter_boot_bin_card.bin`:

![image-20231216174311727](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216174311727.png)

# Porting Mainline Linux 6.7

With the bootloader ready, the next step is porting mainline Linux 6.7. Visit [https://kernel.org/](https://kernel.org/), locate Linux 6.7, and download the `tarball`.

![image-20231216174444070](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216174444070.png)

Extract the downloaded archive:

```shell
tar xvf linux-6.7-rc5.tar.gz
```

Enter the Linux 6.7 directory to begin porting the required drivers.

## Setting Up the Kernel Build Environment

Install the packages required for compiling the kernel:

```
sudo apt-get update && sudo apt-get install -y gcc-arm-none-eabi gcc-arm-linux-gnueabihf g++-arm-linux-gnueabihf build-essential libncurses5-dev zlib1g-dev gawk flex bison quilt libssl-dev xsltproc libxml-parser-perl mercurial bzr ecj cvs unzip lsof
```

Once installed, run a test build to verify the setup. First apply the default configuration:

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm sunxi_defconfig
```

![image-20231216181640653](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216181640653.png)

Then compile the kernel:

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm
```

You can pass `-j32` to speed up compilation (`32` specifies 32 parallel jobs; typically set this to match the number of CPU cores):

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm -j32
```

The test build completes cleanly:

![image-20231216183011911](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216183011911.png)

## Porting the Clock (clk) Driver

Pre-adapted driver files are available at [https://github.com/YuzukiHD/TinyVision/tree/main/kernel/linux-6.7-driver](https://github.com/YuzukiHD/TinyVision/tree/main/kernel/linux-6.7-driver) and can be used directly.

You can also refer to the BSP driver implementation at https://github.com/YuzukiHD/TinyVision/tree/main/kernel/bsp/drivers/clk when porting.

Navigate to `include/dt-bindings/clock/`, create `sun8i-v851se-ccu.h`, and populate the clock definitions:

![image-20231216182350741](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216182350741.png)

Navigate to `include/dt-bindings/reset/`, create `sun8i-v851se-ccu.h`, and populate the reset definitions:

![image-20231216182941392](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216182941392.png)

Go to `drivers/clk/sunxi-ng` and copy `ccu-sun20i-d1.c` and `ccu-sun20i-d1.h` to `ccu-sun8i-v851se.c` and `ccu-sun8i-v851se.h` as templates.

![image-20231216180413415](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216180413415.png)

Replace `SUN20I_D1` with `SUN8I_V851SE` throughout the files:

![image-20231216180653502](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216180653502.png)

Open the SoC datasheet [V851SX_Datasheet_V1.2.pdf](https://github.com/YuzukiHD/TinyVision/blob/main/docs/hardware/TinyVision/datasheet/V851SX_Datasheet_V1.2.pdf) and locate the CCU chapter:

![image-20231216180748419](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216180748419.png)

Adapt the driver definitions to match the V851se registers in the datasheet.

Next, open `drivers/clk/sunxi-ng/Kconfig` and add the Kconfig entry for the new driver:

![image-20231216181118674](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216181118674.png)

```
config SUN8I_V851SE_CCU
	tristate "Support for the Allwinner V851se CCU"
	default y
	depends on MACH_SUN8I || COMPILE_TEST
```

Also update `drivers/clk/sunxi-ng/Makefile`:

![image-20231216181248375](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216181248375.png)

```
obj-$(CONFIG_SUN8I_V851SE_CCU)	+= sun8i-v851se-ccu.o

sun8i-v851se-ccu-y		+= ccu-sun8i-v851se.o
```

Verify the integration by opening `menuconfig` and checking under `Device Drivers > Common Clock Framework` to confirm the V851se option appears:

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm menuconfig
```

![image-20231216183207387](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216183207387.png)

Run a test compilation. There are a few unused variable warnings, which can be ignored:

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm
```

![image-20231216183406918](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216183406918.png)

The build succeeds.

## Porting the pinctrl Driver

Pre-adapted driver files are available at [https://github.com/YuzukiHD/TinyVision/tree/main/kernel/linux-6.7-driver](https://github.com/YuzukiHD/TinyVision/tree/main/kernel/linux-6.7-driver) and can be used directly.

Navigate to `drivers/pinctrl/sunxi/` and create `pinctrl-sun8i-v851se.c`:

![image-20231216183716548](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216183716548.png)

Open [V851SE_PINOUT_V1.0.xlsx](https://github.com/YuzukiHD/TinyVision/blob/main/docs/hardware/TinyVision/datasheet/V851SE_PINOUT_V1.0.xlsx) and fill in the pin indices and mux functions accordingly.

![image-20231216183825726](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216183825726.png)

Similarly, add the configuration option to `drivers/pinctrl/sunxi/Kconfig`:

![image-20231216184038601](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216184038601.png)

And add the build target to `drivers/pinctrl/sunxi/Makefile`:

![image-20231216184126988](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216184126988.png)

Check `menuconfig` under `> Device Drivers > Pin controllers` to confirm the V851se platform option is present:

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm menuconfig
```

![image-20231216184259987](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216184259987.png)

Compile and verify that the build passes:

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm
```

![image-20231216184649676](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216184649676.png)

## Writing the Device Tree

Pre-adapted device tree files are available at [https://github.com/YuzukiHD/TinyVision/tree/main/kernel/linux-6.7-driver/dts](https://github.com/YuzukiHD/TinyVision/tree/main/kernel/linux-6.7-driver/dts) and can be used directly.

![image-20231216185413254](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216185413254.png)

Skipping straight to the final setup: place the adapted device tree files into `/home/yuzuki/WorkSpace/aa/linux-6.7-rc5/arch/arm/boot/dts/allwinner/`, and add the DTB target to `/home/yuzuki/WorkSpace/aa/linux-6.7-rc5/arch/arm/boot/dts/allwinner/Makefile`:

![image-20231216185113539](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216185113539.png)

```
sun8i-v851se-tinyvision.dtb
```

![image-20231216185530270](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216185530270.png)

# Generating the Flashable Image

After compiling the kernel, copy out `sun8i-v851se-tinyvision.dtb` from `arch/arm/boot/dts/allwinner` and `zImage` from `arch/arm/boot`.

![image-20231216191248458](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216191248458.png)

Rename `sun8i-v851se-tinyvision.dtb` to `sunxi.dtb`. This filename is defined in the SyterKit source code (unless modified there), and SyterKit looks for it when loading the device tree.

Next, create a `config.txt` configuration file:

```
[configs]
bootargs=cma=4M root=/dev/mmcblk0p2 init=/sbin/init console=ttyS0,115200 earlyprintk=sunxi-uart,0x02500000 rootwait clk_ignore_unused
mac_addr=4a:13:e4:f9:79:75
bootdelay=3

```

### Installing genimage

We use `genimage` as the image packaging tool:

```
sudo apt-get install libconfuse-dev # Install genimage dependency library
sudo apt-get install genext2fs      # Used by genimage when generating images
git clone https://github.com/pengutronix/genimage.git
cd genimage
./autogen.sh                        # Generate configure script
./configure                         # Generate Makefile
make
sudo make install
```

Run `genimage` after building to verify it works properly:

![image-20231216192512837](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216192512837.png)

### Packaging the Firmware with genimage

Create `genimage.cfg` to define the image layout:

```cfg
image boot.vfat {
	vfat {
		files = {
			"zImage",
			"sunxi.dtb",
			"config.txt"
		}
	}
	size = 8M
}

image sdcard.img {
	hdimage {}

	partition boot0 {
		in-partition-table = "no"
		image = "syter_boot_bin_card.bin"
		offset = 8K
	}

	partition boot0-gpt {
		in-partition-table = "no"
		image = "syter_boot_bin_card.bin"
		offset = 128K
	}

	partition kernel {
		partition-type = 0xC
		bootable = "true"
		image = "boot.vfat"
	}
}
```

Because invoking `genimage` directly requires several path arguments, create a wrapper script `genimage.sh` for convenience:

```sh
#!/usr/bin/env bash

die() {
  cat <<EOF >&2
Error: $@

Usage: ${0} -c GENIMAGE_CONFIG_FILE
EOF
  exit 1
}

# Parse arguments and put into argument list of the script
opts="$(getopt -n "${0##*/}" -o c: -- "$@")" || exit $?
eval set -- "$opts"

GENIMAGE_TMP="${BUILD_DIR}/genimage.tmp"

while true ; do
	case "$1" in
	-c)
	  GENIMAGE_CFG="${2}";
	  shift 2 ;;
	--) # Discard all non-option parameters
	  shift 1;
	  break ;;
	*)
	  die "unknown option '${1}'" ;;
	esac
done

[ -n "${GENIMAGE_CFG}" ] || die "Missing argument"

# Pass an empty rootpath. genimage makes a full copy of the given rootpath to
# ${GENIMAGE_TMP}/root so passing TARGET_DIR would be a waste of time and disk
# space. We don't rely on genimage to build the rootfs image, just to insert a
# pre-built one in the disk image.

trap 'rm -rf "${ROOTPATH_TMP}"' EXIT
ROOTPATH_TMP="$(mktemp -d)"
GENIMAGE_TMP="$(mktemp -d)"
rm -rf "${GENIMAGE_TMP}"

genimage \
	--rootpath "${ROOTPATH_TMP}"     \
	--tmppath "${GENIMAGE_TMP}"    \
	--inputpath "${BINARIES_DIR}"  \
	--outputpath "${BINARIES_DIR}" \
	--config "${GENIMAGE_CFG}"
```

Once prepared, the directory contents look as follows:

![image-20231216192612594](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216192612594.png)

Run the script to package the image:

```
chmod 777 genimage.sh
./genimage.sh -c genimage.cfg
```

![image-20231216192702018](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216192702018.png)

Once packaging completes, `sdcard.img` is generated:

![image-20231216192757467](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216192757467.png)

Flash the firmware image onto a TF card:

![image-20231216192825808](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216192825808.png)

# Testing

Insert the TF card and power on the board; the system boots successfully:

![image-20231216193758046](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216193758046.png)

As shown, the running Linux version is 6.7.0:

![image-20231216193814799](../images/post/2023-12-16-tinyvision-syterkit-linux-6-7/image-20231216193814799.png)
