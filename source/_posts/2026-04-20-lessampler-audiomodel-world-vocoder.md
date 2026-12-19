---
title: lessampler AudioModel 模块设计与 WORLD 声码器 C++ 封装
tags: [lessampler, UTAU]
date: 2026-04-20 00:00:00
mathjax: true
---

本文分析歌声合成引擎 lessampler 中 AudioModel 模块的架构设计与实现细节。作为系统的核心音频分析与重建层，AudioModel 对 WORLD 声码器库进行了面向 C++ 的封装与内存安全抽象。WORLD 声码器将语音信号解耦为基频轮廓（$F_0$）、频谱包络（Spectral Envelope，表征共振峰与音色特性）及非周期性参数（Aperiodicity，表征清浊音与噪声成分比例）三类独立声学参数，从而使后续模块得以在不破坏原始音色的前提下独立执行音高变换与时间拉伸。

## 1. 模块目录结构

AudioModel 模块按分析、数据结构、门面调度与合成四部分分层组织，其目录结构如下：

```
AudioModel/
├── AudioModel.h/cpp       # 门面类，协调分析与数据转换
├── lessAudioModel.h       # STL 安全的数据结构定义
├── WorldModule/
│   ├── WorldModule.h/cpp  # WORLD 分析封装
│   └── WorldPara.h        # 分析参数数据结构
└── Synthesis/
    └── Synthesis.h/cpp    # WORLD 合成封装
```

## 2. 核心数据结构设计

模块内部维护了两套声学参数数据结构，分别对应 WORLD 底层 C 接口的原始指针表示与上层 C++ 逻辑所需的 RAII 安全容器表示。

### 2.1 `WorldPara` 原始分析结构

`WorldPara.h` 定义了直接对接 WORLD 分析算法的 C 风格数据结构，以裸指针承载一维与二维动态数组：

```cpp
typedef struct WorldPara_ {
    double frame_period = 5.0;   // 帧周期（毫秒）
    int fs = 0;                  // 采样率

    double *f0 = nullptr;        // F0 数组（每帧的基频）
    double *time_axis = nullptr; // 时间轴（每帧对应的时间点）
    int f0_length = 0;           // 帧数

    double **spectrogram = nullptr;     // 频谱包络（二维数组）
    double **aperiodicity = nullptr;    // 非周期性（二维数组）
    int fft_size = 0;                   // FFT 大小
} WorldPara;
```

各核心声学参数字段的物理含义及维度约束如表所示。

| 字段           | 含义         | 说明与维度约束                                       |
| -------------- | ------------ | ---------------------------------------------------- |
| `frame_period` | 分析帧间隔   | 决定时间轴分辨率，默认 5 ms                          |
| `f0`           | 基频数组     | 存储每帧基频值（Hz），0 表示静音或无声段             |
| `spectrogram`  | 频谱包络     | 每帧频谱幅度矩阵，维度为 `[f0_length][fft_size/2+1]` |
| `aperiodicity` | 非周期性矩阵 | 每帧噪声能量比例，取值范围 $[0, 1]$                  |

### 2.2 `lessAudioModel` 容器化模型

为避免裸指针在跨模块传递过程中引发生命周期管理与内存泄漏风险，`lessAudioModel.h` 将上述数组统一封装为 `std::vector` 容器，借助 RAII 机制自动管理内存并支持标准库算法互操作：

```cpp
typedef struct lessAudioModel_ {
    double frame_period = 0.0;
    int fs = 0;
    int w_length = 0;        // fft_size / 2 + 1
    int fft_size = 0;

    std::vector<double> x;                           // 原始音频
    std::vector<double> f0;                          // F0 轮廓
    std::vector<double> time_axis;                   // 时间轴
    std::vector<std::vector<double>> spectrogram;    // 频谱包络
    std::vector<std::vector<double>> aperiodicity;   // 非周期性
} lessAudioModel;
```

## 3. `WorldModule` 声学分析封装

`WorldModule` 类承担从原始 PCM 波形提取三类声学参数的完整流程。其构造函数依次设置采样率与帧周期，依据配置选择基频估计算法（DIO 或 Harvest），随后执行 CheapTrick 频谱包络估计与 D4C 非周期性估计：

```cpp
WorldModule::WorldModule(double *x, int x_length, int fs, lessConfigure config) {
    // 1. 设置基本参数
    this->worldPara.fs = fs;
    this->worldPara.frame_period = configure.audio_model_frame_period;

    // 2. F0 估计（根据配置选择算法）
    if (configure.f0_mode == F0_MODE_DIO) {
        F0EstimationDio();
    } else if (configure.f0_mode == F0_MODE_HARVEST) {
        F0EstimationHarvest();
    }

    // 3. 频谱包络估计
    SpectralEnvelopeEstimation();

    // 4. 非周期性估计
    AperiodicityEstimation();
}
```

