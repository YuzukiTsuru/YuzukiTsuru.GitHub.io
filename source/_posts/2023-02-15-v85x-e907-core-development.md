---
title: 'Developing and Using the V85x E907 Coprocessor Core'
tags: [SoC, Allwinner, 'Tina Linux']
date: 2023-02-15 00:00:00
---

The V85x series includes `V853`, `V853s`, `V851s`, and `V851se`. The `s` suffix denotes integrated SiP DDR memory, and the `e` suffix denotes an integrated `ephy`. The SoC integrates a `Cortex-A7 core@900MHz`, a `RISC-V@600MHz` core, and a 0.5 TOPS NPU (`VIP9000PICO_PID0XEE`, `567MACS`, `576 x 348M x 2 ≈ 500GOPS`). The RISC-V coprocessor core is the T-Head XuanTie E907.

# The E907 Platform

XuanTie E907 is a fully synthesizable high-end MCU processor compatible with the RV32IMAC instruction set, delivering substantial integer performance gains and energy-efficient floating-point execution. Key features of the E907 include single- and double-precision floating-point units and fast interrupt response.

![img](/images/post/2023-02-15-v85x-e907-core-development/E907特性.jpg)

On the V85x platform, the E907 implements RV32IMAC without the P (packed-SIMD) extension.

# V85x Platform Block Diagrams

## V851s

![image-20230215121222899](/images/post/2023-02-15-v85x-e907-core-development/image-20230215121222899.png)

## SoC Architecture Diagram

![image-20230215122305111](/images/post/2023-02-15-v85x-e907-core-development/image-20230215122305111.png)

## Memory Map

![image-20230215122626778](/images/post/2023-02-15-v85x-e907-core-development/image-20230215122626778.png)

![image-20230215122648192](/images/post/2023-02-15-v85x-e907-core-development/image-20230215122648192.png)

## E907 Subsystem Block Diagram

![image-20230215122832524](/images/post/2023-02-15-v85x-e907-core-development/image-20230215122832524.png)

