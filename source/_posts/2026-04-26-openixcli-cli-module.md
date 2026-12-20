---
title: 'OpenixCLI CLI Module: Declarative Command Definition Based on clap'
tags: [Embedded, Rust, OpenixCLI, CLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-cli-module/
---

This article analyzes the design and implementation of the OpenixCLI command-line interface module. Built on the Rust ecosystem's `clap` (Command Line Argument Parser) crate, the module uses Derive declarative macros to bind the command tree, option constraints, and documentation comments uniformly to strongly typed structs, enabling compile-time argument structure validation and automatic help text generation.

## 1. Module Composition and Command Tree Topology

The CLI definition and entry routing are distributed across three files: `src/cli.rs`, `src/main.rs`, and `src/commands/types.rs`. Compared to `clap`'s Builder chained API and external YAML configuration styles, OpenixCLI adopts the Derive declarative style so that field types directly constrain argument validity and documentation comments are reused as help messages.

The command tree is rooted at `openixcli`, carries global flags `--verbose`/`-v` and `--version`, and branches into three subcommands: `scan`, `flash`, and `tui`:

```
openixcli (root command)
├── --verbose, -v    [global flag]
├── --version        [version info]
├── scan             [subcommand]
│   └── --detailed, -l
├── flash            [subcommand]
│   ├── firmware     [required argument]
│   ├── --bus, -b    [optional argument]
│   ├── --port, -P   [optional argument]
│   ├── --verify, -V [default: true]
│   ├── --mode, -m   [default: full_erase]
│   ├── --partitions, -p [optional]
│   └── --post-action, -a [default: reboot]
└── tui              [subcommand, no arguments]
```

## 2. Core Data Structures and Type Conversions

### 2.1 Top-Level Struct `Cli` and Subcommand Enum `Commands`

The top-level struct `Cli` declares `command` as `Option<Commands>`, allowing the CLI to fall back to interactive TUI mode by default when no subcommand is supplied. `verbose` is annotated with `global = true` so that it takes effect whether placed after the root command or after a subcommand. In the `Flash` subcommand, `-P` and `-p` are explicitly assigned to avoid a short-option conflict between the USB port number and the partition list:

```rust
#[derive(Parser)]
#[command(name = "openixcli")]
#[command(about = "Firmware flashing CLI tool for Allwinner chips", long_about = None)]
#[command(version)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Option<Commands>,

    #[arg(short, long, global = true, help = "Enable verbose output")]
    pub verbose: bool,
}

#[derive(Subcommand)]
pub enum Commands {
    /// Scan connected devices
    Scan {
        /// Get detailed device information (requires device initialization)
        #[arg(short = 'l', long, help = "Get detailed device information")]
        detailed: bool,
    },

    /// Flash firmware to device
    Flash {
        #[arg(help = "Path to firmware file")]
        firmware: String,

        #[arg(short, long, help = "USB bus number")]
        bus: Option<u8>,

        #[arg(short = 'P', long, help = "USB port number")]
        port: Option<u8>,

        #[arg(short = 'V', long, default_value = "true",
              help = "Enable verification after write")]
        verify: bool,

        #[arg(short, long, default_value = "full_erase",
              help = "Flash mode: partition, keep_data, partition_erase, full_erase")]
        mode: String,

        #[arg(short = 'p', long,
              help = "Partitions to flash (comma-separated)")]
        partitions: Option<String>,

        #[arg(short = 'a', long, default_value = "reboot",
              help = "Post-flash action: reboot, poweroff, shutdown")]
        post_action: String,
    },

    /// Launch interactive TUI mode
    Tui,
}
```

### 2.2 Internal Argument Struct `FlashArgs` and `FlashMode`

Raw string arguments produced by command-line parsing are converted at the entry point into the internal struct `FlashArgs`, while the flashing mode is mapped to the strongly typed enum `FlashMode` by implementing the `FromStr` and `Display` traits:

```rust
pub struct FlashArgs {
    pub firmware_path: PathBuf,
    pub bus: Option<u8>,
    pub port: Option<u8>,
    pub verify: bool,
    pub mode: FlashMode,
    pub partitions: Option<Vec<String>>,
    pub post_action: String,
    pub verbose: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlashMode {
    Partition,
    KeepData,
    PartitionErase,
    FullErase,
}

impl FromStr for FlashMode {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "partition" => Ok(Self::Partition),
            "keep_data" => Ok(Self::KeepData),
            "partition_erase" => Ok(Self::PartitionErase),
            "full_erase" => Ok(Self::FullErase),
            _ => Err(format!("Invalid flash mode: {}", s)),
        }
    }
}

impl std::fmt::Display for FlashMode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FlashMode::Partition => write!(f, "partition"),
            FlashMode::KeepData => write!(f, "keep_data"),
            FlashMode::PartitionErase => write!(f, "partition_erase"),
            FlashMode::FullErase => write!(f, "full_erase"),
        }
    }
}
```

## 3. Entry Parsing and Command Dispatch

The program entry point in `src/main.rs` runs on the `tokio` asynchronous runtime. After invoking `Cli::parse()`, it matches on the parsed branch to initialize logging, normalize arguments (including splitting the comma-separated partition list and validating via `FlashMode::from_str`), and dispatch to the target command handler. The interaction sequence is shown below.

```mermaid
sequenceDiagram
    participant User as User
    participant main as main.rs
    participant clap as clap::Parser
    participant cmd as Commands

    User->>main: openixcli flash firmware.fex
    main->>clap: Cli::parse()
    clap->>cmd: Parse arguments
    cmd-->>main: Some(Commands::Flash{...})
    main->>main: setup_logging(verbose)
    main->>main: FlashMode::from_str(&mode)
    main->>main: Build FlashArgs
    main->>commands: flash::execute(args)
```

The core routing implementation is as follows:

```rust
fn setup_logging(verbose: bool) {
    if let Err(e) = TermLogger::init(verbose) {
        eprintln!("Failed to initialize logger: {}", e);
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();

    match cli.command {
        None | Some(Commands::Tui) => {
            tui::run().await?;
        }
        Some(Commands::Scan { detailed }) => {
            setup_logging(cli.verbose);
            commands::scan::execute(detailed).await?;
        }
        Some(Commands::Flash {
            firmware,
            bus,
            port,
            verify,
            mode,
            partitions,
            post_action,
        }) => {
            setup_logging(cli.verbose);

            let flash_mode = FlashMode::from_str(&mode)
                .map_err(|e| anyhow::anyhow!("{}", e))?;
            let partition_list = partitions
                .map(|s| s.split(',').map(|p| p.trim().to_string()).collect());

            let args = FlashArgs {
                firmware_path: firmware.into(),
                bus,
                port,
                verify,
                mode: flash_mode,
                partitions: partition_list,
                post_action,
                verbose: cli.verbose,
            };

            commands::flash::execute(args).await?;
        }
    }

    Ok(())
}
```

## 4. Command Tree Relationships and Typical Invocations

The associations between each command node and global options are illustrated below.

```mermaid
graph TD
    ROOT[openixcli] --> V[--verbose]
    ROOT --> VER[--version]
    ROOT --> SCAN[scan]
    ROOT --> FLASH[flash]
    ROOT --> TUI[tui]
    ROOT --> DEFAULT["No subcommand -> TUI"]

    SCAN --> SL[-l/--detailed]

    FLASH --> FIRM["firmware (required)"]
    FLASH --> B[-b/--bus]
    FLASH --> P[-P/--port]
    FLASH --> VERF["-V/--verify (default: true)"]
    FLASH --> M["-m/--mode (default: full_erase)"]
    FLASH --> PART[-p/--partitions]
    FLASH --> ACT["-a/--post-action (default: reboot)"]

    V -.->|global| SCAN
    V -.->|global| FLASH
    V -.->|global| TUI
```

Common invocation patterns are shown below:

```bash
# Launch interactive TUI by default
openixcli

# Scan devices and retrieve detailed chip and mode information
openixcli scan --detailed

# Flash specific partitions with explicit bus/port and erase mode
openixcli flash firmware.fex \
    --bus 1 --port 2 \
    --mode partition_erase \
    --partitions boot,rootfs,userdata \
    --post-action reboot \
    --verbose
```
