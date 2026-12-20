---
title: lessampler AudioProcess 模块的音高均衡与时间拉伸算法
tags: [lessampler, UTAU]
date: 2026-04-21 00:00:00
mathjax: true
---

本文分析 lessampler 中 AudioProcess 模块的声学参数变换机制。在歌声合成任务中，目标音符的音高轨迹与持续时长往往与音源采样存在显著差异。AudioProcess 模块在 WORLD 声码器提取的参数域内，分别通过自适应加权音高均衡化、分段线性时间拉伸（含弯音插值）以及后级自动振幅归一化，将原始声学参数映射至目标音高与时间尺度，同时尽可能保持原始频谱包络所承载的音色特征。

## 1. 模块组成与类结构

AudioProcess 目录由负责参数域变换的 `AudioProcess` 与负责时域输出幅值控制的 `AutoAMP` 两个组件构成：

```
AudioProcess/
├── AudioProcess.h/cpp   # 音频变换处理（音高均衡、时间拉伸）
└── AutoAMP.h/cpp        # 自动振幅调整
```

`AudioProcess` 类以原始音频模型 `lessAudioModel` 和控制参数 `ShinePara` 为输入，在其构造函数中顺序执行模型初始化、音高均衡化与时间拉伸三个阶段，并通过 `GetTransAudioModel()` 返回变换后的模型：

```cpp
class AudioProcess {
public:
    AudioProcess(lessAudioModel audioModel, ShinePara shine);

    lessAudioModel GetTransAudioModel();

private:
    lessAudioModel audioModel{};      // 原始音频模型
    lessAudioModel transAudioModel{}; // 变换后的音频模型
    ShinePara shine;                  // 变换参数

private:
    void InitTransAudioModel();       // 初始化变换模型
    void PicthEqualizing();           // 音高均衡化
    double GetAvgFreq() const;        // 计算平均频率
    void TimeStretch();               // 时间拉伸

private:
    static void interp1(...);         // 一维插值（备用）
    static void histc(...);           // 直方图计数（备用）
};
```

构造函数执行流如下：

```cpp
AudioProcess::AudioProcess(lessAudioModel audioModel, ShinePara shine) {
    // 1. 初始化变换模型（复制原始模型）
    YALL_DEBUG_ << "Init TransAudioModel default data...";
    InitTransAudioModel();

    // 2. 音高均衡化（调整 F0 到目标音高）
    YALL_DEBUG_ << "Equalizing Pitch...";
    PicthEqualizing();

    // 3. 时间拉伸（调整帧数到目标长度）
    YALL_DEBUG_ << "Time Stretch...";
    TimeStretch();
}
```

## 2. 音高均衡化算法

### 2.1 自适应加权平均基频估计

为消除瞬时基频估计跳变与静音段对基准音高判定的干扰，`GetAvgFreq()` 采用基于局部平滑度的自适应加权平均算法。该函数仅统计落在 $55\text{ Hz}$ 至 $1000\text{ Hz}$ 有效人声区间内的 $F_0$ 采样帧，并依据当前帧与前序 6 帧的频差计算连乘权重：

```cpp
double AudioProcess::GetAvgFreq() const {
    double freq_avg = 0.0, timePercent, r, p[6], q, base_timePercent = 0;

    for (int i = 0; i < audioModel.f0.size(); ++i) {
        timePercent = audioModel.f0[i];

        // 只处理有效频率范围（55Hz - 1000Hz）
        if (timePercent < 1000.0 && timePercent > 55.0) {
            r = 1.0;
            // 计算 6 个相邻帧的权重
            for (int j = 0; j <= 5; ++j) {
                if (i > j) {
                    q = audioModel.f0[i - j - 1] - timePercent;
                    // 权重公式：当前帧频率 / (当前频率 + 差值平方)
                    p[j] = timePercent / (timePercent + q * q);
                } else {
                    p[j] = 1 / (1 + timePercent);
                }
                r *= p[j];
            }
            // 累加加权值
            freq_avg += timePercent * r;
            base_timePercent += r;
        }
    }

    // 计算加权平均
    if (base_timePercent > 0)
        freq_avg /= base_timePercent;
    return freq_avg;
}
```