### 3.1 基频估计：DIO 与 Harvest

`F0EstimationDio()` 封装了 WORLD 的时域快速基频估计算法 DIO。该算法通过降采样因子 `speed` 权衡计算开销与精度，并在初估计完成后调用 `StoneMask` 后处理过程对基频轨迹进行精细修正：

```cpp
void WorldModule::F0EstimationDio() {
    DioOption option = {0};
    InitializeDioOption(&option);

    // 设置帧周期
    option.frame_period = this->worldPara.frame_period;

    // 降采样比例（1=最高精度，越大越快）
    option.speed = configure.f0_speed;

    // F0 下限频率
    option.f0_floor = configure.f0_dio_floor;  // 默认 40Hz
    option.allowed_range = configure.f0_allow_range;

    // 计算帧数并分配内存
    this->worldPara.f0_length = GetSamplesForDIO(
        this->worldPara.fs, x_length, this->worldPara.frame_period);
    this->worldPara.f0 = new double[this->worldPara.f0_length];
    this->worldPara.time_axis = new double[this->worldPara.f0_length];
    auto *refined_f0 = new double[this->worldPara.f0_length];

    // 执行 DIO 算法
    Dio(x, x_length, this->worldPara.fs, &option,
        this->worldPara.time_axis, this->worldPara.f0);

    // StoneMask 精化（提高估计精度）
    StoneMask(x, x_length, this->worldPara.fs,
        this->worldPara.time_axis, this->worldPara.f0,
        this->worldPara.f0_length, refined_f0);

    // 使用精化后的 F0
    for (int i = 0; i < this->worldPara.f0_length; ++i) {
        this->worldPara.f0[i] = refined_f0[i];
    }

    delete[] refined_f0;
}
```

针对对基频估计精度要求更高的离线分析场景，`F0EstimationHarvest()` 封装了 Harvest 算法，其接口实现如下：

```cpp
void WorldModule::F0EstimationHarvest() {
    HarvestOption option = {0};
    InitializeHarvestOption(&option);

    option.frame_period = this->worldPara.frame_period;
    option.f0_floor = configure.f0_harvest_floor;  // 默认 40Hz

    this->worldPara.f0_length = GetSamplesForHarvest(
        this->worldPara.fs, x_length, this->worldPara.frame_period);
    this->worldPara.f0 = new double[this->worldPara.f0_length];
    this->worldPara.time_axis = new double[this->worldPara.f0_length];

    Harvest(x, x_length, this->worldPara.fs, &option,
        this->worldPara.time_axis, this->worldPara.f0);
}
```

两种基频估计算法的性能特征对比如表所示。

| 特性     | DIO（含 StoneMask） | Harvest            |
| -------- | ------------------- | ------------------ |
| 计算速度 | 较快                | 较慢               |
| 估计精度 | 中等                | 较高               |
| 适用场景 | 实时或低延迟处理    | 高质量离线歌声分析 |

### 3.2 频谱包络估计：CheapTrick

频谱包络提取由 `SpectralEnvelopeEstimation()` 调用 CheapTrick 算法实现。FFT 点数支持通过配置显式指定，或由 `GetFFTSizeForCheapTrick()` 根据采样率与基频下限自动推导；FFT 尺寸决定了每帧的频率采样点数（$\text{fft\_size} / 2 + 1$），其与最低可分析基频满足 $f_{0,\min} = 3.0 \cdot f_s / \text{fft\_size}$ 的约束关系：

```cpp
void WorldModule::SpectralEnvelopeEstimation() {
    CheapTrickOption option = {0};
    InitializeCheapTrickOption(this->worldPara.fs, &option);

    // F0 下限影响频谱包络的低频分辨率
    option.f0_floor = configure.f0_cheap_trick_floor;  // 默认 71Hz

    // FFT 大小：自定义或自动计算
    option.fft_size = [&]() {
        if (configure.custom_fft_size) {
            return configure.fft_size;
        } else {
            return GetFFTSizeForCheapTrick(this->worldPara.fs, &option);
        }
    }();

    this->worldPara.fft_size = option.fft_size;

    // 分配频谱包络内存
    this->worldPara.spectrogram = new double *[this->worldPara.f0_length];
    for (int i = 0; i < this->worldPara.f0_length; ++i) {
        this->worldPara.spectrogram[i] = new double[this->worldPara.fft_size / 2 + 1];
    }

    CheapTrick(x, x_length, this->worldPara.fs,
        this->worldPara.time_axis, this->worldPara.f0,
        this->worldPara.f0_length, &option, this->worldPara.spectrogram);
}
```

