---
title: OpenixCLI firmware 模块：IMAGEWTY 固件与 Sparse 镜像解析
tags: [Embedded, Allwinner, Firmware, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-firmware-module/
---

本文分析 OpenixCLI 中 `firmware` 模块对全志专有 IMAGEWTY 固件封装格式及 Android Sparse 稀疏镜像格式的解析实现。IMAGEWTY 将 FES 初始化脚本、U-Boot、MBR/GPT 分区表、设备树（DTB）、系统配置及各分区镜像打包为单一二进制容器；`firmware` 模块通过零拷贝紧缩结构映射、版本化联合体解析及预定义组件索引表，为刷写管线提供按名称或类型快速定位并提取载荷的能力。

## 1. 模块组成与 IMAGEWTY 容器布局

`src/firmware/` 目录由二进制类型定义 `types.rs`、解析器主体 `packer.rs`、预定义组件查找表 `image_data.rs` 及稀疏格式解析器 `sparse.rs` 组成，对外导出 `OpenixPacker`、`PackerError` 及全部结构定义。

IMAGEWTY 文件以 1024 字节（`IMAGEWTY_FILEHDR_LEN`）为头块粒度线性组织：文件起始处为 1024 字节的主镜像头 `ImageHeader`（魔数 `"IMAGEWTY"`，版本 `0x0100` 或 `0x0300`），紧随其后的是连续排列的 `num_files` 个 1024 字节文件头 `FileHeader`，各个子文件的原始数据载荷则位于头部阵列之后的对应 `offset` 偏移处。

| 组件名称                        | Main Type              | Sub Type                                | 用途                     |
| ------------------------------- | ---------------------- | --------------------------------------- | ------------------------ |
| `fes`                           | `FES`                  | `FES_1-0000000000`                      | FEL 阶段 DRAM 初始化脚本 |
| `uboot`                         | `12345678`             | `UBOOT_0000000000`                      | 第二阶段引导程序 U-Boot  |
| `mbr` / `gpt`                   | `12345678`             | `1234567890___MBR` / `___GPT`           | 分区表数据               |
| `dtb`                           | `COMMON`               | `DTB_CONFIG000000`                      | 设备树二进制（DTB）      |
| `sys_config` / `sys_config_bin` | `COMMON`               | `SYS_CONFIG100000` / `_BIN00`           | 系统配置文本与二进制     |
| `sys_partition`                 | `COMMON`               | `SYS_CONFIG000000`                      | 分区配置文件             |
| `board_config`                  | `COMMON`               | `BOARD_CONFIG_BIN`                      | 板级配置二进制           |
| `boot0_card` / `bootpkg`        | `12345678` / `BOOTPKG` | `1234567890BOOT_0` / `BOOTPKG-00000000` | 引导镜像与启动包         |

## 2. 版本化二进制头结构设计

为消除手动字节偏移计算的易错性，主镜像头与文件头均采用 `#[repr(C, packed)]` 直接映射磁盘布局，并借助 C 联合体（`union`）兼容 V1（`0x0100`）与 V3（`0x0300`）两个协议版本。其中，V3 版本的 `ImageHeaderV3` 在头部新增了一个 `unknown` 字段，而 `FileHeaderV3` 中的 `filename` 字段相对 V1 移至长度字段之前，解析器在访问各版本字段时依据 `header_version` 选择对应分支：

```rust
pub const IMAGEWTY_MAGIC: &str = "IMAGEWTY";
pub const IMAGEWTY_MAGIC_LEN: usize = 8;
pub const IMAGEWTY_FILEHDR_LEN: usize = 1024;

#[repr(C, packed)]
pub struct ImageHeader {
    pub magic: [u8; IMAGEWTY_MAGIC_LEN],
    pub header_version: u32,
    pub header_size: u32,
    pub ram_base: u32,
    pub version: u32,
    pub image_size: u32,
    pub image_header_size: u32,
    pub data: ImageHeaderVersionData,
}

#[repr(C, packed)]
pub union ImageHeaderVersionData {
    pub v1: ImageHeaderV1,
    pub v3: ImageHeaderV3,
}

#[repr(C, packed)]
pub struct FileHeader {
    pub filename_len: u32,
    pub total_header_size: u32,
    pub maintype: [u8; 8],
    pub subtype: [u8; 16],
    pub data: FileHeaderVersionData,
}

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct FileHeaderV1 {
    pub unknown_3: u32,
    pub stored_length: u32,
    pub original_length: u32,
    pub offset: u32,
    pub unknown: u32,
    pub filename: [u8; 256],
}

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct FileHeaderV3 {
    pub unknown_0: u32,
    pub filename: [u8; 256],
    pub stored_length: u32,
    pub pad1: u32,
    pub original_length: u32,
    pub pad2: u32,
    pub offset: u32,
}
```

模块同时定义了涵盖 NAND、SD 卡、eMMC、SPI NOR/NAND 与 UFS 的 `StorageType` 枚举，以及向上层暴露的高层只读视图 `ImageInfo` 与 `FileInfo`。各结构体之间的关系如下图所示。

```mermaid
classDiagram
    class OpenixPacker {
        +file: Option~File~
        +image_header: Option~ImageHeader~
        +file_headers: Vec~FileHeader~
        +is_encrypted: bool
        +image_loaded: bool
        +load(path)
        +get_image_info() ImageInfo
        +get_fes() Vec~u8~
        +get_uboot() Vec~u8~
        +get_mbr() Vec~u8~
        +get_file_data_by_filename() Vec~u8~
        +get_file_data_by_maintype_subtype() Vec~u8~
    }

    class ImageHeader {
        +magic: [u8; 8]
        +header_version: u32
        +image_size: u32
        +data: ImageHeaderVersionData
        +num_files() u32
        +parse(data)
    }

    class FileHeader {
        +maintype: [u8; 8]
        +subtype: [u8; 16]
        +data: FileHeaderVersionData
        +stored_length() u32
        +original_length() u32
        +offset() u32
    }

    class ImageInfo {
        +files: Vec~FileInfo~
        +is_encrypted: bool
        +image_size: u32
        +num_files: u32
    }

    OpenixPacker --> ImageHeader
    OpenixPacker --> FileHeader
    OpenixPacker --> ImageInfo
```

## 3. `OpenixPacker` 加载与按需提取机制

为避免将数百兆字节的完整固件一次性读入内存，`OpenixPacker::load()` 仅读取并解析主头与全部 1024 字节文件头，保留文件句柄供后续按需定位读取。加载阶段首先检验前 8 字节魔数：若非 `"IMAGEWTY"` 则判定为加密镜像并返回 `PackerError::EncryptedNotSupported`；验证通过后依次解析 `ImageHeader` 及 `num_files` 个 `FileHeader`：

```rust
pub fn load<P: AsRef<Path>>(&mut self, path: P) -> Result<(), PackerError> {
    let mut file = File::open(path)?;

    let mut magic_buf = [0u8; IMAGEWTY_MAGIC_LEN];
    file.read_exact(&mut magic_buf)?;
    if String::from_utf8_lossy(&magic_buf) != IMAGEWTY_MAGIC {
        self.is_encrypted = true;
        return Err(PackerError::EncryptedNotSupported);
    }

    file.seek(SeekFrom::Start(0))?;
    let mut header_buf = [0u8; IMAGEWTY_FILEHDR_LEN];
    file.read_exact(&mut header_buf)?;
    let image_header = ImageHeader::parse(&header_buf).map_err(PackerError::ParseError)?;

    let num_files = image_header.num_files();
    let mut file_headers = Vec::with_capacity(num_files as usize);
    for i in 0..num_files {
        let offset = IMAGEWTY_FILEHDR_LEN + (i as usize) * IMAGEWTY_FILEHDR_LEN;
        file.seek(SeekFrom::Start(offset as u64))?;

        let mut file_header_buf = [0u8; IMAGEWTY_FILEHDR_LEN];
        file.read_exact(&mut file_header_buf)?;
        let file_header = FileHeader::parse(&file_header_buf).map_err(PackerError::ParseError)?;
        file_headers.push(*file_header);
    }

    self.file = Some(file);
    self.image_header = Some(*image_header);
    self.file_headers = file_headers;
    self.image_loaded = true;
    Ok(())
}
```

加载完成后，调用方既可通过 `get_file_data_by_filename` 或 `get_file_data_by_maintype_subtype` 定位并调用 `read_data_at_offset` 读取子文件载荷，也可借助 `image_data.rs` 中基于 `once_cell::sync::Lazy` 惰性构建的静态 `HashMap` 查找表，直接通过 `get_fes()`、`get_uboot()`、`get_mbr()` 等快捷方法按组件名提取数据。针对用户分区镜像，`build_subtype_by_filename` 将分区文件名转为大写、将 `.` 替换为 `_` 并以 `"0"` 右填充至 16 字节，以匹配 IMAGEWTY 的 SubType 命名约定。

## 4. Android Sparse 稀疏镜像识别

大体积根文件系统分区常采用 Android Sparse 格式压缩连续空白块。`sparse.rs` 定义了紧缩结构 `SparseHeader`（魔数 `0xed26ff3a`，主版本 `1`，文件头 28 字节，块头 12 字节）与 `ChunkHeader`，支持识别 `CHUNK_TYPE_RAW`（`0xcac1`）、`CHUNK_TYPE_FILL`（`0xcac2`）、`CHUNK_TYPE_DONT_CARE`（`0xcac3`）与 `CHUNK_TYPE_CRC32`（`0xcac4`）四种块类型：

```rust
pub const SPARSE_HEADER_MAGIC: u32 = 0xed26ff3a;
pub const CHUNK_TYPE_RAW: u16 = 0xcac1;
pub const CHUNK_TYPE_FILL: u16 = 0xcac2;
pub const CHUNK_TYPE_DONT_CARE: u16 = 0xcac3;
pub const CHUNK_TYPE_CRC32: u16 = 0xcac4;

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct SparseHeader {
    pub magic: u32,
    pub major_version: u16,
    pub minor_version: u16,
    pub file_hdr_sz: u16,
    pub chunk_hdr_sz: u16,
    pub blk_sz: u32,
    pub total_blks: u32,
    pub total_chunks: u32,
    pub image_checksum: u32,
}

#[repr(C, packed)]
#[derive(Debug, Clone, Copy)]
pub struct ChunkHeader {
    pub chunk_type: u16,
    pub reserved: u16,
    pub chunk_sz: u32,
    pub total_sz: u32,
}

pub fn is_sparse_format(data: &[u8]) -> bool {
    SparseHeader::parse(data).map_or(false, |h| h.is_valid())
}
```

在分区刷写阶段，刷写引擎借助 `is_sparse_format` 自动判别分区载荷属于原始镜像还是稀疏镜像，进而路由至对应的写入通路。