令 $q = f_{0,i-j-1} - f_{0,i}$ 表示当前帧与前序第 $j+1$ 帧的基频差值，单步相似度权重定义为：

$$p[j] = \frac{f_0}{f_0 + q^2}$$

当邻近帧基频高度平稳（$q = 0$）时，$p[j] = 1$，该帧获得最大权重；若出现瞬时估计毛刺或音高剧烈跳变（$|q|$ 较大），则 $p[j] \to 0$，经 6 项连乘后其对均值的影响被显著抑制。

### 2.2 基频调制与全局移调

获得基准平均频率 $f_{avg}$ 后，`PicthEqualizing()` 对所有非零有声帧实施调制与全局缩放；当全段均无有效基频（$f_{avg} = 0$）时，退化为将有声帧直接置为目标音高 `shine.scale_num`：

```cpp
void AudioProcess::PicthEqualizing() {
    auto freq_avg = GetAvgFreq();
    YALL_DEBUG_ << "The average frequency is " + std::to_string(freq_avg);

    if (freq_avg == 0.0) {
        // 特殊情况：全静音，直接设为目标频率
        for (double &i: audioModel.f0) {
            if (i != 0.0) {
                i = shine.scale_num;
            } else {
                i = 0;
            }
        }
    } else {
        // 正常情况：应用调制公式
        for (double &i: audioModel.f0) {
            if (i != 0.0) {
                // 调制公式
                i = ((i - freq_avg) * shine.modulation / 100.0 + freq_avg)
                    * (shine.scale_num / freq_avg);
            } else {
                i = 0;
            }
        }
    }
}
```

其数学表达式如下：

$$f_{new} = \left((f_0 - f_{avg}) \cdot \frac{modulation}{100} + f_{avg}\right) \cdot \frac{f_{target}}{f_{avg}}$$

该变换可分解为局部波动调制与全局移调两部分。参数 $modulation \in [0, 100]$ 控制原始基频波动的保留比例：当 $modulation = 0$ 时，所有有声帧均被拉平至均值并移调至 $f_{target}$；当 $modulation = 100$ 时，公式化简为 $f_{new} = f_0 \cdot \frac{f_{target}}{f_{avg}}$，完整保留原音高轮廓并执行等比例移调。

## 3. 分段线性时间拉伸与弯音插值

### 3.1 UTAU 音频分段模型

UTAU 音源采样通常划分为四个连续时域区间：起始偏移（`offset`）、辅音固定段（`fixed`）、可拉伸元音段（`pre_cross`）及尾部空白段（`blank`）。时间拉伸在保证辅音瞬态特性不被过度畸变的前提下，对固定段与拉伸段采用不同的时间缩放系数，其映射关系如下图所示：

```
//  offset   fixed   pre_cross   blank
//|--------|--------|---------|---------| Original Signal
//         |        |          |
//         |   l1   |    l2     |
//         |--------|------------|        Output Signal
// l1  = fixed / velocity              -> base_length
// l2  = pre_cross / stretch           -> cross_length
// l1 + l2 = required_length           -> required_length
```

输出时间位置 $t_{out}$ 向输入时间位置 $t_{in}$ 的分段映射关系为：

$$t_{in} = \begin{cases} offset + t_{out} \cdot velocity & \text{if } t_{out} < base\_length \\ offset + fixed + (t_{out} - base\_length) \cdot stretch & \text{otherwise} \end{cases}$$

各参数满足如下约束关系，其中 $velocity = 2^{time\_percent/100 - 1}$ 决定固定段播放速率：

$$base\_length = \frac{fixed}{velocity}, \qquad cross\_length = required\_length - base\_length, \qquad stretch = \frac{pre\_cross}{cross\_length}$$

### 3.2 `TimeStretch()` 参数域重采样

