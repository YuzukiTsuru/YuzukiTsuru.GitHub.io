---
title: "fastboot Flashing boot Partition Error: Couldn’t parse partition size '0x'"
tags: [Android]
date: 2021-05-07 00:00:00
---

Due to `adb` updates, the legacy `boot` partition flashing mode is no longer suitable; `flash:raw` must be used instead.

```bash
fastboot flash boot boot.img
```

Replace with:

```bash
fastboot flash:raw boot boot.img
```

If the device's `boot` partition is split into `boot_a` and `boot_b`:

```bash
fastboot flash:raw boot_a boot.img
fastboot flash:raw boot_b boot.img
```
