---
title: 'Building and Running the FreeRTOS Hello Demo on YuzukiXR806'
tags: [SoC, FreeRTOS]
date: 2022-04-10 00:00:00
---

## Download the SDK

Open the Allwinner Customer Service Platform, locate the XR806 SDK, go to the second page, and find version `v1.2.1`.

**Be sure to download version v1.2.1**
**Be sure to download version v1.2.1**
**Be sure to download version v1.2.1**

#### Notes:

[CRITICAL WARNING] Do not flash firmware built with FreeRTOS v1.2.0 from the Allwinner Customer Service Platform onto the XR806 OpenHarmony development board, or the board will be damaged.
https://bbs.aw-ol.com/topic/1124/share/1

![2563154a-5cc4-48d9-b82f-b5eda71b542e-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649569319893-2563154a-5cc4-48d9-b82f-b5eda71b542e-image-resized.png)

Next, pull the source code. Before pulling, make sure your local SSH public key has been properly added. For setup instructions, see [https://www.bilibili.com/video/BV1gu411q7E8/](https://www.bilibili.com/video/BV1gu411q7E8/).

![1f4363e1-b1f2-4b11-9a9b-8337cb8a21ce-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649568954101-1f4363e1-b1f2-4b11-9a9b-8337cb8a21ce-image.png)

## Configure the Toolchain

Download the `gcc-arm-none-eabi-8-2019-q3-update` compiler and extract it.

```
~$ wget https://armkeil.blob.core.windows.net/developer/Files/downloads/gnu-rm/8-2019q3/RC1.1/gcc-arm-none-eabi-8-2019-q3-update-linux.tar.bz2
~$ tar -jvxf gcc-arm-none-eabi-8-2019-q3-update-linux.tar.bz2
```

![9b6a72c1-e8cf-4661-858c-5c75d393d217-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649569544541-9b6a72c1-e8cf-4661-858c-5c75d393d217-image.png)

Open `gcc.mk` and update `CC_DIR :=` to point to the toolchain path.

**Before modification**

![25120df6-04c2-4508-823f-99970ef6d26f-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649569603202-25120df6-04c2-4508-823f-99970ef6d26f-image.png)

**After modification**

![8a15906e-efc7-4b55-97b5-973575877981-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649569701398-8a15906e-efc7-4b55-97b5-973575877981-image.png)

## Build the Demo

```
make menuconfig
```

This opens the following configuration screen:
![9c6dcab5-ea3c-4753-9907-b941b2262c63-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649569780447-9c6dcab5-ea3c-4753-9907-b941b2262c63-image.png)

Use the arrow keys to select `Exit` and press Enter.

![e7b8cbe8-98ee-4d09-885e-540d244d4107-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649569812172-e7b8cbe8-98ee-4d09-885e-540d244d4107-image.png)

Select `Yes` to save the configuration.

![e9ad23ee-12dc-49e4-81aa-4e169cbace7e-image.png](https://bbs.aw-ol.com/assets/uploads/files/1649569825079-e9ad23ee-12dc-49e4-81aa-4e169cbace7e-image.png)

Now you can build the demo:

```
make PRJ=demo/hello_demo
```

## Generate the Image

Change into the demo directory from the previous step:

```
cd project/demo/hello_demo/gcc/
```

Run:

```
make image
```

You will see output similar to:

```
Flash Layout:
sec bin 0 boot_40M.bin      :	flash_offs: 0x00000000(   0K)	data_size: 0x00002F28(  12K)
sec bin 1 app.bin           :	flash_offs: 0x00004000(  16K)	data_size: 0x00004920(  19K)
sec bin 2 app_xip.bin       :	flash_offs: 0x00029800( 166K)	data_size: 0x000058D0(  23K)

generate image: xr_system.img
cp -t ../../../../out/ ../image/"xr806"/*.bin ../image/"xr806"/xr_system.img *.map
```

Back in the SDK root directory, you will find the `out` folder containing the generated output files:

![375597e8-f248-4b39-8234-9f983f84442e-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649569943683-375597e8-f248-4b39-8234-9f983f84442e-image.png)

Open the PhoenixMC flashing tool, select the compiled firmware image, choose the COM port, and set the baud rate to `115200`.

![e5c8f357-22b0-4c29-adf6-51729a02c81b-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649570437015-e5c8f357-22b0-4c29-adf6-51729a02c81b-image.png)

Hold the `UPG` button and tap the `RST` button to enter download mode.

![55065984-fc03-4785-af87-da3f857f583a-22.jpg](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649570449958-55065984-fc03-4785-af87-da3f857f583a-22-resized.jpg)

## Running

![2a7f9acd-b123-4e8f-82fe-82a60987e66d-image.png](/images/post/2022-04-10-yuzukiXR806-freertos-hello/1649581134340-2a7f9acd-b123-4e8f-82fe-82a60987e66d-image.png)
