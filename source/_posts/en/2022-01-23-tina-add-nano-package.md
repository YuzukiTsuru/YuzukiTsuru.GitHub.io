---
title: 'Adding a New Package to Tina: nano Editor'
tags: [Linux, 'Tina Linux']
date: 2022-01-23 00:00:00
---

Tina is convenient to work with since it is based on OpenWrt. However, after searching through `make menuconfig`, the `nano` editor was nowhere to be found. As a `nano` user, I decided to add it as a new package.

Because Tina is built on OpenWrt, standard OpenWrt packages are compatible. You can locate the package on the official OpenWrt website:

https://openwrt.org/packages/pkgdata/nano

Click **Source Code** to jump to the package source repository:

https://github.com/openwrt/packages/tree/openwrt-21.02/utils/nano

Copy the `Makefile`, patches, and all other files into the `tina-d1-open/packages/utils/nano/` directory (create the directory if it does not exist).

![image-20220123142919659](/images/post/2022-01-23-tina-add-nano-package/image-20220123142919659.png)

Some packages contain more than just a `Makefile` (such as `vim`); in those cases, copy all files in the directory over.

![image-20220123143030951](/images/post/2022-01-23-tina-add-nano-package/image-20220123143030951.png)

Rebuild the package index files:

```
lunch
make menuconfig
```

Edit the `Makefile` and replace `$(INCLUDE_DIR)` with `$(BUILD_DIR)`.

For example, change:

```
include $(INCLUDE_DIR)/package.mk
include $(INCLUDE_DIR)/host-build.mk
```

to:

```
include $(BUILD_DIR)/package.mk
include $(BUILD_DIR)/host-build.mk
```

The following two replacements may not appear in every `Makefile`. If they are absent, skip them; if they are present, update them as well so the package does not get built directly into the `build` directory:

In `PKG_BUILD_DIR:=$(BUILD_DIR)`, replace `$(BUILD_DIR)` with `$(COMPILE_DIR)`.

In `PKG_BUILD_DIR_HOST:=$(BUILD_DIR_HOST)`, replace `$(BUILD_DIR_HOST)` with `$(COMPILE_DIR_HOST)`.

You will now find `nano` under `Utilities` -> `Editors`.

![image-20220123143114732](/images/post/2022-01-23-tina-add-nano-package/image-20220123143114732.png)
