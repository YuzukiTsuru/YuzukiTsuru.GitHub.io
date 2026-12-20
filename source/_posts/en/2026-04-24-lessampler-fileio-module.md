---
title: Binary Persistence and Parallel Modeling in the lessampler FileIO Module
tags: [lessampler, UTAU]
date: 2026-04-24 00:00:00
mathjax: true
---

This article describes the persistent storage format, concurrent modeling scheduler, and standard audio interface wrappers of the FileIO module in the singing synthesis engine lessampler. Because offline acoustic analysis with the WORLD vocoder is significantly more time-consuming than real-time resampling synthesis, the engine defines a compact binary cache format `.lessaudio` to persist F0 trajectories, spectral envelopes, and aperiodicity matrices, combining configuration fingerprint validation with multi-threaded directory scanning for efficient voicebank pre-modeling. The module also wraps WAV I/O via `libsndfile` and provides a JSON export utility for analysis and debugging.

## 1. Module Structure

The FileIO directory is partitioned into five components by file format and responsibility:

```
FileIO/
├── AudioModelIO.h/cpp       # Audio model file read/write
├── GenerateAudioModel.h/cpp # Batch model generation
├── WavIO.h/cpp              # WAV file read/write
├── JSONFileIO.h/cpp         # JSON export (debugging)
└── ZlibStream.h/cpp         # LZ4 compression (reserved)
```

## 2. Binary Model Persistence: `AudioModelIO`

### 2.1 Class Interface and `.lessaudio` File Layout

`AudioModelIO` handles path mapping, binary serialization/deserialization, and version consistency checks for `.lessaudio` model files. Fixed-length magic markers `"shine\0"` (6 bytes) and `"5402\0"` (5 bytes) guard the header and footer to verify file integrity:

```cpp
class AudioModelIO {
public:
    AudioModelIO(std::filesystem::path Path, lessAudioModel audioModel, lessConfigure configure);
    explicit AudioModelIO(std::filesystem::path Path);
    ~AudioModelIO();

    void SetFilePath(const std::filesystem::path &Path);
    void SetAudioModel(lessAudioModel audioModel);
    std::filesystem::path GetFilePath();
    lessAudioModel GetAudioModel();

    bool CheckAudioModel(lessConfigure configure);  // Check model existence and version
    void SaveAudioModel();                          // Save model
    lessAudioModel ReadAudioModel(lessConfigure configure);  // Read model

private:
    lessAudioModel _audioModel{};
    lessConfigure _configure{};
    std::filesystem::path root_file_path{};
    std::filesystem::path in_file_path{};
    std::filesystem::path audio_model_file_path{};  // .lessaudio path

protected:
    const std::string audio_model_file_ext = "lessaudio";  // File extension
    const char lessaudio_header[6] = {'s', 'h', 'i', 'n', 'e', '\0'};  // Header magic
    const char lessaudio_ending[5] = {'5', '4', '0', '2', '\0'};       // Footer magic

private:
    std::ofstream WriteAudioContent();   // Write binary payload
    void ReadAudioContent();             // Read binary payload
    void GenerateFilePath();             // Generate model file path
    bool CheckAudioModelVersion();       // Verify version checksum
    static bool CheckAudioModelFile(const std::filesystem::path &path);
};
```

The field layout of the `.lessaudio` binary format is ordered as follows:

```
┌─────────────────────────────┐
│ Header: "shine\0"           │ 6 bytes - File identifier
├─────────────────────────────┤
│ Version Size                │ sizeof(std::streamsize)
│ Version String              │ 40 bytes - SHA-1 checksum
├─────────────────────────────┤
│ x_length                    │ sizeof(int)
│ fs                          │ sizeof(int)
│ frame_period                │ sizeof(double)
│ w_length                    │ sizeof(int)
│ fft_size                    │ sizeof(int)
├─────────────────────────────┤
│ F0 Size                     │ sizeof(std::streamsize)
│ F0 Array                    │ f0_size × sizeof(double)
├─────────────────────────────┤
│ SP Outer Size               │ sizeof(std::streamsize)
│ For each frame:             │
│   SP Inner Size             │ sizeof(std::streamsize)
│   SP Frame Data             │ inner_size × sizeof(double)
├─────────────────────────────┤
│ AP Outer Size               │ sizeof(std::streamsize)
│ For each frame:             │
│   AP Inner Size             │ sizeof(std::streamsize)
│   AP Frame Data             │ inner_size × sizeof(double)
├─────────────────────────────┤
│ Ending: "5402\0"            │ 5 bytes - End-of-file identifier
└─────────────────────────────┘
```

