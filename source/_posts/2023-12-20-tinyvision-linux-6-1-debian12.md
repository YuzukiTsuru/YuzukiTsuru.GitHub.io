---
title: 'Manually Building a Linux 6.1 + Debian 12 Image for TinyVision'
tags: [Linux, Allwinner, Arm]
date: 2023-12-20 00:00:00
---

## Building SyterKit as the Bootloader

SyterKit is a bare-metal framework designed for TinyVision and development boards powered by SoCs such as v851se, v851s, v851s3, and v853. Built with CMake, SyterKit supports multiple applications and peripheral drivers, and also provides bootloader functionality to replace U-Boot for fast startup.

### Getting the SyterKit Source Code

The SyterKit source code is hosted on GitHub and can be cloned as follows:

```shell
git clone https://github.com/YuzukiHD/SyterKit.git
```

### Building SyterKit from Scratch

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

![f6cd8396-6b9e-4171-a32f-b6e908fa1fb9-image.png](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/1702729920306-f6cd8396-6b9e-4171-a32f-b6e908fa1fb9-image.png)

The compiled binaries are placed under `build/app`, which contains various SyterKit applications.

![ecd7330e-1281-4296-9de7-0433e12fef2f-image.png](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/1702729933404-ecd7330e-1281-4296-9de7-0433e12fef2f-image.png)

Here we use `syter_boot` as the bootloader. Inside the `syter_boot` directory, you will find the following output files:

![d631adb8-9d69-4f38-99f4-f080a3d04cc4-image.png](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/1702729955121-d631adb8-9d69-4f38-99f4-f080a3d04cc4-image.png)

Since TinyVision boots from a TF card, we need `syter_boot_bin_card.bin`:

![0bee1188-3372-4a0a-94c3-5ae19322eab3-image.png](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/1702729964449-0bee1188-3372-4a0a-94c3-5ae19322eab3-image.png)

## Compiling the Linux 6.1 Kernel

Since Debian 12 pairs with Linux 6.1 LTS, we build the Linux 6.1 kernel here.

### Setting Up the Build Environment

Install the required build dependencies:

```
sudo apt-get update && sudo apt-get install -y gcc-arm-none-eabi gcc-arm-linux-gnueabihf g++-arm-linux-gnueabihf build-essential libncurses5-dev zlib1g-dev gawk flex bison quilt libssl-dev xsltproc libxml-parser-perl mercurial bzr ecj cvs unzip lsof
```

### Fetching the Kernel Source

The kernel source is hosted on GitHub. Use `--depth=1` to perform a shallow clone and speed up downloading:

```
git clone http://github.com/YuzukiHD/TinyVision --depth=1
```

Then enter the kernel source directory:

```
cd kernel/linux-6.1
```

### Configuring Kernel Options

Apply the default configuration:

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm tinyvision_defconfig
```

Open `menuconfig` to enable the additional options required by systemd and Debian:

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm menuconfig
```

Go to `General Setup ->` and select `Control Group Support`:

![image-20231221104449523](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/image-20231221104449523.png)

![image-20231221122711591](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/image-20231221122711591.png)

Go to `File Systems` and enable `FUSE (Filesystem in Userspace) support`:

![image-20231221104607368](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/image-20231221104607368.png)

Under `File Systems`, also enable `Inotify support for userspace`:

![image-20231221122848948](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/image-20231221122848948.png)

Compile the kernel:

```
CROSS_COMPILE=arm-linux-gnueabihf- make ARCH=arm
```

## Building the Debian rootfs with debootstrap

### Preparing the Environment and Dependencies

Install the required host packages:

```
sudo apt install debootstrap qemu qemu-user-static qemu-system qemu-utils qemu-system-misc binfmt-support dpkg-cross debian-ports-archive-keyring --no-install-recommends
```

Create a 1024MB ext4 image file to hold the rootfs and mount it:

```shell
dd if=/dev/zero of=rootfs.img bs=1M count=1024
mkdir rootfs
mkfs.ext4 rootfs.img
sudo mount rootfs.img rootfs
```

### Bootstrapping the Base rootfs

Here we select Debian 12 (`bookworm`) as the target distribution and use the Tsinghua mirror to bootstrap into the `rootfs_data` directory. Newer versions of `debootstrap` complete both stages in a single invocation, which is much simpler than older workflows.

```shell
sudo debootstrap --arch=armhf bookworm rootfs_data https://mirrors.tuna.tsinghua.edu.cn/debian/
```

![image-20231221093653561](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/image-20231221093653561.png)

Seeing `I: Base system installed successfully.` indicates the base bootstrap has finished.

![image-20231221094602269](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/image-20231221094602269.png)

Once complete, enter the rootfs using `chroot`. Create a helper mount script `ch-mount.sh` with the following contents:

