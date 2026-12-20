---
title: Installing Ubuntu on a Windows Tablet
tags: [Linux, Windows]
date: 2018-04-29 00:00:00
---

Prepare an 8 GB USB flash drive and write the OS image to it.

## Manually Booting GRUB2 into the Local Ubuntu System

After installation completes and the tablet reboots, you will find that it does not boot into the operating system, but drops into the EFI Shell instead. This is expected because CPUs in this class of tablets do not support 64-bit UEFI booting—though that does not mean they cannot run a 64-bit OS.

At this point, enter the BIOS and boot from the USB flash drive again. When the GRUB menu appears, do not select an entry; press the `c` key on your keyboard to enter the GRUB2 command-line mode.

Once in command-line mode, enter `ls` to list the disk partitions.

You will see entries such as `(hd0,gtp1)` or `(hd1,msdos1)`. These represent your disk partitions, where `hd0` is the disk containing the root directory. IDE drives start with `hd`, SCSI drives with `sd`, and floppy drives with `fd`. GRUB's naming differs slightly from Linux and starts indexing from 0.

Next, we need to locate the partition containing the Linux kernel.

Run "`ls (hdX,gtpX)/boot`", manually replacing `X` with the numbers listed in the previous step—make sure to keep the comma `,`. If it outputs a list of files including your Linux kernel image, that is the partition you need. Note the `X` values.

Suppose "`ls (hd0,gtp2)/boot`" displays the expected files. Next, run `set root=(hd0,gtp2)` and then specify the kernel path with "`linux /boot/vmlinuz root=/dev/mmcblk0p2`", where the suffix after `vmlinuz` is the kernel version (pressing Tab after typing `/boot/vmlinuz` will auto-complete it). Here `mmcblk0p2` is the root partition: `mmcblk0` comes from the partition info observed earlier, and `p2` is a guess—you can try `p1`, `p2`, `p3`, etc., until it boots. A complete command example is shown below:

```bash
linux (hd0,gpt2)/boot/vmlinuz-3.13-xxxx root=/dev/mmcblk0p5
initrd /initrd.img
boot
```

With that, you should boot into the local Ubuntu system. If this step fails, try adjusting the partition and path values above.

## Final Step

At this point, you are halfway there, but nobody wants to boot from a USB drive's GRUB and type boot commands manually on every startup. Once booted into the local Ubuntu system, open a terminal and run the following commands:

```bash
sudo apt-get update
sudo apt-get -y purge grub-efi-amd64 grub-efi-amd64-bin grub-efi-amd64-signed
sudo apt-get -y install grub-efi-ia32-bin grub-efi-ia32 grub-common grub2-common
sudo grub-install --target=i386-efi /dev/mmcblk0p2 --efi-directory=/boot/efi/ --boot-directory=/boot/ # Replace "mmcblk0p2" here with the partition value that worked in the previous step
sudo grub-mkconfig -o /boot/grub/grub.cfg
```