`TimeStretch()` 遍历输出模型的每一帧，经由分段映射计算对应的输入帧位置及小数插值权重，对三类声学参数采取差异化重采样策略：基频 $F_0$ 与频谱包络执行线性插值（对清浊边界零值帧采用 $f_{avg}$ 补全以避免过渡塌陷），非周期性矩阵采用最近邻帧选择以保持频带噪声特性；同时叠加经线性插值后的 Pitch Bend 弯音轨迹：

```cpp
void AudioProcess::TimeStretch() {
    // 分配目标帧内存
    transAudioModel.f0.resize(shine.required_frame);
    transAudioModel.spectrogram.resize(transAudioModel.f0.size(),
        std::vector<double>(audioModel.w_length));
    transAudioModel.aperiodicity.resize(transAudioModel.f0.size(),
        std::vector<double>(audioModel.w_length));

    auto avg_freq = GetAvgFreq();

    for (int i = 0; i < transAudioModel.f0.size(); ++i) {
        // 计算输出帧对应的时间位置
        _out_sample_index = audioModel.frame_period * i;

        // 计算对应的输入时间位置（分段映射）
        if (_out_sample_index < shine.base_length) {
            // 固定部分：直接映射，考虑 velocity
            _in_sample_index = shine.offset + _out_sample_index * shine.velocity;
        } else {
            // 拉伸部分：应用 stretch_length 缩放
            _in_sample_index = shine.offset + shine.first_half_fixed_part
                + (_out_sample_index - shine.base_length) * shine.stretch_length;
        }

        // 计算帧索引和插值位置
        _sample_sp_trans_index = _in_sample_index / audioModel.frame_period;
        _sp_trans_index = static_cast<int>(floor(_sample_sp_trans_index));
        _sample_sp_trans_index -= _sp_trans_index;

        // F0 插值处理
        auto temp_f0 = audioModel.f0[_sp_trans_index];
        if (_sp_trans_index < audioModel.f0.size() - 1) {
            auto temp_f0_next = audioModel.f0[_sp_trans_index + 1];
            if (temp_f0 != 0 || temp_f0_next != 0) {
                if (temp_f0 == 0) temp_f0 = avg_freq;
                if (temp_f0_next == 0) temp_f0_next = avg_freq;
                // 线性插值
                temp_f0 = temp_f0 * (1.0 - _sample_sp_trans_index)
                    + temp_f0_next * _sample_sp_trans_index;
            }
        }

        // 应用 Pitch Bend
        _sample_ap_trans_index = _out_sample_index * 0.001 * audioModel.fs / shine.pitch_step;
        _ap_trans_index = static_cast<int>(floor(_sample_ap_trans_index));
        _sample_ap_trans_index -= _ap_trans_index;

        // Pitch Bend 插值
        auto pitch_base = shine.scale_num * pow(2,
            (shine.pitch_bend[_ap_trans_index] * (1.0 - _sample_ap_trans_index) +
             shine.pitch_bend[_ap_trans_index + 1] * _sample_ap_trans_index) / 1200.0);

        // 设置变换后的 F0
        transAudioModel.f0[i] = pitch_base;
        transAudioModel.f0[i] *= pow(temp_f0 / avg_freq, shine.modulation * 0.01);

        // 频谱包络插值
        for (int j = 0; j < audioModel.w_length; ++j) {
            if (_sp_trans_index < audioModel.f0.size() - 1) {
                transAudioModel.spectrogram[i][j] =
                    audioModel.spectrogram[_sp_trans_index][j] * (1.0 - _sample_sp_trans_index) +
                    audioModel.spectrogram[_sp_trans_index + 1][j] * _sample_sp_trans_index;
            } else {
                transAudioModel.spectrogram[i][j] =
                    audioModel.spectrogram[audioModel.f0.size() - 1][j];
            }
        }

        // 非周期性（选择最近的帧）
        _ap_trans_index = _sp_trans_index;
        if (_sample_sp_trans_index > 0.5) ++_ap_trans_index;

        for (int j = 0; j < audioModel.w_length; ++j) {
            if (_ap_trans_index < audioModel.f0.size()) {
                transAudioModel.aperiodicity[i][j] = audioModel.aperiodicity[_ap_trans_index][j];
            } else {
                transAudioModel.aperiodicity[i][j] = audioModel.aperiodicity[audioModel.f0.size() - 1][j];
            }
        }
    }
}
```

