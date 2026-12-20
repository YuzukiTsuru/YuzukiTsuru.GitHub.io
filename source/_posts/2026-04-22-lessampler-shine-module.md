---
title: Synthesis Pipeline Coordination and UTAU Protocol Binding in the lessampler Shine Module
tags: [lessampler, UTAU]
date: 2026-04-22 00:00:00
mathjax: true
---

This article analyzes the architecture and protocol translation mechanism of the Shine module in the singing synthesis engine lessampler. Serving as the adaptation layer between the external host protocol and the internal signal processing pipeline, the Shine module parses resampler command-line arguments passed by the singing synthesis software UTAU, performs note-name-to-frequency conversion, pitch bend curve decoding, and timeline boundary validation, and normalizes them into a unified internal control structure `ShinePara` to drive the subsequent `AudioProcess`, `Synthesis`, and `AutoAMP` stages.

## 1. Module Directory Organization

The Shine module consists of a core coordinator and a `libUTAU` protocol binding submodule, organized as follows:

```
Shine/
├── Shine.h/cpp           # Pipeline coordinator
├── ShinePara.h           # Transformation parameter structure
└── Binding/
    └── libUTAU/
        ├── libUTAU.h/cpp           # UTAU parameter management
        ├── UTAUParameterParser.h/cpp  # Command-line argument parser
        ├── PitchBendDecoder.h/cpp    # Pitch bend decoder
        ├── ScaleConvert.h/cpp        # Note name to frequency conversion
        └── FlagsDecoder.h/cpp        # Flags decoder (reserved)
```

## 2. Internal Parameter Model `ShinePara`

`ShinePara.h` defines an internal transformation parameter set decoupled from any specific host protocol, covering file paths, time-domain segment lengths, target pitch, pitch bend sequences, and reserved extension attributes:

```cpp
class ShinePara {
public:
    // Basic transformation parameters
    std::string input_file_name = {};
    std::string output_file_name = {};
    int time_percent = 0;            // Time percentage passed by UTAU
    double velocity = 0.0;           // Computed velocity factor
    double offset = 0.0;             // Audio offset (milliseconds)
    double required_length = 0.0;    // Target length (milliseconds)
    int required_frame = 0;          // Target frame count
    double first_half_fixed_part = 0.0;  // Fixed part length
    double last_unused_part = 0.0;   // Blank part length
    double volumes = 0;              // Volume factor
    int modulation = 0;              // Modulation factor (0-100)
    double wave_length = 0.0;        // Original audio length
    double pre_cross_length = 0.0;   // Pre-crossfade length
    double base_length = 0.0;        // Base length
    double cross_length = 0.0;       // Crossfade length
    double stretch_length = 0.0;     // Stretch factor
    int output_samples = 0;          // Output sample count
    double scale_num = 0.0;          // Target frequency (Hz)
    int tempo_num = 0;               // BPM

public:
    // Pitch Bend parameters
    std::vector<int> pitch_bend = {};  // Pitch bend array (cents)
    int pitch_length = 0;              // Pitch bend length
    int pitch_step = 256;              // Pitch bend step size

public:
    // Extension options (reserved)
    bool is_custom_pitch = false;
    bool is_gender = false;
    bool is_breath = false;
    bool is_opening = false;

public:
    // Option values
    double gender_value = 0.0;
    double breath_value = 0.0;
    double opening = 0.0;
};
```

The logical grouping and data sources of these parameters are summarized in the table below.

| Parameter Category | Core Fields                                                              | Data Source                            |
| ------------------ | ------------------------------------------------------------------------ | -------------------------------------- |
| Input / Output     | `input_file_name`, `output_file_name`                                    | UTAU command-line arguments            |
| Timing Control     | `offset`, `required_length`, `first_half_fixed_part`, `last_unused_part` | UTAU command-line arguments            |
| Pitch Control      | `scale_num`, `pitch_bend`, `modulation`                                  | CLI arguments and note-name conversion |
| Derived Parameters | `velocity`, `stretch_length`, `output_samples`                           | Computed by `CheckPara()`              |
| Volume Control     | `volumes`                                                                | UTAU command-line arguments            |

## 3. `libUTAU` Protocol Parsing and Parameter Derivation

