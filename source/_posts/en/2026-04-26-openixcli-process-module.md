---
title: 'OpenixCLI process Module: Multi-Stage Progress Tracking and Atomic State Management'
tags: [Embedded, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-process-module/
mathjax: true
---

This article analyzes the multi-stage progress modeling, thread-safe state management, and dual-mode presentation mechanisms of the `process` module in OpenixCLI. Embedded firmware flashing spans multiple stages with highly uneven durations, including device detection, DRAM initialization, U-Boot download, device reconnection, and large partition transfers. Leveraging atomic counters, mutex-protected state, and lazy global singletons, the `process` module provides a unified progress and transfer-rate data source for both CLI progress bars (`indicatif`) and periodic TUI polling snapshots.

## 1. Module Structure and Core Types

The `src/process/` directory comprises the global state core `global_progress.rs`, stage sequence definitions `stages.rs`, and the facade wrapper `reporter.rs`, publicly exporting `multi_progress`, `StageType`, `ProgressReporter`, and `FlashStages`.

The entire workflow is divided into 10 discrete stages (`StageType`): `Init`, `FelDram`, `FelUboot`, `FelReconnect`, `FesQuery`, `FesErase`, `FesMbr`, `FesPartitions`, `FesBoot`, and `FesMode`. `FlashStages::for_fel_mode()` enables all 10 stages, whereas `FlashStages::for_fes_mode()` skips the first 3 FEL-specific stages and retains 7 stages.

`GlobalProgress` declares high-frequency scalar counters (total weight, completed weight, current stage index, stage byte progress, global written bytes, and started flag) as `AtomicU64`/`AtomicUsize` with `Ordering::SeqCst` to guarantee multi-threaded sequential consistency, using `started.swap(1, Ordering::SeqCst)` to prevent duplicate progress bar initialization. Composite structures such as the stage list, current partition name, `ProgressBar` handle, and speed timestamps are protected by `Mutex`:

```rust
pub struct GlobalProgress {
    progress_bar: Mutex<Option<ProgressBar>>,
    total_weight: AtomicU64,
    completed_weight: AtomicU64,
    current_stage: AtomicUsize,
    stage_progress: AtomicU64,
    total_bytes: AtomicU64,
    global_written_bytes: AtomicU64,
    stages: Mutex<Vec<StageInfo>>,
    started: AtomicUsize,
    current_partition: Mutex<String>,
    last_update_time: Mutex<Option<Instant>>,
    last_update_bytes: AtomicU64,
    current_speed: Mutex<f64>,
    precise_progress: Mutex<f64>,
}

static MULTI_PROGRESS: Lazy<Arc<MultiProgress>> = Lazy::new(|| Arc::new(MultiProgress::new()));
static GLOBAL_PROGRESS: Lazy<Arc<GlobalProgress>> = Lazy::new(|| Arc::new(GlobalProgress::new()));
static TUI_MODE: AtomicBool = AtomicBool::new(false);
```

## 2. Weighted Stage Progress Model

Because the partition flashing stage (`FesPartitions`) accounts for the vast majority of actual transfer time, `define_stages()` assigns fixed proportional weights to the preliminary control stages (`Init` 0–3%, `FelDram` 3–5%, `FelUboot` 5–8%, `FelReconnect` 8–10%, `FesQuery` 10–12%, `FesErase` 12–14%, `FesMbr` 14–20%) and allocates the remaining 80% weight to partition flashing. Upon entering `FesPartitions`, `set_partition_stage_weight(total_bytes)` injects the total byte count `sub_total` across all partitions to be written, and the global percentage is computed in real time as follows:

$$\text{Total Progress} = \text{completed_weight} + \frac{\text{stage_progress}}{\text{sub_total}} \times \text{stage_weight}$$

The weight distribution of each stage along the overall progress axis is illustrated below.

```mermaid
gantt
    title FEL Mode Flashing Stage Weight Distribution
    dateFormat X
    axisFormat %s

    section FEL Stages
    Init            :0, 3
    DRAM Init       :3, 5
    U-Boot Download :5, 8
    Reconnecting    :8, 10

    section FES Stages
    Query Device        :10, 12
    Erasing             :12, 14
    Writing MBR         :14, 20
    Flashing Partitions :20, 100
```

## 3. Real-Time Speed Estimation and Dual-Mode Output

`update_stage_progress_with_speed(progress)` uses `std::time::Instant` to record the elapsed time `elapsed` and byte delta `bytes_diff` between consecutive updates, computes the instantaneous transfer rate, formats it automatically as `MB/s`, `KB/s`, or `B/s` based on magnitude, and updates the terminal message with the current partition name and written/total megabytes:

```rust
pub fn update_stage_progress_with_speed(&self, progress: u64) {
    let now = Instant::now();
    let mut last_time = self.last_update_time.lock().unwrap();
    let last_bytes = self.last_update_bytes.load(Ordering::SeqCst);

    if let Some(last) = *last_time {
        let elapsed = now.duration_since(last).as_secs_f64();
        if elapsed > 0.0 {
            let bytes_diff = progress.saturating_sub(last_bytes);
            *self.current_speed.lock().unwrap() = bytes_diff as f64 / elapsed;
        }
    }

    *last_time = Some(now);
    self.last_update_bytes.store(progress, Ordering::SeqCst);
    self.update_stage_progress(progress);
    self.update_progress_message();
}
```

For the two frontend presentation modes, the module adopts distinct output strategies: in CLI mode (`TUI_MODE = false`), it directly drives `indicatif::ProgressBar` and refreshes the spinner and progress bar at a 100 ms interval; in TUI mode (`TUI_MODE = true`), stdout progress bar rendering is suppressed, and the UI main loop periodically invokes `global_progress().snapshot()` to obtain a `ProgressSnapshot` value copy containing exact progress, byte counts, instantaneous speed, current partition, and stage list for rendering. `ProgressReporter` provides a lightweight wrapper over `Arc<GlobalProgress>` for unified invocation by upper-layer `Logger` and `Flasher` components.