### 3.3 非周期性估计：D4C

`AperiodicityEstimation()` 通过 D4C 算法计算各频带的非周期性分布。参数值趋近于 0 表征强周期性谐波成分，趋近于 1 表征纯非周期性噪声成分，配置项 `ap_threshold`（默认 0.10）用于控制清浊音及静音段的判定灵敏度：

```cpp
void WorldModule::AperiodicityEstimation() {
    D4COption option = {0};
    InitializeD4COption(&option);

    // 阈值决定清浊音判定灵敏度
    option.threshold = configure.ap_threshold;  // 默认 0.10

    // 分配非周期性内存
    this->worldPara.aperiodicity = new double *[this->worldPara.f0_length];
    for (int i = 0; i < this->worldPara.f0_length; ++i) {
        this->worldPara.aperiodicity[i] = new double[this->worldPara.fft_size / 2 + 1];
    }

    D4C(x, x_length, this->worldPara.fs,
        this->worldPara.time_axis, this->worldPara.f0,
        this->worldPara.f0_length, this->worldPara.fft_size,
        &option, this->worldPara.aperiodicity);
}
```

## 4. `Synthesis` 波形重建实现

`Synthesis` 类负责依据变换后的 `lessAudioModel` 参数重建时域音频波形。`SynthesisWav()` 采用了 WORLD 提供的流式实时合成接口：首先以 64 采样点为块大小初始化 `WorldSynthesizer` 状态，并将容器化模型数据复制到 C 接口所需的连续数组；随后在主循环中通过 `AddParameters()` 逐帧注入基频、频谱与非周期性参数，反复调用 `Synthesis2()` 拉取合成样本块并拼接至输出缓冲区，同时借助 `IsLocked()` 监测合成器内部缓冲区锁定状态以防止死循环：

```cpp
void Synthesis::SynthesisWav() const {
    WorldSynthesizer synthesizer = {0};
    int buffer_size = 64;  // 每次合成 64 个采样

    InitializeSynthesizer(audioModel.fs, audioModel.frame_period,
        audioModel.fft_size, buffer_size, 100, &synthesizer);

    // 将 vector 数据转换为 C 数组
    auto f0 = new double[audioModel.f0.size()];
    std::copy(audioModel.f0.begin(), audioModel.f0.end(), f0);

    auto spectrogram = new double *[audioModel.f0.size()];
    auto aperiodicity = new double *[audioModel.f0.size()];
    for (int i = 0; i < audioModel.f0.size(); ++i) {
        spectrogram[i] = new double[audioModel.w_length];
        aperiodicity[i] = new double[audioModel.w_length];
        std::copy(audioModel.spectrogram[i].begin(),
            audioModel.spectrogram[i].end(), spectrogram[i]);
        std::copy(audioModel.aperiodicity[i].begin(),
            audioModel.aperiodicity[i].end(), aperiodicity[i]);
    }

    // 流式合成
    int offset = 0;
    for (int i = 0; i < audioModel.f0.size();) {
        // 添加一帧参数
        if (AddParameters(&f0[i], 1, &spectrogram[i],
            &aperiodicity[i], &synthesizer) == 1) {
            ++i;
        }

        // 合成并填充输出缓冲区
        while (Synthesis2(&synthesizer) != 0) {
            int index = offset * buffer_size;
            for (int j = 0; j < buffer_size; ++j)
                x[j + index] = synthesizer.buffer[j];
            offset++;
        }

        // 检查锁定状态
        if (IsLocked(&synthesizer) == 1) {
            YALL_WARN_ << "Synthesis Buffer Locked";
            break;
        }
    }

    DestroySynthesizer(&synthesizer);
}
```

## 5. `AudioModel` 门面协调与数据转换

`AudioModel` 类作为外部调用入口，封装了 `WorldModule` 实例化及底层参数向容器结构的转换过程：

```cpp
AudioModel::AudioModel(double *x, int x_length, int fs,
    const lessConfigure &configure) {
    // 保存原始音频
    _lessAudioModel.x.resize(x_length);
    _lessAudioModel.x.insert(_lessAudioModel.x.end(), x, x + x_length);
    _lessAudioModel.fs = fs;

    // 执行 WORLD 分析
    WorldModule model(x, x_length, _lessAudioModel.fs, configure);
    worldPara = model.GetModule();

    // 转换为 STL 结构
    InitAudioModel();
}
```

`InitAudioModel()` 将 `WorldPara` 中的一维 `f0`、`time_axis` 以及二维 `spectrogram`、`aperiodicity` 逐帧拷贝至 `_lessAudioModel` 的对应 `std::vector` 中，并计算频域采样长度 `w_length = fft_size / 2 + 1`：