### 3.1 `UTAUPara` and Command-Line Mapping

The `UTAUPara` class in `libUTAU.h` directly maps the positional arguments of the UTAU resampler invocation convention and their derived quantities:

```cpp
class UTAUPara {
public:
    // Basic transformation parameters (directly mapped to argv)
    std::string local_name;         // argv[0] - Executable name
    std::string input_file_name;    // argv[1] - Input file
    std::string output_file_name;   // argv[2] - Output file
    std::string scale_name;         // argv[3] - Note name (e.g., C4)
    int time_percent;               // argv[4] - Time percentage
    double velocity;                // Computed: pow(2, percent/100 - 1)
    std::string flags;              // argv[5] - Flags string
    double offset;                  // argv[6] - Offset (milliseconds)
    double required_length;         // argv[7] - Target length (milliseconds)
    double first_half_fixed_part;   // argv[8] - Fixed part
    double last_unused_part;        // argv[9] - Blank part
    double volumes;                 // argv[10] - Volume (percentage)
    int modulation;                 // argv[11] - Modulation
    std::string tempo;              // argv[12] - BPM string
    std::string pitch;              // argv[13] - Pitch Bend string

public:
    // Derived parameters
    double wave_length = 0.0;
    double pre_cross_length = 0.0;
    double base_length = 0.0;
    double cross_length = 0.0;
    double stretch_length = 0.0;
    int output_samples = 0;
    double scale_num = 0.0;
    int tempo_num = 0;
    bool is_custom_pitch = false;
};
```

The UTAU audio segmentation model partitions the raw sample into an offset segment (`offset`), a fixed consonant segment (`fixed`), a stretchable pre-crossfade segment (`pre_cross`), and a trailing unused segment (`blank`). The output signal is constructed by concatenating `base_length` (the fixed segment scaled by `velocity`) and `cross_length` (the pre-crossfade segment scaled by `stretch`):

```
//  offset   fixed   pre_cross   blank
//|--------|--------|---------|---------| Original Signal
//         |        |          |
//         |   l1   |    l2     |
//         |--------|------------|        Output Signal
// l1  = fixed / velocity         -> base_length
// l2  = pre_cross / stretch      -> cross_length
// l1 + l2 = required_length      -> required_length
```

`UTAUParameterParser` parses `argv[0..13]` sequentially by positional index, performing note-name-to-frequency conversion, power-law velocity scaling, volume percentage normalization, and numeric extraction from prefixed BPM strings:

```cpp
UTAUParameterParser::UTAUParameterParser(int argc, char *argv[]) {
    // argv[0]: Executable name
    utauPara.local_name = argv[0];

    // argv[1]: Input file path
    utauPara.input_file_name = argv[1];

    // argv[2]: Output file path
    utauPara.output_file_name = argv[2];

    // argv[3]: Note name (e.g., C4, D#5)
    utauPara.scale_name = argv[3];
    ScaleConvert scaleConvert(utauPara.scale_name);
    utauPara.scale_num = scaleConvert.GetScaleNum();

    // argv[4]: Time percentage -> velocity
    if (argc > 4) {
        std::istringstream sstream(argv[4]);
        sstream >> utauPara.time_percent;
        utauPara.velocity = pow(2, utauPara.time_percent / 100.0 - 1.0);
    }

    // argv[5]: Flags string
    if (argc > 5) {
        std::istringstream sstream(argv[5]);
        sstream >> utauPara.flags;
    }

    // argv[6]: Offset (milliseconds)
    if (argc > 6) {
        std::istringstream sstream(argv[6]);
        sstream >> utauPara.offset;
    }

    // argv[7]: Target length (milliseconds)
    if (argc > 7) {
        std::istringstream sstream(argv[7]);
        sstream >> utauPara.required_length;
    }

    // argv[8]: Fixed part length
    if (argc > 8) {
        std::istringstream sstream(argv[8]);
        sstream >> utauPara.first_half_fixed_part;
    }

    // argv[9]: Blank part length
    if (argc > 9) {
        std::istringstream sstream(argv[9]);
        sstream >> utauPara.last_unused_part;
    }

    // argv[10]: Volume percentage
    if (argc > 10) {
        std::istringstream sstream(argv[10]);
        sstream >> utauPara.volumes;
        utauPara.volumes *= 0.01;  // Convert to linear factor
    }

    // argv[11]: Modulation factor
    if (argc > 11) {
        std::istringstream sstream(argv[11]);
        sstream >> utauPara.modulation;
    }

    // argv[12]: BPM (may carry a ! prefix)
    if (argc > 12) {
        std::istringstream sstream(argv[12]);
        sstream >> utauPara.tempo;
        if (utauPara.tempo.find('!') != std::string::npos) {
            utauPara.tempo_num = std::stoi(utauPara.tempo.substr(1));
        } else {
            utauPara.tempo_num = std::stoi(utauPara.tempo.substr(2));
        }
    }

    // argv[13]: Pitch Bend string
    if (argc > 13) {
        utauPara.is_custom_pitch = true;
        std::istringstream sstream(argv[13]);
        sstream >> utauPara.pitch;
    }
}
```

