---
title: 'lessampler Utils Module: Logging, Timing, Container Conversion, and Exception Hierarchy'
tags: [lessampler, UTAU]
date: 2026-04-25 00:00:00
mathjax: true
---

This article describes the design and implementation of the infrastructure module Utils in lessampler, covering its leveled logging system, microsecond-precision timer, array-to-vector conversion template, and custom exception hierarchy. The module adheres to four design constraints: minimal external dependencies beyond the C++ standard library, thread-safe output in concurrent environments, compile-time toggling of diagnostic features via preprocessor macros, and self-explanatory type and interface naming.

## 1. Module Structure

```
Utils/
├── LOG.h           # Leveled logging system
├── Timer.h         # Microsecond-precision timer
├── VectorWrapper.h # Array-to-vector conversion template
└── exception.h     # Custom exception hierarchy
```

## 2. Leveled Logging System (`LOG.h`)

### 2.1 Log Levels and Compile-Time Toggles

The logging system (YALL, Yet Another Logging Library) defines eight severity levels, among which `DUMP`, `EVAL`, and `DEBUG` are gated by preprocessor macros to avoid runtime overhead in release builds:

```cpp
enum Yall_LEVEL {
    LOG_DUMP,      // Data dump (debugging only)
    LOG_EVAL,      // Performance evaluation (timing only)
    LOG_DEBUG,     // Debug info (includes source location)
    LOG_OK,        // Success status (green)
    LOG_INFO,      // Informational message (blue)
    LOG_WARN,      // Warning message (yellow)
    LOG_ERROR,     // Error message (red)
    LOG_CRITICAL,  // Critical error (red background)
};
```

| Level    | Purpose              | Conditional Macro | Output Style                |
| -------- | -------------------- | ----------------- | --------------------------- |
| DUMP     | Detailed data output | `DUMP_DATA`       | White, with source location |
| EVAL     | Performance timing   | `TIME_EVAL`       | Magenta                     |
| DEBUG    | Debug tracing        | `DEBUG_MODE`      | White, with source location |
| OK       | Operation succeeded  | Always on         | Green                       |
| INFO     | Informational notice | Always on         | Blue                        |
| WARN     | Warning notice       | Always on         | Yellow                      |
| ERROR    | Error report         | Always on         | Red                         |
| CRITICAL | Critical failure     | Always on         | Red background              |

### 2.2 Base Class and Standard Logger

The base class `Yall_Inst` holds a mutex `streamMtx`, and derived classes acquire the lock prior to writing so that individual log entries do not interleave across threads. The standard logger `Yall_Instance` emits a colorized level tag (via ColorCout manipulators such as `cc::green`, `cc::on_red`, and `cc::reset`) followed by the message body:

```cpp
class Yall_Inst {
public:
    explicit Yall_Inst(Yall_LEVEL logLevel) {
        this->logLevel = logLevel;
    };

    virtual void operator<<(const std::string &msg) {};

protected:
    std::string name;
    Yall_LEVEL logLevel;
    std::mutex streamMtx;  // Thread-safety mutex
};

class Yall_Instance : Yall_Inst {
public:
    explicit Yall_Instance(Yall_LEVEL logLevel) : Yall_Inst(logLevel) {};

    void operator<<(const std::string &msg) override {
        std::lock_guard<std::mutex> lock(streamMtx);

        switch (logLevel) {
            case Yall_LEVEL::LOG_OK:
                std::cout << cc::green << "[OKAY]" << cc::reset;
                break;
            case Yall_LEVEL::LOG_INFO:
                std::cout << cc::cyan << "[INFO]" << cc::reset;
                break;
            case Yall_LEVEL::LOG_WARN:
                std::cout << cc::yellow << "[WARN]" << cc::reset;
                break;
            case Yall_LEVEL::LOG_ERROR:
                std::cout << cc::red << "[ERRO]" << cc::reset;
                break;
            case Yall_LEVEL::LOG_CRITICAL:
                std::cout << cc::on_red << "[CRIT]" << cc::reset;
                break;
#if TIME_EVAL
            case Yall_LEVEL::LOG_EVAL:
                std::cout << cc::magenta << "[TIME]" << cc::reset;
                break;
#endif
            default:
                break;
        }
        std::cout << " " << msg << " " << std::endl;
    };
};
```