```cpp
void AudioModel::InitAudioModel() {
    _lessAudioModel.fft_size = worldPara.fft_size;
    _lessAudioModel.frame_period = worldPara.frame_period;

    // 转换 F0
    _lessAudioModel.f0.resize(worldPara.f0_length);
    _lessAudioModel.f0.insert(_lessAudioModel.f0.end(),
        worldPara.f0, worldPara.f0 + worldPara.f0_length);

    // 转换时间轴
    _lessAudioModel.time_axis.resize(worldPara.f0_length);
    _lessAudioModel.time_axis.insert(_lessAudioModel.time_axis.end(),
        worldPara.time_axis, worldPara.time_axis + worldPara.f0_length);

    // 计算频率点数
    _lessAudioModel.w_length = worldPara.fft_size / 2 + 1;

    // 转换频谱包络（二维数组）
    _lessAudioModel.spectrogram.resize(worldPara.f0_length,
        std::vector<double>(_lessAudioModel.w_length));
    for (int i = 0; i < worldPara.f0_length; ++i) {
        _lessAudioModel.spectrogram[i].assign(
            &(worldPara.spectrogram[i][0]),
            &(worldPara.spectrogram[i][_lessAudioModel.w_length]));
    }

    // 转换非周期性
    _lessAudioModel.aperiodicity.resize(worldPara.f0_length,
        std::vector<double>(_lessAudioModel.w_length));
    for (int i = 0; i < worldPara.f0_length; ++i) {
        _lessAudioModel.aperiodicity[i].assign(
            &(worldPara.aperiodicity[i][0]),
            &(worldPara.aperiodicity[i][_lessAudioModel.w_length]));
    }
}
```

## 6. 分析配置参数与模块交互流程

`lessConfigure` 定义的各项分析配置及其默认值汇总如下表。在具体应用中，追求离线分析精度时通常选取 `HARVEST` 模式并设置 `frame_period = 5 ms`；对处理时延敏感时可选用 `DIO` 模式并提高降采样因子 `f0_speed`；针对低音人声需下调 `f0_floor` 至 20–30 Hz，而保留更多高频细节则可通过增大 `fft_size` 实现。

| 参数                       | 默认值  | 作用                   |
| -------------------------- | ------- | ---------------------- |
| `f0_mode`                  | HARVEST | F0 估计算法选择        |
| `audio_model_frame_period` | ~5.8 ms | 帧周期，决定时间分辨率 |
| `f0_speed`                 | 1       | DIO 降采样比例         |
| `f0_dio_floor`             | 40 Hz   | DIO F0 下限            |
| `f0_harvest_floor`         | 40 Hz   | Harvest F0 下限        |
| `f0_cheap_trick_floor`     | 71 Hz   | CheapTrick F0 下限     |
| `ap_threshold`             | 0.10    | D4C 清浊音阈值         |
| `fft_size`                 | 1024    | FFT 大小（自定义模式） |

AudioModel 与上下游模块之间的数据流向如下所示：

```
原始音频 PCM (x, x_length, fs)
         │
         ▼
    ┌────────────────┐
    │ WorldModule    │
    │  - DIO/Harvest │ → F0
    │  - CheapTrick  │ → Spectrogram
    │  - D4C         │ → Aperiodicity
    └────────────────┘
         │
         ▼
    WorldPara (C 指针)
         │
         ▼
    ┌────────────────┐
    │ AudioModel     │
    │ InitAudioModel │
    └────────────────┘
         │
         ▼
  lessAudioModel (STL vector)
         │
    ┌────┴────┐
    │         │
    ▼         ▼
AudioProcess  FileIO (存储)
    │
    ▼
┌──────────────┐
│ Synthesis    │
│ SynthesisWav │
└──────────────┘
    │
    ▼
输出音频 PCM
```

典型调用路径如下代码所示，演示了配置加载、音频读取、声学模型构建及波形重建的完整过程：

```cpp
#include "AudioModel/AudioModel.h"
#include "ConfigUnit/ConfigUnit.h"

// 读取配置
ConfigUnit config(exec_path);
lessConfigure configure = config.GetConfig();

// 读取 WAV 文件（使用 FileIO 模块）
int fs, x_length;
double *x = WavIO::WavRead("input.wav", &fs, &x_length);

// 创建音频模型
AudioModel audioModel(x, x_length, fs, configure);

// 获取分析结果
lessAudioModel model = audioModel.GetAudioModel();

// 输出 F0 信息
for (int i = 0; i < model.f0.size(); ++i) {
    std::cout << "Frame " << i << ": F0 = " << model.f0[i] << " Hz\n";
}

// 合成回音频
Synthesis synthesis(model, x_length);
double *output = synthesis.GetWavData();
```