### 2.2 Serialization, Deserialization, and Version Verification

Both `WriteAudioContent()` and `ReadAudioContent()` open file streams in `std::ios::binary` mode to avoid cross-platform newline translation issues. One-dimensional and two-dimensional floating-point arrays follow a compact length-prefixed contiguous memory block encoding:

```cpp
std::ofstream AudioModelIO::WriteAudioContent() {
    std::ofstream audio_out_model(audio_model_file_path, std::ios::out | std::ios::binary);

    // 1. Write header magic
    audio_out_model.write(lessaudio_header, sizeof(char) * 6);

    // 2. Write version checksum
    std::streamsize ver_string_size = _configure.get_version().size();
    auto ver_string = _configure.get_version();
    audio_out_model.write(reinterpret_cast<const char *>(&ver_string_size), sizeof(std::streamsize));
    audio_out_model.write(ver_string.c_str(), ver_string_size * sizeof(char));

    // 3. Write basic metadata
    int x_length = _audioModel.x.size();
    audio_out_model.write(reinterpret_cast<const char *>(&x_length), sizeof(int));
    audio_out_model.write(reinterpret_cast<const char *>(&_audioModel.fs), sizeof(int));
    audio_out_model.write(reinterpret_cast<const char *>(&_audioModel.frame_period), sizeof(double));
    audio_out_model.write(reinterpret_cast<const char *>(&_audioModel.w_length), sizeof(int));
    audio_out_model.write(reinterpret_cast<const char *>(&_audioModel.fft_size), sizeof(int));

    // 4. Write F0 array
    std::streamsize f0_size = _audioModel.f0.size();
    audio_out_model.write(reinterpret_cast<const char *>(&f0_size), sizeof(std::streamsize));
    audio_out_model.write(reinterpret_cast<const char *>(&_audioModel.f0[0]), f0_size * sizeof(double));

    // 5. Write spectral envelope matrix (2D array)
    std::streamsize sp_size = _audioModel.spectrogram.size();
    audio_out_model.write(reinterpret_cast<const char *>(&sp_size), sizeof(std::streamsize));
    for (auto &item: _audioModel.spectrogram) {
        std::streamsize size = item.size();
        audio_out_model.write(reinterpret_cast<const char *>(&size), sizeof(std::streamsize));
        audio_out_model.write(reinterpret_cast<const char *>(&item[0]), item.size() * sizeof(double));
    }

    // 6. Write aperiodicity matrix (2D array)
    std::streamsize ap_size = _audioModel.aperiodicity.size();
    audio_out_model.write(reinterpret_cast<const char *>(&ap_size), sizeof(std::streamsize));
    for (auto &item: _audioModel.aperiodicity) {
        auto size = item.size();
        audio_out_model.write(reinterpret_cast<const char *>(&size), sizeof(std::streamsize));
        audio_out_model.write(reinterpret_cast<const char *>(&item[0]), item.size() * sizeof(double));
    }

    // 7. Write footer magic
    audio_out_model.write(lessaudio_ending, sizeof(char) * 5);

    return audio_out_model;
}

void AudioModelIO::ReadAudioContent() {
    std::ifstream audio_in_model(audio_model_file_path, std::ios::in | std::ios::binary);

    // 1. Verify header magic
    auto header = new char[6];
    audio_in_model.read(header, sizeof(char) * 6);
    if (std::string(lessaudio_header) != std::string(header)) {
        throw header_check_error(header, lessaudio_header);
    }

    // 2. Verify version checksum
    std::streamsize ver_string_size;
    audio_in_model.read(reinterpret_cast<char *>(&ver_string_size), sizeof(std::streamsize));
    std::vector<char> _temp(ver_string_size);
    audio_in_model.read(reinterpret_cast<char *>(&_temp[0]), std::streamsize(ver_string_size * sizeof(char)));
    std::string ver_string(_temp.begin(), _temp.end());

    if (ver_string != _configure.get_version()) {
        throw file_version_error("Please Regenerate Audio Model");
    }

    // 3. Read basic metadata
    int x_length;
    audio_in_model.read(reinterpret_cast<char *>(&x_length), sizeof(int));
    audio_in_model.read(reinterpret_cast<char *>(&_audioModel.fs), sizeof(int));
    audio_in_model.read(reinterpret_cast<char *>(&_audioModel.frame_period), sizeof(double));
    audio_in_model.read(reinterpret_cast<char *>(&_audioModel.w_length), sizeof(int));
    audio_in_model.read(reinterpret_cast<char *>(&_audioModel.fft_size), sizeof(int));

    _audioModel.x.resize(x_length);

    // 4. Read F0 array
    std::streamsize f0_length_size = 0;
    audio_in_model.read(reinterpret_cast<char *>(&f0_length_size), sizeof(std::streamsize));
    _audioModel.f0.resize(f0_length_size);
    audio_in_model.read(reinterpret_cast<char *>(&_audioModel.f0[0]), std::streamsize(f0_length_size * sizeof(double)));

    // 5. Read spectral envelope matrix
    std::streamsize sp_length_size = 0;
    audio_in_model.read(reinterpret_cast<char *>(&sp_length_size), sizeof(std::streamsize));
    for (std::streamsize n = 0; n < sp_length_size; ++n) {
        std::streamsize sp_inner_length_size = 0;
        audio_in_model.read(reinterpret_cast<char *>(&sp_inner_length_size), sizeof(std::streamsize));
        _audioModel.spectrogram.resize(sp_length_size, std::vector<double>(sp_inner_length_size));
        audio_in_model.read(reinterpret_cast<char *>(&_audioModel.spectrogram[n][0]), std::streamsize(sp_inner_length_size * sizeof(double)));
    }

    // 6. Read aperiodicity matrix
    std::streamsize ap_length_size = 0;
    audio_in_model.read(reinterpret_cast<char *>(&ap_length_size), sizeof(std::streamsize));
    for (std::streamsize n = 0; n < ap_length_size; ++n) {
        std::streamsize ap_inner_length_size = 0;
        audio_in_model.read(reinterpret_cast<char *>(&ap_inner_length_size), sizeof(std::streamsize));
        _audioModel.aperiodicity.resize(ap_length_size, std::vector<double>(ap_inner_length_size));
        audio_in_model.read(reinterpret_cast<char *>(&_audioModel.aperiodicity[n][0]), std::streamsize(ap_inner_length_size * sizeof(double)));
    }

    // 7. Verify footer magic
    auto end = new char[6];
    audio_in_model.read(end, sizeof(char) * 6);
    if (std::string(lessaudio_ending) != std::string(end)) {
        throw header_check_error(end, lessaudio_ending);
    }
}
```

