---
title: 'OpenixCLI flash Module: Dual-Mode FEL/FES Firmware Flashing Engine'
tags: [Embedded, Firmware, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-flash-module/
---

This article analyzes the state transitions and protocol interaction implementation of the core flashing engine `flash` module in OpenixCLI. USB firmware flashing for Allwinner devices spans two execution stages: when a device enters FEL mode after BootROM startup, the host must first initialize external DRAM and load U-Boot to transition the device into FES mode; when the device is already in FES/Srv mode, the host directly executes storage probing, optional erasure, MBR and UBIFS configuration, Raw/Sparse partition writing, Boot image flashing, and final device mode switching.

## 1. Module Organization and Flash Mode Definitions

`src/flash/` uses the main controller `Flasher` (`mod.rs`) as its dispatch hub, branching downward into `fel_handler/` (covering `dram_init.rs` and `uboot_download.rs`) and `fes_handler/` (encompassing `erase_flag.rs`, `mbr_download.rs`, `ubifs_config.rs`, `boot_download.rs`, and the `partition/` submodule).

Flashing policies are defined by the `FlashMode` enumeration, where each mode maps to specific underlying flash erase flags (`erase_flag`) and partition filtering rules: `Partition` and `KeepData` return erase flag `0x0`, `PartitionErase` returns `0x1`, and `FullErase` returns `0x12`. The execution stage differences between the FEL and FES entry points are summarized in the table below.

| Execution Stage                            | FEL Mode Entry           | FES Mode Entry              |
| ------------------------------------------ | ------------------------ | --------------------------- |
| DRAM Initialization & U-Boot Loading       | Required                 | Skipped (already in U-Boot) |
| USB Re-enumeration & Reconnection          | Required                 | Skipped                     |
| Device Security / Storage / Capacity Query | Required                 | Required                    |
| Flash Erasure                              | Optional per `FlashMode` | Optional per `FlashMode`    |
| MBR, Partition & Boot Writing              | Required                 | Required                    |
| Post-Flash Reboot or Poweroff              | Required                 | Required                    |

## 2. Main Control Flow `Flasher::execute`

`Flasher::execute()` first loads the FES initialization script from the firmware image and establishes a USB context, dynamically configuring the total number of progress stages based on the detected device mode (10 stages in FEL mode, 7 stages in FES mode). If the device is in FEL mode, it sequentially performs DRAM initialization, downloads U-Boot and configuration binaries, and asynchronously polls until the device re-enumerates in FES mode. Execution then converges into `FesHandler::handle()` to complete all flash write operations, and finally issues a reboot or poweroff command. The overall control flow and cross-module sequence are illustrated below.

```mermaid
sequenceDiagram
    participant Flasher as Flasher
    participant FEL as FelHandler
    participant FES as FesHandler
    participant Device as USB Device

    Flasher->>Flasher: Load FES data and initialize USB
    Device-->>Flasher: Return current device mode

    alt FEL Mode
        Flasher->>FEL: handle (DRAM init)
        FEL->>Device: Download and execute FES script
        Device-->>FEL: DRAM ready
        Flasher->>FEL: download_uboot
        FEL->>Device: Sequentially download U-Boot / DTB / sys_config / board_config and jump
        Flasher->>Flasher: reconnect_device (poll for FES re-enumeration)
        Device-->>Flasher: FES/Srv mode device ready
    end

    Flasher->>FES: handle
    FES->>Device: Query secure / storage / flash_size
    opt Non-Partition Mode
        FES->>Device: Issue erase flag
    end
    FES->>Device: Configure UBIFS and write MBR
    loop Each target partition
        FES->>Device: Auto-detect Raw / Sparse, write and verify
    end
    FES->>Device: Write Boot0 / BootPkg
    Flasher->>Device: Set post-tool mode (reboot / poweroff)
```

## 3. FEL Stage: DRAM Initialization, U-Boot Injection, and Asynchronous Reconnection

In FEL mode, `DramInit::execute()` parses the `Boot0Header` at the beginning of the FES script, verifies the `"eGON.BT0"` magic number, downloads the script to `boot0_header.run_addr`, invokes `fel_run` for execution, and polls to confirm DRAM initialization completion.

Once DRAM is ready, `UbootDownload::execute()` parses `UBootHeader` and overwrites its work mode to `WORK_MODE_USB_PRODUCT` (`0x10`). It then writes U-Boot, an optional DTB, `sys_config_bin`, and an optional `board_config` into a contiguous memory region starting at `run_addr`, and jumps to `run_addr` to boot U-Boot:

```rust
let uboot_header = UBootHeader::parse(uboot_data)?;
UBootHeader::set_work_mode(uboot_data, WORK_MODE_USB_PRODUCT);

let run_addr = uboot_header.uboot_head.run_addr;
let uboot_length = uboot_header.uboot_head.uboot_length;

ctx.fel_download(uboot_data, run_addr)?;
if let Some(dtb) = dtb_data {
    ctx.fel_download(dtb, run_addr + uboot_length)?;
}
let sysconfig_addr = run_addr + uboot_length + dtb_data.map_or(0, |d| d.len() as u32);
ctx.fel_download(sysconfig_data, sysconfig_addr)?;
if let Some(board_config) = board_config_data {
    ctx.fel_download(board_config, sysconfig_addr + sysconfig_data.len() as u32)?;
}
ctx.fel_run(run_addr)?;
```

After U-Boot boots, it tears down the original FEL connection and re-enumerates the USB device in FES/Srv mode. `Flasher::reconnect_device()` initially waits 2 seconds for U-Boot initialization, then retries up to 25 times at 1-second intervals, iterating over scanned devices and attempting handshakes until it captures a context in `libefex::DeviceMode::Srv` mode; if the retry limit is exceeded, it returns `FlashError::ReconnectFailed`.

## 4. FES Stage: Erasure, Partition Planning, and Dual-Format Writing

Upon entering `FesHandler::handle()`, the engine executes five steps in a fixed order:

1. **Hardware Attribute Probing**: Queries the secure boot flag `secure`, storage medium type `storage_type`, and total flash capacity `flash_size`.
2. **Erase Flag Dispatch**: Issues the corresponding erase flag to the device when not running in `FlashMode::Partition` mode.
3. **Partition Planning and MBR Writing**: Parses the 16 KB `SunxiMbr` and `sys_partition` configuration from the firmware, filters target partitions according to the flash mode (`KeepData` skips user data partitions such as `udisk`, `private`, and `reserve`, while `Partition` retains only user-specified partition names), and locates each partition payload offset sequentially by `ITEM_ROOTFSFAT16`, `12345678`, and filename; it then completes UBIFS configuration and writes the MBR.
4. **Raw and Sparse Partition Writing**: Computes the total byte size across all target partitions to calibrate progress weights, reads each partition sequentially, and invokes `is_sparse_format()` to determine the image format. For Raw images, it writes data sequentially in chunks of at least 8 KB via `ctx.fes_write` while updating transfer speed and progress in real time, and performs post-write verification if `verify` is enabled. For Android Sparse images, it parses `SparseHeader` and iterates over all `ChunkHeader` entries:
   ```rust
   match chunk_header.chunk_type {
       CHUNK_TYPE_RAW => {
           let write_address = base_address + output_offset * SECTOR_SIZE;
           ctx.fes_write(write_address, chunk_data)?;
           self.logger.update_progress_with_speed(output_offset);
       }
       CHUNK_TYPE_FILL => {
           ctx.fes_write_fill(base_address + output_offset * SECTOR_SIZE,
                              fill_value, chunk_header.chunk_sz)?;
       }
       CHUNK_TYPE_DONT_CARE => {}
       CHUNK_TYPE_CRC32 => {}
   }
   ```
5. **Boot Image Flashing and Post-Flash Action**: `BootDownload::execute()` selects `bootpkg`, `boot0_nor` (SPI NOR), or `boot0_card` based on the secure boot mode and storage medium type and writes it to the boot area; finally, `Flasher::set_device_mode()` maps `post_action` (`reboot`/`poweroff`/`shutdown`) to `FesToolMode` and invokes `ctx.fes_tool_mode()` to trigger target device reboot or poweroff.
