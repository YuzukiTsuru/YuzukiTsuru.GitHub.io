---
title: 'OpenixCLI firmware Module: IMAGEWTY Firmware and Sparse Image Parsing'
tags: [Embedded, Allwinner, Firmware, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-firmware-module/
---

This article analyzes how the `firmware` module in OpenixCLI parses Allwinner's proprietary IMAGEWTY firmware container format and the Android Sparse image format. IMAGEWTY bundles the FES initialization script, U-Boot, MBR/GPT partition tables, Device Tree Blob (DTB), system configuration, and individual partition images into a single binary container. Through zero-copy packed struct mapping, versioned union parsing, and a predefined component lookup table, the `firmware` module enables the flashing pipeline to locate and extract payloads rapidly by name or type.

## 1. Module Composition and IMAGEWTY Container Layout

The `src/firmware/` directory comprises the binary type definitions `types.rs`, the core parser `packer.rs`, the predefined component lookup table `image_data.rs`, and the sparse format parser `sparse.rs`, exporting `OpenixPacker`, `PackerError`, and all structure definitions.

An IMAGEWTY file is organized linearly in 1024-byte (`IMAGEWTY_FILEHDR_LEN`) header blocks: the file begins with a 1024-byte main `ImageHeader` (magic `"IMAGEWTY"`, version `0x0100` or `0x0300`), followed immediately by `num_files` contiguous 1024-byte `FileHeader` entries. The raw payload of each subfile resides after the header array at its corresponding `offset`.

| Component Name                  | Main Type              | Sub Type                                | Purpose                              |
| ------------------------------- | ---------------------- | --------------------------------------- | ------------------------------------ |
| `fes`                           | `FES`                  | `FES_1-0000000000`                      | FEL-stage DRAM initialization script |
| `uboot`                         | `12345678`             | `UBOOT_0000000000`                      | Second-stage bootloader U-Boot       |
| `mbr` / `gpt`                   | `12345678`             | `1234567890___MBR` / `___GPT`           | Partition table data                 |
| `dtb`                           | `COMMON`               | `DTB_CONFIG000000`                      | Device Tree Blob (DTB)               |
| `sys_config` / `sys_config_bin` | `COMMON`               | `SYS_CONFIG100000` / `_BIN00`           | System configuration text and binary |
| `sys_partition`                 | `COMMON`               | `SYS_CONFIG000000`                      | Partition configuration file         |
| `board_config`                  | `COMMON`               | `BOARD_CONFIG_BIN`                      | Board configuration binary           |
| `boot0_card` / `bootpkg`        | `12345678` / `BOOTPKG` | `1234567890BOOT_0` / `BOOTPKG-00000000` | Bootloader image and boot package    |

## 2. Versioned Binary Header Design

To eliminate error-prone manual byte-offset arithmetic, both the main image header and file headers use `#[repr(C, packed)]` to map directly onto the on-disk layout, leveraging C unions (`union`) to support both V1 (`0x0100`) and V3 (`0x0300`) protocol revisions. In V3, `ImageHeaderV3` adds an `unknown` field in the header, while `FileHeaderV3` relocates `filename` ahead of the length fields compared to V1; the parser selects the appropriate union branch based on `header_version`:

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

The module also defines the `StorageType` enum covering NAND, SD card, eMMC, SPI NOR/NAND, and UFS, along with high-level read-only views `ImageInfo` and `FileInfo` exposed to upper layers. The relationships among these structs are illustrated below.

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

## 3. `OpenixPacker` Loading and On-Demand Extraction

To avoid loading hundreds of megabytes of firmware into memory at once, `OpenixPacker::load()` reads and parses only the main header and all 1024-byte file headers, retaining the file handle for subsequent seek-based reads on demand. During loading, it first checks the leading 8-byte magic string: if it does not match `"IMAGEWTY"`, the image is flagged as encrypted and `PackerError::EncryptedNotSupported` is returned; once verified, `ImageHeader` and `num_files` `FileHeader` entries are parsed sequentially:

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

After loading, callers can locate subfiles via `get_file_data_by_filename` or `get_file_data_by_maintype_subtype` and read payloads through `read_data_at_offset`, or use convenience methods such as `get_fes()`, `get_uboot()`, and `get_mbr()` backed by the static `HashMap` lookup table lazily initialized in `image_data.rs` via `once_cell::sync::Lazy`. For user partition images, `build_subtype_by_filename` converts the partition filename to uppercase, replaces `.` with `_`, and right-pads with `"0"` to 16 bytes to conform to the IMAGEWTY SubType naming convention.

## 4. Android Sparse Image Detection

Large root filesystem partitions frequently use the Android Sparse format to compress contiguous empty blocks. `sparse.rs` defines the packed structs `SparseHeader` (magic `0xed26ff3a`, major version `1`, 28-byte file header, 12-byte chunk header) and `ChunkHeader`, supporting the identification of four chunk types: `CHUNK_TYPE_RAW` (`0xcac1`), `CHUNK_TYPE_FILL` (`0xcac2`), `CHUNK_TYPE_DONT_CARE` (`0xcac3`), and `CHUNK_TYPE_CRC32` (`0xcac4`):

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

During the partition flashing phase, the flashing engine uses `is_sparse_format` to determine automatically whether a partition payload is a raw image or a sparse image and routes it to the corresponding write path.
