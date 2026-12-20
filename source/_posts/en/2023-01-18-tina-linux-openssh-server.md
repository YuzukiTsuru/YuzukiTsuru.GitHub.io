---
title: 'Enabling OpenSSH Server in Tina Linux'
tags: [DevOps, Allwinner, 'Tina Linux']
date: 2023-01-18 00:00:00
---

## Selecting the SSH Packages and Build Options

Run `make menuconfig` to enter the rootfs configuration menu, then locate and select the following packages:

```
 --> network
   --> ssh
     -*- openssh-client
     <*> openssh-client-utils
     -*- openssh-keygen
     < > openssh-moduli
     <*> openssh-server
```

![image-20230118142920824](/images/post/2023-01-18-tina-linux-openssh-server/image-20230118142920824.png)

Due to package conflicts, disable `libfido2`:

![image-20230118145935072](/images/post/2023-01-18-tina-linux-openssh-server/image-20230118145935072.png)

and `libudev-zero`:

![image-20230118150016604](/images/post/2023-01-18-tina-linux-openssh-server/image-20230118150016604.png)

Then compile and flash the image:

![image-20230118142629965](/images/post/2023-01-18-tina-linux-openssh-server/image-20230118142629965.png)

## Setting the Root User Password

Use the `passwd` command to set a password for the `root` account, as newly flashed images typically do not have a `root` password configured:

![image-20230118142210492](/images/post/2023-01-18-tina-linux-openssh-server/image-20230118142210492.png)

(You can also copy the resulting `passwd` file into the corresponding directory of `busybox-init-base-files` so the password persists across future builds.)

## Removing the Initial Random Password

Because of OpenWrt's behavior, a default password hash is stored in `/etc/shadow`. If left in place, remote logins authenticate against `/etc/shadow` using an unknown password that overrides `/etc/passwd`, so remove it:

![image-20230118142447088](/images/post/2023-01-18-tina-linux-openssh-server/image-20230118142447088.png)

## Allowing Root Login

Edit `/etc/ssh/sshd_config` and add `PermitRootLogin yes` (this option allows SSH login as `root`):

![image-20230118153251454](/images/post/2023-01-18-tina-linux-openssh-server/image-20230118153251454.png)