Without loading the full spectral and aperiodicity matrices, `CheckAudioModel()` and `CheckAudioModelVersion()` inspect only the header magic and version fingerprint fields to determine cache validity:

```cpp
bool AudioModelIO::CheckAudioModel(lessConfigure configure) {
    _configure = std::move(configure);

    if (!CheckAudioModelFile(audio_model_file_path)) {
        YALL_DEBUG_ << "Audio Model NOT Exist.";
        return false;
    } else {
        if (!CheckAudioModelVersion()) {
            YALL_WARN_ << "Audio Model Exist, But Version Check Fail. Regenerate...";
            return false;
        }
        YALL_DEBUG_ << "Audio Model Exist.";
        return true;
    }
}

bool AudioModelIO::CheckAudioModelVersion() {
    std::ifstream audio_in_model(audio_model_file_path, std::ios::in | std::ios::binary);

    // Check header magic
    auto header = new char[6];
    audio_in_model.read(header, sizeof(char) * 6);
    if (std::string(lessaudio_header) != std::string(header)) {
        return false;
    }

    // Check version checksum
    std::streamsize ver_string_size;
    audio_in_model.read(reinterpret_cast<char *>(&ver_string_size), sizeof(std::streamsize));
    std::vector<char> _temp(ver_string_size);
    audio_in_model.read(reinterpret_cast<char *>(&_temp[0]), std::streamsize(ver_string_size * sizeof(char)));
    std::string ver_string(_temp.begin(), _temp.end());

    if (ver_string != _configure.get_version()) {
        return false;
    }
    return true;
}
```