The mapping between positional CLI arguments and internal parsing rules is listed below.

| `argv` Index | Parameter Semantics    | Format Example    | Parsing Strategy                             |
| ------------ | ---------------------- | ----------------- | -------------------------------------------- |
| 0            | Executable name        | `lessampler.exe`  | Stored directly as string                    |
| 1            | Input audio path       | `input.wav`       | Stored directly as string                    |
| 2            | Output audio path      | `output.wav`      | Stored directly as string                    |
| 3            | Target note name       | `C4`, `D#5`       | Converted to Hz via `ScaleConvert`           |
| 4            | Consonant velocity (%) | `100`             | $\text{velocity} = 2^{\text{value}/100 - 1}$ |
| 5            | Acoustic flags string  | `B0H10`           | Reserved for parsing                         |
| 6            | Start offset (ms)      | `50.0`            | Floating-point parse                         |
| 7            | Target length (ms)     | `200.0`           | Floating-point parse                         |
| 8            | Fixed length (ms)      | `50.0`            | Floating-point parse                         |
| 9            | Blank length (ms)      | `20.0`            | Floating-point parse                         |
| 10           | Volume percentage      | `100`             | Normalized by multiplying by $0.01$          |
| 11           | Modulation factor      | `50`              | Integer parse                                |
| 12           | Tempo BPM              | `!120` or `AA120` | Prefix stripped, parsed as integer           |
| 13           | Pitch bend string      | `AA#10#BB`        | Decoded by `PitchBendDecoder`                |

### 3.2 `ScaleConvert` Note-Name-to-Frequency Conversion

Following twelve-tone equal temperament with standard concert pitch $A_4 = 440\text{ Hz}$, `ScaleConvert` maps scientific pitch notation (such as `C4` and `D#5`) to physical frequency:

$$f = 440 \times 2^{octave} \times 2^{\frac{semitone}{12}}$$

Here, $octave$ denotes the octave offset relative to octave 4, and $semitone$ denotes the semitone offset relative to note A. The implementation is shown below:

```cpp
bool ScaleConvert::ScaleConvertToDouble(std::string scaleName) {
    int bias = 0;

    // Check for sharp (#)
    if (scaleName[1] == '#') {
        bias = 1;
    }

    // Compute note offset relative to A
    int scale;
    switch (scaleName[0]) {
        case 'C': scale = -9 + bias; break;
        case 'D': scale = -7 + bias; break;
        case 'E': scale = -5; break;        // No sharp
        case 'F': scale = -4 + bias; break;
        case 'G': scale = -2 + bias; break;
        case 'A': scale = bias; break;
        case 'B': scale = 2; break;         // No sharp
        default: return false;
    }

    // Compute octave offset relative to A4
    double octave = scaleName[1 + bias] - '0' - 4;

    // Frequency calculation formula: A4 = 440 Hz
    scaleNum = pow(2.0, octave) * pow(2.0, scale / 12.0) * 440.0;

    return true;
}
```

Verification results for representative note names are given in the table below.

