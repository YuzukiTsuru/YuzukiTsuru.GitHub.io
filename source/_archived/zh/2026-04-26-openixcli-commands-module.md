---
title: OpenixCLI commands 模块：设备扫描与固件刷写命令调度
tags: [Embedded, Firmware, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-commands-module/
---

本文分析 OpenixCLI 中 `commands` 模块的职责边界与执行流程。该模块位于命令行解析层（`cli`）与核心烧录引擎（`flash`）之间，承担 `scan` 与 `flash` 两个核心子命令的编排工作，具体包括 USB 设备枚举、详细模式下的协议探测、固件文件校验与加载、选项结构转换以及异常结果向顶层的传播。

## 1. 模块组成与核心类型

`src/commands/` 目录由模块导出文件 `mod.rs`、扫描实现 `scan.rs`、刷写实现 `flash.rs` 及共享参数定义 `types.rs` 构成，对外导出 `FlashArgs` 与 `FlashMode`。各核心类型与下游 `Flasher`、`Logger` 之间的依赖关系如下图所示。

```mermaid
classDiagram
    class FlashArgs {
        +firmware_path: PathBuf
        +bus: Option~u8~
        +port: Option~u8~
        +verify: bool
        +mode: FlashMode
        +partitions: Option~Vec~String~~
        +post_action: String
        +verbose: bool
    }

    class FlashMode {
        +Partition
        +KeepData
        +PartitionErase
        +FullErase
        +from_str(s) Result
        +fmt() Display
    }

    class FlashOptions {
        +bus: Option~u8~
        +port: Option~u8~
        +verify: bool
        +mode: FlashMode
        +partitions: Option~Vec~String~~
        +post_action: String
    }

    class Flasher {
        +packer: OpenixPacker
        +options: FlashOptions
        +logger: Logger
        +execute()
    }

    class Logger {
        +info(message)
        +error(message)
        +stage_complete(message)
    }

    FlashArgs --> FlashMode
    FlashArgs --> FlashOptions
    FlashOptions --> Flasher
    Flasher --> Logger
```

## 2. 设备扫描命令（`scan`）

`commands::scan::execute(detailed)` 调用 `libefex` 绑定的 `Context::scan_usb_devices()` 枚举当前连接的全部全志烧录设备，并输出其总线号与端口号。当启用 `detailed` 标志时，函数针对每个设备依次建立独立上下文，执行 `scan_usb_device_at`、`usb_init` 与 `efex_init` 三阶段握手，进而读取底层 `resp.id` 芯片标识与当前工作模式（`DeviceMode::Fel` 对应 BootROM USB 启动阶段，`DeviceMode::Srv` 对应已运行的 U-Boot FES 阶段）。单个设备握手失败时仅输出错误提示并继续枚举其余设备，避免单点异常中断整体扫描：

```rust
pub async fn execute(detailed: bool) -> anyhow::Result<()> {
    println!("{}", "Scanning USB devices...".cyan().bold());
    println!();

    let devices = Context::scan_usb_devices()?;
    if devices.is_empty() {
        println!("{}", "No devices found.".yellow());
        return Ok(());
    }

    println!("Found {} device(s):\n", devices.len());
    for (idx, dev) in devices.iter().enumerate() {
        println!(
            "[{}] Bus {:03}, Port {:03}",
            (idx + 1).to_string().cyan(),
            dev.bus,
            dev.port
        );

        if detailed {
            let mut ctx = Context::new();
            if ctx.scan_usb_device_at(dev.bus, dev.port).is_err() {
                println!("    {}", "Failed to initialize device".red());
                continue;
            }
            if ctx.usb_init().is_err() {
                println!("    {}", "Failed to initialize USB".red());
                continue;
            }
            if ctx.efex_init().is_err() {
                println!("    {}", "Failed to initialize EFEX".red());
                continue;
            }

            let mode_str = ctx.get_device_mode_str().to_string();
            let chip_version = unsafe { (*ctx.as_ptr()).resp.id };

            println!("    Chip: {} (0x{:08x})", mode_str.white().bold(), chip_version);
            println!(
                "    Mode: {}",
                match ctx.get_device_mode() {
                    DeviceMode::Fel => "FEL (USB Boot)",
                    DeviceMode::Srv => "FES (U-Boot)",
                    _ => "Unknown",
                }
            );
        }
        println!();
    }

    Ok(())
}
```

扫描逻辑的控制流如下图所示。

```mermaid
flowchart TD
    A[execute - detailed] --> B[scan_usb_devices]
    B --> C{设备列表?}

    C -->|空| D[No devices found]
    C -->|有设备| E[遍历设备列表]

    E --> F[打印 Bus/Port]
    F --> G{detailed?}

    G -->|否| E
    G -->|是| H[Context::new]
    H --> I[scan_usb_device_at]
    I --> J[usb_init]
    J --> K[efex_init]
    K --> L[获取芯片版本和模式]
    L --> M[打印详细信息]
    M --> E

    E -->|完成| N[Ok]
```

## 3. 固件刷写命令（`flash`）

`commands::flash::execute(args)` 负责在正式进入底层烧录前完成全部前置准备：验证固件路径存在性、使用 `OpenixPacker` 加载并解析镜像元数据（体积与内含子文件数）、记录目标设备选择策略，随后将 `FlashArgs` 映射为刷写引擎所需的 `FlashOptions` 并交由 `Flasher::execute().await` 执行：

```rust
pub async fn execute(args: FlashArgs) -> anyhow::Result<()> {
    let logger = Logger::with_verbose(args.verbose);

    logger.info(&format!("Loading firmware: {}", args.firmware_path.display()));
    if !args.firmware_path.exists() {
        logger.error(&format!(
            "Firmware file not found: {}",
            args.firmware_path.display()
        ));
        return Err(anyhow::anyhow!("Firmware file not found"));
    }

    let mut packer = crate::firmware::OpenixPacker::new();
    packer.load(&args.firmware_path)?;

    let image_info = packer.get_image_info();
    logger.info(&format!(
        "Firmware size: {} MB, {} files",
        image_info.image_size / (1024 * 1024),
        image_info.num_files
    ));

    if let (Some(bus), Some(port)) = (args.bus, args.port) {
        logger.info(&format!("Selected device: Bus {}, Port {}", bus, port));
    } else {
        logger.info("No device specified, will use first available device");
    }

    let options = FlashOptions {
        bus: args.bus,
        port: args.port,
        verify: args.verify,
        mode: match args.mode {
            crate::commands::FlashMode::Partition => FlashMode::Partition,
            crate::commands::FlashMode::KeepData => FlashMode::KeepData,
            crate::commands::FlashMode::PartitionErase => FlashMode::PartitionErase,
            crate::commands::FlashMode::FullErase => FlashMode::FullErase,
        },
        partitions: args.partitions,
        post_action: args.post_action,
    };

    let mut flasher = Flasher::new(packer, options, logger.clone());
    if let Err(e) = flasher.execute().await {
        logger.error(&format!("Flash failed: {}", e));
        return Err(anyhow::anyhow!("{}", e));
    }

    println!();
    logger.stage_complete("All partitions flashed successfully");
    Ok(())
}
```

从命令入口到 `Flasher` 执行完毕的完整交互时序如下图所示。

```mermaid
sequenceDiagram
    participant CLI as main.rs
    participant Flash as flash::execute
    participant Packer as OpenixPacker
    participant Flasher as Flasher

    CLI->>Flash: execute(FlashArgs)
    Flash->>Flash: 检查固件路径存在
    Flash->>Packer: OpenixPacker::new() & load()
    Packer-->>Flash: Ok()
    Flash->>Packer: get_image_info()
    Packer-->>Flash: ImageInfo
    Flash->>Flasher: Flasher::new(packer, options, logger)
    Flash->>Flasher: execute()
    Note over Flasher: FEL 阶段: DRAM 初始化 -> U-Boot 下载 -> 设备重连
    Note over Flasher: FES 阶段: 设备查询 -> 擦除 -> MBR/分区/Boot 写入
    Flasher-->>Flash: Ok()
    Flash-->>CLI: Ok()
```

## 4. 典型运行输出

在详细扫描与指定分区刷写场景下，两个命令的典型终端输出如下：

```bash
$ openixcli scan --detailed
Scanning USB devices...
Found 2 device(s):
[1] Bus 001, Port 002
    Chip: sun50iw10 (0x00182300)
    Mode: FEL (USB Boot)
[2] Bus 002, Port 001
    Chip: sun8iw15 (0x00181500)
    Mode: FES (U-Boot)

$ openixcli flash firmware.fex --bus 1 --port 2 --mode partition --partitions boot,rootfs --verbose
[INFO] Loading firmware: firmware.fex
[INFO] Firmware size: 128 MB, 12 files
[INFO] Selected device: Bus 1, Port 2
[DEBG] Found device in FEL mode
[INFO] DRAM initialized
[INFO] U-Boot downloaded
[INFO] Device connected in FES mode
[INFO] Flashing partition: boot
[INFO] Flashing partition: rootfs
[OKAY] All partitions flashed successfully
```