## 3. Multi-Threaded Batch Modeling: `GenerateAudioModel`

For complete voicebanks containing hundreds of phoneme samples, `GenerateAudioModel` scans all `.wav` files in the target directory using C++17 `std::filesystem` and accelerates batch modeling with a lightweight multi-threaded parallel iterator. The class definition and single-file pipeline are shown below:

```cpp
class GenerateAudioModel {
public:
    GenerateAudioModel(std::filesystem::path path, lessConfigure configure);
    GenerateAudioModel(char *path, lessConfigure configure);  // Single-file mode

    void PrintWavFiles();

private:
    std::filesystem::path target_voice_path;
    std::vector<std::filesystem::path> wav_files;
    lessConfigure configure;

private:
    void GetWavFileLists();           // Collect WAV file list
    void GenerateModelFromFile();     // Multi-threaded generation
    void WavFileModel(const std::filesystem::path &wav_path);  // Single-file processing

    // Parallel for_each implementation
    template<class I, class F>
    void for_each(size_t thread_count, I begin, I end, F f);

    template<class I, class F>
    void for_each(I begin, I end, F f);
};

void GenerateAudioModel::GetWavFileLists() {
    YALL_INFO_ << "Working on folder: " + target_voice_path.string();
    for (const auto &entry: std::filesystem::directory_iterator(target_voice_path)) {
        if (entry.path().extension().string() == ".wav") {
            wav_files.push_back(entry.path());
        }
    }
}

void GenerateAudioModel::WavFileModel(const std::filesystem::path &wav_path) {
    // Read WAV file
    auto x_length = WavIO::GetAudioLength(wav_path.string().c_str());
    auto x = new double[x_length];
    auto fs = WavIO::WavRead(wav_path.string().c_str(), x);

    // Apply AutoAMP (optional)
    if (configure.model_amp != 0.0) {
        YALL_DEBUG_ << "Apply AMP Before Modeling";
        AutoAMP amp(x, x_length, configure.model_amp);
        x = amp.GetAMP();
    }

    // Perform WORLD analysis
    AudioModel audioModel(x, x_length, fs, configure);
    auto model = audioModel.GetAudioModel();

    // Persist audio model
    AudioModelIO audioModelIO(wav_path.string(), model, configure);
    audioModelIO.SaveAudioModel();
}
```

The concurrent scheduling template `for_each()` sizes its worker pool to `std::thread::hardware_concurrency() / 2` by default to preserve system responsiveness, allows the main thread to participate in consuming tasks, and synchronizes all worker threads with `join()`:

```cpp
template<class I, class F>
void GenerateAudioModel::for_each(size_t thread_count, I begin, I end, F f) {
    I it = begin;

    // Boundary check: empty or single element
    if (it == end)
        return;
    if (++it == end) {
        f(*begin);
        return;
    }

    // Fall back to 1 thread if hardware concurrency reports 0
    if (thread_count == 0) {
        thread_count = 1;
    }

    std::vector<std::thread> threads;
    threads.reserve(thread_count - 1);

    // Worker closure: fetch elements from iterator and process
    auto worker_ = [&begin, &end, &f] {
        while (true) {
            I it;
            it = begin;
            if (it == end)
                break;
            ++begin;
            f(*it);
        }
    };

    // Spawn worker threads
    for (unsigned i = 0; i < thread_count - 1; ++i, ++it) {
        if (it == end)
            break;
        threads.emplace_back(std::thread(worker_));
    }

    // Main thread also participates in work
    worker_();

    // Wait for all threads to complete
    for (auto &th: threads) {
        th.join();
    }
}

// Default to half of hardware concurrency
template<class I, class F>
void GenerateAudioModel::for_each(I begin, I end, F f) {
    for_each(std::lround(std::thread::hardware_concurrency() / 2), begin, end, f);
}
```

## 4. WAV Audio Interface and JSON Debug Export

### 4.1 `WavIO` Wrapper

`WavIO` provides mono floating-point WAV read/write interfaces built on `libsndfile`. Because the internal vocoder in lessampler operates exclusively on single-channel signals, `WavRead()` automatically downmixes multi-channel inputs (`channels > 1`) via arithmetic averaging, while `WriteWav()` outputs 16-bit PCM mono WAV files (`SF_FORMAT_WAV | SF_FORMAT_PCM_16`):

