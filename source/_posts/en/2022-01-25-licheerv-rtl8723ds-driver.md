---
title: 'Porting the RTL8723DS Driver to D1 LicheeRV Dock'
tags: [Linux, 'Tina Linux']
date: 2022-01-25 00:00:00
---

With the RTL8723DS module soldered onto the board, the next step is porting its driver.

First, obtain the driver source code: https://github.com/lwfinger/rtl8723ds

Once downloaded, copy the driver files into `tina-d1-open\lichee\linux-5.4\drivers\net\wireless\rtl8723ds` (create the `rtl8723ds` directory if it does not exist).

![fe5ca772-673e-4a45-a2df-c8b39365be51-image.png](/images/post/2022-01-25-licheerv-rtl8723ds-driver/1643093019117-fe5ca772-673e-4a45-a2df-c8b39365be51-image.png)

Edit `tina-d1-open\lichee\linux-5.4\drivers\net\wireless\Makefile` and add `obj-$(CONFIG_RTL8723DS) += rtl8723ds/`.

![bb6a7df5-1a7a-4e9a-b680-570e4284fd69-image.png](/images/post/2022-01-25-licheerv-rtl8723ds-driver/1643093048676-bb6a7df5-1a7a-4e9a-b680-570e4284fd69-image.png)

Edit `tina-d1-open\lichee\linux-5.4\drivers\net\wireless\Kconfig` and add `source "drivers/net/wireless/rtl8723ds/Kconfig"`.

![fdb8f381-75aa-43c8-94e4-ce36577ec0e5-image.png](/images/post/2022-01-25-licheerv-rtl8723ds-driver/1643093133367-fdb8f381-75aa-43c8-94e4-ce36577ec0e5-image.png)

Edit `tina-d1-open\lichee\linux-5.4\drivers\net\wireless\rtl8723ds\os_dep\linux\os_intfs.c` and add:
`MODULE_IMPORT_NS(VFS_internal_I_am_really_a_filesystem_and_am_NOT_a_driver);`

![1c869ee5-ccc3-4cd0-b92f-185d830f4d9e-image.png](/images/post/2022-01-25-licheerv-rtl8723ds-driver/1643093182574-1c869ee5-ccc3-4cd0-b92f-185d830f4d9e-image.png)

Edit `tina-d1-open\lichee\linux-5.4\drivers\net\wireless\rtl8723ds\os_dep\linux\rtw_cfgvendor.c` and add `.maxattr = 1,` below every occurrence of `.policy = VENDOR_CMD_RAW_DATA,`.

![43e66411-c05e-496a-868a-9034ca7098b6-image.png](/images/post/2022-01-25-licheerv-rtl8723ds-driver/1643093354906-43e66411-c05e-496a-868a-9034ca7098b6-image.png)

Edit `tina-d1-open\target\allwinner\d1-lichee_rv_dock\modules.mk` and append the following:

```
define KernelPackage/net-rtl8723ds
  SUBMENU:=$(WIRELESS_MENU)
  TITLE:=RTL8723DS support (staging)
  DEPENDS:= +r8723ds-firmware +@IPV6 +@USES_REALTEK
  FILES:=$(LINUX_DIR)/drivers/net/wireless/rtl8723ds/8723ds.ko
  AUTOLOAD:=$(call AutoProbe,8723ds)
endef

define KernelPackage/net-rtl8723ds/description
  Kernel modules for RealTek RTL8723DS support
endef

$(eval $(call KernelPackage,net-rtl8723ds))
```

(Here `d1-lichee_rv_dock` is my board configuration; select your own board target directory such as `d1-nezha`, as shown below.)

![93134673-9dd9-4a31-9179-da70d31ede99-image.png](/images/post/2022-01-25-licheerv-rtl8723ds-driver/1643094009731-93134673-9dd9-4a31-9179-da70d31ede99-image.png)

Open the kernel configuration and select `Realtek 8723D SDIO or SPI WiFi` as a module (`<M>`, not `<*>`):

```
make kernel_menuconfig

Device Drivers ->
     Network device support ->
           Wireless LAN ->
                  <M>   Realtek 8723D SDIO or SPI WiFi
```

Open the Tina configuration and enable the corresponding firmware and kernel module packages:

```
make menuconfig

Firmware  ->
     <*> r8723ds-firmware.............................. RealTek RTL8723DS firmware

Kernel modules ->
     Wireless Drivers  ->
        <*> kmod-net-rtl8723ds........................... RTL8723DS support (staging)
```

Save, build, and pack the image:

```
make -j65535
pack
```

After flashing the image, the wireless interface should appear:

![e04b88a3-b684-4cfe-9ddf-ad75bc45daaf-739PM1SA(5)F32B@_B{@3~Q.jpg](/images/post/2022-01-25-licheerv-rtl8723ds-driver/1643093833714-e04b88a3-b684-4cfe-9ddf-ad75bc45daaf-739pm1sa-5-f32b-_b-3-q.jpg)