```bash
#!/bin/bash

function mnt() {
    echo "MOUNTING"
    sudo mount -t proc /proc ${2}proc
    sudo mount -t sysfs /sys ${2}sys
    sudo mount -o bind /dev ${2}dev
    sudo mount -o bind /dev/pts ${2}dev/pts
    sudo chroot ${2}
}

function umnt() {
    echo "UNMOUNTING"
    sudo umount ${2}proc
    sudo umount ${2}sys
    sudo umount ${2}dev/pts
    sudo umount ${2}dev

}

if [ "$1" == "-m" ] && [ -n "$2" ] ;
then
    mnt $1 $2
elif [ "$1" == "-u" ] && [ -n "$2" ];
then
    umnt $1 $2
else
    echo ""
    echo "Either 1'st, 2'nd or both parameters were missing"
    echo ""
    echo "1'st parameter can be one of these: -m(mount) OR -u(umount)"
    echo "2'nd parameter is the full path of rootfs directory(with trailing '/')"
    echo ""
    echo "For example: ch-mount -m /media/sdcard/"
    echo ""
    echo 1st parameter : ${1}
    echo 2nd parameter : ${2}
fi
```

Make the script executable:

```shell
chmod 777 ch-mount.sh
```

- Mount and chroot with `./ch-mount.sh -m rootfs_data`
- Unmount with `./ch-mount.sh -u rootfs_data`

Run the mount command to enter the Debian rootfs environment:

![image-20231221094725953](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/image-20231221094725953.png)

Configure system locales and select `en_US.UTF-8` as the default:

```shell
export LC_ALL=en_US.UTF-8
apt-get install locales
dpkg-reconfigure locales
```

Select an entry from the list:

![image-20231221095332517](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/image-20231221095332517.png)

Select OK to proceed:

![image-20231221095409399](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/image-20231221095409399.png)

Install core Linux utilities:

```
apt install sudo ssh openssh-server net-tools ethtool wireless-tools network-manager iputils-ping rsyslog alsa-utils bash-completion gnupg busybox kmod wget git curl --no-install-recommends
```

Install build tools:

```bash
apt install build-essential
```

Install common CLI utilities:

```
apt install vim nano neofetch
```

Configure `/etc/hosts`:

```
cat <<EOF > /etc/hosts
127.0.0.1       localhost
127.0.1.1       $HOST
::1             localhost ip6-localhost ip6-loopback
ff02::1         ip6-allnodes
ff02::2         ip6-allrouters
EOF
```

Configure the network interface:

```
mkdir -p /etc/network
cat >/etc/network/interfaces <<EOF
auto lo
iface lo inet loopback

auto eth0
iface eth0 inet dhcp
EOF
```

Configure DNS servers:

```
cat >/etc/resolv.conf <<EOF
nameserver 1.1.1.1
nameserver 8.8.8.8
EOF
```

Configure partition mounts in `/etc/fstab`:

```
cat >/etc/fstab <<EOF
#<file system> <mount point>   <type>  <options>       <dump>  <pass>
/dev/mmcblk0p1  /boot   vfat    defaults                0       0
/dev/mmcblk0p2  /       ext4    defaults,noatime        0       1
EOF
```

Set the `root` password:

```
passwd
```

Set the hostname:

```
echo TinyVision > /etc/hostname
```

Exit `chroot`:

```
exit
```

Unmount the `chroot` filesystems:

```
./ch-mount.sh -u rootfs_data/
```

### Copying the rootfs into the Image

```
sudo cp -raf rootfs_data/* rootfs
```

Unmount the image:

```
sudo umount rootfs
```

The Debian rootfs image is now ready.

## Packaging the Firmware

With the bootloader, kernel, and rootfs built, we package them into a `dd`-flashable disk image using `genimage`.

# Generating the Flashable Image

After compiling the kernel, copy out `sun8i-v851se-tinyvision.dtb` from `arch/arm/boot/dts/allwinner` and `zImage` from `arch/arm/boot`.

![33140ec9-fd56-4cef-9250-ffa210b74178.png](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/1702731217300-33140ec9-fd56-4cef-9250-ffa210b74178.png)

Rename `sun8i-v851se-tinyvision.dtb` to `sunxi.dtb`. This filename is defined in the SyterKit source code (unless modified there), and SyterKit looks for it when loading the device tree.

Next, create a `config.txt` configuration file:

```
[configs]
bootargs=root=/dev/mmcblk0p2 earlyprintk=sunxi-uart,0x02500000 loglevel=2 initcall_debug=0 rootwait console=ttyS0 init=/sbin/init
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

![8dd643b9-5f40-4b9e-a355-457fd80d8c5b.png](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/1702731225454-8dd643b9-5f40-4b9e-a355-457fd80d8c5b.png)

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
	size = 32M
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

	partition rootfs {
		partition-type = 0x83
		bootable = "true"
		image = "rootfs.img"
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

![8986491d-003b-479e-9ef0-01f3c93ca43c.png](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/1702731236382-8986491d-003b-479e-9ef0-01f3c93ca43c.png)

Run the script to package the image:

```
chmod 777 genimage.sh
./genimage.sh -c genimage.cfg
```

![1ad6cdd4-59b6-4089-a5f4-2aac0e3538ef.png](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/1702731309228-1ad6cdd4-59b6-4089-a5f4-2aac0e3538ef.png)

Once packaging completes, `sdcard.img` is generated.

Flash the firmware image onto a TF card:

![d06e037d-102f-46cc-80c1-49b47f72b8b1.png](../images/post/2023-12-20-tinyvision-linux-6-1-debian12/1702731317182-d06e037d-102f-46cc-80c1-49b47f72b8b1.png)