```cpp
class WavIO {
public:
    WavIO() = default;

    static int GetAudioLength(const char *filename);  // Get sample count
    static int WavRead(const char *FilePath, double *output);  // Read WAV
    static void WriteWav(const std::filesystem::path &path, double *x, long long x_length, int fs);  // Write WAV
};

extern "C" {
#include <sndfile.h>
}

int WavIO::WavRead(const char *FilePath, double *output) {
    SNDFILE *sf;
    SF_INFO info;
    info.format = 0;  // Auto-detect format on read

    sf = sf_open(FilePath, SFM_READ, &info);
    if (sf == nullptr) {
        YALL_ERROR_ << "Failed to open the file.";
        exit(-1);
    }

    sf_count_t f = info.frames;
    int c = info.channels;
    auto num_items = f * c;
    auto buf = new double[num_items];

    // Read all samples
    auto num = sf_read_double(sf, buf, num_items);
    sf_close(sf);

    // Copy samples to output buffer
    for (int i = 0; i < num; i += c) {
        for (int j = 0; j < c; ++j) {
            if ((i + j) < f) {
                output[i + j] = buf[i + j];
            }
        }
    }

    // Stereo-to-mono downmix
    if (c > 1) {
        YALL_WARN_ << "Can't read stereo file for lessampler. handle it as mono.";
        auto temp_ = new double[num];
        for (int i = 0; i < num; i++) {
            temp_[i] = 0;
            for (int j = 0; j < info.channels; j++)
                temp_[i] += output[i * info.channels + j];
            temp_[i] /= info.channels;  // Average across channels
        }

        for (int i = 0; i < num; ++i) {
            output[i] = temp_[i];
        }
    }

    delete[] buf;
    return info.samplerate;  // Return sample rate
}

void WavIO::WriteWav(const std::filesystem::path &path, double *x, long long x_length, int fs) {
    SNDFILE *sf;
    SF_INFO info;

    // Configure output format
    info.channels = 1;  // Mono
    info.samplerate = fs;
    info.frames = x_length;
    info.format = SF_FORMAT_WAV | SF_FORMAT_PCM_16;  // 16-bit PCM WAV

    sf = sf_open(path.string().c_str(), SFM_WRITE, &info);
    if (sf == nullptr) {
        YALL_ERROR_ << "Failed to open the file.";
        exit(-1);
    }

    sf_write_double(sf, x, x_length);
    sf_close(sf);
}
```

### 4.2 `JSONFileIO` Debug Export

To facilitate inspecting pitch contours and 2D spectral matrices in external numerical tools, `JSONFileIO` serializes `lessAudioModel` into a human-readable JSON file via RapidJSON, containing top-level keys `NODE`, `F0LEN`, `F0`, `FFTSIZE`, `WLEN`, `SEQ` (spectral envelope), and `AP` (aperiodicity):

```cpp
void JSONFileIO::SaveJsonModel() {
    rapidjson::StringBuffer s;
    rapidjson::PrettyWriter<rapidjson::StringBuffer> writer(s);

    writer.StartObject();

    // Node identifier
    writer.Key("NODE");
    writer.String("LESS_F0_DOUBLE");

    // F0 length
    writer.Key("F0LEN");
    writer.Uint(_audioModel.f0.size());

    // F0 array
    writer.Key("F0");
    writer.StartArray();
    for (double i : _audioModel.f0) {
        writer.Double(i);
    }
    writer.EndArray();

    // FFT size
    writer.Key("FFTSIZE");
    writer.Int(_audioModel.fft_size);

    // W length
    writer.Key("WLEN");
    writer.Int(_audioModel.w_length);

    // Spectral envelope matrix
    writer.Key("SEQ");
    writer.StartArray();
    for (int i = 0; i < _audioModel.f0.size(); ++i) {
        writer.StartArray();
        for (int j = 0; j < _audioModel.w_length; ++j) {
            writer.Double(_audioModel.spectrogram[i][j]);
        }
        writer.EndArray();
    }
    writer.EndArray();

    // Aperiodicity matrix
    writer.Key("AP");
    writer.StartArray();
    for (int i = 0; i < _audioModel.f0.size(); ++i) {
        writer.StartArray();
        for (int j = 0; j < _audioModel.w_length; ++j) {
            writer.Double(_audioModel.aperiodicity[i][j]);
        }
        writer.EndArray();
    }
    writer.EndArray();

    writer.EndObject();

    // Write to file
    std::ofstream fout(Path, std::ios::out);
    if (!fout)
        throw file_open_error(Path);
    fout << s.GetString();
    fout.close();
}
```

