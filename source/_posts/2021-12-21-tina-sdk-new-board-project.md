---
title: 'Adding a New Board Project in Allwinner Tina SDK'
tags: [Linux, Allwinner, 'Tina Linux']
date: 2021-12-21 00:00:00
---

Using `lichee rv` as an example:

1. In `device/config/chips/d1/configs`, copy `nezha_min` and rename it to `lichee_rv`
2. In `package/allwinner/alsa-conf-aw/files/d1/`, copy `d1-nezha_min` and rename it to `d1-lichee_rv`
3. In `target/allwinner`, copy `d1-nezha_min` and rename it to `d1-lichee_rv`
4. Modify `vendorsetup.sh` to update the board name
5. Rename `d1_nezha_min.mk` to `d1_lichee_rv.mk`
6. Modify the contents of `d1_lichee_rv.mk`
7. Modify the contents of `Makefile`
8. `source build/envsetup.sh`
9. `lunch`

The directory structure is as follows:

```
.
├── build
│   └── site
├── config
├── device
│   └── config
│       ├── chips
│       │   └── d1
│       │       ├── bin
│       │       ├── boot-resource
│       │       │   └── boot-resource
│       │       │       └── bat
│       │       ├── configs
│       │       │   ├── default
│       │       │   ├── lichee_rv
│       │       │   │   ├── configs
│       │       │   │   ├── linux -> linux-5.4
│       │       │   │   └── linux-5.4
│       │       │   ├── nezha
│       │       │   │   ├── configs
│       │       │   │   ├── linux -> linux-5.4
│       │       │   │   └── linux-5.4
│       │       │   └── nezha_min
│       │       │       └── linux-5.4
.       .       .
.       .
.
├── target
│   ├── allwinner
│   │   ├── d1-common
│   │   │   └── base-files
│   │   │       └── etc
│   │   │           └── config
│   │   ├── d1-lichee_rv
│   │   │   ├── base-files
│   │   │   │   ├── etc
│   │   │   │   │   ├── bluetooth
│   │   │   │   │   └── config
│   │   │   │   └── usr
│   │   │   │       └── bin
│   │   │   ├── busybox-init-base-files
│   │   │   │   ├── etc
│   │   │   │   │   └── init.d
│   │   │   │   └── usr
│   │   │   │       └── bin
│   │   │   └── swupdate
│   │   ├── d1-nezha
│   │   │   ├── base-files
│   │   │   │   ├── etc
│   │   │   │   │   ├── bluetooth
│   │   │   │   │   └── config
│   │   │   │   └── usr
│   │   │   │       └── bin
│   │   │   ├── boot-play
│   │   │   ├── busybox-init-base-files
│   │   │   │   ├── etc
│   │   │   │   │   └── init.d
│   │   │   │   └── usr
│   │   │   │       └── bin
│   │   │   └── swupdate
│   │   ├── d1-nezha_min
│   │   │   ├── base-files
│   │   │   │   ├── etc
│   │   │   │   │   ├── bluetooth
│   │   │   │   │   └── config
│   │   │   │   └── usr
│   │   │   │       └── bin
│   │   │   ├── busybox-init-base-files
│   │   │   │   ├── etc
│   │   │   │   │   └── init.d
│   │   │   │   └── usr
│   │   │   │       └── bin
│   │   │   └── swupdate
│   │   └── generic
│   │       ├── base-files
│   │       ├── boot-resource
│   │       │   └── boot-resource
│   │       ├── busybox-init-base-files
│   │       ├── dtb
│   │       ├── image
│   │       │   ├── lzma-loader
│   │       │   │   └── src
│   │       │   └── relocate
│   │       ├── sign_config
│   │       ├── swupdate
│   │       ├── toc
│   │       └── version
│   ├── imagebuilder
│   │   └── files
│   ├── sdk
│   │   └── files
│   │       └── build
│   └── toolchain
│       └── files
```
