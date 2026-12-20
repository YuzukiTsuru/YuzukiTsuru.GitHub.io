---
title: 'U-Boot DTB Compilation Error: syntax error; FATAL ERROR: Unable to parse input tree'
tags: [Linux, Embedded, Bootloader]
date: 2021-09-02 00:00:00
---

This error occurred when compiling U-Boot following the tutorial at [https://wiki.sipeed.com/soft/Lichee/zh/Nano-Doc-Backup/get_started/first_eat.html](https://wiki.sipeed.com/soft/Lichee/zh/Nano-Doc-Backup/get_started/first_eat.html).

#### Error Message

```bash
  LD      examples/standalone/libstubs.o
  LD      examples/standalone/hello_world
  OBJCOPY examples/standalone/hello_world.srec
  OBJCOPY examples/standalone/hello_world.bin
  LD      u-boot
  DTC     arch/arm/dts/suniv-f1c100s-licheepi-nano.dtb
Error: arch/arm/dts/.suniv-f1c100s-licheepi-nano.dtb.pre.tmp:54.1-10 syntax error
FATAL ERROR: Unable to parse input tree
make[2]: *** [scripts/Makefile.lib:329: arch/arm/dts/suniv-f1c100s-licheepi-nano.dtb] Error 1
make[1]: *** [dts/Makefile:51: arch/arm/dts/suniv-f1c100s-licheepi-nano.dtb] Error 2
make: *** [Makefile:877: dts/dt.dtb] Error 2
```

Inspection showed an escape character on the last line of the generated `.suniv-f1c100s-licheepi-nano.dtb.pre.tmp` file.

```text
...
&usbphy {
	usb0_id_det-gpio = <&pio 4 2 GPIO_ACTIVE_HIGH>; /* PE2 */
	status = "okay";
};
\#include "sunxi-u-boot.dtsi"  // Should be #include "sunxi-u-boot.dtsi"; the extra \ causes a syntax error
```

#### Solution

Modify line 321 of `scripts/Makefile.lib`:

```patch
    quiet_cmd_dtc = DTC     $@
    # Modified for U-Boot
    # Bring in any U-Boot-specific include at the end of the file
    cmd_dtc = mkdir -p $(dir ${dtc-tmp}) ; \
----    (cat $<; $(if $(u_boot_dtsi),echo '\#include "$(u_boot_dtsi)"')) > $(pre-tmp); \
++++    (cat $<; $(if $(u_boot_dtsi),echo '#include "$(u_boot_dtsi)"')) > $(pre-tmp); \
	$(CPP) $(dtc_cpp_flags) -x assembler-with-cpp -o $(dtc-tmp) $(pre-tmp) ; \
	$(DTC) -O dtb -o $@ -b 0 \
		-i $(dir $<) $(DTC_FLAGS) \
		-d $(depfile).dtc.tmp $(dtc-tmp) ; \
	cat $(depfile).pre.tmp $(depfile).dtc.tmp > $(depfile)

```