## 5. Data Flow and Storage Overhead Analysis

The data flows for the modeling-write path and the synthesis-load path are illustrated below:

```
WAV File Input
     │
     ▼
┌────────────┐
│   WavIO    │
│  WavRead   │
└────────────┘
     │
     ▼
PCM Data (x, x_length, fs)
     │
     ▼
┌─────────────────────┐
│ GenerateAudioModel  │
│  - GetWavFileLists  │ Directory scan
│  - for_each         │ Multi-threaded parallel
│  - WavFileModel     │ Single-file processing
└─────────────────────┘
     │
     ├──────────────────┐
     │                  │
     ▼                  ▼
┌────────────┐    ┌────────────┐
│ AutoAMP    │    │ AudioModel │
│ (Optional) │    │ WORLD Anal.│
└────────────┘    └────────────┘
     │                  │
     └──────────────────┤
                        │
                        ▼
               lessAudioModel
                        │
                        ▼
               ┌──────────────────┐
               │ AudioModelIO     │
               │ SaveAudioModel   │
               └──────────────────┘
                        │
                        ▼
               .lessaudio File

Loading Flow:
.lessaudio File
     │
     ▼
┌─────────────────┐
│ AudioModelIO    │
│ CheckAudioModel │ Version check
│ ReadAudioModel  │ Read payload
└─────────────────┘
     │
     ▼
lessAudioModel
     │
     ▼
AudioProcess -> Synthesis -> AutoAMP
     │
     ▼
┌────────────┐
│   WavIO    │
│  WriteWav  │
└────────────┘
     │
     ▼
Output WAV File
```

Using a standard mono voicebank configuration ($44100\text{ Hz}$ sample rate, $1\text{ s}$ duration, $5.8\text{ ms}$ frame period yielding roughly 172 frames, and $\text{FFT} = 1024$ giving $w\_length = 513$), the storage footprint of a single uncompressed `.lessaudio` file is estimated as follows:

$$
\begin{aligned}
&\text{Header} + \text{Version} &\approx&\ 50\text{ bytes} \\
&\text{Basic Metadata} &\approx&\ 5 \times \text{sizeof(int/double)} \approx 28\text{ bytes} \\
&\text{F0 Sequence} &=&\ 172 \times 8 \approx 1376\text{ bytes} \\
&\text{Spectral Envelope Matrix (SP)} &=&\ 172 \times 513 \times 8 \approx 710\text{ KB} \\
&\text{Aperiodicity Matrix (AP)} &=&\ 172 \times 513 \times 8 \approx 710\text{ KB} \\
&\text{Ending} &\approx&\ 5\text{ bytes} \\
\hline
&\text{Total} &\approx&\ 1.4\text{ MB/s}
\end{aligned}
$$

For a typical voicebank containing 100 phonemes with an average duration of 0.5 seconds per sample, total model cache disk usage is approximately 70 MB, over 99% of which is consumed by the double-precision 2D spectral and aperiodicity matrices—motivating the reserved `ZlibStream` compression interface in the module directory.

Typical usage of the module is shown below:

```cpp
#include "FileIO/GenerateAudioModel.h"
#include "FileIO/AudioModelIO.h"
#include "FileIO/JSONFileIO.h"
#include "ConfigUnit/ConfigUnit.h"

// Load configuration and batch-generate voicebank models
ConfigUnit configUnit(exec_path);
lessConfigure configure = configUnit.GetConfig();
GenerateAudioModel batchGenerator(std::filesystem::path("path/to/voicebank"), configure);

// Single-file check, on-demand rebuild, and load
AudioModelIO audioModelIO("input.wav");
if (!audioModelIO.CheckAudioModel(configure)) {
    GenerateAudioModel singleGenerator("input.wav", configure);
}
lessAudioModel model = audioModelIO.ReadAudioModel(configure);

// Export JSON for offline debugging
JSONFileIO jsonExporter(model, "model.json");
```
