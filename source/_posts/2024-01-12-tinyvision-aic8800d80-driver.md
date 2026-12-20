---
title: 'Porting the AIC8800D80 Wi-Fi and Bluetooth Driver to TinyVision'
tags: [Linux, Allwinner, Arm, WiFi]
date: 2024-01-12 00:00:00
---

TinyVision exposes the Wi-Fi module over GPIO, and the companion Wi-Fi module uses the AIC8800D80 as its main controller chip.

Resource download link for this article: https://github.com/YuzukiHD/YuzukiHD.github.io/releases/tag/20240112

## Porting the Driver to Linux 4.9

### Linux 4.9 BSP Kernel Driver

After downloading the driver, you will obtain a `tar.gz` archive.

![image-20240115145222134](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115145222134.png)

Extract the archive to find the following driver files and directories.

![image-20240115145406939](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115145406939.png)

Navigate to `linux-4.9/drivers/net/wireless` in the kernel source tree, create a new directory named `aic8800`, and place the extracted driver files and directories into `aic8800`.

![image-20240115145530599](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115145530599.png)

Modify `linux-4.9/drivers/net/wireless/Kconfig` and add the following line:

```c
source "drivers/net/wireless/aic8800/Kconfig"
```

![image-20240115145601334](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115145601334.png)

Modify `linux-4.9/drivers/net/wireless/Makefile` and add the following line:

```c
obj-$(CONFIG_AIC_WLAN_SUPPORT) += aic8800/
```

![image-20240115145650592](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115145650592.png)

Open the kernel configuration menu (`menuconfig`) and enable the following options:

```
Device Drivers  --->
	[*] Network device support  --->
		[*]   Wireless LAN  --->
			[*]   AIC wireless Support
				  Enable Chip Interface (SDIO interface support)  --->
			<M>   AIC8800 wlan Support
			<M>   AIC8800 bluetooth Support (UART)
```

![image-20240115150856511](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115150856511.png)

After compilation, the corresponding kernel driver modules will be generated.

![image-20240115150831849](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115150831849.png)

They should be loaded in the following order:

```
insmod aic8800_bsp.ko
insmod aic8800_fdrv.ko
insmod aic8800_btlpm.ko
```

### Linux 4.9 BSP Device Tree

The device tree configuration is shown below. According to the schematic, `REG_ON` is connected to `PE6` and `HOSTWAKE` is connected to `PE7`:

```dts
wlan: wlan@0 {
	compatible    = "allwinner,sunxi-wlan";
	pinctrl-names = "default";
	clock-names   = "32k-fanout0";
	clocks        = <&clk_fanout0>;
	wlan_busnum   = <0x1>;
	wlan_regon    = <&pio PE 6 1 0x1 0x2 0>;
	wlan_hostwake = <&pio PE 7 14 0x1 0x2 0>;
	chip_en;
	power_en;
	status        = "okay";
	wakeup-source;
};
```

![image-20240115151211548](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115151211548.png)

### Tina SDK Porting

The Tina SDK provides OpenWrt-based automation mechanisms, so you can follow the OpenWrt approach to port these drivers and firmware.

#### Wi-Fi Firmware Porting

Download `aic8800-firmware.tar.gz`, which contains the firmware used by the Wi-Fi module.

![image-20240115151604351](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115151604351.png)

Extract it and copy the contents to `package/firmware/linux-firmware/aic8800`.

![image-20240115151709361](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115151709361.png)

Next, open `target/allwinner/v851se-common/modules.mk` and append the following content at the end of the file:

```makefile
define KernelPackage/net-aic8800
  SUBMENU:=$(WIRELESS_MENU)
  TITLE:=aic8800 support (staging)
  DEPENDS:=+@IPV6 +@USES_AICSEMI
  KCONFIG:=\
    CONFIG_AIC8800_BTLPM_SUPPORT=m \
    CONFIG_AIC8800_WLAN_SUPPORT=m \
    CONFIG_AIC_WLAN_SUPPORT=m \
    CONFIG_PM=y \
    CONFIG_RFKILL=y \
    CONFIG_RFKILL_PM=y \
    CONFIG_RFKILL_GPIO=y

  FILES+=$(LINUX_DIR)/drivers/net/wireless/aic8800/aic8800_bsp/aic8800_bsp.ko
  FILES+=$(LINUX_DIR)/drivers/net/wireless/aic8800/aic8800_btlpm/aic8800_btlpm.ko
  FILES+=$(LINUX_DIR)/drivers/net/wireless/aic8800/aic8800_fdrv/aic8800_fdrv.ko
  AUTOLOAD:=$(call AutoProbe,aic8800_bsp aic8800_btlpm aic8800_fdrv)
endef

define KernelPackage/net-aic8800/description
 Kernel modules for aic8800 support
endef

$(eval $(call KernelPackage,net-aic8800))
```

This configuration allows Tina to automatically collect the `.ko` kernel modules from the kernel build directory and package them into the root filesystem.

![image-20240115151917530](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115151917530.png)

#### Configuring Automatic Module Loading

Modify `target/allwinner/v851se-tinyvision/busybox-init-base-files/etc/init.d/rc.modules` and add the following lines so the modules are loaded automatically at boot:

```c
#!/bin/sh
insmod /lib/modules/4.9.191/aic8800_bsp.ko
insmod /lib/modules/4.9.191/aic8800_fdrv.ko
insmod /lib/modules/4.9.191/aic8800_btlpm.ko
```

#### Configuring the Wi-Fi Daemon

Create a new file `target/allwinner/v851se-tinyvision/busybox-init-base-files/etc/init.d/S50wifidaemon` with the following content to initialize Wi-Fi and set its mode after the modules are loaded at boot:

```
#!/bin/sh
#
# Start wifi_daemon....
#

start() {
      printf "Starting wifi_daemon....: "
	  wifi_daemon
	  sleep 2
	  wifi -o sta
}

stop() {
	printf "Stopping wifi_daemon: "
}

case "$1" in
    start)
	start
	;;
    stop)
	stop
	;;
    restart|reload)
	stop
	start
	;;
  *)
	echo "Usage: $0 {start|stop|restart}"
	exit 1
esac

exit $?
```

#### Configuring Wi-Fi Firmware in Tina

Open the Tina configuration menu and enable the following options:

```
Allwinner  --->
	Wireless  --->
		<*> wifimanager-v2.0................................... Tina wifimanager-v2.0
		-*- wirelesscommon............................. Allwinner Wi-Fi/BT Public lib

Firmware  --->
	<*> aic8800-firmware.................................... AIC aic8800 firmware

Kernel modules  --->
	Wireless Drivers  --->
		<*> kmod-net-aic8800............................... aic8800 support (staging)
```

### Testing

Power on and boot the board; the kernel log confirms that the Wi-Fi device mounts properly.

![image-20240115152521341](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115152521341.png)

The Wi-Fi initialization process starts as expected.

![image-20240115152554437](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115152554437.png)

## Porting the Driver to Linux 5.15

### Linux 5.15 Kernel Driver

After downloading the driver, you will obtain a `tar.gz` archive.

![image-20240115145222134](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115145222134.png)

Extract the archive to find the following driver files and directories.

![image-20240115145406939](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115145406939.png)

Because Linux 5.15 keeps the core kernel tree close to mainline, out-of-tree third-party drivers should not be placed directly inside the kernel directory. Instead, place the driver inside the `bsp` directory.

Navigate to `bsp/drivers/net/wireless`, create a new directory named `aic8800`, and place the extracted driver files and directories into `aic8800`.

![image-20240115161401833](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115161401833.png)

Modify `bsp/drivers/net/wireless/Kconfig` and add the following line:

```c
source "bsp/drivers/net/wireless/aic8800/Kconfig"
```

![image-20240115163522102](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115163522102.png)

Modify `bsp/drivers/net/wireless/Makefile` and add the following line:

