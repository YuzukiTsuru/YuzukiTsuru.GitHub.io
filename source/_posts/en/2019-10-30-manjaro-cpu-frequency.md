---
title: Manjaro | Arch Linux CPU Frequency Scaling Setup
tags: [Linux]
date: 2019-10-30 00:00:00
---

When compiling and installing `atlas-lapack`, the following error may occur:

```bash
CPU Throttling apparently enabled!
It appears you have cpu throttling enabled, which makes timings
unreliable and an ATLAS install nonsensical.
```

In this case, you need to configure the CPU frequency governor:

| Governor     | Description                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| performance  | Runs the CPU at maximum frequency                                                                                                           |
| powersave    | Runs the CPU at minimum frequency                                                                                                           |
| userspace    | Runs the CPU at a user-specified frequency                                                                                                  |
| ondemand     | Dynamically scales CPU frequency on demand; immediately switches to maximum frequency under CPU load and scales down as idle time increases |
| conservative | Dynamically scales CPU frequency on demand, adjusting more conservatively than `ondemand`                                                   |
| schedutil    | Adjusts CPU frequency based on the kernel scheduler                                                                                         |

To set the governor to maximum frequency (`performance`):

```bash
~$ cpupower frequency-set -g performance
```
