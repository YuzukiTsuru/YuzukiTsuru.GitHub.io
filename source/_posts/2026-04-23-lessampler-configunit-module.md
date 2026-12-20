---
title: Hierarchical Configuration and Version Verification in the lessampler ConfigUnit Module
tags: [lessampler, UTAU]
date: 2026-04-23 00:00:00
mathjax: true
---

This article analyzes the hierarchical configuration management and consistency verification design of the ConfigUnit module in the singing synthesis engine lessampler. Because WORLD vocoder analysis parameters (such as frame period, FFT size, F0 estimation algorithm, and frequency floors) directly determine the internal dimensions and acoustic feature distributions of persisted audio model files, loading historical model files after modifying runtime configuration leads to synthesis distortion or dimension mismatches. To address this, ConfigUnit employs a schema-validated INI configuration system built on `inicpp` supporting a two-tier "global default configuration + per-voicebank local override" hierarchy, and introduces a SHA-1 digest-based parameter fingerprint check to guarantee strict consistency between audio models and configuration.

## 1. Module Structure

The ConfigUnit directory contains the core configuration data structure, global and voicebank-level loaders, file I/O helpers, and a standalone SHA-1 digest implementation:

```
ConfigUnit/
├── lessConfigure.h/cpp    # Configuration parameter struct
├── ConfigUnit.h/cpp       # Global configuration loader
├── ConfigVoiceBank.h/cpp  # Voicebank configuration loader
├── ConfigFileIO.h         # File read/write utilities
└── SHA1.h/cpp             # SHA-1 checksum implementation
```

## 2. Configuration Data Model `lessConfigure` and Fingerprint Generation

The `lessConfigure` class encapsulates all parameters affecting acoustic analysis and preprocessing, and exposes `get_version()` to return the verification fingerprint of the current configuration set:

```cpp
class lessConfigure {
public:
    std::string get_version();  // Get verification version digest

public:
    // F0 estimation algorithm selection
    enum class F0_MODE {
        F0_MODE_UNKNOWN = 0,
        F0_MODE_HARVEST = 1,  // High accuracy, slower
        F0_MODE_DIO = 2,      // Fast, moderate accuracy
    };

    // Configuration parameters
    std::string version;
    bool debug_mode = false;
    double model_amp = 0.85;                      // AutoAMP intensity
    double audio_model_frame_period = (1000.0 * 256 / 44100);  // Frame period
    bool custom_fft_size = false;                 // Whether custom FFT is enabled
    int fft_size = 1024;                          // FFT size
    F0_MODE f0_mode = F0_MODE::F0_MODE_HARVEST;  // F0 algorithm
    int f0_speed = 1;                             // DIO speed factor
    double f0_dio_floor = 40.0;                   // DIO F0 floor
    double f0_harvest_floor = 40.0;               // Harvest F0 floor
    double f0_cheap_trick_floor = 71.0;           // CheapTrick F0 floor
    double f0_allow_range = 0.1;                  // DIO allowed range
    double ap_threshold = 0.10;                   // D4C threshold

public:
    static std::string get_f0_mode_str(F0_MODE f0_mode);

private:
    std::string version_data;
    void make_ver();  // Generate version checksum
};
```

Default values and acoustic effects of the analysis parameters are summarized in the table below.

| Parameter                  | Default   | Functional Definition   | Acoustic Impact                                |
| -------------------------- | --------- | ----------------------- | ---------------------------------------------- |
| `model_amp`                | `0.85`    | AutoAMP intensity       | Pre-modeling volume normalization amplitude    |
| `audio_model_frame_period` | `~5.8 ms` | Analysis frame period   | Time-axis resolution                           |
| `fft_size`                 | `1024`    | FFT window length       | Spectral envelope frequency resolution         |
| `f0_mode`                  | `HARVEST` | F0 estimation algorithm | Trade-off between accuracy and compute latency |
| `f0_speed`                 | `1`       | DIO downsampling factor | DIO execution speed                            |
| `f0_dio_floor`             | `40 Hz`   | DIO F0 floor            | Lower bound for low-frequency pitch detection  |
| `f0_harvest_floor`         | `40 Hz`   | Harvest F0 floor        | Lower bound for low-frequency pitch detection  |
| `f0_cheap_trick_floor`     | `71 Hz`   | CheapTrick F0 floor     | Low-frequency spectral envelope precision      |
| `f0_allow_range`           | `0.1`     | DIO allowed variation   | Pitch trajectory smoothness                    |
| `ap_threshold`             | `0.10`    | D4C decision threshold  | Sensitivity of voiced/unvoiced/silence split   |