### 2.3 Debug Logger

`Yall_Debug_Instance` prepends the function name, file name, and line number to each log message. To keep column widths aligned, path and function strings are truncated to their trailing 20 characters:

```cpp
class Yall_Debug_Instance : Yall_Inst {
public:
    explicit Yall_Debug_Instance(Yall_LEVEL logLevel) : Yall_Inst(logLevel) {
        enable = false;
    }

    void SetDebugInfo(const std::string &file, const std::string &func, int line) {
        this->FILE = file;
        this->FUNC = func;
        this->LINE = line;
    }

    void EnableDebug() { enable = true; }
    void DisableDebug() { enable = false; }

    void operator<<(const std::string &msg) override {
        std::lock_guard<std::mutex> lock(streamMtx);

        switch (logLevel) {
#if DUMP_DATA
            case LOG_DUMP:
                std::cout << cc::cyan << "[FUNC] " << std::left << std::setw(23) << cc::reset << fmt(this->FUNC) << " "
                       << cc::yellow << "[FILE] " << std::setw(23) << cc::reset << fmt(this->FILE) << " "
                       << cc::green << "[LINE] " << std::setw(4) << cc::reset << this->LINE << " "
                       << cc::white << "[DUMP] " << cc::reset << msg << " " << std::endl;
                break;
#endif
            case LOG_DEBUG:
                std::cout << cc::cyan << "[FUNC] " << std::left << std::setw(23) << cc::reset << fmt(this->FUNC) << " "
                       << cc::yellow << "[FILE] " << std::setw(23) << cc::reset << fmt(this->FILE) << " "
                       << cc::green << "[LINE] " << std::setw(4) << cc::reset << this->LINE << " "
                       << cc::white << "[DEBUG] " << cc::reset << msg << " " << std::endl;
                break;
            default:
                break;
        }
    }

private:
    std::string FILE = {};
    std::string FUNC = {};
    int LINE = {};
    bool enable = false;

    // Path truncation: keep only the trailing 20 characters
    static std::string fmt(std::string sv) {
        if (sv.length() > 20) {
            return std::string("...") + sv.substr(sv.length() - 20, sv.length());
        } else {
            return sv;
        }
    }
};
```

A typical debug log line appears as:

```
[FUNC] ...WorldModule::F0Estim [FILE] ...orldModule/WorldModule.cpp [LINE]  123 [DEBUG] Estimating F0...
```

### 2.4 Singleton Manager and Macro Interface

The `Yall` class holds logger instances per level using Meyers singletons cached in an `unordered_map` to avoid repeated allocation on each call; copy construction and copy assignment are explicitly deleted:

```cpp
class Yall {
public:
    Yall(Yall const &) = delete;  // Disable copy construction
    void operator=(Yall const &) = delete;  // Disable copy assignment

    static Yall_Instance &GetYall(Yall_LEVEL logLevel) {
        auto it = GetInstance().yall_inst.find(logLevel);
        if (it == GetInstance().yall_inst.end()) {
            auto *logger = new Yall_Instance(logLevel);
            GetInstance().yall_inst[logLevel] = logger;
            return *logger;
        }
        return *it->second;
    };

    static Yall_Debug_Instance &GetDebugYall(Yall_LEVEL logLevel,
        const std::string &FILE, const std::string &FUNC, int LINE) {
        auto it = GetDebugInstance().yall_debug_inst.find(logLevel);
        if (it == GetDebugInstance().yall_debug_inst.end()) {
            auto *logger = new Yall_Debug_Instance(logLevel);
            GetDebugInstance().yall_debug_inst[logLevel] = logger;
            logger->SetDebugInfo(FILE, FUNC, LINE);
            return *logger;
        }
        it->second->SetDebugInfo(FILE, FUNC, LINE);
        return *it->second;
    };

private:
    std::unordered_map<Yall_LEVEL, Yall_Instance *> yall_inst;
    std::unordered_map<Yall_LEVEL, Yall_Debug_Instance *> yall_debug_inst;

    Yall() = default;

    static Yall &GetInstance() {
        static Yall inst;
        return inst;
    };

    static Yall &GetDebugInstance() {
        static Yall inst_d;
        return inst_d;
    };
};
```

