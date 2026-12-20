---
title: 'OpenixCLI utils Module: Unified Error Types and Dual-Mode Logging Architecture'
tags: [Embedded, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-utils-module/
---

This article analyzes the error handling system and dual-mode logging architecture of the shared infrastructure module `utils` (`src/utils/`) in OpenixCLI. Comprising error definitions (`error.rs`), the progress and logging facade (`logger.rs`), and the terminal logging backend (`terminal.rs`), this module provides a unified `FlashError`/`FlashResult` error propagation mechanism to all upper-level business modules and supports transparent switching of log output between CLI standard output and the TUI asynchronous channel.

## 1. Unified Error Hierarchy (`FlashError`)

`error.rs` defines the `FlashError` enum and the type alias `pub type FlashResult<T> = Result<T, FlashError>` using `thiserror` derive macros. Through `#[error("...")]` format attributes and `#[from]` automatic conversions, standard I/O errors (`std::io::Error`), firmware parsing errors (`PackerError`), and underlying USB library errors (`libefex::EfexError`) propagate seamlessly via the `?` operator. The hierarchical categorization of error variants is shown below.

```mermaid
graph TD
    A[FlashError] --> B[Firmware Errors]
    A --> C[Device Errors]
    A --> D[Flashing Process Errors]
    A --> E[Missing Component Errors]
    A --> F[External Errors]

    B --> B1[FirmwareNotFound]
    B --> B2[InvalidFirmwareFormat]
    B --> B3[EncryptedNotSupported]

    C --> C1[DeviceNotFound]
    C --> C2[DeviceOpenFailed]
    C --> C3[StorageTypeMismatch]

    D --> D1[DramInitFailed]
    D --> D2[UbootDownloadFailed]
    D --> D3[MbrDownloadFailed]
    D --> D4[PartitionDownloadFailed]
    D --> D5[ReconnectFailed]
    D --> D6[UsbTransferError]
    D --> D7[Timeout]

    E --> E1[FesNotFound / UbootNotFound]
    E --> E2[SysConfigNotFound / MbrNotFound]
    E --> E3[Boot0NotFound / Boot1NotFound]

    F --> F1[Io / Packer / Libefex / Unknown]
```

Key definitions are excerpted below:

```rust
#[derive(Debug, Error)]
pub enum FlashError {
    #[error("Firmware file not found: {0}")]
    FirmwareNotFound(String),
    #[error("Invalid firmware format: {0}")]
    InvalidFirmwareFormat(String),
    #[error("Encrypted firmware not supported")]
    EncryptedNotSupported,
    #[error("Device not found")]
    DeviceNotFound,
    #[error("Storage type mismatch: device={device}, firmware={firmware}")]
    StorageTypeMismatch { device: String, firmware: String },
    #[error("DRAM initialization failed")]
    DramInitFailed,
    #[error("Partition download failed: {0}")]
    PartitionDownloadFailed(String),
    #[error("Device reconnect failed")]
    ReconnectFailed,
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Packer error: {0}")]
    Packer(#[from] crate::firmware::PackerError),
    #[error("Libefex error: {0}")]
    Libefex(#[from] libefex::EfexError),
    #[error("Unknown error: {0}")]
    Unknown(String),
}

pub type FlashResult<T> = Result<T, FlashError>;
```

## 2. Dual-Mode Logging Architecture and `log` Facade Integration

OpenixCLI serves both command-line batch execution and a full-screen interactive TUI environment. To support both, `terminal.rs` maintains a global channel sender `TUI_LOG_SENDER` protected by `once_cell::sync::Lazy` and `Mutex`:

```rust
static TUI_LOG_SENDER: Lazy<Mutex<Option<mpsc::UnboundedSender<TuiLogMessage>>>> =
    Lazy::new(|| Mutex::new(None));

pub fn set_tui_log_sender(tx: Option<mpsc::UnboundedSender<TuiLogMessage>>) {
    *TUI_LOG_SENDER.lock().unwrap() = tx;
}

fn send_to_tui(level: TuiLogLevel, message: &str) -> bool {
    let sender = TUI_LOG_SENDER.lock().unwrap();
    if let Some(ref tx) = *sender {
        let _ = tx.send(TuiLogMessage {
            level,
            message: message.to_string(),
        });
        true
    } else {
        false
    }
}
```

Every log emission first attempts to dispatch a structured `TuiLogMessage` (containing an `Info`/`Success`/`Warn`/`Error`/`Debug` level and text payload) to `TUI_LOG_SENDER`. If no channel is registered (i.e., in CLI mode), it invokes `MULTI_PROGRESS.suspend(...)` to temporarily suspend the `indicatif` progress bar before printing color-prefixed logs to standard output, preventing terminal log text from interleaving with active progress bars.

`TermLogger` implements the standard `log::Log` trait and is registered as the global logging backend in `TermLogger::init(verbose)`, configuring the maximum filter level (`LevelFilter::Debug` or `LevelFilter::Info`) according to the `verbose` flag and prioritizing log records originating from the `openixcli` and `libefex` modules inside `enabled()`.

## 3. `Logger`: Combined Progress and Logging Facade

The `Logger` struct in `logger.rs` holds the global progress reporter via `Arc<ProgressReporter>` and derives `Clone`, enabling the main controller and sub-handlers to share a single interface for logging and stage progress updates (such as `begin_stage`, `set_current_partition`, `update_progress_with_speed`, `complete_stage`, and leveled log methods), preserving thread safety while decoupling callers from the underlying progress bar and logging backend details.