To uniquely bind this parameter set to generated model files, `make_ver()` concatenates the string representations of all critical parameters and computes a 160-bit (40-character hexadecimal) SHA-1 digest:

```cpp
void lessConfigure::make_ver() {
    // Concatenate all critical parameters into a single string
    version_data = std::to_string(audio_model_frame_period)
                   + std::to_string(fft_size)
                   + std::to_string(model_amp)
                   + std::to_string(f0_speed)
                   + std::to_string(f0_dio_floor)
                   + std::to_string(f0_harvest_floor)
                   + std::to_string(f0_cheap_trick_floor)
                   + std::to_string(f0_allow_range)
                   + std::to_string(ap_threshold)
                   + get_f0_mode_str(f0_mode);

    // Compute checksum using SHA-1
    SHA1 checksum;
    checksum.update(version_data);
    version_data = checksum.final();  // Returns 40-character hex string
}
```

## 3. Built-in `SHA1` Digest Implementation

The module embeds a dependency-free `SHA1` class supporting incremental hashing over strings, input streams, and files:

```cpp
class SHA1 {
public:
    SHA1();

    void update(const std::string &s);  // Append string data
    void update(std::istream &is);      // Append data from stream
    std::string final();                // Finalize and return hex digest

    static std::string from_file(const std::string &filename);  // File hash

private:
    uint32_t digest[5]{};      // Five 32-bit hash words (160 bits total)
    std::string buffer;        // Input buffer
    uint64_t transforms{};     // Transform invocation count
};
```

The implementation follows the standard SHA-1 specification, processing 512-bit (64-byte) message blocks across 80 rounds of nonlinear compression (four groups of 20 rounds each) over five 32-bit state words:

```cpp
void transform(uint32_t digest[], uint32_t block[16], uint64_t &transforms) {
    // Copy current hash state to working variables
    uint32_t a = digest[0];
    uint32_t b = digest[1];
    uint32_t c = digest[2];
    uint32_t d = digest[3];
    uint32_t e = digest[4];

    // 80 transformation rounds (4 groups of 20 rounds)
    // R0: rounds 0-15 (using raw message words)
    // R1: rounds 16-19 (using expanded message words)
    // R2: rounds 20-39
    // R3: rounds 40-59
    // R4: rounds 60-79

    // ... 80 rounds of compression ...

    // Accumulate working variables back into hash state
    digest[0] += a;
    digest[1] += b;
    digest[2] += c;
    digest[3] += d;
    digest[4] += e;

    transforms++;
}
```

During finalization, `final()` appends the `0x80` byte followed by zero padding, writes the total message bit length into the final 8 bytes (triggering an additional block transform if fewer than 8 bytes remain in the current block), and formats the five 32-bit words into a fixed 40-character hexadecimal string:

```cpp
std::string SHA1::final() {
    // Compute total message length in bits
    uint64_t total_bits = (transforms * 64 + buffer.size()) * 8;

    // Padding: append 0x80 followed by zeros
    buffer += (char) 0x80;
    while (buffer.size() < 64) {
        buffer += (char) 0x00;
    }

    // Convert padded buffer to 32-bit block
    uint32_t block[16];
    buffer_to_block(buffer, block);

    // If padding exceeds available space for length, process two blocks
    if (orig_size > 64 - 8) {
        transform(digest, block, transforms);
        for (size_t i = 0; i < 16 - 2; i++) {
            block[i] = 0;
        }
    }

    // Store total bit length in the last 8 bytes
    block[16 - 1] = (uint32_t) total_bits;
    block[16 - 2] = (uint32_t) (total_bits >> 32);
    transform(digest, block, transforms);

    // Format as hexadecimal string
    std::ostringstream result;
    for (unsigned int i: digest) {
        result << std::hex << std::setfill('0') << std::setw(8);
        result << i;
    }

    return result.str();  // 40-character hex string
}
```

## 4. Global Configuration Loading and Schema Validation: `ConfigUnit`

