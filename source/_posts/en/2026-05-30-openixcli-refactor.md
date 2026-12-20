---
title: Refactoring Analysis of the OpenixCLI Flashing Request and Execution Pipeline
date: 2026-05-30 00:00:00
tags: [Rust, OpenixCLI]
---

This article documents and analyzes the architectural refactoring of the flashing request and execution pipeline in OpenixCLI (commit `f0ce24a`). Prior to this refactoring, the command-line interface (CLI) and terminal user interface (TUI) entry points maintained separate type definitions, firmware loading paths, and status propagation channels, resulting in blurred boundaries and inconsistent behavior. By introducing a strongly typed request model, a unified firmware loading layer, a standalone partition planner, and an event broadcast mechanism, this work establishes clear module boundaries while preserving full compatibility with the underlying USB/FEL/FES protocols and user interfaces.

## 1. Background and Issues in the Legacy Architecture

The immediate trigger for this refactoring was a mismatch between command-line argument parsing and documented behavior. In the original implementation, `--verify` was defined as a `clap` boolean flag rather than an explicit boolean argument, causing `false` to be misinterpreted as an unexpected positional argument and triggering a parse error when running:

```bash
openixcli flash firmware.img --verify false
```

Investigating this issue uncovered deeper structural coupling in the flashing pipeline. The pre-refactoring data flow and module dependencies are shown below.

```mermaid
flowchart TD
    CLI[CLI flash args] --> Main[main.rs parses mode/partitions/post_action]
    Main --> CmdFlash[commands::flash::execute]
    CmdFlash --> CmdMode[commands::FlashMode]
    CmdMode --> ConvertMode[Convert to flash::FlashMode]

    TUI[TUI FirmwareState] --> Bridge[tui::bridge::run_flash]
    Bridge --> TuiConvert[Convert CmdFlashMode to flash::FlashMode]

    CmdFlash --> PackerA[OpenixPacker loads firmware]
    Bridge --> PackerB[OpenixPacker loads firmware and partition names]

    ConvertMode --> Options[FlashOptions]
    TuiConvert --> Options
    Options --> Flasher[Flasher::execute]

    Flasher --> GlobalProgress[GlobalProgress]
    GlobalProgress --> CLIProgress[CLI indicatif progress bar]
    GlobalProgress --> TUIPoll[TUI polls snapshot]

    Flasher --> FES[FesHandler::handle]
    FES --> InlinePlanner[Build partition download list inline]
    FES --> PartitionDownload[Write partitions]

    TerminalGlobal[terminal global TUI log sender] --> TUILog[TUI log window]
```

As shown in this call topology, the legacy implementation suffered from five primary defects. First, model definitions were duplicated: `FlashMode` had separate enum definitions in the command layer and the core flashing layer, forcing the TUI bridge to perform redundant conversions. Second, `post_action` was passed along the call chain as a weakly typed string, preventing invalid values from being caught during argument parsing and exposing typos only at the end of flashing. Third, firmware unpacking, image metadata reading, and MBR partition name extraction were duplicated across the CLI and TUI paths. Fourth, TUI logging relied on a global sender channel and progress reporting relied on polling a global `GlobalProgress` object, introducing implicit global state. Finally, `FesHandler` handled both protocol interaction and partition download list planning, violating the single-responsibility principle.

## 2. Target Architecture Design

The refactored flashing architecture converges all entry points onto a unified request model and event output mechanism, as illustrated below.

```mermaid
flowchart TD
    CLI[CLI flash args] --> SharedRequest[FlashRequest]
    TUI[TUI FirmwareState] --> SharedRequest

    CLI --> LoadedFirmware[LoadedFirmware::load]
    TUI --> LoadedFirmware
    LoadedFirmware --> Packer[OpenixPacker]
    LoadedFirmware --> Metadata[image info + partition names]

    SharedRequest --> Flasher[Flasher]
    Packer --> Flasher

    Flasher --> OpenDevice[Open target or first device]
    OpenDevice --> DetectMode[Detect FEL/FES]

    DetectMode -->|FEL| FelPrep[prepare_fel_mode]
    FelPrep --> Reconnect[Reconnect to FES]
    Reconnect --> FesRun[run_fes_mode]

    DetectMode -->|FES| FesRun
    FesRun --> FesHandler[FesHandler::handle]
    FesHandler --> Planner[PartitionPlanner]
    Planner --> DownloadList[PartitionDownloadInfo list]
    DownloadList --> PartitionDownload[Write raw/sparse partitions]

    Flasher --> PostAction[Strongly typed PostAction]
    PostAction --> DeviceMode[Set reboot/poweroff/shutdown]

    Flasher --> Logger[Logger]
    Logger --> FlashEvent[FlashEvent]
    FlashEvent --> CLIOutput[CLI terminal output / progress bar]
    FlashEvent --> TUIChannel[TUI app channel]
    TUIChannel --> TUIState[TUI UI state]
```