| Note | $octave$ | $semitone$ | Formula                           | Resulting Frequency |
| ---- | -------- | ---------- | --------------------------------- | ------------------- |
| C4   | 0        | $-9$       | $440 \times 2^0 \times 2^{-9/12}$ | 261.63 Hz           |
| A4   | 0        | $0$        | $440 \times 2^0 \times 2^0$       | 440.00 Hz           |
| C5   | 1        | $-9$       | $440 \times 2^1 \times 2^{-9/12}$ | 523.25 Hz           |
| D#4  | 0        | $-6$       | $440 \times 2^0 \times 2^{-6/12}$ | 311.13 Hz           |

### 3.3 `PitchBendDecoder` Pitch Bend Decoding

The UTAU protocol transmits pitch bend curves in a compact format combining base-64 character mapping and run-length encoding (RLE). The single-character mapping assigns `A-Z` to 0–25, `a-z` to 26–51, `0-9` to 52–61, `+` to 62, and `/` to 63. Each pitch sample is formed by combining two consecutive characters into a 12-bit unsigned value $value = char_1 \times 64 + char_2$, then converted to signed cents via 12-bit two's complement: values with $value \le 2047$ remain unchanged, whereas larger values become $value - 4096$. In addition, any `#N#` token repeats the preceding decoded pitch bend value $N$ consecutive times.

The character mapping and main decoding loop are implemented as follows:

```cpp
int PitchBendDecoder::GetDataFromUTAU64(char i) {
    if (i >= '0' && i <= '9') {
        return i - '0' + 52;
    } else if (i >= 'A' && i <= 'Z') {
        return i - 'A';
    } else if (i >= 'a' && i <= 'z') {
        return i - 'a' + 26;
    } else if (i == '+') {
        return 62;
    } else if (i == '/') {
        return 63;
    } else {
        return 0;
    }
}

void PitchBendDecoder::PitchBendDecode() {
    int i, n = 0;
    int k = 0, num, ii;
    std::stringstream ss;
    char *str = const_cast<char *>(pitch.c_str());

    for (i = 0; i < pitch_string_length; i += 2) {
        if (str[i] == '#') {
            // Run-Length Encoding: #N# repeats the previous value N times
            i++;
            ss << pitch.substr(pitch.find('#', i - 1) + 1,
                pitch.find('#', i + pitch.find('#')) - 1);
            ss >> num;
            for (ii = 0; ii < num && k < count; ii++) {
                pitch_bend[k++] = n;
            }
            while (str[i] != '#' && str[i] != 0)
                i++;
            i--;
        } else {
            // Standard 2-character decode
            n = GetDataFromUTAU64(str[i]) * 64
                + GetDataFromUTAU64(str[i + 1]);
            if (n > 2047)
                n -= 4096;  // Convert to negative value
            if (k < count) {
                pitch_bend[k++] = n;
            }
        }
    }
}
```

Decoding examples for representative encoded sequences are shown below (output units are cents, where 1200 cents equals one octave).

| Encoded String | Derivation                                                | Decoded Output              |
| -------------- | --------------------------------------------------------- | --------------------------- |
| `AA`           | $0 \times 64 + 0 = 0$                                     | `[0]`                       |
| `BB`           | $1 \times 64 + 1 = 65$                                    | `[65]`                      |
| `zz`           | $51 \times 64 + 51 = 3315 \rightarrow 3315 - 4096 = -781$ | `[-781]`                    |
| `AA#10#AA`     | Decode 0, repeat 10 times, decode 0                       | `[0,0,0,0,0,0,0,0,0,0,0,0]` |

### 3.4 `libUTAU::CheckPara()` Boundary Validation and Derived Parameter Calculation

After loading the audio model, `CheckPara()` validates all time-domain parameters against the raw sample length, resolves negative `blank` values (measured backward from the end of the audio), throws `parameter_error` on out-of-bounds configurations, and derives `pre_cross_length`, `base_length`, `cross_length`, `stretch_length` (clamped at 1.0), and the target sample count `output_samples`:

```cpp
void libUTAU::CheckPara(const lessAudioModel& audioModel) {
    // Compute original audio duration (milliseconds)
    utauPara.wave_length = static_cast<double>(audioModel.x.size())
        / static_cast<double>(audioModel.fs) * 1000;

    // Handle negative blank value (measured from the end of the audio)
    if (utauPara.last_unused_part < 0) {
        utauPara.last_unused_part = utauPara.wave_length
            - utauPara.offset + utauPara.last_unused_part;
        if (utauPara.last_unused_part < 0)
            utauPara.last_unused_part = 0;
    }

    // Validate: offset + blank must not exceed audio length
    if (utauPara.offset + utauPara.last_unused_part >= utauPara.wave_length)
        throw parameter_error("Audio offset and blank exceed audio length");

    // Validate: fixed part must not exceed available audio
    if (utauPara.offset + utauPara.last_unused_part + utauPara.first_half_fixed_part >= utauPara.wave_length)
        utauPara.first_half_fixed_part = utauPara.wave_length
            - utauPara.offset + utauPara.last_unused_part;

    // Compute pre-crossfade length
    utauPara.pre_cross_length = utauPara.wave_length
        - utauPara.offset
        - utauPara.first_half_fixed_part
        - utauPara.last_unused_part;

    // Compute base length (fixed part divided by velocity)
    utauPara.base_length = utauPara.first_half_fixed_part / utauPara.velocity;

    // Compute crossfade length
    utauPara.cross_length = utauPara.required_length - utauPara.base_length;

    // Validate: pre-crossfade length must be positive when crossfade is required
    if (utauPara.pre_cross_length <= 0 && utauPara.cross_length > 0)
        throw parameter_error("Input audio length is insufficient for crossfade transformation");

    // Compute stretch factor
    utauPara.stretch_length = utauPara.pre_cross_length / utauPara.cross_length;

    // Clamp stretch factor to at most 1.0
    if (utauPara.stretch_length > 1.0)
        utauPara.stretch_length = 1.0;

    // Compute output sample count
    utauPara.output_samples = static_cast<int>(utauPara.required_length * 0.001 * audioModel.fs) + 1;
}
```

The core time-domain derivations are summarized in the table below.

| Parameter         | Formula                                                     | Physical Meaning                        |
| ----------------- | ----------------------------------------------------------- | --------------------------------------- |
| $wave\_length$    | $\frac{x.\text{size}()}{fs} \times 1000$                    | Total original audio duration (ms)      |
| $pre\_cross$      | $wave\_length - offset - fixed - blank$                     | Effective audio duration for stretching |
| $base\_length$    | $\frac{fixed}{velocity}$                                    | Output duration of fixed segment        |
| $cross\_length$   | $required - base\_length$                                   | Output duration of stretched segment    |
| $stretch$         | $\min\!\left(1.0,\ \frac{pre\_cross}{cross\_length}\right)$ | Scaling factor for stretched segment    |
| $output\_samples$ | $required \times 0.001 \times fs + 1$                       | Target output sample count              |

## 4. `Shine` Pipeline Coordinator Implementation

The `Shine` class dispatches parameter parsing, validation, field mapping, and pitch bend decoding according to the execution mode (currently `SHINE_MODE::UTAU`):

```cpp
Shine::Shine(int argc, char *argv[], const lessAudioModel &audioModel, SHINE_MODE mode) {
    if (mode == SHINE_MODE::UTAU) {
        // Parse UTAU arguments
        libUTAU utau(argc, argv);

        // Validate and compute parameters
        utau.CheckPara(audioModel);

        // Populate ShinePara
        SetShine(utau.GetUTAUPara(), utau.GetUTAUFlags(), audioModel);
    }
}

void Shine::SetShine(const UTAUPara &utau_para, UTAUFlags utau_flags,
    const lessAudioModel &audioModel) {
    // Copy basic parameters
    shine_para.input_file_name = utau_para.input_file_name;
    shine_para.output_file_name = utau_para.output_file_name;
    shine_para.time_percent = utau_para.time_percent;
    shine_para.velocity = utau_para.velocity;
    shine_para.offset = utau_para.offset;
    shine_para.required_length = utau_para.required_length;
    shine_para.first_half_fixed_part = utau_para.first_half_fixed_part;
    shine_para.last_unused_part = utau_para.last_unused_part;
    shine_para.volumes = utau_para.volumes;
    shine_para.modulation = utau_para.modulation;
    shine_para.wave_length = utau_para.wave_length;
    shine_para.pre_cross_length = utau_para.pre_cross_length;
    shine_para.base_length = utau_para.base_length;
    shine_para.cross_length = utau_para.cross_length;
    shine_para.stretch_length = utau_para.stretch_length;
    shine_para.output_samples = utau_para.output_samples;
    shine_para.scale_num = utau_para.scale_num;
    shine_para.tempo_num = utau_para.tempo_num;
    shine_para.is_custom_pitch = utau_para.is_custom_pitch;

    // Decode Pitch Bend
    DecodePitchBend(audioModel.fs, audioModel.frame_period, utau_para.pitch);
}
```

