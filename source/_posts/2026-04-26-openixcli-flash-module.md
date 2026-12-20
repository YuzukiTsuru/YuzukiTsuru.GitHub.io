---
title: OpenixCLI flash 模块：FEL/FES 双模式固件刷写引擎
tags: [Embedded, Firmware, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-flash-module/
---

本文分析 OpenixCLI 核心刷写引擎 `flash` 模块的状态流转与协议交互实现。全志设备的 USB 刷机过程横跨两个运行阶段：当设备处于 BootROM 启动后的 FEL 模式时，主机须先初始化外部 DRAM 并加载 U-Boot 引导至 FES 模式；当设备已处于 FES/Srv 模式时，主机则直接执行存储探测、可选擦除、MBR 与 UBIFS 配置、Raw/Sparse 分区写入、Boot 镜像烧录及最终设备模式切换。

## 1. 模块组织与刷写模式定义

`src/flash/` 以主控制器 `Flasher`（`mod.rs`）为调度中心，向下划分为 `fel_handler/`（负责 `dram_init.rs` 与 `uboot_download.rs`）与 `fes_handler/`（涵盖 `erase_flag.rs`、`mbr_download.rs`、`ubifs_config.rs`、`boot_download.rs` 及 `partition/` 子模块）。

刷写策略由 `FlashMode` 枚举界定，不同模式对应不同的底层闪存擦除标志（`erase_flag`）与分区过滤规则：`Partition` 与 `KeepData` 返回擦除标志 `0x0`，`PartitionErase` 返回 `0x1`，`FullErase` 返回 `0x12`。同时，FEL 与 FES 入口在执行阶段上的差异汇总如下表。

| 执行阶段                  | FEL 模式入口        | FES 模式入口           |
| ------------------------- | ------------------- | ---------------------- |
| DRAM 初始化与 U-Boot 加载 | 必需                | 跳过（已在 U-Boot 中） |
| USB 重枚举与设备重连      | 必需                | 跳过                   |
| 设备安全/存储/容量查询    | 必需                | 必需                   |
| Flash 擦除                | 依 `FlashMode` 可选 | 依 `FlashMode` 可选    |
| MBR、分区与 Boot 写入     | 必需                | 必需                   |
| 刷写后重启或关机          | 必需                | 必需                   |

## 2. 主控流程 `Flasher::execute`

`Flasher::execute()` 首先从固件加载 FES 初始化脚本并建立 USB 上下文，依据检测到的设备模式动态配置全局进度阶段数（FEL 模式 10 阶段，FES 模式 7 阶段）。若设备处于 FEL 模式，则依次执行 DRAM 初始化、U-Boot 及配置二进制下载，并异步轮询等待设备以 FES 模式重新枚举；随后统一进入 `FesHandler::handle()` 完成全部闪存写入，最终下发重启或关机命令。整体控制流与跨模块时序如下图所示。

```mermaid
sequenceDiagram
    participant Flasher as Flasher
    participant FEL as FelHandler
    participant FES as FesHandler
    participant Device as USB Device

    Flasher->>Flasher: 加载 FES 数据并初始化 USB
    Device-->>Flasher: 返回当前设备模式

    alt FEL 模式
        Flasher->>FEL: handle (DRAM init)
        FEL->>Device: 下载并执行 FES 脚本
        Device-->>FEL: DRAM 就绪
        Flasher->>FEL: download_uboot
        FEL->>Device: 顺序下载 U-Boot / DTB / sys_config / board_config 并跳转
        Flasher->>Flasher: reconnect_device (轮询等待 FES 重枚举)
        Device-->>Flasher: FES/Srv 模式设备就绪
    end

    Flasher->>FES: handle
    FES->>Device: 查询 secure / storage / flash_size
    opt 非 Partition 模式
        FES->>Device: 下发擦除标志
    end
    FES->>Device: 配置 UBIFS 并写入 MBR
    loop 每个待刷写分区
        FES->>Device: 自动判别 Raw / Sparse 并写入与校验
    end
    FES->>Device: 写入 Boot0 / BootPkg
    Flasher->>Device: 设置后置工具模式 (reboot / poweroff)
```

## 3. FEL 阶段：DRAM 初始化、U-Boot 注入与异步重连

在 FEL 模式下，`DramInit::execute()` 解析 FES 脚本头部的 `Boot0Header`，验证 `"eGON.BT0"` 魔数后将脚本下载至 `boot0_header.run_addr` 并调用 `fel_run` 执行，随后轮询确认 DRAM 初始化完成。

DRAM 就绪后，`UbootDownload::execute()` 解析 `UBootHeader` 并将其工作模式覆写为 `WORK_MODE_USB_PRODUCT`（`0x10`），随后将 U-Boot、可选的 DTB、`sys_config_bin` 及可选的 `board_config` 紧邻拼接写入自 `run_addr` 起始的连续内存区域，再跳转至 `run_addr` 启动 U-Boot：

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

U-Boot 启动后会断开原有 FEL 连接并以 FES/Srv 身份重新枚举 USB 设备。`Flasher::reconnect_device()` 先等待 2 秒供 U-Boot 完成初始化，随后以 1 秒为间隔最多重试 25 次，遍历扫描到的设备并尝试握手，直至捕获处于 `libefex::DeviceMode::Srv` 模式的上下文并返回；若超过重试上限则返回 `FlashError::ReconnectFailed`。

## 4. FES 阶段：擦除、分区计划与双格式写入

进入 `FesHandler::handle()` 后，引擎按固定次序执行五个步骤：

1. **硬件属性探测**：查询安全启动标志 `secure`、存储介质类型 `storage_type` 与闪存总容量 `flash_size`；
2. **擦除标志下发**：在非 `FlashMode::Partition` 模式下向设备下发对应擦除标志；
3. **分区计划与 MBR 写入**：解析固件中的 16 KB `SunxiMbr` 与 `sys_partition` 配置，按刷写模式过滤目标分区（`KeepData` 模式跳过 `udisk`/`private`/`reserve` 等用户数据分区，`Partition` 模式仅保留用户指定的分区名），依次按 `ITEM_ROOTFSFAT16`、`12345678` 与文件名查找各分区载荷偏移；随后完成 UBIFS 配置并写入 MBR；
4. **Raw 与 Sparse 分区写入**：计算全部待写分区总字节数以设置进度权重，逐分区读取数据并调用 `is_sparse_format()` 判定格式。对于 Raw 镜像，按 8 KB 以上分块顺序调用 `ctx.fes_write` 写入并实时更新传输速率与进度，若启用 `verify` 则在写入后执行校验；对于 Android Sparse 镜像，解析 `SparseHeader` 并遍历全部 `ChunkHeader`：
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
5. **Boot 镜像烧录与后置动作**：`BootDownload::execute()` 依据安全启动模式与存储介质类型选取 `bootpkg`、`boot0_nor`（SPI NOR）或 `boot0_card` 并写入引导区；最终由 `Flasher::set_device_mode()` 将 `post_action`（`reboot`/`poweroff`/`shutdown`）映射为 `FesToolMode` 并通过 `ctx.fes_tool_mode()` 触发目标设备重启或关机。