`ConfigUnit` manages the global configuration file `lessconfig.ini` located alongside the executable. When the configuration file is missing, it automatically generates a commented default configuration file from the predefined `inicpp::schema` before entering the unified parsing path:

```cpp
class ConfigUnit {
public:
    explicit ConfigUnit(const std::filesystem::path &exec_path);

    void SetConfig(const std::filesystem::path &exec_path);
    ~ConfigUnit();

    lessConfigure GetConfig() const;

private:
    std::filesystem::path config_file_path;
    std::string config_file_data_string;
    inicpp::config config;
    inicpp::schema config_schema;
    lessConfigure configure;

private:
    void make_schema();           // Build configuration schema
    void create_default_config(); // Generate default configuration
    void parse_config();          // Parse configuration file
};

void ConfigUnit::SetConfig(const std::filesystem::path &exec_path) {
    // Construct configuration file path
    this->config_file_path = exec_path / CONFIGFILENAME;  // "lessconfig.ini"

    // Build configuration schema (defining valid parameters)
    make_schema();

    // Check whether configuration file exists
    if (std::filesystem::exists(config_file_path)) {
        // Exists: read and parse
        config_file_data_string = ConfigFileIO::read_config_file(config_file_path);
        parse_config();
    } else {
        // Missing: generate default configuration
        create_default_config();
        ConfigFileIO::save_config_file(config_file_path, config_file_data_string);
        parse_config();
    }
}
```

`make_schema()` declares key names, data types, default values, and descriptive comments across four sections: `[config]`, `[audio_model]`, `[f0]`, and `[ap]`:

```cpp
void ConfigUnit::make_schema() {
    // [config] Global settings section
    inicpp::section_schema_params section_config_params{};
    section_config_params.name = "config";
    section_config_params.comment = "\n============ Gobal Settings ===========\n";
    section_config_params.requirement = inicpp::item_requirement::mandatory;
    config_schema.add_section(section_config_params);

    // version: Software version hash
    inicpp::option_schema_params<inicpp::string_ini_t> version{};
    version.name = "version";
    version.default_value = PROJECT_GIT_HASH;
    config_schema.add_option("config", version);

    // debug: Debug mode toggle
    inicpp::option_schema_params<inicpp::boolean_ini_t> debug{};
    debug.name = "debug";
    debug.default_value = "0";
    config_schema.add_option("config", debug);

    // [audio_model] Audio model section
    inicpp::section_schema_params section_audio_model_params{};
    section_audio_model_params.name = "audio_model";
    section_audio_model_params.comment =
        "\n========= Audio Model Settings ========\n"
        "Note: modifying any of the parameters here will require remodeling the voice db\n";
    config_schema.add_section(section_audio_model_params);

    // frame_period: Frame period
    inicpp::option_schema_params<inicpp::float_ini_t> frame_period{};
    frame_period.name = "frame_period";
    frame_period.default_value = std::to_string(configure.audio_model_frame_period);
    config_schema.add_option("audio_model", frame_period);

    // fft_size: FFT size (supports "auto" or numeric value)
    inicpp::option_schema_params<inicpp::float_ini_t> fft_size{};
    fft_size.name = "fft_size";
    fft_size.default_value = "auto";
    config_schema.add_option("audio_model", fft_size);

    // model_amp: AutoAMP intensity
    inicpp::option_schema_params<inicpp::float_ini_t> model_amp{};
    model_amp.name = "model_amp";
    model_amp.default_value = std::to_string(configure.model_amp);
    model_amp.comment = "Apply AutoAMP before Modeling...";
    config_schema.add_option("audio_model", model_amp);

    // [f0] F0 estimation section
    // ... Similar schema definitions for f0_mode, f0_speed, f0_floor, etc.

    // [ap] Aperiodicity section
    // ... Schema definition for ap_threshold
}
```

`parse_config()` extracts fields from each section into `lessConfigure`, emits a warning if `version` diverges from the compile-time `PROJECT_GIT_HASH`, and applies dedicated handling for the `"auto"` keyword in `fft_size` as well as case-insensitive enum mapping for `f0_mode`:

