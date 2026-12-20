---
title: 'Building a Debian Root Filesystem Image for RISC-V from Scratch'
tags: [Linux, RISC-V]
date: 2022-05-03 00:00:00
---

Host environment: Ubuntu 18.04

1. Set up basic tools and dependencies

Install the required packages:

```shell
sudo apt install debootstrap qemu qemu-user-static qemu-system qemu-utils qemu-system-misc binfmt-support dpkg-cross debian-ports-archive-keyring --no-install-recommends
```

Create the target image and prepare the mount environment:

```shell
dd if=/dev/zero of=rootfs.img bs=1M count=4096
mkdir rootfs
mkfs.ext4 rootfs.img
sudo mount rootfs.img rootfs
```

Run `debootstrap`:

```shell
sudo debootstrap --arch=riscv64 --foreign --keyring /usr/share/keyrings/debian-ports-archive-keyring.gpg --include=debian-ports-archive-keyring sid ./rootfs http://deb.debian.org/debian-ports
```

If you encounter `GPG error: E852514F5DF312F6`, update the local keyring package:

```shell
wget http://ftp.cn.debian.org/debian/pool/main/d/debian-ports-archive-keyring/debian-ports-archive-keyring_2022.02.15_all.deb
sudo dpkg -i debian-ports-archive-keyring_2022.02.15_all.deb
```

The base filesystem is now ready.

2. Build and install the latest version of QEMU

Install build dependencies:

```shell
sudo apt-get install -y pkg-config git libglib2.0-dev libfdt-dev libpixman-1-dev zlib1g-dev
```

Download, configure, and compile QEMU:

```shell
wget https://download.qemu.org/qemu-7.0.0.tar.xz
tar -xf qemu-7.0.0.tar.xz
cd qemu-7.0.0/
./configure --static --target-list=riscv64-linux-user
make
```

Package QEMU into a `.deb` and install it:

```shell
sudo apt-get install checkinstall
sudo checkinstall make install
sudo apt-get install ./*.deb
```

Or install it directly:

```shell
sudo make install
```

3. Configure `binfmt`

> `/usr/bin/qemu-riscv64-static` must be executable inside the [chroot](http://d.hatena.ne.jp/keyword/chroot), and `binfmt` must be configured to handle `riscv64` binaries.

First, copy the static emulator binary into the target rootfs:

> Here `qemu-riscv64-static` is placed at `./riscv/usr/bin/qemu-riscv64-static`, because for this purpose it does not need to reside directly at `/usr/bin/qemu-riscv64-static` on the host—it only needs to exist as `/usr/bin/qemu-riscv64-static` inside the [chroot](http://d.hatena.ne.jp/keyword/chroot).

```shell
sudo cp -rf /usr/bin/qemu-riscv64-static rootfs/usr/bin/
```

Configure the `binfmt` `magic` and `mask`:

```shell
cat > /tmp/riscv64 <<- EOF
package qemu-user-static
type magic
offset 0
magic \x7f\x45\x4c\x46\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\xf3\x00
mask \xff\xff\xff\xff\xff\xff\xff\x00\xff\xff\xff\xff\xff\xff\xff\xff\xfe\xff\xff\xff
interpreter /usr/bin/qemu-riscv64-static
EOF
```

Import the `binfmt` configuration:

```shell
sudo update-binfmts --import /tmp/riscv64
```

Verify that the configuration succeeded:

```shell
ls /proc/sys/fs/binfmt_misc/riscv64
-> /proc/sys/fs/binfmt_misc/riscv64

(If there is no output, run sudo systemctl restart binfmt-support)
```

4. Enter the `chroot` environment

   ```shell
   sudo chroot rootfs/
   ```

5. Configure the target `rootfs`

Complete the second stage of `debootstrap`:

```shell
/debootstrap/debootstrap --second-stage
```

Configure the APT sources:

```shell
cat >/etc/apt/sources.list <<EOF
deb http://ftp.ports.debian.org/debian-ports sid main
deb http://ftp.ports.debian.org/debian-ports unstable main
deb http://ftp.ports.debian.org/debian-ports unreleased main
deb http://ftp.ports.debian.org/debian-ports experimental main
EOF
```

Install packages:

```shell
apt-get update
apt-get install -y util-linux haveged openssh-server systemd kmod initramfs-tools conntrack ebtables ethtool iproute2 iptables mount socat ifupdown iputils-ping vim neofetch sudo chrony pciutils
```

Configure networking:

```shell
mkdir -p /etc/network
cat >/etc/network/interfaces <<EOF
auto lo
iface lo inet loopback

auto eth0
iface eth0 inet dhcp
EOF

cat >/etc/resolv.conf <<EOF
nameserver 1.1.1.1
nameserver 8.8.8.8
EOF
```

Configure `/etc/fstab`:

```shell
cat >/etc/fstab <<EOF
LABEL=rootfs	/	ext4	user_xattr,errors=remount-ro	0	1
EOF
```

Set the `root` password:

```shell
echo "root:riscv" | chpasswd
```

Clean up the package cache:

```shell
apt-get clean
rm -rf /var/cache/apt/
```

Exit `chroot` and unmount the image:

```shell
exit
sudo umount rootfs
```

The resulting `rootfs.img` is the target root filesystem image.

### References

- [Running a RISC-V Environment with qemu-riscv64-static + chroot + debootstrap (Japanese)](https://cstmize.hatenablog.jp/entry/2020/01/25/qemu-riscv64-static_%2B_chroot_%2B_debootstrapでriscv環境のバイナリを動かす)

- [https://www.debian.org/releases/stretch/s390x/apds03.html](https://www.debian.org/releases/stretch/s390x/apds03.html)

- [How do I install QEMU 3.0 on Ubuntu 18.04?](https://askubuntu.com/questions/1067722/how-do-i-install-qemu-3-0-on-ubuntu-18-04)
