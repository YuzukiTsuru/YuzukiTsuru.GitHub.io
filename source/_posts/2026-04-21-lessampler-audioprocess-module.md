---
title: Pitch Equalization and Time Stretching Algorithms in the lessampler AudioProcess Module
tags: [lessampler, UTAU]
date: 2026-04-21 00:00:00
mathjax: true
---

This article analyzes the acoustic parameter transformation mechanisms of the `AudioProcess` module in lessampler. In singing-voice synthesis, the pitch contour and duration of a target note frequently differ substantially from the source voicebank sample. Operating in the parameter domain extracted by the WORLD vocoder, `AudioProcess` maps the source acoustic parameters onto the target pitch and time scale through adaptive weighted pitch equalization, piecewise-linear time stretching (with pitch bend interpolation), and post-stage automatic amplitude normalization, while preserving the timbre carried by the original spectral envelope as faithfully as possible.

## 1. Module Composition and Class Structure

The `AudioProcess` directory consists of two components: `AudioProcess` for parameter-domain transformations and `AutoAMP` for time-domain output amplitude control:

```
AudioProcess/
├── AudioProcess.h/cpp   # Audio parameter transformation (pitch equalization, time stretching)
└── AutoAMP.h/cpp        # Automatic amplitude adjustment
```

Taking the original `lessAudioModel` and control parameters `ShinePara` as inputs, the `AudioProcess` class executes model initialization, pitch equalization, and time stretching sequentially in its constructor, exposing the transformed model via `GetTransAudioModel()`:

```cpp
class AudioProcess {
public:
    AudioProcess(lessAudioModel audioModel, ShinePara shine);

    lessAudioModel GetTransAudioModel();

private:
    lessAudioModel audioModel{};      // Original audio model
    lessAudioModel transAudioModel{}; // Transformed audio model
    ShinePara shine;                  // Transformation parameters

private:
    void InitTransAudioModel();       // Initialize transformed model
    void PicthEqualizing();           // Pitch equalization
    double GetAvgFreq() const;        // Compute average frequency
    void TimeStretch();               // Time stretching

private:
    static void interp1(...);         // 1D interpolation (auxiliary)
    static void histc(...);           // Histogram bin count (auxiliary)
};
```

The constructor execution flow is as follows:

```cpp
AudioProcess::AudioProcess(lessAudioModel audioModel, ShinePara shine) {
    // 1. Initialize transformed model (copy original model)
    YALL_DEBUG_ << "Init TransAudioModel default data...";
    InitTransAudioModel();

    // 2. Pitch equalization (adjust F0 toward target pitch)
    YALL_DEBUG_ << "Equalizing Pitch...";
    PicthEqualizing();

    // 3. Time stretching (adjust frame count to target duration)
    YALL_DEBUG_ << "Time Stretch...";
    TimeStretch();
}
```

## 2. Pitch Equalization Algorithm

### 2.1 Adaptive Weighted Average F0 Estimation

To suppress the influence of transient F0 estimation jumps and silent segments when determining the baseline pitch, `GetAvgFreq()` applies an adaptive weighted averaging algorithm driven by local smoothness. The function considers only $F_0$ frames within the valid vocal range of $55\text{ Hz}$ to $1000\text{ Hz}$, computing a multiplicative weight from frequency differences against the preceding six frames:

```cpp
double AudioProcess::GetAvgFreq() const {
    double freq_avg = 0.0, timePercent, r, p[6], q, base_timePercent = 0;

    for (int i = 0; i < audioModel.f0.size(); ++i) {
        timePercent = audioModel.f0[i];

        // Process only frames within the valid frequency range (55 Hz - 1000 Hz)
        if (timePercent < 1000.0 && timePercent > 55.0) {
            r = 1.0;
            // Compute weights across 6 neighboring frames
            for (int j = 0; j <= 5; ++j) {
                if (i > j) {
                    q = audioModel.f0[i - j - 1] - timePercent;
                    // Weight formula: current frame frequency / (current frequency + squared diff)
                    p[j] = timePercent / (timePercent + q * q);
                } else {
                    p[j] = 1 / (1 + timePercent);
                }
                r *= p[j];
            }
            // Accumulate weighted sum
            freq_avg += timePercent * r;
            base_timePercent += r;
        }
    }

    // Compute weighted mean
    if (base_timePercent > 0)
        freq_avg /= base_timePercent;
    return freq_avg;
}
```

Letting $q = f_{0,i-j-1} - f_{0,i}$ denote the F0 difference between the current frame and the $(j+1)$-th preceding frame, the single-step similarity weight is defined as:

$$p[j] = \frac{f_0}{f_0 + q^2}$$

When neighboring frames are highly stable ($q = 0$), $p[j] = 1$ and the frame receives maximal weight. Conversely, if a transient estimation glitch or sharp pitch jump occurs (large $|q|$), $p[j] \to 0$, and multiplying six consecutive weights substantially suppresses its contribution to the mean.

### 2.2 F0 Modulation and Global Pitch Shifting

Once the baseline average frequency $f_{avg}$ is obtained, `PicthEqualizing()` applies modulation and global scaling to all nonzero voiced frames. When no valid F0 exists across the segment ($f_{avg} = 0$), it falls back to assigning the target pitch `shine.scale_num` directly to all voiced frames:

```cpp
void AudioProcess::PicthEqualizing() {
    auto freq_avg = GetAvgFreq();
    YALL_DEBUG_ << "The average frequency is " + std::to_string(freq_avg);

    if (freq_avg == 0.0) {
        // Special case: entirely silent/unvoiced baseline, set directly to target frequency
        for (double &i: audioModel.f0) {
            if (i != 0.0) {
                i = shine.scale_num;
            } else {
                i = 0;
            }
        }
    } else {
        // Normal case: apply modulation formula
        for (double &i: audioModel.f0) {
            if (i != 0.0) {
                // Modulation formula
                i = ((i - freq_avg) * shine.modulation / 100.0 + freq_avg)
                    * (shine.scale_num / freq_avg);
            } else {
                i = 0;
            }
        }
    }
}
```

The mathematical expression is given by:

$$f_{new} = \left((f_0 - f_{avg}) \cdot \frac{modulation}{100} + f_{avg}\right) \cdot \frac{f_{target}}{f_{avg}}$$

This transformation decomposes into local fluctuation modulation and global transposition. The parameter $modulation \in [0, 100]$ controls the proportion of the original F0 fluctuation retained: when $modulation = 0$, all voiced frames are flattened to the mean and shifted to $f_{target}$; when $modulation = 100$, the expression simplifies to $f_{new} = f_0 \cdot \frac{f_{target}}{f_{avg}}$, preserving the full pitch contour under proportional transposition.

## 3. Piecewise-Linear Time Stretching and Pitch Bend Interpolation

### 3.1 UTAU Audio Segmentation Model

An UTAU voicebank sample is typically partitioned into four contiguous time-domain regions: leading offset (`offset`), fixed consonant segment (`fixed`), stretchable vowel segment (`pre_cross`), and trailing silence (`blank`). To avoid excessive distortion of consonant transients, time stretching applies distinct time-scaling factors to the fixed and stretchable segments, following the mapping below:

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

The piecewise mapping from an output time position $t_{out}$ to the corresponding input time position $t_{in}$ is defined as:

$$t_{in} = \begin{cases} offset + t_{out} \cdot velocity & \text{if } t_{out} < base\_length \\ offset + fixed + (t_{out} - base\_length) \cdot stretch & \text{otherwise} \end{cases}$$

The parameters satisfy the following constraints, where $velocity = 2^{time\_percent/100 - 1}$ governs the playback rate of the fixed consonant segment:

$$base\_length = \frac{fixed}{velocity}, \qquad cross\_length = required\_length - base\_length, \qquad stretch = \frac{pre\_cross}{cross\_length}$$

### 3.2 `TimeStretch()` Parameter-Domain Resampling

`TimeStretch()` iterates over every frame of the output model, computes the corresponding input frame index and fractional interpolation weight from the piecewise time mapping, and resamples the three acoustic parameters using distinct strategies: $F_0$ and the spectral envelope undergo linear interpolation (with zero-valued frames at voiced/unvoiced boundaries substituted by $f_{avg}$ to prevent transition collapse), while the aperiodicity matrix uses nearest-neighbor selection to preserve band-wise noise characteristics. Concurrently, the linearly interpolated pitch bend curve is superimposed onto the target F0:

```cpp
void AudioProcess::TimeStretch() {
    // Allocate memory for target frames
    transAudioModel.f0.resize(shine.required_frame);
    transAudioModel.spectrogram.resize(transAudioModel.f0.size(),
        std::vector<double>(audioModel.w_length));
    transAudioModel.aperiodicity.resize(transAudioModel.f0.size(),
        std::vector<double>(audioModel.w_length));

    auto avg_freq = GetAvgFreq();

    for (int i = 0; i < transAudioModel.f0.size(); ++i) {
        // Compute time position for output frame
        _out_sample_index = audioModel.frame_period * i;

        // Compute corresponding input time position (piecewise mapping)
        if (_out_sample_index < shine.base_length) {
            // Fixed segment: direct mapping scaled by velocity
            _in_sample_index = shine.offset + _out_sample_index * shine.velocity;
        } else {
            // Stretchable segment: scale with stretch_length
            _in_sample_index = shine.offset + shine.first_half_fixed_part
                + (_out_sample_index - shine.base_length) * shine.stretch_length;
        }

        // Compute frame index and fractional interpolation offset
        _sample_sp_trans_index = _in_sample_index / audioModel.frame_period;
        _sp_trans_index = static_cast<int>(floor(_sample_sp_trans_index));
        _sample_sp_trans_index -= _sp_trans_index;

        // F0 interpolation
        auto temp_f0 = audioModel.f0[_sp_trans_index];
        if (_sp_trans_index < audioModel.f0.size() - 1) {
            auto temp_f0_next = audioModel.f0[_sp_trans_index + 1];
            if (temp_f0 != 0 || temp_f0_next != 0) {
                if (temp_f0 == 0) temp_f0 = avg_freq;
                if (temp_f0_next == 0) temp_f0_next = avg_freq;
                // Linear interpolation
                temp_f0 = temp_f0 * (1.0 - _sample_sp_trans_index)
                    + temp_f0_next * _sample_sp_trans_index;
            }
        }

        // Apply Pitch Bend
        _sample_ap_trans_index = _out_sample_index * 0.001 * audioModel.fs / shine.pitch_step;
        _ap_trans_index = static_cast<int>(floor(_sample_ap_trans_index));
        _sample_ap_trans_index -= _ap_trans_index;

        // Pitch Bend interpolation
        auto pitch_base = shine.scale_num * pow(2,
            (shine.pitch_bend[_ap_trans_index] * (1.0 - _sample_ap_trans_index) +
             shine.pitch_bend[_ap_trans_index + 1] * _sample_ap_trans_index) / 1200.0);

        // Set transformed F0
        transAudioModel.f0[i] = pitch_base;
        transAudioModel.f0[i] *= pow(temp_f0 / avg_freq, shine.modulation * 0.01);

        // Spectral envelope interpolation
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

        // Aperiodicity (nearest-neighbor frame selection)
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

### 3.3 Pitch Bend Frequency Conversion

UTAU pitch bend curves are expressed in cents, where 1200 cents correspond to one octave (a doubling in frequency), sampled at a step size of $pitch\_step = \frac{60.0}{96.0 \cdot tempo} \cdot f_s$. After linearly interpolating adjacent bend points via $bend\_value = bend_i \cdot (1 - \alpha) + bend_{i+1} \cdot \alpha$, the target F0 is converted according to twelve-tone equal temperament:

$$f_{bend} = f_{base} \cdot 2^{\frac{bend\_value}{1200}}$$

## 4. `AutoAMP` Automatic Amplitude Normalization

Following waveform reconstruction, `AutoAMP` performs peak detection, proportional scaling, and hard limiting on the time-domain PCM signal to prevent volume fluctuations and clipping distortion. Its class definition and construction sequence are shown below:

```cpp
class AutoAMP {
public:
    AutoAMP(ShinePara shine, double *x);               // Using Shine parameters
    AutoAMP(double *x, int x_length, double amp_val);  // WAV only
    double *GetAMP();

private:
    ShinePara shine;
    int x_length = 0;
    double *x = nullptr;        // Input audio
    double *x_out = nullptr;    // Output audio

    const double default_sample_value = 0.86;
    const double MaxValue = 1.0;
    const double MinValue = -1.0;

    double sample_value = 0.0;
    double MaxAMP = 0.0;

private:
    void GetMaxAMP();                      // Compute maximum amplitude
    void SetDefaultValue();                // Set default value
    void DiminishedConsonantFricative();   // Consonant attenuation / scaling
    void LimitMaximumAmplitude();          // Hard limiting
};