The public interface is exposed via macros. Under GCC, `__PRETTY_FUNCTION__` is used to capture the full signature, while other compilers fall back to `__func__`:

```cpp
#if __GNUC__
#define YALL_FUNC_        __PRETTY_FUNCTION__
#else
#define YALL_FUNC_        __func__
#endif

#define YALL_DUMP_        Yall::GetDebugYall(Yall_LEVEL::LOG_DUMP, __FILE__, YALL_FUNC_, __LINE__)
#define YALL_DEBUG_       Yall::GetDebugYall(Yall_LEVEL::LOG_DEBUG, __FILE__, YALL_FUNC_, __LINE__)
#define YALL_OK_          Yall::GetYall(Yall_LEVEL::LOG_OK)
#define YALL_EVAL_        Yall::GetYall(Yall_LEVEL::LOG_EVAL)
#define YALL_INFO_        Yall::GetYall(Yall_LEVEL::LOG_INFO)
#define YALL_WARN_        Yall::GetYall(Yall_LEVEL::LOG_WARN)
#define YALL_ERROR_       Yall::GetYall(Yall_LEVEL::LOG_ERROR)
#define YALL_CRITICAL_    Yall::GetYall(Yall_LEVEL::LOG_CRITICAL)
```

```cpp
YALL_INFO_ << "Starting audio processing...";
YALL_OK_ << "Model loaded successfully";
YALL_WARN_ << "Audio file is stereo, converting to mono";
YALL_ERROR_ << "Failed to open audio file";
YALL_DEBUG_ << "Initializing WorldModule";       // Automatically includes source location
YALL_EVAL_ << "F0 Estimation: 152ms";
YALL_DUMP_ << "F0 array: [440.0, 441.5, 439.8, ...]";  // Emitted only when DUMP_DATA is enabled
```

## 3. High-Precision Timer (`Timer.h`)

`Timer` is built on `std::chrono::steady_clock`, which is monotonic, immune to system wall-clock adjustments, and portable across C++11 platforms with microsecond resolution. The class tracks both a stage start timestamp and a global start timestamp: `SetTimer()`/`GetTimer()` measure individual stages, while `EndTimer()` reports total elapsed time since construction. String-formatted outputs automatically select `us` or `ms` units based on magnitude:

```cpp
class Timer {
public:
    Timer() {
        g_start_time = get_perf_count();  // Global start timestamp
        start_time = g_start_time;        // Current stage start timestamp
    };

    void SetTimer() {
        end_time = 0;
        start_time = get_perf_count();    // Reset stage timer
    }

    uint64_t GetTimer() {
        end_time = get_perf_count();
        return end_time - start_time;     // Return elapsed microseconds
    }

    std::string GetTimer(const std::string &info) {
        end_time = get_perf_count();
        return [&]() -> std::string {
            auto time = end_time - start_time;
            if (time / 1000 == 0)
                return info + std::to_string(end_time - start_time) + "us";
            else
                return info + std::to_string((end_time - start_time) / 1000) + "ms";
        }();
    }

    std::string EndTimer() {
        g_end_time = get_perf_count();
        return [&]() -> std::string {
            auto time = g_end_time - g_start_time;
            if (time / 1000 == 0)
                return std::to_string(g_end_time - g_start_time) + "us";
            else
                return std::to_string((g_end_time - g_start_time) / 1000) + "ms";
        }();
    }

protected:
    uint64_t start_time = 0;
    uint64_t end_time = 0;
    uint64_t g_start_time = 0;   // Global start (at construction)
    uint64_t g_end_time = 0;     // Global end

private:
    static uint64_t get_perf_count() {
        return std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count();
    };
};
```

Stage-by-stage timing within the main pipeline is used as follows:

```cpp
void lessampler::run() {
    Timer timer;

    // Check and load audio model
    timer.SetTimer();
    audio_model_io.ReadAudioModel(configure);
    YALL_INFO_ << timer.GetTimer("Read Audio Model: ");

    // Transform audio model
    timer.SetTimer();
    AudioProcess audioProcess(origin_audio_model, shine_para);
    YALL_INFO_ << timer.GetTimer("Processing Model: ");

    // Synthesize audio
    timer.SetTimer();
    Synthesis synthesis(trans_audio_model, shine_para.output_samples);
    YALL_INFO_ << timer.GetTimer("Synthesis Audio: ");

    // Total elapsed time
    YALL_OK_ << "All Process Done: " + timer.EndTimer();
}
```

