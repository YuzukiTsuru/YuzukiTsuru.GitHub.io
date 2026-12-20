---
title: OpenixCLI utils 模块：统一错误类型与双模式日志架构
tags: [Embedded, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-utils-module/
---

本文分析 OpenixCLI 公共基础设施模块 `utils`（`src/utils/`）的错误处理体系与双模式日志架构。该模块包含错误定义 `error.rs`、进度与日志门面 `logger.rs` 以及终端日志后端 `terminal.rs`，向上层全部业务模块提供统一的 `FlashError`/`FlashResult` 错误传播机制，并支持日志在 CLI 标准输出与 TUI 异步通道之间透明切换。

## 1. 统一错误体系（`FlashError`）

`error.rs` 基于 `thiserror` 派生宏定义 `FlashError` 枚举及类型别名 `pub type FlashResult<T> = Result<T, FlashError>`。通过 `#[error("...")]` 模板属性与 `#[from]` 自动转换标注，标准 I/O 错误（`std::io::Error`）、固件解析错误（`PackerError`）与底层 USB 库错误（`libefex::EfexError`）均可经由 `?` 操作符无摩擦地向上传播。错误变体的层次分类如下图所示。

```mermaid
graph TD
    A[FlashError] --> B[固件错误]
    A --> C[设备错误]
    A --> D[刷写过程错误]
    A --> E[组件缺失错误]
    A --> F[外部错误]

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

关键定义片段如下：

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

## 2. 双模式日志架构与 `log` 门面集成

OpenixCLI 需同时服务于命令行批处理与全屏交互式 TUI 两种运行环境。为此，`terminal.rs` 维护了一个基于 `once_cell::sync::Lazy` 与 `Mutex` 保护的全局通道发送端 `TUI_LOG_SENDER`：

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

每次日志输出均先尝试向 `TUI_LOG_SENDER` 投递结构化消息 `TuiLogMessage`（含 `Info`/`Success`/`Warn`/`Error`/`Debug` 级别与文本内容）；若通道未注册（即处于 CLI 模式），则调用 `MULTI_PROGRESS.suspend(...)` 临时挂起 `indicatif` 进度条后再向标准输出打印带彩色前缀的日志，从而防止终端日志与动态进度条发生字符交错。

`TermLogger` 实现了标准 `log::Log` trait，在 `TermLogger::init(verbose)` 中注册为全局日志后端，依据 `verbose` 开关设置最大过滤级别（`LevelFilter::Debug` 或 `LevelFilter::Info`），并在 `enabled()` 中优先放行来源为 `openixcli` 与 `libefex` 模块的日志记录。

## 3. `Logger` 进度与日志联合门面

`logger.rs` 中的 `Logger` 结构体以 `Arc<ProgressReporter>` 持有全局进度报告器并派生 `Clone`，使主控制器与各子处理器得以共享同一套日志与阶段进度接口（如 `begin_stage`、`set_current_partition`、`update_progress_with_speed`、`complete_stage` 及各级日志输出），在保持线程安全的同时避免了调用层直接耦合底层进度条与日志后端细节。