Specific register configurations are not covered in detail here; refer to the datasheet [V851S&V851SE_Datasheet_V1.0.pdf](https://github.com/YuzukiHD/Yuzukilizard/blob/master/Hardware/Datasheets/V851S%26V851SE_Datasheet_V1.0.pdf).

Heterogeneous inter-core communication on V853 uses MSGBOX in hardware and AMP with the RPMsg protocol in software. The A7 core uses the standard Linux RPMsg driver framework, while the E907 core runs the OpenAMP heterogeneous communication framework.

### AMP and RPMsg

The A7 main core and the E907 auxiliary core on V853 have completely different architectures. To maximize their capabilities and collaborate on tasks, each core runs a different operating system. Combining cores of different architectures and their respective software stacks forms an AMP (Asymmetric Multiprocessing) system.

Because the two cores collaborate, heterogeneous multiprocessing systems typically adopt a Master–Remote topology: the master core boots first and then brings up the remote core. Once both operating systems are running, they communicate via IPC (Inter-Processor Communication), of which RPMsg is one implementation.

In an AMP system, the two cores communicate through shared memory and signal events via AMP interrupts. Memory management is handled by the master core.

![image-20220704155816774](/images/post/2023-02-15-v85x-e907-core-development/image-20220704155816774.png)

# Software Adaptation

Using the BSP package, configure the Device Tree as follows:

```
reserved-memory {                               // Configure reserved memory regions
	e907_dram: riscv_memserve {                 // Memory used by the RISC-V core
		reg = <0x0 0x43c00000 0x0 0x00400000>;  // Start address 0x43c00000, size 4MB
		no-map;
	};

	vdev0buffer: vdev0buffer@0x43000000 {       // Reserved memory for vdev buffer
		compatible = "shared-dma-pool";
		reg = <0x0 0x43000000 0x0 0x40000>;
		no-map;
	};

	vdev0vring0: vdev0vring0@0x43040000 {       // Communication vring0
		reg = <0x0 0x43040000 0x0 0x20000>;
		no-map;
	};

	vdev0vring1: vdev0vring1@0x43060000 {       // Communication vring1
		reg = <0x0 0x43060000 0x0 0x20000>;
		no-map;
	};
};

e907_rproc: e907_rproc@0 {                      // rproc configuration
	compatible = "allwinner,sun8iw21p1-e907-rproc";
	clock-frequency = <600000000>;
	memory-region = <&e907_dram>, <&vdev0buffer>,
				<&vdev0vring0>, <&vdev0vring1>;

	mboxes = <&msgbox 0>;
	mbox-names = "mbox-chan";
	iommus = <&mmu_aw 5 1>;

	memory-mappings =
			/* DA 	         len         PA */
			/* DDR for e907  */
			< 0x43c00000 0x00400000 0x43c00000 >;
	core-name = "sun8iw21p1-e907";
	firmware-name = "melis-elf";
	status = "okay";
};

rpbuf_controller0: rpbuf_controller@0 {        // rpbuf controller configuration
	compatible = "allwinner,rpbuf-controller";
	remoteproc = <&e907_rproc>;
	ctrl_id = <0>;	/* index of /dev/rpbuf_ctrl */
	iommus = <&mmu_aw 5 1>;
	status = "okay";
};

rpbuf_sample: rpbuf_sample@0 {
	compatible = "allwinner,rpbuf-sample";
	rpbuf = <&rpbuf_controller0>;
	status = "okay";
};

msgbox: msgbox@3003000 {                       // msgbox configuration
	compatible = "allwinner,sunxi-msgbox";
	#mbox-cells = <1>;
	reg = <0x0 0x03003000 0x0 0x1000>,
		<0x0 0x06020000 0x0 0x1000>;
	interrupts = <GIC_SPI 0 IRQ_TYPE_LEVEL_HIGH>,
				<GIC_SPI 1 IRQ_TYPE_LEVEL_HIGH>;
	clocks = <&clk_msgbox0>;
	clock-names = "msgbox0";
	local_id = <0>;
	status = "okay";
};

e907_standby: e907_standby@0 {
	compatible = "allwinner,sunxi-e907-standby";

	firmware = "riscv.fex";
	mboxes = <&msgbox 1>;
	mbox-names = "mbox-chan";
	power-domains = <&pd V853_PD_E907>;
	status = "okay";
};
```

## Memory Partitioning

Configure the memory regions for the coprocessor in the Device Tree, including its own execution memory, device communication buffers, and vring buffers. Here, the E907 executes in DRAM, whose base address can be found in the datasheet:

![image-20230215131405440](/images/post/2023-02-15-v85x-e907-core-development/image-20230215131405440.png)

Typically, we place the coprocessor's memory at the end of DRAM. For example, the V851s has 64 MiB of DRAM spanning `0x40000000 - 0x44000000`, so we place the 4 MiB E907 region at `0x43c00000`. Similarly, on the V853s with 128 MiB of RAM, it can be placed at `0x47C00000`, and so on. Shared buffer regions can be placed nearby.

```
reserved-memory {                               // Configure reserved memory regions
	e907_dram: riscv_memserve {                 // Memory used by the RISC-V core
		reg = <0x0 0x43c00000 0x0 0x00400000>;  // Start address 0x43c00000, size 4MB
		no-map;
	};

	vdev0buffer: vdev0buffer@0x43000000 {       // Reserved memory for vdev buffer
		compatible = "shared-dma-pool";
		reg = <0x0 0x43000000 0x0 0x40000>;
		no-map;
	};

	vdev0vring0: vdev0vring0@0x43040000 {       // Communication vring0
		reg = <0x0 0x43040000 0x0 0x20000>;
		no-map;
	};

	vdev0vring1: vdev0vring1@0x43060000 {       // Communication vring1
		reg = <0x0 0x43060000 0x0 0x20000>;
		no-map;
	};
};
```

Next, update the `e907` linker script at `e907_rtos/rtos/source/projects/v851-e907-lizard/kernel.lds` so `ORIGIN` matches the reserved memory address above:

```
MEMORY
{
   /*DRAM_KERNEL: 4M */
   DRAM_SEG_KRN (rwx) : ORIGIN = 0x43c00000, LENGTH = 0x00400000
}
```

Then configure the coprocessor's `defconfig` at `e907_rtos/rtos/source/projects/v851-e907-lizard/configs/defconfig` to match:

```
CONFIG_DRAM_PHYBASE=0x43c00000
CONFIG_DRAM_VIRTBASE=0x43c00000
CONFIG_DRAM_SIZE=0x0400000
```

# Booting the Coprocessor

The boot sequence for starting the coprocessor from Linux is illustrated below (fast-boot scenarios are not covered here):

![img](/images/post/2023-02-15-v85x-e907-core-development/2022-07-19-15-33-28-image.png)

1. Load firmware
   1. Call the `firmware` interface to retrieve the firmware image from the filesystem.
   2. Parse the firmware's `resource_table` section, which specifies:
      1. Required memory regions (allocated by `Linux` and configured via Device Tree)
      2. The `vdev` device used (fixed to one)
      3. The `vring` queues used (fixed to two)
   3. Load the firmware segments to the target physical addresses.
2. Register the `rpmsg virtio` device
   1. Provide `vdev->ops` (implemented on top of the `virtio` interface).
   2. Match with the `rpmsg_bus` driver to complete `rpmsg` initialization.
3. Start the coprocessor
   1. Invoke `rproc->ops->start`.

## 1. Loading the Firmware

The driver is located at `kernel/linux-4.9/drivers/remoteproc/sunxi_rproc_firmware.c`.

First, `sunxi_request_firmware` is called:

```c
int sunxi_request_firmware(const struct firmware **fw, const char *name, struct device *dev)
{
	int ret, index;
	struct firmware *fw_p = NULL;
	u32 img_addr, img_len;

	ret = sunxi_find_firmware_storage();
	if (ret < 0) {
		dev_warn(dev, "Can't finded boot_package head\n");
		return -ENODEV;
	}

	index = ret;

	ret = sunxi_firmware_get_info(dev, index, name, &img_addr, &img_len);
	if (ret < 0) {
		dev_warn(dev, "failed to read boot_package item\n");
		ret = -EFAULT;
		goto out;
	}

	ret = sunxi_firmware_get_data(dev, index, img_addr, img_len, &fw_p);
	if (ret < 0) {
		dev_err(dev, "failed to read Firmware\n");
		ret = -ENOMEM;
		goto out;
	}

	*fw = fw_p;
out:
	return ret;
}
```

The driver searches fixed storage locations via `sunxi_find_firmware_storage`, including `lib/firmware`, `/dev/mtd0`, `/dev/mtd1`, and `/dev/mmcblk0`. When booting from Linux, placing the firmware in `/lib/firmware` is sufficient.

```c
static int sunxi_find_firmware_storage(void)
{
	struct firmware_head_info *head;
	int i, len, ret;
	loff_t pos;
	const char *path;
	u32 flag;

	len = sizeof(*head);
	head = kmalloc(len, GFP_KERNEL);
	if (!head)
		return -ENOMEM;

	ret = sunxi_get_storage_type();

	for (i = 0; i < ARRAY_SIZE(firmware_storages); i++) {
		path = firmware_storages[i].path;
		pos = firmware_storages[i].head_off;
		flag = firmware_storages[i].flag;

		if (flag != ret)
			continue;

		pr_debug("try to open %s\n", path);

		ret = sunxi_firmware_read(path, head, len, &pos, flag);
		if (ret < 0)
			pr_err("open %s failed,ret=%d\n", path, ret);

		if (ret != len)
			continue;

		if (head->magic == FIRMWARE_MAGIC) {
			kfree(head);
			return i;
		}
	}

	kfree(head);

	return -ENODEV;
}
```

## 2. Configuring Clocks and Boot

Clock setup and coprocessor boot routines are implemented in `kernel/linux-4.9/drivers/remoteproc/sunxi_rproc_boot.c` for reference:

```c
struct sunxi_core *sunxi_remote_core_find(const char *name);

int sunxi_core_init(struct sunxi_core *core);

void sunxi_core_deinit(struct sunxi_core *core);

int sunxi_core_start(struct sunxi_core *core);

int sunxi_core_is_start(struct sunxi_core *core);

int sunxi_core_stop(struct sunxi_core *core);

void sunxi_core_set_start_addr(struct sunxi_core *core, u32 addr);

void sunxi_core_set_freq(struct sunxi_core *core, u32 freq);
```

### Loading Firmware via debugfs

Because the remoteproc sysfs/debugfs interfaces are registered, you can start the coprocessor directly from the shell. Assuming the ELF image is named `e907.elf` and placed in `/lib/firmware`:

```
echo e907.elf > /sys/kernel/debug/remoteproc/remoteproc0/firmware
echo start > /sys/kernel/debug/remoteproc/remoteproc0/state
```

# E907 Coprocessor Development

An RTOS SDK based on the RT-Thread (RTT) kernel is available at [https://github.com/YuzukiHD/Yuzukilizard/tree/master/Software/BSP/e907_rtos](https://github.com/YuzukiHD/Yuzukilizard/tree/master/Software/BSP/e907_rtos).

This development package is also pre-installed in the provided Docker image for direct use.

## Setting Up the Development Environment

### Using Docker

Pull the `gloomyghost/yuzukilizard` image directly:

```
 docker pull gloomyghost/yuzukilizard
```

![image-20230215133501502](/images/post/2023-02-15-v85x-e907-core-development/image-20230215133501502.png)

### Manual Environment Setup

Clone the repository with `git` (do not download the ZIP archive from GitHub, as it breaks symlinks and file permissions):

```
git clone --depth=1 https://github.com/YuzukiHD/Yuzukilizard.git
```

![image-20230215133017293](/images/post/2023-02-15-v85x-e907-core-development/image-20230215133017293.png)

Copy `e907_rtos` to the current working directory:

```
 cp -rf Yuzukilizard/Software/BSP/e907_rtos/ . && cd e907_rtos
```

Download the compiler toolchain into the target directory:

```
cd rtos/tools/xcompiler/on_linux/compiler/ && wget https://github.com/YuzukiHD/Yuzukilizard/releases/download/Compiler.0.0.1/riscv64-elf-x86_64-20201104.tar.gz && cd -
```

![image-20230215133709126](/images/post/2023-02-15-v85x-e907-core-development/image-20230215133709126.png)

## Building Your First ELF Image

Enter the `rtos/source` directory:

```
cd rtos/source/
```

![image-20230215133820910](/images/post/2023-02-15-v85x-e907-core-development/image-20230215133820910.png)

Source the environment script and select the board target with `lunch`:

```
source melis-env.sh;lunch
```

![image-20230215133922058](/images/post/2023-02-15-v85x-e907-core-development/image-20230215133922058.png)

Run `make -j` to build; the build script automatically extracts and configures the toolchain. Once complete, the firmware ELF is output at `ekernel/melis30.elf`.

```
make -j
```

![image-20230215134015333](/images/post/2023-02-15-v85x-e907-core-development/image-20230215134015333.png)

## Configuring the Coprocessor System

The coprocessor build system uses `kconfig` just like the Linux kernel. Run `make menuconfig` to open the configuration menu:

![image-20230215134155560](/images/post/2023-02-15-v85x-e907-core-development/image-20230215134155560.png)

Usage is identical to standard `menuconfig` and needs no further elaboration.

# Using the Coprocessor

## Using UART for the Coprocessor Console

First, configure the `PINMUX` settings in `e907_rtos/rtos/source/projects/v851-e907-lizard/configs/sys_config.fex`. Here we use `UART3` on pins `PE12` and `PE13` with `mux` function `7`:

```
[uart3]
uart_tx         = port:PE12<7><1><default><default>
uart_rx         = port:PE13<7><1><default><default>
```

Next, run `make menuconfig` to select `uart3` as the console output:

```
 Kernel Setup  --->
 	Drivers Setup  --->
 		Melis Source Support  --->
 			[*] Support Serial Driver
 		SoC HAL Drivers  --->
 			Common Option  --->
 				[*] enable sysconfig                // Enable reading and parsing sys_config.fex
 			UART Devices  --->
 				[*] enable uart driver              // Enable UART driver
 				[*]   support uart3 device          // Enable uart3
 				(3)   cli uart port number          // Assign CLI to uart3
 Subsystem support  --->
 	devicetree support  --->
 		[*] support traditional fex configuration method parser. // Enable sys_config.fex parser
```

Configure the corresponding pins and `mux` in the Linux Device Tree:

![2](/images/post/2023-02-15-v85x-e907-core-development/2.png)

If the pins and `mux` are omitted from the Device Tree, the Linux kernel helpfully puts unused pins into `io_disable` state. Because `UART` is accessed via `iommu`, this renders the I/O pins unusable, as shown below:

![4BBXHRX_1T@MH7K}{4TXNKY](/images/post/2023-02-15-v85x-e907-core-development/4BBXHRX_1T@MH7K}{4TXNKY.png)

![222](/images/post/2023-02-15-v85x-e907-core-development/222.png)

In addition, set the `uart3` node status to `"disabled"` in the Linux Device Tree so the kernel does not claim the peripheral first:

```
&uart3 {
        pinctrl-names = "default", "sleep";
        pinctrl-0 = <&uart3_pins_active>;
        pinctrl-1 = <&uart3_pins_sleep>;
        status = "disabled";
};
```

If left as `"okay"`, the following errors will appear:

```
uart: create mailbox fail
uart: irq for uart3 already enabled
uart: create mailbox fail
```

After booting the coprocessor firmware, console output appears on UART3:

![image-20230215131216802](/images/post/2023-02-15-v85x-e907-core-development/image-20230215131216802.png)

## Inter-Core Communication

### Creating Communication Endpoints

After booting the coprocessor, run `eptdev_bind test 2` on the E907 console to create two listening endpoints. You can inspect active listeners with `rpmsg_list_listen`:

![image-20230215135619996](/images/post/2023-02-15-v85x-e907-core-development/image-20230215135619996.png)

Next, open the corresponding endpoints on the Linux side. Since two listeners were created above, open two nodes here as well:

```
echo test > /sys/class/rpmsg/rpmsg_ctrl0/open
echo test > /sys/class/rpmsg/rpmsg_ctrl0/open
```

![image-20230215135802471](/images/post/2023-02-15-v85x-e907-core-development/image-20230215135802471.png)

Device nodes `/dev/rpmsg0` and `/dev/rpmsg1` will now appear under `/dev/`:

![image-20230215135907700](/images/post/2023-02-15-v85x-e907-core-development/image-20230215135907700.png)

Endpoint creation is also logged on the coprocessor console:

![image-20230215140011440](/images/post/2023-02-15-v85x-e907-core-development/image-20230215140011440.png)

### Sending and Receiving Messages

#### Linux -> E907

Write directly to the device nodes on the Linux side using `echo`:

```
echo "Linux Message 0" > /dev/rpmsg0
echo "Linux Message 0" > /dev/rpmsg1
```

![image-20230215140146824](/images/post/2023-02-15-v85x-e907-core-development/image-20230215140146824.png)

The coprocessor receives the messages immediately:

![image-20230215140239518](/images/post/2023-02-15-v85x-e907-core-development/image-20230215140239518.png)

#### E907 -> Linux

Use `eptdev_send` with syntax `eptdev_send <id> <data>`:

```
eptdev_send 0 "E907 Message"
eptdev_send 1 "E907 Message"
```

![image-20230215140457024](/images/post/2023-02-15-v85x-e907-core-development/image-20230215140457024.png)

Read the messages on the Linux side:

```
cat /dev/rpmsg0
cat /dev/rpmsg1
```

![image-20230215140548983](/images/post/2023-02-15-v85x-e907-core-development/image-20230215140548983.png)

You can keep listening continuously; for instance, sending multiple messages from the E907:

![image-20230215140641612](/images/post/2023-02-15-v85x-e907-core-development/image-20230215140641612.png)

results in each incoming message appearing on the Linux side:

![image-20230215140704356](/images/post/2023-02-15-v85x-e907-core-development/image-20230215140704356.png)

### Closing Endpoints

To close endpoints from the Linux side, write `<id>` to the `close` sysfs node:

```
echo 0 > /sys/class/rpmsg/rpmsg_ctrl0/close
echo 1 > /sys/class/rpmsg/rpmsg_ctrl0/close
```

![image-20230215140946705](/images/post/2023-02-15-v85x-e907-core-development/image-20230215140946705.png)

The E907 console logs the link closure as well:

![image-20230215140935523](/images/post/2023-02-15-v85x-e907-core-development/image-20230215140935523.png)

## RPMsg Notes

1. Endpoints are the foundation of `rpmsg` communication; each endpoint has `src` and `dst` addresses ranging from `1` to `1023` (excluding `0x35`).
2. Each `rpmsg` packet carries up to `512 - 16` bytes of payload (512-byte buffer minus a 16-byte header).
3. `rpmsg` uses a `name server` mechanism: when an endpoint name created by the `E907` matches an `rpmsg` driver registered in `Linux`, the `rpmsg bus` invokes its `probe` callback. Therefore, if the `Linux` side needs to initiate endpoint creation and notify the `e907`, use the `rpmsg_ctrl` driver described above.
4. `rpmsg` invokes callbacks serially, so avoid long-running operations inside an `rpmsg_driver` callback to prevent blocking other `rpmsg` drivers.

## Custom Coprocessor Application

The coprocessor application entry point is located at `e907_rtos/rtos/source/projects/v851-e907-lizard/src/main.c`:

```
#include <stdio.h>
#include <openamp/sunxi_helper/openamp.h>

int app_entry(void *param)
{
    return 0;
}
```

You can implement your custom firmware logic inside `app_entry`.

## Custom Coprocessor Shell Commands

The SDK provides the `FINSH_FUNCTION_EXPORT_ALIAS` macro for exporting shell commands:

```
FINSH_FUNCTION_EXPORT_ALIAS(<function_name>, <command>, <command_description>)
```

For example, to register a `hello` command that prints `Hello World` with the description `Show Hello World`:

```c
int hello_cmd(int argc, const char **argv)
{
    printf("Hello World\n");
}
FINSH_FUNCTION_EXPORT_ALIAS(hello_cmd, hello, Show Hello World)
```

The command and its output will then be available on the coprocessor shell:

![image-20230215142007978](/images/post/2023-02-15-v85x-e907-core-development/image-20230215142007978.png)
