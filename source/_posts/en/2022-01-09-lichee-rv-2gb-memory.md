---
title: 'Lichee RV Short on Memory? Upgrading to 2GB'
tags: [Linux, Hardware, SoC]
date: 2022-01-09 00:00:00
---

## Background

This is a compute stick built around the D1 core paired with 512MB of RAM.

![ec02517e-e547-4847-b85d-7c188894bc5d-IMG_3350.JPG](/images/post/2022-01-09-lichee-rv-2gb-memory/1641708234554-ec02517e-e547-4847-b85d-7c188894bc5d-img_3350-resized.jpg)

![ee510bf7-eccf-438d-acc2-5c5727159d76-image.png](/images/post/2022-01-09-lichee-rv-2gb-memory/1641708282964-ee510bf7-eccf-438d-acc2-5c5727159d76-image.png)

For running a standard system, 512MB is plenty. However, a small program I wrote kept exhausting all available memory and getting killed by the OOM killer.

![1941bbae-7619-4797-bd11-f4f1b9241c85-SDA.png](/images/post/2022-01-09-lichee-rv-2gb-memory/1641709794286-1941bbae-7619-4797-bd11-f4f1b9241c85-sda.png)

## Upgrading the Memory

After searching online marketplaces (Taobao), the only 2GB memory IC within my budget turned out to be the D9STR—Micron `MT41K1G16DGA-125:A`. A brand-new chip costs around 280 RMB, while a pulled/used one is only 135 RMB. According to the datasheet, this is a dual-die DDR3L chip.

![a3469e03-9158-4164-88ba-dc006ff917a5-image.png](/images/post/2022-01-09-lichee-rv-2gb-memory/1641708693592-a3469e03-9158-4164-88ba-dc006ff917a5-image.png)

That posed a potential issue: if the Lichee RV board did not wire up two ranks, it would not be able to drive this chip. So I checked the Lichee RV schematic.

![a314a199-3d8b-4a0c-957a-15b5a0dde08f-image.png](/images/post/2022-01-09-lichee-rv-2gb-memory/1641708794550-a314a199-3d8b-4a0c-957a-15b5a0dde08f-image.png)

Fortunately, `CS#`, `ODT#`, and `CK` on the Lichee RV are all wired for a two-rank configuration, meaning it can be swapped in directly.

## Materials Needed

- Lichee RV compute stick \*1
- Hot air rework station \*1
- Soldering iron \*1
- D9STR IC \*1
- Assorted soldering consumables (flux, solder wick, etc.)
- PCB cleaner and cleaning supplies

## Hardware Modification

**Note: This hardware modification carries a risk of failure and will definitely void the warranty. Make sure you have solid BGA desoldering and soldering skills before attempting it.**

<iframe src="//player.bilibili.com/player.html?aid=508031515&bvid=BV1Xu411U7nq&cid=480603195&page=1" scrolling="no" border="0" frameborder="no" framespacing="0" allowfullscreen="true" width="100%" height="600px"> </iframe>

Set the hot air gun temperature to 360°C and airflow to 40. Remember to apply flux before desoldering. When soldering the new BGA chip, once the solder has reflowed, gently nudge the chip with tweezers to check if it snaps back into alignment—if it does, the soldering is complete.

Of course, for a clean finish, wash off all residual flux thoroughly.

## Results

[![15d51f68-84ff-4d47-a3cd-488040703745-daas.jpg](/images/post/2022-01-09-lichee-rv-2gb-memory/1641709323873-15d51f68-84ff-4d47-a3cd-488040703745-daas-resized.jpg)](https://bbs.aw-ol.com/assets/uploads/files/1641709323873-15d51f68-84ff-4d47-a3cd-488040703745-daas.jpg)

[![1aa8bf03-3d7f-4422-9ad2-7d7b395a9921-wadsa.jpg](/images/post/2022-01-09-lichee-rv-2gb-memory/1641709339633-1aa8bf03-3d7f-4422-9ad2-7d7b395a9921-wadsa.jpg)](https://bbs.aw-ol.com/assets/uploads/files/1641709339633-1aa8bf03-3d7f-4422-9ad2-7d7b395a9921-wadsa.jpg)

[![ecf24651-dac7-41ba-86e7-51e36db04c0f-DE`}@R(8}O0JSV}RWMQ7{LH.png](/images/post/2022-01-09-lichee-rv-2gb-memory/1641709348831-ecf24651-dac7-41ba-86e7-51e36db04c0f-de-96-r-8-o0jsv-rwmq7-lh.png)](https://bbs.aw-ol.com/assets/uploads/files/1641709348831-ecf24651-dac7-41ba-86e7-51e36db04c0f-de-96-r-8-o0jsv-rwmq7-lh.png)

Now let's run that program again.

[![c2ebb27b-ebf8-4af8-9f22-db8b1c635b38-adas.png](/images/post/2022-01-09-lichee-rv-2gb-memory/1641710188206-c2ebb27b-ebf8-4af8-9f22-db8b1c635b38-adas.png)](https://bbs.aw-ol.com/assets/uploads/files/1641710188206-c2ebb27b-ebf8-4af8-9f22-db8b1c635b38-adas.png)

...Time to go back and rework the algorithm.
