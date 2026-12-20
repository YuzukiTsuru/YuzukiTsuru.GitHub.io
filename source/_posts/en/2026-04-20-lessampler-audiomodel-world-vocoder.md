---
title: lessampler AudioModel Module Design and C++ Wrapper for the WORLD Vocoder
tags: [lessampler, UTAU]
date: 2026-04-20 00:00:00
mathjax: true
---

This article examines the architectural design and implementation details of the `AudioModel` module in the singing-voice synthesis engine lessampler. Serving as the core audio analysis and reconstruction layer of the system, `AudioModel` provides a C++ wrapper and memory-safe abstraction over the WORLD vocoder library. The WORLD vocoder decomposes a speech or singing signal into three independent acoustic parameter streams: the fundamental frequency contour ($F_0$), the spectral envelope (characterizing formants and timbre), and the aperiodicity parameter (characterizing the ratio of voiced/unvoiced and noise components). This decomposition allows downstream modules to perform pitch shifting and time stretching independently without degrading the original timbre.

## 1. Module Directory Structure

The `AudioModel` module is organized into four components covering analysis, data structures, facade orchestration, and synthesis:

```
AudioModel/
├── AudioModel.h/cpp       # Facade class coordinating analysis and data conversion
├── lessAudioModel.h       # STL-safe data structure definitions
├── WorldModule/
│   ├── WorldModule.h/cpp  # WORLD analysis wrapper
│   └── WorldPara.h        # Analysis parameter data structure
└── Synthesis/
    └── Synthesis.h/cpp    # WORLD synthesis wrapper
```

## 2. Core Data Structure Design

Internally, the module maintains two sets of acoustic parameter structures corresponding to the raw-pointer representation of WORLD's C interface and the RAII-safe container representation required by upper-layer C++ logic.

### 2.1 `WorldPara` Raw Analysis Structure

`WorldPara.h` defines a C-style structure that interfaces directly with WORLD's analysis routines, storing 1D and 2D dynamic arrays as raw pointers:

```cpp
typedef struct WorldPara_ {
    double frame_period = 5.0;   // Frame period (ms)
    int fs = 0;                  // Sampling rate

    double *f0 = nullptr;        // F0 array (fundamental frequency per frame)
    double *time_axis = nullptr; // Time axis (timestamp per frame)
    int f0_length = 0;           // Number of frames

    double **spectrogram = nullptr;     // Spectral envelope (2D array)
    double **aperiodicity = nullptr;    // Aperiodicity (2D array)
    int fft_size = 0;                   // FFT size
} WorldPara;
```

The physical meaning and dimensional constraints of each acoustic parameter field are listed below.

| Field          | Meaning           | Description and Dimensional Constraints                          |
| -------------- | ----------------- | ---------------------------------------------------------------- |
| `frame_period` | Analysis interval | Determines time-axis resolution; defaults to 5 ms                |
| `f0`           | F0 array          | Per-frame fundamental frequency (Hz); 0 marks silence/unvoiced   |
| `spectrogram`  | Spectral envelope | Per-frame spectral magnitude matrix, `[f0_length][fft_size/2+1]` |
| `aperiodicity` | Aperiodicity      | Per-frame noise energy ratio, bounded in $[0, 1]$                |

### 2.2 `lessAudioModel` Containerized Model

To avoid lifetime management hazards and memory leaks when passing raw pointers across modules, `lessAudioModel.h` wraps the arrays above in `std::vector` containers, leveraging RAII for automatic memory management and interoperability with standard-library algorithms:

```cpp
typedef struct lessAudioModel_ {
    double frame_period = 0.0;
    int fs = 0;
    int w_length = 0;        // fft_size / 2 + 1
    int fft_size = 0;

    std::vector<double> x;                           // Original audio
    std::vector<double> f0;                          // F0 contour
    std::vector<double> time_axis;                   // Time axis
    std::vector<std::vector<double>> spectrogram;    // Spectral envelope
    std::vector<std::vector<double>> aperiodicity;   // Aperiodicity
} lessAudioModel;
```

## 3. `WorldModule` Acoustic Analysis Wrapper

The `WorldModule` class handles the complete extraction pipeline from raw PCM waveforms to the three acoustic parameter sets. Its constructor configures the sampling rate and frame period, selects the F0 estimation algorithm (DIO or Harvest) based on configuration, and then invokes CheapTrick spectral envelope estimation followed by D4C aperiodicity estimation:

