---
title: 'OpenixCLI config Module: Boot Headers, Allwinner MBR, and System Configuration Parsing'
tags: [Embedded, Bootloader, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-config-module/
---

This article analyzes the data structure definitions and binary/text parsing implementations in the OpenixCLI `config` module. During embedded firmware flashing, the host utility must accurately parse four Allwinner-specific low-level configurations: the first-stage bootloader header (Boot0), the second-stage bootloader header (U-Boot), the 16 KB extended master boot record (Sunxi MBR), the INI-formatted partition descriptor (`sys_partition`), and the system storage and DRAM initialization parameters.

## 1. Module Composition and Class Relationships

The `src/config/` directory is organized by format into four submodules: `boot_header.rs`, `mbr_parser.rs`, `partition.rs`, and `sys_config.rs`. The composition relationships among the primary structs are shown below.

```mermaid
classDiagram
    class Boot0Header {
        +jump_instruction: u32
        +magic: [u8; 8]
        +check_sum: u32
        +length: u32
        +run_addr: u32
        +platform: [u8; 8]
        +parse(data)
        +magic_str() String
    }

    class UBootHeader {
        +uboot_head: UBootBaseHeader
        +uboot_data: UBootDataHeader
        +parse(data)
        +set_work_mode(data, mode)
    }

    class UBootDataHeader {
        +dram_para: [u32; 32]
        +run_clock: i32
        +uart_port: i32
        +twi_port: i32
        +work_mode: i32
        +storage_type: i32
    }

    class SunxiMbr {
        +crc32: u32
        +version: u32
        +magic: String
        +part_count: u32
        +partitions: Vec~SunxiPartition~
        +parse(data)
        +to_mbr_info() MbrInfo
    }

    class SunxiPartition {
        +addrhi: u32
        +addrlo: u32
        +lenhi: u32
        +lenlo: u32
        +name: String
        +user_type: u32
        +address() u64
        +length() u64
    }

    class PartitionConfig {
        +name: String
        +size: u64
        +downloadfile: String
        +verify: bool
        +readonly: bool
    }

    class OpenixPartition {
        +partitions: Vec~PartitionConfig~
        +parse_from_data(data)
        +get_partitions()
    }

    UBootHeader --> UBootBaseHeader
    UBootHeader --> UBootDataHeader
    SunxiMbr --> SunxiPartition
    OpenixPartition --> PartitionConfig
```

## 2. Boot0 and U-Boot Header Parsing

All bootloader header structs use `#[repr(C, packed)]` to align strictly with binary firmware offsets. Boot0 serves as the first-stage bootloader, identified by the magic string `"eGON.BT0"`, and carries the jump instruction, checksum, image length, load/run address, and platform string. The U-Boot header is identified by `"uboot"` and consists of `UBootBaseHeader` paired with `UBootDataHeader`, which holds 32 DRAM parameters, UART/TWI GPIO configurations, the operating mode, and the storage type:

```rust
pub const BOOT0_MAGIC: &str = "eGON.BT0";
pub const UBOOT_MAGIC: &str = "uboot";
pub const WORK_MODE_USB_PRODUCT: u32 = 0x10;

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct Boot0Header {
    pub jump_instruction: u32,
    pub magic: [u8; 8],
    pub check_sum: u32,
    pub length: u32,
    pub pub_head_size: u32,
    pub pub_head_vsn: [u8; 4],
    pub ret_addr: u32,
    pub run_addr: u32,
    pub boot_cpu: u32,
    pub platform: [u8; 8],
}

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct UBootBaseHeader {
    pub jump_instruction: u32,
    pub magic: [u8; 8],
    pub check_sum: u32,
    pub align_size: u32,
    pub length: u32,
    pub uboot_length: u32,
    pub version: [u8; 8],
    pub platform: [u8; 8],
    pub run_addr: u32,
}

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct UBootNormalGpioCfg {
    pub port: u8,
    pub port_num: u8,
    pub mul_sel: u8,
    pub pull: u8,
    pub drv_level: u8,
    pub data: u8,
    pub reserved: [u8; 2],
}

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct UBootDataHeader {
    pub dram_para: [u32; 32],
    pub run_clock: i32,
    pub run_core_vol: i32,
    pub uart_port: i32,
    pub uart_gpio: [UBootNormalGpioCfg; 2],
    pub twi_port: i32,
    pub twi_gpio: [UBootNormalGpioCfg; 2],
    pub work_mode: i32,
    pub storage_type: i32,
}
```

Before loading U-Boot in FEL mode to enter the flashing state, the flashing engine invokes `UBootHeader::set_work_mode(uboot_data, WORK_MODE_USB_PRODUCT)` to dynamically overwrite the `work_mode` field (`0x10`) in the data header, instructing U-Boot to enter USB flashing (FES) mode rather than booting the OS normally. The module also defines boot file mode constants (`NORMAL=0`, `TOC=1`, `PKG=4`, etc.) along with the descriptive mapping helper `get_sunxi_boot_file_mode_string`.

## 3. Allwinner 16 KB Extended MBR Parsing

The partition table format used on Allwinner platforms differs substantially from a standard 512-byte PC MBR. Key specification differences are summarized below.

| Feature               | Standard PC MBR      | Allwinner Extended MBR                          |
| --------------------- | -------------------- | ----------------------------------------------- |
| Total Structure Size  | 512 bytes            | 16 KB (`16384` bytes)                           |
| Maximum Partitions    | 4 primary partitions | 120 partitions (`MBR_MAX_PART_CNT`)             |
| Magic Identifier      | Trailing `0x55AA`    | Header `"softw411"`, version `0x00000200`       |
| Partition Naming      | Not supported        | 16-byte name and class name                     |
| Addressing Capability | 32-bit LBA / CHS     | 64-bit split high/low words (`addrhi`/`addrlo`) |

The raw structure `SunxiMbrRaw` (a 36-byte header followed immediately by 120 `SunxiPartitionRaw` entries of 128 bytes each) is validated for its magic signature by `SunxiMbr::parse()`, which extracts the first `part_count` valid partitions and converts them into the high-level abstractions `SunxiMbr` and `MbrInfo`:

```rust
pub const MBR_MAGIC: &str = "softw411";
pub const MBR_VERSION: u32 = 0x00000200;
pub const MBR_SIZE: usize = 16 * 1024;
pub const MBR_MAX_PART_CNT: usize = 120;
pub const PART_NAME_MAX_LEN: usize = 16;
pub const EFEX_CRC32_VALID_FLAG: u32 = 0x6a617603;

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct SunxiPartitionRaw {
    pub addrhi: u32,
    pub addrlo: u32,
    pub lenhi: u32,
    pub lenlo: u32,
    pub classname: [u8; PART_NAME_MAX_LEN],
    pub name: [u8; PART_NAME_MAX_LEN],
    pub user_type: u32,
    pub keydata: u32,
    pub ro: u32,
    pub reserved: [u8; PART_SIZE_RES_LEN],
}

impl SunxiPartitionRaw {
    pub fn address(&self) -> u64 {
        ((self.addrhi as u64) << 32) | (self.addrlo as u64)
    }

    pub fn length(&self) -> u64 {
        ((self.lenhi as u64) << 32) | (self.lenlo as u64)
    }

    pub fn readonly(&self) -> bool {
        self.ro != 0
    }

    pub fn name_str(&self) -> String {
        String::from_utf8_lossy(&self.name)
            .trim_end_matches('\0')
            .to_string()
    }
}

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct SunxiMbrRaw {
    pub crc32: u32,
    pub version: u32,
    pub magic: [u8; 8],
    pub copy: u32,
    pub index: u32,
    pub part_count: u32,
    pub stamp: u32,
    pub partitions: [SunxiPartitionRaw; MBR_MAX_PART_CNT],
}
```

## 4. INI Partition Configuration Parsing (`OpenixPartition`)

The `sys_partition` text inside the firmware package uses an INI-like syntax to describe each partition's name, capacity, download filename, and verification/read-only flags. `OpenixPartition` implements a line-scanning state machine driven by a section state flag (`in_partition_section`): it recognizes `[partition_start]` and `[partition]` section headers, skips blank lines and `;`/`//` comments, and supports both hexadecimal (`0x`-prefixed) and decimal values for `size` and `user_type`:

```rust
#[derive(Debug, Clone, Default)]
pub struct PartitionConfig {
    pub name: String,
    pub size: u64,
    pub downloadfile: String,
    pub user_type: u32,
    pub keydata: bool,
    pub encrypt: bool,
    pub verify: bool,
    pub readonly: bool,
}

impl OpenixPartition {
    pub fn parse_from_data(&mut self, data: &[u8]) -> bool {
        let content = String::from_utf8_lossy(data);
        self.parse_from_content(&content)
    }

    fn parse_from_content(&mut self, content: &str) -> bool {
        self.partitions.clear();
        let mut in_partition_section = false;
        let mut current_partition = PartitionConfig::default();

        for line in content.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with("//") {
                continue;
            }
            if line == "[partition_start]" {
                in_partition_section = true;
                continue;
            }
            if line == "[partition]" {
                if !current_partition.name.is_empty() {
                    self.partitions.push(current_partition.clone());
                }
                current_partition = PartitionConfig::default();
                in_partition_section = true;
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                if line != "[partition]" && line != "[partition_start]" && line != "[mbr]" {
                    in_partition_section = false;
                }
                continue;
            }
            if in_partition_section {
                self.parse_partition_line(line, &mut current_partition);
            }
        }

        if in_partition_section && !current_partition.name.is_empty() {
            self.partitions.push(current_partition);
        }
        true
    }
}
```

## 5. DRAM and System Configuration Parsing

`sys_config.rs` defines `DramParamInfo` for passing parameters to the FEL-stage DRAM initialization routine (containing initialization flags, update flags, and 32 `dram_para` entries exported as a raw memory byte sequence via `serialize()`), as well as `SysConfigParser` for extracting the target storage medium type:

```rust
#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct DramParamInfo {
    pub dram_init_flag: u32,
    pub dram_update_flag: u32,
    pub dram_para: [u32; 32],
}

impl DramParamInfo {
    pub fn serialize(&self) -> Vec<u8> {
        let size = std::mem::size_of::<DramParamInfo>();
        let mut data = vec![0u8; size];
        unsafe {
            std::ptr::copy_nonoverlapping(
                self as *const DramParamInfo as *const u8,
                data.as_mut_ptr(),
                size,
            );
        }
        data
    }
}

pub struct SysConfigParser;

impl SysConfigParser {
    pub fn parse(data: &[u8]) -> SysConfig {
        let storage_type = if data.len() < 4 {
            0
        } else {
            unsafe { u32::from_le(*(data.as_ptr() as *const u32)) }
        };
        SysConfig { storage_type }
    }
}
```

Through the coordination of these four submodules, OpenixCLI extracts complete hardware initialization parameters and partition layout information directly from firmware images without relying on external scripting tools.
