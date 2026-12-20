---
title: 'Hardware Modification of a WiFi Router LAN MAC Address'
tags: [Hardware, WiFi]
date: 2022-02-01 00:00:00
---

### Router Inspection

Target router under modification: FAST FW325R, with a LAN MAC address of `00-5C-86-05-00-EC`.

![q](/images/post/2022-02-01-hardware-mod-wifi-lan-mac/q.jpg)

The web management interface indicates that the MAC address cannot be modified.

![image-20220201131831376](/images/post/2022-02-01-hardware-mod-wifi-lan-mac/image-20220201131831376.png)

### Modifying the Firmware

First, desolder and remove the Flash chip.

![img](/images/post/2022-02-01-hardware-mod-wifi-lan-mac/U}]TFH5L3Y[}@KZSNT2ID.jpg)

Read out the firmware using a programmer.

![image-20220201132227836](/images/post/2022-02-01-hardware-mod-wifi-lan-mac/image-20220201132227836.png)

Save the firmware dump, open it in WinHEX, and search for the MAC address.

![image-20220201132242362](/images/post/2022-02-01-hardware-mod-wifi-lan-mac/image-20220201132242362.png)

Flash the modified firmware back to the chip.

![image-20220201133355108](/images/post/2022-02-01-hardware-mod-wifi-lan-mac/image-20220201133355108.png)

Reset the router to apply the change.

![image-20220201133418074](/images/post/2022-02-01-hardware-mod-wifi-lan-mac/image-20220201133418074.png)