```cpp
void ConfigUnit::parse_config() {
    // Parse INI file with inicpp
    config = inicpp::parser::load(config_file_data_string);

    // Parse [config] section
    auto config_section = config["config"];
    configure.version = config_section["version"].get<inicpp::string_ini_t>();
    if (configure.version != PROJECT_GIT_HASH) {
        YALL_WARN_ << "Configure file version does not match software version.";
    }
    configure.debug_mode = config_section["debug"].get<inicpp::boolean_ini_t>();

    // Parse [audio_model] section
    auto audio_model_section = config["audio_model"];
    configure.audio_model_frame_period =
        audio_model_section["frame_period"].get<inicpp::float_ini_t>();
    configure.model_amp =
        audio_model_section["model_amp"].get<inicpp::float_ini_t>();

    // FFT size: special handling for "auto" string
    if (audio_model_section["fft_size"].get<inicpp::string_ini_t>() == "auto") {
        configure.fft_size = 0;
        configure.custom_fft_size = false;
    } else {
        std::stringstream ss;
        ss << audio_model_section["fft_size"].get<inicpp::string_ini_t>();
        ss >> configure.fft_size;
        configure.custom_fft_size = true;
    }

    // Parse [f0] section
    auto f0_section = config["f0"];

    // F0 algorithm: string to enum conversion
    configure.f0_mode = [&]() -> lessConfigure::F0_MODE {
        auto f0_mode = f0_section["f0_mode"].get<inicpp::string_ini_t>();
        std::transform(f0_mode.begin(), f0_mode.end(), f0_mode.begin(), ::toupper);
        if (f0_mode == "DIO")
            return lessConfigure::F0_MODE::F0_MODE_DIO;
        else if (f0_mode == "HARVEST")
            return lessConfigure::F0_MODE::F0_MODE_HARVEST;
        else
            return lessConfigure::F0_MODE::F0_MODE_UNKNOWN;
    }();

    configure.f0_speed = static_cast<int>(f0_section["f0_speed"].get<inicpp::signed_ini_t>());
    configure.f0_dio_floor = f0_section["f0_dio_floor"].get<inicpp::float_ini_t>();
    configure.f0_harvest_floor = f0_section["f0_harvest_floor"].get<inicpp::float_ini_t>();
    configure.f0_cheap_trick_floor = f0_section["f0_cheap_trick_floor"].get<inicpp::float_ini_t>();
    configure.f0_allow_range = f0_section["f0_allow_range"].get<inicpp::float_ini_t>();

    // Parse [ap] section
    auto ap_section = config["ap"];
    configure.ap_threshold = ap_section["ap_threshold"].get<inicpp::float_ini_t>();
}
```

An example of the generated standard `lessconfig.ini` file is shown below:

```ini
============ Gobal Settings ===========

[config]
version = <git_hash>
debug = 0

========= Audio Model Settings ========
Note: modifying any of the parameters here will require remodeling the voice db

[audio_model]
frame_period = 5.80499
fft_size = auto
model_amp = 0.85

============= F0 Settings =============
Note: modifying any of the parameters here will require remodeling the voice db

[f0]
f0_mode = HARVEST
f0_speed = 1
f0_dio_floor = 40.0
f0_harvest_floor = 40.0
f0_cheap_trick_floor = 71.0
f0_allow_range = 0.1

============= AP Settings =============

[ap]
ap_threshold = 0.10
```

## 5. Voicebank Local Override: `ConfigVoiceBank`

Because voicebanks differ in recording sample rates, loudness distributions, and vocal ranges (for example, bass voicebanks require a lower `f0_floor`, while unevenly leveled recordings require adjusting `model_amp`), `ConfigVoiceBank` provides an override mechanism that loads a voicebank-specific configuration file on top of the global configuration:

```cpp
class ConfigVoiceBank {
public:
    ConfigVoiceBank(std::filesystem::path _voice_path, lessConfigure _configure);
    explicit ConfigVoiceBank(lessConfigure _configure);

    void SetVoiceConfig();

private:
    lessConfigure configure;
    std::filesystem::path voice_path;
    std::filesystem::path voice_config_path;
    inicpp::config config;
    inicpp::schema config_schema;
    std::string config_file_data_string;

private:
    void parse_config();
};

void ConfigVoiceBank::SetVoiceConfig() {
    // Construct voicebank configuration file path
    voice_config_path = voice_path / VOIICEBANKCONFIGFILENAME;

    if (voice_config_path.empty()) {
        throw file_open_error("Configure file: " + voice_config_path.string());
    }
}

void ConfigVoiceBank::parse_config() {
    // Parse voicebank configuration (same schema as global config)
    config = inicpp::parser::load(config_file_data_string);

    // Override global configuration parameters
    auto audio_model_section = config["audio_model"];
    configure.audio_model_frame_period = audio_model_section["frame_period"].get<inicpp::float_ini_t>();
    configure.model_amp = audio_model_section["model_amp"].get<inicpp::float_ini_t>();

    // ... Override remaining parameters
}
```

