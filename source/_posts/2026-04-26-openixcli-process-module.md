---
title: OpenixCLI process 模块：多阶段进度追踪与原子状态管理
tags: [Embedded, Rust, OpenixCLI]
date: 2026-04-26 00:00:00
permalink: /posts/openixcli-process-module/
mathjax: true
---

本文分析 OpenixCLI 中 `process` 模块的多阶段进度建模、线程安全状态管理及双模式展示机制。嵌入式固件刷写跨越设备检测、DRAM 初始化、U-Boot 下载、设备重连与大体积分区写入等多个耗时高度不均的阶段。`process` 模块借助原子计数器、互斥保护状态与惰性全局单例，为 CLI 进度条（`indicatif`）与 TUI 定时轮询快照提供统一的进度与速率数据源。

## 1. 模块组成与核心类型

`src/process/` 目录包含全局状态核心 `global_progress.rs`、阶段序列定义 `stages.rs` 与门面封装 `reporter.rs`，对外导出 `multi_progress`、`StageType`、`ProgressReporter` 与 `FlashStages`。

全流程共划分为 10 个离散阶段（`StageType`）：`Init`、`FelDram`、`FelUboot`、`FelReconnect`、`FesQuery`、`FesErase`、`FesMbr`、`FesPartitions`、`FesBoot` 与 `FesMode`。其中 `FlashStages::for_fel_mode()` 启用全部 10 个阶段，而 `FlashStages::for_fes_mode()` 跳过前 3 个 FEL 专属阶段，仅保留 7 个阶段。

`GlobalProgress` 将高频更新的标量计数（总权重、已完成权重、当前阶段索引、阶段字节进度、全局已写字节数、启动标志）声明为 `AtomicU64`/`AtomicUsize`，以 `Ordering::SeqCst` 保证多线程顺序一致性，并通过 `started.swap(1, Ordering::SeqCst)` 防止进度条重复启动；而阶段列表、当前分区名、`ProgressBar` 句柄及速度时间戳等复合结构则由 `Mutex` 保护：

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

## 2. 加权阶段进度模型

由于分区刷写阶段（`FesPartitions`）占据绝大部分实际传输时间，`define_stages()` 为前期控制阶段分配了固定比例权重（`Init` 0–3%、`FelDram` 3–5%、`FelUboot` 5–8%、`FelReconnect` 8–10%、`FesQuery` 10–12%、`FesErase` 12–14%、`FesMbr` 14–20%），将剩余 80% 权重留给分区刷写阶段。进入 `FesPartitions` 时，调用 `set_partition_stage_weight(total_bytes)` 注入全部待写分区总字节数 `sub_total`，全局百分比按下式实时计算：

$$\text{总进度} = \text{completed\_weight} + \frac{\text{stage\_progress}}{\text{sub\_total}} \times \text{stage\_weight}$$

各阶段在整体进度轴上的权重分布如下图所示。

```mermaid
gantt
    title FEL 模式刷写阶段权重分布
    dateFormat X
    axisFormat %s

    section FEL 阶段
    Init            :0, 3
    DRAM Init       :3, 5
    U-Boot Download :5, 8
    Reconnecting    :8, 10

    section FES 阶段
    Query Device        :10, 12
    Erasing             :12, 14
    Writing MBR         :14, 20
    Flashing Partitions :20, 100
```

## 3. 实时速率估算与双模式输出

`update_stage_progress_with_speed(progress)` 利用 `std::time::Instant` 记录相邻两次更新的时间差 `elapsed` 与字节增量 `bytes_diff`，计算瞬时传输速率并按量级自动格式化为 `MB/s`、`KB/s` 或 `B/s`，同时拼接当前分区名与已写/总兆字节数更新终端消息：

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

针对两种前端展示模式，模块采用差异化输出策略：在 CLI 模式下（`TUI_MODE = false`），直接驱动 `indicatif::ProgressBar` 并以 100 ms 周期刷新旋转指示符与进度条；在 TUI 模式下（`TUI_MODE = true`），抑制标准输出进度条渲染，改由界面主循环定时调用 `global_progress().snapshot()` 获取包含精确进度、字节计数、瞬时速率、当前分区与阶段列表的 `ProgressSnapshot` 值副本进行绘制。`ProgressReporter` 对 `Arc<GlobalProgress>` 进行了轻量封装，供上层 `Logger` 与 `Flasher` 统一调用。
