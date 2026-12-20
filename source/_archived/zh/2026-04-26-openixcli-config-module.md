---
title: OpenixCLI config 模块：Boot 头、全志 MBR 与系统配置解析
tags: [Embedded, Bootloader, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-config-module/
---

本文分析 OpenixCLI 中 `config` 模块的数据结构定义与二进制/文本解析实现。在嵌入式固件刷写流程中，主机工具需准确解析全志平台特有的四类底层配置：第一阶段引导头（Boot0）、第二阶段引导头（U-Boot）、16 KB 扩展主引导记录（Sunxi MBR）、INI 格式的分区描述文件（`sys_partition`）以及系统存储与 DRAM 初始化参数。

## 1. 模块组成与类关系

`src/config/` 目录按格式类型划分为 `boot_header.rs`、`mbr_parser.rs`、`partition.rs` 与 `sys_config.rs` 四个子模块。主要结构体之间的组合关系如下图所示。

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

## 2. Boot0 与 U-Boot 引导头解析

引导头结构体均使用 `#[repr(C, packed)]` 严格对齐二进制固件偏移。Boot0 为第一阶段引导程序，以魔数 `"eGON.BT0"` 标识，携带跳转指令、校验和、镜像长度、加载运行地址及平台字符串；U-Boot 头以 `"uboot"` 标识，由基础头 `UBootBaseHeader` 与包含 32 项 DRAM 参数、UART/TWI GPIO 配置、工作模式及存储类型的数据头 `UBootDataHeader` 组成：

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

在 FEL 模式下加载 U-Boot 进入烧录状态前，刷写引擎需调用 `UBootHeader::set_work_mode(uboot_data, WORK_MODE_USB_PRODUCT)` 动态覆写数据头中的 `work_mode` 字段（`0x10`），使 U-Boot 启动后进入 USB 烧录（FES）模式而非正常引导系统。此外，模块还定义了 Boot 文件模式常量（`NORMAL=0`、`TOC=1`、`PKG=4` 等）及对应的描述映射函数 `get_sunxi_boot_file_mode_string`。

## 3. 全志 16 KB 扩展 MBR 解析

全志平台使用的分区表结构与传统 512 字节 PC MBR 存在显著差异，二者的关键规格对比如表所示。

| 特性       | 标准 PC MBR     | 全志扩展 MBR                           |
| ---------- | --------------- | -------------------------------------- |
| 结构总大小 | 512 bytes       | 16 KB（`16384` bytes）                 |
| 最大分区数 | 4 个主分区      | 120 个分区（`MBR_MAX_PART_CNT`）       |
| 魔数标识   | 末尾 `0x55AA`   | 头部 `"softw411"`，版本 `0x00000200`   |
| 分区命名   | 不支持          | 16 字节名称与类别名                    |
| 寻址能力   | 32 位 LBA / CHS | 64 位高低双字拼接（`addrhi`/`addrlo`） |

原始结构 `SunxiMbrRaw`（头部 36 字节紧接 120 个 128 字节的 `SunxiPartitionRaw` 条目）经 `SunxiMbr::parse()` 校验魔数并提取前 `part_count` 个有效分区，转换为高层抽象 `SunxiMbr` 与 `MbrInfo`：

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

## 4. INI 分区配置解析（`OpenixPartition`）

固件包内的 `sys_partition` 文本以类 INI 语法描述各分区的名称、容量、对应下载文件名及校验/只读属性。`OpenixPartition` 采用基于区段状态标志（`in_partition_section`）的行扫描状态机：识别 `[partition_start]` 与 `[partition]` 节头，忽略空行与 `;`/`//` 注释，并对 `size`、`user_type` 字段兼容十六进制（`0x` 前缀）与十进制解析：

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

## 5. DRAM 与系统配置解析

`sys_config.rs` 定义了用于向 FEL 阶段 DRAM 初始化程序传参的 `DramParamInfo` 结构（含初始化标志、更新标志与 32 项 `dram_para`，通过 `serialize()` 按原始内存字节序列导出），以及提取目标存储介质类型的 `SysConfigParser`：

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

通过上述四个子模块的协同，OpenixCLI 能够在不依赖外部脚本工具的前提下，直接从固件镜像中提取完整的硬件初始化参数与分区布局信息。