AutoAMP::AutoAMP(ShinePara shine, double *x) {
    this->x_length = shine.output_samples;
    this->x = x;
    this->x_out = new double[x_length];

    // 1. Compute maximum amplitude
    GetMaxAMP();

    // 2. Set default value
    SetDefaultValue();

    // 3. Apply consonant attenuation / normalization
    DiminishedConsonantFricative();

    // 4. Hard-limit output amplitude
    LimitMaximumAmplitude();
}
```

In the implementation, `GetMaxAMP()` skips `NaN` samples and scans for the absolute peak across the buffer; `DiminishedConsonantFricative()` zeroes out `NaN` samples and normalizes the remaining samples using a fixed attenuation factor of `0.5` and the user volume factor `shine.volumes`; and `LimitMaximumAmplitude()` clamps the output to $[-1.0, 1.0]$:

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
        // Handle NaN values (silence)
        if (std::isnan(x[i])) {
            x_out[i] = 0.0;
        } else {
            // Normalize and apply volume scaling
            x_out[i] = x[i] * 0.5 * shine.volumes / MaxAMP;
        }
    }
}

void AutoAMP::LimitMaximumAmplitude() {
    for (int i = 0; i < x_length; ++i) {
        if (x_out[i] > MaxValue) {
            x_out[i] = MaxValue;  // Clamp to 1.0
        } else if (x_out[i] < MinValue) {
            x_out[i] = MinValue;  // Clamp to -1.0
        }
    }
}
```

## 5. Auxiliary Numerical Interpolation Utilities

The class retains MATLAB-ported 1D piecewise-linear interpolation (`interp1()`) and bin-location (`histc()`) utilities for non-uniform grid interpolation, though they are not invoked directly in the current primary pipeline:

```cpp
void AudioProcess::interp1(const double *x, const double *y, int x_length,
    const double *xi, int xi_length, double *yi) {
    // Compute step sizes h
    auto *h = new double[x_length - 1];
    for (int i = 0; i < x_length - 1; ++i) {
        h[i] = x[i + 1] - x[i];
    }

    // Locate the bin index for each xi
    int *k = new int[xi_length];
    histc(x, x_length, xi, xi_length, k);

    // Linear interpolation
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

## 6. End-to-End Data Flow and Formula Summary

The complete pipeline chaining `AudioProcess`, `Synthesis`, and `AutoAMP` is illustrated below:

```
lessAudioModel (original)
     │
     ▼
┌─────────────────┐
│ GetAvgFreq      │ Compute weighted average frequency
└─────────────────┘
     │
     ▼
┌─────────────────┐
│ PicthEqualizing │ F0 modulation → target pitch
└─────────────────┘
     │
     ▼
┌─────────────────┐
│ TimeStretch     │ Frame mapping + Pitch Bend
│  - Piecewise map│
│  - F0 interp    │
│  - SP interp    │
│  - AP selection │
└─────────────────┘
     │
     ▼
lessAudioModel (transformed)
     │
     ▼
┌─────────────────┐
│ Synthesis       │ Waveform synthesis
└─────────────────┘
     │
     ▼
┌─────────────────┐
│ AutoAMP         │ Amplitude normalization
│  - GetMaxAMP    │
│  - Diminish     │
│  - Limit        │
└─────────────────┘
     │
     ▼
Output PCM
```

An end-to-end integration example across these modules is shown below:

```cpp
#include "AudioProcess/AudioProcess.h"
#include "AudioProcess/AutoAMP.h"

// Assuming original audio model and transformation parameters are prepared
lessAudioModel originalModel = audioModel.GetAudioModel();
ShinePara shineParams = shine.GetShine();

// Execute audio parameter transformation
AudioProcess processor(originalModel, shineParams);
lessAudioModel transformedModel = processor.GetTransAudioModel();

// Synthesize waveform
Synthesis synth(transformedModel, shineParams.output_samples);
double *rawOutput = synth.GetWavData();

// Adjust amplitude
AutoAMP amp(shineParams, rawOutput);
double *finalOutput = amp.GetAMP();

// Write WAV file
WavIO::WriteWav(shineParams.output_file_name, finalOutput,
    shineParams.output_samples, transformedModel.fs);
```

The core mathematical transformations of the module are summarized in the table below.

| Operation                        | Mathematical Expression                                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Weighted average weight          | $p[j] = \frac{f_0}{f_0 + q^2}$, where $q = f_{0,i-j-1} - f_{0,i}$                                         |
| F0 modulation                    | $f_{new} = \left((f_0 - f_{avg}) \cdot \frac{mod}{100} + f_{avg}\right) \cdot \frac{f_{target}}{f_{avg}}$ |
| Time mapping (fixed segment)     | $t_{in} = offset + t_{out} \cdot velocity$                                                                |
| Time mapping (stretched segment) | $t_{in} = offset + fixed + (t_{out} - base) \cdot stretch$                                                |
| Pitch bend frequency conversion  | $f_{bend} = f_{base} \cdot 2^{\frac{bend\_cents}{1200}}$                                                  |
| Amplitude normalization          | $x_{out} = x \cdot 0.5 \cdot \frac{volume}{max\_amp}$                                                     |