## 4. Array-to-Vector Conversion Template (`VectorWrapper.h`)

`VectorWrapper` captures the length of a C-style array at compile time via the non-type template parameter `N` and copies its elements into a `std::vector` for use with standard iterators and algorithms:

```cpp
template<typename T, int N>
struct VectorWrapper {
    explicit VectorWrapper(T (&D)[N]) {
        std::copy(D, D + N, std::back_inserter(v));
    }

    std::vector<T> v;
};

int arr[] = {1, 2, 3, 4, 5};
VectorWrapper<int, 5> wrapper(arr);
std::vector<int> vec = wrapper.v;  // {1, 2, 3, 4, 5}
```

## 5. Exception Hierarchy (`exception.h`)

The module defines six exception classes derived from `std::runtime_error`, allowing error semantics to be expressed directly through type names with standardized diagnostic message formatting at construction:

```cpp
class file_open_error : public std::runtime_error {
public:
    explicit file_open_error(const std::string &what)
        : std::runtime_error("Fail to open file: " + what + ".") {};
};

class header_check_error : public std::runtime_error {
public:
    header_check_error(const std::string &what, const std::string &expect)
        : std::runtime_error("Header: " + what + " is not same as " + expect + ".") {};
};

class file_version_error : public std::runtime_error {
public:
    explicit file_version_error(const std::string &what)
        : std::runtime_error(what + " Version Mismatch.") {};
};

class parameter_error : public std::runtime_error {
public:
    explicit parameter_error(const std::string &what)
        : std::runtime_error("Parameter Error: " + what + ".") {};
};

class type_error : public std::runtime_error {
public:
    explicit type_error(const std::string &what)
        : std::runtime_error("Type Error: " + what + ".") {};
};

class audio_file_error : public std::runtime_error {
public:
    explicit audio_file_error(const std::string &what)
        : std::runtime_error("Audio File Error: " + what + ".") {};
};
```

| Exception Type       | Trigger Condition            | Example Message                                   |
| -------------------- | ---------------------------- | ------------------------------------------------- |
| `file_open_error`    | File open failure            | `Fail to open file: input.wav.`                   |
| `header_check_error` | Header magic check failure   | `Header: xxx is not same as shine.`               |
| `file_version_error` | Config fingerprint mismatch  | `Please Regenerate Audio Model Version Mismatch.` |
| `parameter_error`    | Parameter validation failure | `Parameter Error: offset exceeds audio length.`   |
| `type_error`         | Type conversion error        | `Type Error: invalid FFT size value.`             |
| `audio_file_error`   | Audio processing error       | `Audio File Error: unsupported format.`           |

Each module throws the corresponding exception type upon detecting an error condition, and the top-level `main` function catches and logs all errors uniformly:

```cpp
int main(int argc, char *argv[]) {
    try {
        lessampler lessampler(argc, argv);
        lessampler.run();
    } catch (const std::runtime_error &error) {
        YALL_ERROR_ << error.what();
        return -1;
    }
    return 0;
}

void AudioModelIO::ReadAudioContent() {
    if (ver_string != _configure.get_version()) {
        throw file_version_error("Please Regenerate Audio Model");
    }
}

void libUTAU::CheckPara(const lessAudioModel& audioModel) {
    if (utauPara.offset + utauPara.last_unused_part >= utauPara.wave_length)
        throw parameter_error("The audio offset and whitespace are greater than the required audio length");
}
```

## 6. Conditional Compilation Toggles

Diagnostic output for debugging, data dumping, and performance evaluation is controlled by `DEBUG_MODE`, `DUMP_DATA`, and `TIME_EVAL`. These macros can be enabled together in CMake Debug builds, or debug mode can be toggled at runtime via `[config] debug = 1` in `lessconfig.ini`:

```cmake
if(CMAKE_BUILD_TYPE MATCHES Debug)
    target_compile_definitions(lessampler PRIVATE DEBUG_MODE DUMP_DATA TIME_EVAL)
endif()
```

```ini
[config]
debug = 1
```