```c
obj-$(CONFIG_AIC_WLAN_SUPPORT) += aic8800/
```

![image-20240115145650592](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115145650592.png)

Update `bsp/drivers/net/wireless/aic8800/Kconfig` so its paths reference the `bsp` directory:

![image-20240115163428151](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115163428151.png)

```
if AIC_WLAN_SUPPORT
source "bsp/drivers/net/wireless/aic8800/aic8800_fdrv/Kconfig"
source "bsp/drivers/net/wireless/aic8800/aic8800_btlpm/Kconfig"
endif

if AIC_INTF_USB
source "bsp/drivers/net/wireless/aic8800/aic8800_btusb/Kconfig"
endif
```

Open the kernel configuration menu (`menuconfig`) and enable the following options:

```
[*] Networking support  --->
	<*>   Bluetooth subsystem support  --->
		[*]   Bluetooth Classic (BR/EDR) features (NEW)
		<*>     RFCOMM protocol support
		[*]       RFCOMM TTY support
		[*]   Bluetooth Low Energy (LE) features
		[*]   Export Bluetooth internals in debugfs
			  Bluetooth device drivers  --->
				  <*> HCI UART driver
				  [*]   UART (H4) protocol support
	-*-   Wireless  --->
		<*>   cfg80211 - wireless configuration API
		[ ]     nl80211 testmode command
		[ ]     enable developer warnings
		[ ]     cfg80211 certification onus
		[*]     enable powersave by default
		[ ]     cfg80211 DebugFS entries
		[*]     support CRDA
		[*]     cfg80211 wireless extensions compatibility
		<*>   Generic IEEE 802.11 Networking Stack (mac80211)
	<*>   RF switch subsystem support  --->
		[*]   RF switch input support
		<*>   GPIO RFKILL driver

Device Drivers  --->
	Network device support  --->
		[*]   Wireless LAN  --->
			[*]   AIC wireless Support
				  Enable Chip Interface (SDIO interface support)  --->
			<M>   AIC8800 wlan Support
			<M>   AIC8800 bluetooth Support (UART)
	Misc Devices Drivers  --->
		<*> Allwinner rfkill driver
		<*> Allwinner Network MAC Addess Manager
```

### Linux 5.15 Device Tree

```
&rfkill {
	compatible = "allwinner,sunxi-rfkill";
	chip_en;
	power_en;
	pinctrl-0;
	pinctrl-names;
	status = "okay";

	/* wlan session */
	wlan {
		compatible    = "allwinner,sunxi-wlan";
		wlan_busnum   = <0x1>;
		wlan_regon    = <&pio PE 6 GPIO_ACTIVE_HIGH>;
		wlan_hostwake = <&pio PE 7 GPIO_ACTIVE_HIGH>;
		wakeup-source;
	};

	/* bt session */
	bt {
		compatible    = "allwinner,sunxi-bt";
		bt_rst_n      = <&pio PE 8 GPIO_ACTIVE_LOW>;
	};
};

&addr_mgt {
	compatible     = "allwinner,sunxi-addr_mgt";
	type_addr_wifi = <0x0>;
	type_addr_bt   = <0x0>;
	type_addr_eth  = <0x0>;
	status         = "okay";
};

&btlpm {
	compatible  = "allwinner,sunxi-btlpm";
	uart_index  = <0x2>;
	bt_wake     = <&pio PE 9 GPIO_ACTIVE_HIGH>;
	bt_hostwake = <&pio PE 10 GPIO_ACTIVE_HIGH>; /* unused */
	wakeup-source;
	status      = "okay";
};
```

During compilation, you can observe the corresponding `.ko` modules being built.

![image-20240115164630796](../images/post/2024-01-12-tinyvision-aic8800d80-driver/image-20240115164630796.png)

### Testing

Because Linux 5.15 is not coupled to Tina, a prebuilt `debian rootfs` is used directly for testing here.

Deploy the compiled kernel and `.ko` driver modules above, and place the firmware files into the `/lib/firmware/` directory inside the rootfs.