### 3.3 Pitch Bend 频率换算

UTAU 弯音曲线以音分（cents）为单位，每 1200 cents 对应一个八度（频率翻倍），弯音采样步长为 $pitch\_step = \frac{60.0}{96.0 \cdot tempo} \cdot f_s$。对相邻弯音点进行线性插值 $bend\_value = bend_i \cdot (1 - \alpha) + bend_{i+1} \cdot \alpha$ 后，目标基频按十二平均律换算为：

$$f_{bend} = f_{base} \cdot 2^{\frac{bend\_value}{1200}}$$

## 4. `AutoAMP` 自动振幅归一化

波形重建完成后，`AutoAMP` 对时域 PCM 信号执行峰值检测、比例缩放与硬限幅处理，防止音量波动与削波失真。其类定义与构造流程如下：

```cpp
class AutoAMP {
public:
    AutoAMP(ShinePara shine, double *x);       // 使用 Shine 参数
    AutoAMP(double *x, int x_length, double amp_val);  // 仅 WAV
    double *GetAMP();

private:
    ShinePara shine;
    int x_length = 0;
    double *x = nullptr;        // 输入音频
    double *x_out = nullptr;    // 输出音频

    const double default_sample_value = 0.86;
    const double MaxValue = 1.0;
    const double MinValue = -1.0;

    double sample_value = 0.0;
    double MaxAMP = 0.0;

private:
    void GetMaxAMP();                      // 计算最大振幅
    void SetDefaultValue();                // 设置默认值
    void DiminishedConsonantFricative();   // 辅音衰减
    void LimitMaximumAmplitude();          // 限幅
};

AutoAMP::AutoAMP(ShinePara shine, double *x) {
    this->x_length = shine.output_samples;
    this->x = x;
    this->x_out = new double[x_length];

    // 1. 计算最大振幅
    GetMaxAMP();

    // 2. 设置默认值
    SetDefaultValue();

    // 3. 辅音衰减处理
    DiminishedConsonantFricative();

    // 4. 限幅处理
    LimitMaximumAmplitude();
}
```

在具体实现中，`GetMaxAMP()` 跳过 `NaN` 样本并扫描全序列绝对值峰值；`DiminishedConsonantFricative()` 将 `NaN` 置零，并结合固定衰减系数 `0.5` 与用户音量因子 `shine.volumes` 进行归一化；`LimitMaximumAmplitude()` 将结果硬限幅至 $[-1.0, 1.0]$ 区间：

```cpp
void AutoAMP::GetMaxAMP() {
    for (int i = 0; i < x_length - 1; ++i) {
        if (!std::isnan(x[i])) {
            if (MaxAMP < std::abs(x[i])) {
                MaxAMP = std::abs(x[i]);
            }
        }
    }
    if (MaxAMP == 0.0) {
        YALL_WARN_ << "Max AMP is Zero.";
    }
}

void AutoAMP::DiminishedConsonantFricative() {
    for (int i = 0; i < x_length; ++i) {
        // 处理 NaN 值（静音）
        if (std::isnan(x[i])) {
            x_out[i] = 0.0;
        } else {
            // 归一化并应用音量
            x_out[i] = x[i] * 0.5 * shine.volumes / MaxAMP;
        }
    }
}

void AutoAMP::LimitMaximumAmplitude() {
    for (int i = 0; i < x_length; ++i) {
        if (x_out[i] > MaxValue) {
            x_out[i] = MaxValue;  // 限制到 1.0
        } else if (x_out[i] < MinValue) {
            x_out[i] = MinValue;  // 限制到 -1.0
        }
    }
}
```

## 5. 备用数值插值工具

类中保留了移植自 MATLAB 的一维分段线性插值函数 `interp1()` 与区间定位函数 `histc()`，供非均匀网格插值场景备用，当前主流程未直接调用：