`DecodePitchBend()` computes the sampling step size based on the UTAU convention of 96 pitch control points per beat:

$$pitch\_step = \frac{60.0}{96.0 \times tempo} \times fs$$

When a custom pitch bend string is present, `PitchBendDecoder` is invoked to decode the curve; otherwise a zero-filled array is constructed. Finally, the target acoustic frame count `required_frame` is calculated from the frame period:

```cpp
void Shine::DecodePitchBend(int fs, double frame_period, std::string pitch) {
    // Default BPM
    if (shine_para.tempo_num == 0)
        shine_para.tempo_num = 120;

    if (shine_para.is_custom_pitch) {
        // Compute Pitch Bend sample step
        shine_para.pitch_step = static_cast<int>(lround(
            60.0 / 96.0 / shine_para.tempo_num * fs));

        // Compute Pitch Bend length
        shine_para.pitch_length = shine_para.output_samples / shine_para.pitch_step + 1;

        // Decode Pitch Bend string
        PitchBendDecoder pitchBendDecoder(pitch, shine_para.pitch_length);
        shine_para.pitch_bend = std::move(pitchBendDecoder.GetPitchBend());
    } else {
        // No custom pitch bend: fill with zeros
        shine_para.pitch_bend.resize(shine_para.pitch_length + 1);
        std::fill(shine_para.pitch_bend.begin(), shine_para.pitch_bend.end(), 0);
    }

    // Compute target frame count
    shine_para.required_frame = static_cast<int>(
        1000.0 * shine_para.output_samples / fs / frame_period) + 1;
}
```

## 5. End-to-End Synthesis Pipeline and Integration Example

The complete call chain from a UTAU command-line invocation to the final output WAV file proceeds as follows:

```
UTAU CLI Arguments (argc, argv)
         │
         ▼
    ┌────────────────┐
    │ libUTAU        │
    │  ├─ Parser     │ Parse argv
    │  ├─ ScaleConv  │ Note name -> Hz
    │  └─ CheckPara  │ Compute parameters
    └────────────────┘
         │
         ▼
    UTAUPara
         │
         ▼
    ┌────────────────┐
    │ Shine          │
    │  ├─ SetShine   │ Convert parameters
    │  └─ DecodePitch│ Decode Pitch Bend
    └────────────────┘
         │
         ▼
    ShinePara
         │
         ▼
    ┌────────────────┐
    │ AudioProcess   │ Audio transformation
    └────────────────┘
         │
         ▼
    ┌────────────────┐
    │ Synthesis      │ Waveform synthesis
    └────────────────┘
         │
         ▼
    ┌────────────────┐
    │ AutoAMP        │ Amplitude adjustment
    └────────────────┘
         │
         ▼
    Output WAV File
```

A typical entry-point integration is shown below:

```cpp
#include "Shine/Shine.h"

// UTAU invocation format
// lessampler.exe input.wav output.wav C4 100 "" 0 200 50 20 100 50 !120 AA

int main(int argc, char *argv[]) {
    // Load audio model
    lessAudioModel audioModel = LoadAudioModel(argv[1]);

    // Initialize Shine pipeline
    Shine shine(argc, argv, audioModel, Shine::SHINE_MODE::UTAU);
    ShinePara params = shine.GetShine();

    // Run audio processing with normalized parameters
    AudioProcess processor(audioModel, params);
    lessAudioModel transformed = processor.GetTransAudioModel();

    // Synthesize and write output
    Synthesis synth(transformed, params.output_samples);
    AutoAMP amp(params, synth.GetWavData());

    WavIO::WriteWav(params.output_file_name, amp.GetAMP(),
        params.output_samples, audioModel.fs);
}
```
