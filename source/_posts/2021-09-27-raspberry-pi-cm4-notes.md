---
title: 'Tinkering with the Raspberry Pi CM4'
tags: [Linux, Embedded, SoC]
date: 2021-09-27 00:00:00
---

### Documentation Series

https://www.raspberrypi.org/documentation/computers/compute-module.html

### Windows eMMC Flashing Driver

https://www.raspberrypi.org/documentation/computers/compute-module.html#windows-installer

### USB Not Working: Disabling Low-Power Mode

> The image enables low-power mode by default, which needs to be disabled manually.

Add the following to `config.txt`:

```ini
dtoverlay=dwc2,dr_mode=host
```

### Config.txt Documentation

https://www.raspberrypi.org/documentation/computers/config_txt.html