```cpp
WorldModule::WorldModule(double *x, int x_length, int fs, lessConfigure config) {
    // 1. Set basic parameters
    this->worldPara.fs = fs;
    this->worldPara.frame_period = configure.audio_model_frame_period;

    // 2. F0 estimation (select algorithm from configuration)
    if (configure.f0_mode == F0_MODE_DIO) {
        F0EstimationDio();
    } else if (configure.f0_mode == F0_MODE_HARVEST) {
        F0EstimationHarvest();
    }

    // 3. Spectral envelope estimation
    SpectralEnvelopeEstimation();

    // 4. Aperiodicity estimation
    AperiodicityEstimation();
}
```

### 3.1 Fundamental Frequency Estimation: DIO and Harvest

`F0EstimationDio()` wraps WORLD's fast time-domain F0 estimator, DIO. It trades computational cost against accuracy via the downsampling factor `speed` and refines the initial F0 contour with `StoneMask` post-processing:

```cpp
void WorldModule::F0EstimationDio() {
    DioOption option = {0};
    InitializeDioOption(&option);

    // Set frame period
    option.frame_period = this->worldPara.frame_period;

    // Downsampling factor (1 = highest precision, larger = faster)
    option.speed = configure.f0_speed;

    // Lower F0 bound
    option.f0_floor = configure.f0_dio_floor;  // Default: 40 Hz
    option.allowed_range = configure.f0_allow_range;

    // Compute frame count and allocate buffers
    this->worldPara.f0_length = GetSamplesForDIO(
        this->worldPara.fs, x_length, this->worldPara.frame_period);
    this->worldPara.f0 = new double[this->worldPara.f0_length];
    this->worldPara.time_axis = new double[this->worldPara.f0_length];
    auto *refined_f0 = new double[this->worldPara.f0_length];

    // Run DIO algorithm
    Dio(x, x_length, this->worldPara.fs, &option,
        this->worldPara.time_axis, this->worldPara.f0);

    // StoneMask refinement (improves estimation accuracy)
    StoneMask(x, x_length, this->worldPara.fs,
        this->worldPara.time_axis, this->worldPara.f0,
        this->worldPara.f0_length, refined_f0);

    // Apply refined F0
    for (int i = 0; i < this->worldPara.f0_length; ++i) {
        this->worldPara.f0[i] = refined_f0[i];
    }

    delete[] refined_f0;
}
```

For offline analysis scenarios that demand higher F0 estimation accuracy, `F0EstimationHarvest()` wraps the Harvest algorithm as follows:

```cpp
void WorldModule::F0EstimationHarvest() {
    HarvestOption option = {0};
    InitializeHarvestOption(&option);

    option.frame_period = this->worldPara.frame_period;
    option.f0_floor = configure.f0_harvest_floor;  // Default: 40 Hz

    this->worldPara.f0_length = GetSamplesForHarvest(
        this->worldPara.fs, x_length, this->worldPara.frame_period);
    this->worldPara.f0 = new double[this->worldPara.f0_length];
    this->worldPara.time_axis = new double[this->worldPara.f0_length];

    Harvest(x, x_length, this->worldPara.fs, &option,
        this->worldPara.time_axis, this->worldPara.f0);
}
```

The performance characteristics of the two F0 estimators are compared below.

| Property            | DIO (with StoneMask)     | Harvest                       |
| ------------------- | ------------------------ | ----------------------------- |
| Computation Speed   | Faster                   | Slower                        |
| Estimation Accuracy | Moderate                 | Higher                        |
| Suitable Use Cases  | Real-time or low-latency | High-quality offline analysis |

### 3.2 Spectral Envelope Estimation: CheapTrick

Spectral envelope extraction is performed in `SpectralEnvelopeEstimation()` via the CheapTrick algorithm. The FFT size can either be specified explicitly in the configuration or computed automatically by `GetFFTSizeForCheapTrick()` from the sampling rate and F0 floor. The FFT size determines the number of frequency bins per frame ($\text{fft_size} / 2 + 1$) and satisfies the minimum analyzable F0 constraint $f_{0,\min} = 3.0 \cdot f_s / \text{fft_size}$:

```cpp
void WorldModule::SpectralEnvelopeEstimation() {
    CheapTrickOption option = {0};
    InitializeCheapTrickOption(this->worldPara.fs, &option);

    // F0 floor affects low-frequency resolution of the spectral envelope
    option.f0_floor = configure.f0_cheap_trick_floor;  // Default: 71 Hz

    // FFT size: custom or automatically determined
    option.fft_size = [&]() {
        if (configure.custom_fft_size) {
            return configure.fft_size;
        } else {
            return GetFFTSizeForCheapTrick(this->worldPara.fs, &option);
        }
    }();

    this->worldPara.fft_size = option.fft_size;

    // Allocate spectral envelope buffers
    this->worldPara.spectrogram = new double *[this->worldPara.f0_length];
    for (int i = 0; i < this->worldPara.f0_length; ++i) {
        this->worldPara.spectrogram[i] = new double[this->worldPara.fft_size / 2 + 1];
    }

    CheapTrick(x, x_length, this->worldPara.fs,
        this->worldPara.time_axis, this->worldPara.f0,
        this->worldPara.f0_length, &option, this->worldPara.spectrogram);
}
```

### 3.3 Aperiodicity Estimation: D4C

`AperiodicityEstimation()` computes the band-wise aperiodicity distribution using the D4C algorithm. Values approaching 0 indicate strongly periodic harmonic energy, whereas values approaching 1 indicate purely aperiodic noise energy. The configuration parameter `ap_threshold` (default 0.10) controls the voiced/unvoiced and silence detection sensitivity:

```cpp
void WorldModule::AperiodicityEstimation() {
    D4COption option = {0};
    InitializeD4COption(&option);

    // Threshold controls voiced/unvoiced decision sensitivity
    option.threshold = configure.ap_threshold;  // Default: 0.10

    // Allocate aperiodicity buffers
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

## 4. `Synthesis` Waveform Reconstruction Implementation

The `Synthesis` class reconstructs the time-domain audio waveform from a transformed `lessAudioModel`. `SynthesisWav()` uses WORLD's streaming synthesis interface: it initializes `WorldSynthesizer` with a 64-sample block size and copies the containerized model data into contiguous C arrays required by the underlying API. Inside the main loop, `AddParameters()` feeds F0, spectral envelope, and aperiodicity frames sequentially while `Synthesis2()` pulls synthesized sample blocks into the output buffer, checking `IsLocked()` to detect internal buffer locks and prevent infinite loops:

```cpp
void Synthesis::SynthesisWav() const {
    WorldSynthesizer synthesizer = {0};
    int buffer_size = 64;  // Synthesize 64 samples per step

    InitializeSynthesizer(audioModel.fs, audioModel.frame_period,
        audioModel.fft_size, buffer_size, 100, &synthesizer);

    // Convert vector data to C arrays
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

    // Streaming synthesis
    int offset = 0;
    for (int i = 0; i < audioModel.f0.size();) {
        // Enqueue one frame of parameters
        if (AddParameters(&f0[i], 1, &spectrogram[i],
            &aperiodicity[i], &synthesizer) == 1) {
            ++i;
        }

        // Synthesize and fill output buffer
        while (Synthesis2(&synthesizer) != 0) {
            int index = offset * buffer_size;
            for (int j = 0; j < buffer_size; ++j)
                x[j + index] = synthesizer.buffer[j];
            offset++;
        }

        // Check lock state
        if (IsLocked(&synthesizer) == 1) {
            YALL_WARN_ << "Synthesis Buffer Locked";
            break;
        }
    }

    DestroySynthesizer(&synthesizer);
}
```

## 5. `AudioModel` Facade Coordination and Data Conversion

The `AudioModel` class acts as the external entry point, encapsulating `WorldModule` instantiation and the conversion from raw analysis structures to STL containers:

```cpp
AudioModel::AudioModel(double *x, int x_length, int fs,
    const lessConfigure &configure) {
    // Store original audio
    _lessAudioModel.x.resize(x_length);
    _lessAudioModel.x.insert(_lessAudioModel.x.end(), x, x + x_length);
    _lessAudioModel.fs = fs;

    // Run WORLD analysis
    WorldModule model(x, x_length, _lessAudioModel.fs, configure);
    worldPara = model.GetModule();

    // Convert to STL structures
    InitAudioModel();
}
```

`InitAudioModel()` copies the 1D `f0` and `time_axis` arrays and the 2D `spectrogram` and `aperiodicity` matrices from `WorldPara` into the corresponding `std::vector` members of `_lessAudioModel`, and computes the frequency-bin count `w_length = fft_size / 2 + 1`:

```cpp
void AudioModel::InitAudioModel() {
    _lessAudioModel.fft_size = worldPara.fft_size;
    _lessAudioModel.frame_period = worldPara.frame_period;

    // Convert F0
    _lessAudioModel.f0.resize(worldPara.f0_length);
    _lessAudioModel.f0.insert(_lessAudioModel.f0.end(),
        worldPara.f0, worldPara.f0 + worldPara.f0_length);

    // Convert time axis
    _lessAudioModel.time_axis.resize(worldPara.f0_length);
    _lessAudioModel.time_axis.insert(_lessAudioModel.time_axis.end(),
        worldPara.time_axis, worldPara.time_axis + worldPara.f0_length);

    // Compute number of frequency bins
    _lessAudioModel.w_length = worldPara.fft_size / 2 + 1;

    // Convert spectral envelope (2D array)
    _lessAudioModel.spectrogram.resize(worldPara.f0_length,
        std::vector<double>(_lessAudioModel.w_length));
    for (int i = 0; i < worldPara.f0_length; ++i) {
        _lessAudioModel.spectrogram[i].assign(
            &(worldPara.spectrogram[i][0]),
            &(worldPara.spectrogram[i][_lessAudioModel.w_length]));
    }

    // Convert aperiodicity
    _lessAudioModel.aperiodicity.resize(worldPara.f0_length,
        std::vector<double>(_lessAudioModel.w_length));
    for (int i = 0; i < worldPara.f0_length; ++i) {
        _lessAudioModel.aperiodicity[i].assign(
            &(worldPara.aperiodicity[i][0]),
            &(worldPara.aperiodicity[i][_lessAudioModel.w_length]));
    }
}
```

## 6. Analysis Configuration Parameters and Module Data Flow

The analysis parameters and default values defined in `lessConfigure` are summarized below. In practice, offline workflows prioritizing accuracy typically select `HARVEST` mode with `frame_period = 5 ms`; latency-sensitive workflows select `DIO` mode with a higher downsampling factor `f0_speed`; bass vocals require lowering `f0_floor` to 20–30 Hz; and preserving finer high-frequency spectral detail is achieved by increasing `fft_size`.

| Parameter                  | Default | Purpose                                  |
| -------------------------- | ------- | ---------------------------------------- |
| `f0_mode`                  | HARVEST | F0 estimation algorithm selection        |
| `audio_model_frame_period` | ~5.8 ms | Frame period controlling time resolution |
| `f0_speed`                 | 1       | DIO downsampling factor                  |
| `f0_dio_floor`             | 40 Hz   | DIO F0 floor                             |
| `f0_harvest_floor`         | 40 Hz   | Harvest F0 floor                         |
| `f0_cheap_trick_floor`     | 71 Hz   | CheapTrick F0 floor                      |
| `ap_threshold`             | 0.10    | D4C voiced/unvoiced threshold            |
| `fft_size`                 | 1024    | FFT size (custom mode)                   |

The data flow between `AudioModel` and its upstream and downstream modules is illustrated below:

```
Raw Audio PCM (x, x_length, fs)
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
    WorldPara (C pointers)
         │
         ▼
    ┌────────────────┐
    │ AudioModel     │
    │ InitAudioModel │
    └────────────────┘
         │
         ▼
  lessAudioModel (STL vectors)
         │
    ┌────┴────┐
    │         │
    ▼         ▼
AudioProcess  FileIO (storage)
    │
    ▼
┌──────────────┐
│ Synthesis    │
│ SynthesisWav │
└──────────────┘
    │
    ▼
Output Audio PCM
```

A typical call sequence demonstrating configuration loading, WAV file reading, acoustic model construction, and waveform reconstruction is shown below:

```cpp
#include "AudioModel/AudioModel.h"
#include "ConfigUnit/ConfigUnit.h"

// Load configuration
ConfigUnit config(exec_path);
lessConfigure configure = config.GetConfig();

// Read WAV file (using the FileIO module)
int fs, x_length;
double *x = WavIO::WavRead("input.wav", &fs, &x_length);

// Build audio model
AudioModel audioModel(x, x_length, fs, configure);

// Retrieve analysis result
lessAudioModel model = audioModel.GetAudioModel();

// Print F0 values
for (int i = 0; i < model.f0.size(); ++i) {
    std::cout << "Frame " << i << ": F0 = " << model.f0[i] << " Hz\n";
}

// Synthesize back to audio
Synthesis synthesis(model, x_length);
double *output = synthesis.GetWavData();
```