In the new architecture, the CLI and TUI only construct a shared `FlashRequest` and load firmware via `LoadedFirmware::load`. Actual flashing execution is driven uniformly by `Flasher`, while all stage transitions, progress updates, and log messages are emitted as `FlashEvent` broadcasts, eliminating the TUI's polling dependency on global state.

## 3. Core Component Refactoring

### 3.1 Strongly Typed Request Model

A new `src/flash/request.rs` module consolidates core flashing parameters into strongly typed definitions, including `FlashMode`, `PostAction`, `DeviceSelector`, and the top-level `FlashRequest`. In particular, the original `post_action` string is replaced by the `PostAction` enum, which maps directly to the underlying FES tool mode:

```rust
let tool_mode = self.request.post_action.fes_tool_mode();
```

Through compile-time type constraints and early validation during argument parsing, any invalid enum value is rejected at the command entry point rather than failing during finalization after flashing completes.

### 3.2 Unified Firmware Loading Layer

A new `LoadedFirmware` struct consolidates the firmware parsing logic previously split between the CLI and TUI into a single entry point, encapsulating the `OpenixPacker` instance, basic image metadata, and MBR partition name extraction. The CLI uses this object to display image summaries, while the TUI reuses its partition metadata directly to render the selection UI, eliminating duplicated read and parse logic.

### 3.3 Staged Flashing Execution Flow

The monolithic `Flasher::execute` function is decomposed into four sequential stages with clear responsibilities, forming a state-machine-like control flow:

```rust
open_device()
prepare_fel_mode()  // Executed only when the device is in FEL mode
run_fes_mode()
apply_post_action()
```

### 3.4 Standalone Partition Planner and Event Broadcasting

To decouple protocol transport from business planning, a standalone `PartitionPlanner` component was introduced to read the MBR partition table, parse the `sys_partition` configuration, filter target partitions according to `FlashMode` and user criteria, and generate the `PartitionDownloadInfo` list. `FesHandler` now focuses exclusively on low-level protocol interactions and data writes.

For observability, the `FlashEvent` enum uniformly represents log output, stage transitions, per-partition transfer start/progress/completion, and overall completion events. Acting as a unified dispatcher, `Logger` maps events to standard terminal output and `indicatif` progress bars in CLI mode, and pushes them directly into the application's internal message channel in TUI mode, removing the legacy global log sender and polled progress state.

### 3.5 CLI Argument and Parser Edge-Case Fixes

Alongside the architectural refactoring, two edge-case defects were resolved. First, `--verify` was changed to accept an explicit boolean value (`--verify true/false`), aligning CLI behavior with the documentation. Second, a bug in the `OpenixPartition` configuration parser was fixed where encountering a non-partition section header terminated the loop immediately and dropped the final valid partition entry; the updated implementation commits any accumulated partition record before exiting:

```ini
[partition]
name = vendor
downloadfile = vendor.img

[other]  ; Before the fix, the last partition before this section was discarded
...
```

## 4. Comparison and Verification

The table below summarizes the differences across core subsystems before and after the refactoring.

| Dimension             | Before Refactoring                               | After Refactoring                       |
| --------------------- | ------------------------------------------------ | --------------------------------------- |
| Flash mode definition | `FlashMode` defined twice and converted in TUI   | Unified in `flash::request`             |
| Post-flash action     | `post_action` passed as a string                 | Strongly typed `PostAction` enum        |
| Firmware loading      | Unpacked and parsed independently in CLI and TUI | Unified via `LoadedFirmware`            |
| Partition planning    | Coupled inline inside the FES handler            | Extracted into `PartitionPlanner`       |
| Log output            | TUI relied on a global channel                   | Unified broadcast via `FlashEvent`      |
| Progress feedback     | TUI polled a global snapshot                     | Event-subscription-driven state updates |
| Verify flag           | Mismatch between docs and argument parsing       | Supports explicit `--verify true/false` |

In addition, unit tests covering request argument parsing, partition filtering rules, and configuration parser boundary conditions were added to safeguard core logic against regressions.

## 5. Conclusion

The guiding principle of this refactoring was to turn implicit code conventions into explicit type and module boundaries, using `FlashRequest`, `LoadedFirmware`, `PartitionPlanner`, and `FlashEvent` to define input contracts, resource abstraction, planning logic, and observable output respectively. The changes preserve the interaction sequences of the underlying USB, FEL, and FES protocols and remain fully compatible externally, while establishing an extensible foundation for future features such as dry-run mode, task cancellation, and structured flashing reports. The source code is available at [OpenixCLI](https://github.com/YuzukiTsuru/OpenixCLI).
