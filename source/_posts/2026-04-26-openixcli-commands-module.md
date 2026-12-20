---
title: 'OpenixCLI commands Module: Device Scanning and Firmware Flashing Dispatch'
tags: [Embedded, Firmware, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-commands-module/
---

This article analyzes the responsibility boundaries and execution flow of the `commands` module in OpenixCLI. Positioned between the command-line parsing layer (`cli`) and the core flashing engine (`flash`), this module orchestrates the `scan` and `flash` subcommands, covering USB device enumeration, protocol probing in detailed mode, firmware file validation and loading, option struct conversion, and error propagation to the top level.

## 1. Module Composition and Core Types

The `src/commands/` directory consists of the module export file `mod.rs`, the scan implementation `scan.rs`, the flash implementation `flash.rs`, and the shared parameter definitions `types.rs`, exporting `FlashArgs` and `FlashMode`. The dependencies among these core types and downstream `Flasher` and `Logger` are shown below.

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

## 2. Device Scanning Command (`scan`)

`commands::scan::execute(detailed)` invokes `Context::scan_usb_devices()` bound from `libefex` to enumerate all currently connected Allwinner flashing devices and print their bus and port numbers. When the `detailed` flag is enabled, the function creates an independent context for each device, executes the three-stage handshake (`scan_usb_device_at`, `usb_init`, and `efex_init`), and reads the underlying `resp.id` chip identifier and active operating mode (`DeviceMode::Fel` corresponds to the BootROM USB boot stage, while `DeviceMode::Srv` corresponds to the running U-Boot FES stage). If the handshake fails for an individual device, it prints an error message and continues enumerating the remaining devices so that a single failure does not abort the entire scan:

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

The control flow of the scanning logic is illustrated below.

```mermaid
flowchart TD
    A[execute - detailed] --> B[scan_usb_devices]
    B --> C{Device list?}

    C -->|Empty| D[No devices found]
    C -->|Non-empty| E[Iterate device list]

    E --> F[Print Bus/Port]
    F --> G{detailed?}

    G -->|No| E
    G -->|Yes| H[Context::new]
    H --> I[scan_usb_device_at]
    I --> J[usb_init]
    J --> K[efex_init]
    K --> L[Read chip version and mode]
    L --> M[Print detailed info]
    M --> E

    E -->|Done| N[Ok]
```

## 3. Firmware Flashing Command (`flash`)

`commands::flash::execute(args)` performs all prerequisite preparations before entering the low-level flashing pipeline: it verifies that the firmware path exists, uses `OpenixPacker` to load and parse image metadata (total size and embedded file count), logs the target device selection policy, maps `FlashArgs` into `FlashOptions` required by the flashing engine, and delegates execution to `Flasher::execute().await`:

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

The end-to-end interaction sequence from command entry through `Flasher` completion is shown below.

```mermaid
sequenceDiagram
    participant CLI as main.rs
    participant Flash as flash::execute
    participant Packer as OpenixPacker
    participant Flasher as Flasher

    CLI->>Flash: execute(FlashArgs)
    Flash->>Flash: Check firmware path exists
    Flash->>Packer: OpenixPacker::new() & load()
    Packer-->>Flash: Ok()
    Flash->>Packer: get_image_info()
    Packer-->>Flash: ImageInfo
    Flash->>Flasher: Flasher::new(packer, options, logger)
    Flash->>Flasher: execute()
    Note over Flasher: FEL stage: DRAM init -> U-Boot download -> Device reconnect
    Note over Flasher: FES stage: Device query -> Erase -> MBR/Partition/Boot write
    Flasher-->>Flash: Ok()
    Flash-->>CLI: Ok()
```

## 4. Typical Console Output

Under detailed scanning and targeted partition flashing scenarios, representative terminal output for both commands is as follows:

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