## 6. Configuration Hierarchy and Model Version Verification Integration

The hierarchical flow across global configuration, voicebank overrides, and audio model persistence is illustrated below:

```
┌─────────────────────────────┐
│   lessconfig.ini            │ Global Config
│   (exec_path/lessconfig.ini)│
└──────────────────┬──────────┘
                   │ Defaults
                   ▼
┌─────────────────────────────┐
│   lessConfigure              │ Config Data Struct
│   - Global parameters        │
│   - get_version() -> SHA-1   │
└──────────────────┬──────────┘
                   │
                   ▼
┌─────────────────────────────┐
│   voicebankconfig.ini       │ Voicebank Config (Optional)
│   (voice_path/...)          │
└──────────────────┬──────────┘
                   │ Override
                   ▼
┌─────────────────────────────┐
│   lessConfigure              │ Final Config
│   - Global parameters        │
│   - Voicebank overrides      │
│   - Version checksum         │
└─────────────────────────────┘
                   │
                   ▼
┌─────────────────────────────┐
│   AudioModel Generation      │
│   - Store version checksum   │
└─────────────────────────────┘
                   │
                   ▼
┌─────────────────────────────┐
│   AudioModel Loading         │
│   - Verify version checksum  │
│   - Regenerate on mismatch   │
└─────────────────────────────┘
```

When `AudioModelIO` serializes a model, it writes the 40-byte checksum produced by `configure.get_version()` immediately after the file magic `"shine\0"`. During deserialization, it recomputes the digest from the active configuration and compares it against the stored value, throwing `file_version_error` on mismatch to trigger model regeneration:

```cpp
void AudioModelIO::SaveAudioModel(...) {
    // Generate version checksum
    std::string version = configure.get_version();

    // Write file header
    file.write("shine", 6);  // File magic

    // Write version checksum length and content
    size_t ver_size = version.size();
    file.write(reinterpret_cast<const char*>(&ver_size), sizeof(size_t));
    file.write(version.c_str(), ver_size);

    // Write audio parameters...
}

bool AudioModelIO::CheckAudioModelVersion(const lessConfigure &configure) {
    // Read file header
    char header[6];
    file.read(header, 6);
    if (strcmp(header, "shine") != 0) {
        throw header_check_error("Header: ...");
    }

    // Read stored version checksum
    size_t ver_size;
    file.read(reinterpret_cast<char*>(&ver_size), sizeof(size_t));
    std::string stored_version(ver_size, '\0');
    file.read(&stored_version[0], ver_size);

    // Compute current configuration version checksum
    std::string current_version = configure.get_version();

    // Compare checksums
    if (stored_version != current_version) {
        throw file_version_error("Version Mismatch");
    }

    return true;
}
```

A typical initialization and verification call sequence is shown below:

```cpp
#include "ConfigUnit/ConfigUnit.h"
#include "ConfigUnit/ConfigVoiceBank.h"

// Obtain executable directory path
std::filesystem::path exec_path = std::filesystem::weakly_canonical(argv[0]).parent_path();

// Load global configuration
ConfigUnit configUnit(exec_path);
lessConfigure configure = configUnit.GetConfig();

// Load voicebank configuration (optional)
std::filesystem::path voice_path = "path/to/voicebank";
ConfigVoiceBank voiceBank(voice_path, configure);
// configure now contains parameters overridden by the voicebank config

// Obtain version checksum
std::string version = configure.get_version();
// e.g., "a1b2c3d4e5f6789012345678901234567890abcd"

// Verify audio model version
AudioModelIO audioModelIO(input_file);
if (!audioModelIO.CheckAudioModel(configure)) {
    // Version mismatch: regeneration required
    GenerateAudioModel(input_file, configure);
}
```