```cpp
void AudioProcess::interp1(const double *x, const double *y, int x_length,
    const double *xi, int xi_length, double *yi) {
    // 计算步长 h
    auto *h = new double[x_length - 1];
    for (int i = 0; i < x_length - 1; ++i) {
        h[i] = x[i + 1] - x[i];
    }

    // 找到每个 xi 对应的区间
    int *k = new int[xi_length];
    histc(x, x_length, xi, xi_length, k);

    // 线性插值
    for (int i = 0; i < xi_length; ++i) {
        double s = (xi[i] - x[k[i] - 1]) / h[k[i] - 1];
        yi[i] = y[k[i] - 1] + s * (y[k[i]] - y[k[i] - 1]);
    }

    delete[] k;
    delete[] h;
}

void AudioProcess::histc(const double *x, int x_length,
    const double *edges, int edges_length, int *index) {
    int count = 1;

    int i = 0;
    for (; i < edges_length; ++i) {
        index[i] = 1;
        if (edges[i] >= x[0]) break;
    }

    for (; i < edges_length; ++i) {
        if (edges[i] < x[count]) {
            index[i] = count;
        } else {
            index[i--] = count++;
        }
        if (count == x_length) break;
    }

    count--;
    for (i++; i < edges_length; ++i)
        index[i] = count;
}
```

## 6. 端到端数据流与公式汇总

AudioProcess 与 Synthesis、AutoAMP 串联后的完整处理管线如下：

```
lessAudioModel (原始)
     │
     ▼
┌─────────────────┐
│ GetAvgFreq      │ 计算加权平均频率
└─────────────────┘
     │
     ▼
┌─────────────────┐
│ PicthEqualizing │ F0 调制 → 目标音高
└─────────────────┘
     │
     ▼
┌─────────────────┐
│ TimeStretch     │ 帧映射 + Pitch Bend
│  - 分段映射     │
│  - F0 插值      │
│  - SP 插值      │
│  - AP 选择      │
└─────────────────┘
     │
     ▼
lessAudioModel (变换后)
     │
     ▼
┌─────────────────┐
│ Synthesis       │ 合成波形
└─────────────────┘
     │
     ▼
┌─────────────────┐
│ AutoAMP         │ 振幅调整
│  - GetMaxAMP    │
│  - Diminish     │
│  - Limit        │
└─────────────────┘
     │
     ▼
输出 PCM
```

完整的模块集成调用示例如下：

```cpp
#include "AudioProcess/AudioProcess.h"
#include "AudioProcess/AutoAMP.h"

// 假设已有原始音频模型和变换参数
lessAudioModel originalModel = audioModel.GetAudioModel();
ShinePara shineParams = shine.GetShine();

// 执行音频变换
AudioProcess processor(originalModel, shineParams);
lessAudioModel transformedModel = processor.GetTransAudioModel();

// 合成波形
Synthesis synth(transformedModel, shineParams.output_samples);
double *rawOutput = synth.GetWavData();

// 振幅调整
AutoAMP amp(shineParams, rawOutput);
double *finalOutput = amp.GetAMP();

// 写入 WAV
WavIO::WriteWav(shineParams.output_file_name, finalOutput,
    shineParams.output_samples, transformedModel.fs);
```

模块核心数学变换公式汇总于下表。

| 操作               | 数学表达式                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| 加权平均权重       | $p[j] = \frac{f_0}{f_0 + q^2}$，其中 $q = f_{0,i-j-1} - f_{0,i}$                                          |
| 基频调制           | $f_{new} = \left((f_0 - f_{avg}) \cdot \frac{mod}{100} + f_{avg}\right) \cdot \frac{f_{target}}{f_{avg}}$ |
| 时间映射（固定段） | $t_{in} = offset + t_{out} \cdot velocity$                                                                |
| 时间映射（拉伸段） | $t_{in} = offset + fixed + (t_{out} - base) \cdot stretch$                                                |
| 弯音频率换算       | $f_{bend} = f_{base} \cdot 2^{\frac{bend\_cents}{1200}}$                                                  |
| 振幅归一化         | $x_{out} = x \cdot 0.5 \cdot \frac{volume}{max\_amp}$                                                     |
