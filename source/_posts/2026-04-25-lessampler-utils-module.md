---
title: lessampler Utils 模块：日志、计时、容器转换与异常体系
tags: [lessampler, UTAU]
date: 2026-04-25 00:00:00
mathjax: true
---

本文描述 lessampler 基础设施模块 Utils 的设计与实现，其内容包括分级日志系统、微秒级计时器、数组到向量的转换模板以及自定义异常体系。该模块遵循四项设计约束：尽量仅依赖标准库；输出路径在多线程环境下保持线程安全；调试类功能通过预处理宏在编译期开关；类型与接口命名直接表达语义。

## 1. 模块组成

```
Utils/
├── LOG.h           # 分级日志系统
├── Timer.h         # 微秒精度计时器
├── VectorWrapper.h # 数组转向量模板
└── exception.h     # 自定义异常体系
```

## 2. 分级日志系统（LOG.h）

### 2.1 日志级别与编译期开关

日志系统（YALL，Yet Another Logging Library）定义了八个级别，其中 `DUMP`、`EVAL` 与 `DEBUG` 受编译宏控制，以避免发布版本产生额外开销：

```cpp
enum Yall_LEVEL {
    LOG_DUMP,      // 数据转存（调试专用）
    LOG_EVAL,      // 性能评估（计时专用）
    LOG_DEBUG,     // 调试信息（包含源码位置）
    LOG_OK,        // 成功状态（绿色）
    LOG_INFO,      // 信息提示（蓝色）
    LOG_WARN,      // 警告信息（黄色）
    LOG_ERROR,     // 错误信息（红色）
    LOG_CRITICAL,  // 严重错误（红色背景）
};
```

| 级别     | 用途         | 条件编译     | 输出样式         |
| -------- | ------------ | ------------ | ---------------- |
| DUMP     | 详细数据输出 | `DUMP_DATA`  | 白色，附源码位置 |
| EVAL     | 性能计时输出 | `TIME_EVAL`  | 紫色             |
| DEBUG    | 调试追踪     | `DEBUG_MODE` | 白色，附源码位置 |
| OK       | 操作成功     | 常开         | 绿色             |
| INFO     | 信息提示     | 常开         | 蓝色             |
| WARN     | 警告信息     | 常开         | 黄色             |
| ERROR    | 错误报告     | 常开         | 红色             |
| CRITICAL | 严重错误     | 常开         | 红色背景         |

### 2.2 基类与标准日志器

基类 `Yall_Inst` 持有互斥量 `streamMtx`，派生类在输出前加锁，从而保证多线程下单条日志不会交错。标准日志器 `Yall_Instance` 依据级别输出彩色前缀（借助 ColorCout 库的 `cc::green`、`cc::on_red`、`cc::reset` 等控制符）后再输出消息正文：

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
    std::mutex streamMtx;  // 线程安全互斥锁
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

### 2.3 调试日志器

`Yall_Debug_Instance` 在输出时附加函数名、文件名与行号。为保持列宽整齐，路径字符串被截断为末尾 20 个字符：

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

    // 路径截断：只保留最后 20 字符
    static std::string fmt(std::string sv) {
        if (sv.length() > 20) {
            return std::string("...") + sv.substr(sv.length() - 20, sv.length());
        } else {
            return sv;
        }
    }
};
```

典型的调试输出形如：

```
[FUNC] ...WorldModule::F0Estim [FILE] ...orldModule/WorldModule.cpp [LINE]  123 [DEBUG] Estimating F0...
```

### 2.4 单例管理器与宏接口

`Yall` 类以 Meyers 单例方式持有各级别日志器实例，并以 `unordered_map` 按级别缓存，避免每次调用重复构造对象；拷贝构造与赋值被显式删除：

```cpp
class Yall {
public:
    Yall(Yall const &) = delete;  // 禁止拷贝
    void operator=(Yall const &) = delete;  // 禁止赋值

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

对外通过宏暴露调用接口。在 GCC 下使用 `__PRETTY_FUNCTION__` 以获得带签名的函数名，其他编译器回退为 `__func__`：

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
YALL_DEBUG_ << "Initializing WorldModule";       // 自动包含源码位置
YALL_EVAL_ << "F0 Estimation: 152ms";
YALL_DUMP_ << "F0 array: [440.0, 441.5, 439.8, ...]";  // 仅 DUMP_DATA 启用时输出
```

## 3. 高精度计时器（Timer.h）

`Timer` 基于 `std::chrono::steady_clock` 实现。该时钟单调递增、不受系统时间调整影响，且在标准 C++11 下即可跨平台使用，精度为微秒。类同时维护“分段起点”与“全局起点”：`SetTimer()`/`GetTimer()` 用于分段计时，`EndTimer()` 返回自构造起的总耗时。字符串形式的结果依据数值大小自动选用 `us` 或 `ms` 单位：

```cpp
class Timer {
public:
    Timer() {
        g_start_time = get_perf_count();  // 全局起始时间
        start_time = g_start_time;        // 当前计时起始
    };

    void SetTimer() {
        end_time = 0;
        start_time = get_perf_count();    // 重置计时
    }

    uint64_t GetTimer() {
        end_time = get_perf_count();
        return end_time - start_time;     // 返回微秒数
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
    uint64_t g_start_time = 0;   // 全局起始（构造时）
    uint64_t g_end_time = 0;     // 全局结束

private:
    static uint64_t get_perf_count() {
        return std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count();
    };
};
```

主流程中对各阶段的计时用法如下：

```cpp
void lessampler::run() {
    Timer timer;

    // 音频模型检查和加载
    timer.SetTimer();
    audio_model_io.ReadAudioModel(configure);
    YALL_INFO_ << timer.GetTimer("Read Audio Model: ");

    // 音频变换处理
    timer.SetTimer();
    AudioProcess audioProcess(origin_audio_model, shine_para);
    YALL_INFO_ << timer.GetTimer("Processing Model: ");

    // 音频合成
    timer.SetTimer();
    Synthesis synthesis(trans_audio_model, shine_para.output_samples);
    YALL_INFO_ << timer.GetTimer("Synthesis Audio: ");

    // 总耗时
    YALL_OK_ << "All Process Done: " + timer.EndTimer();
}
```

## 4. 数组转向量模板（VectorWrapper.h）

`VectorWrapper` 以非类型模板参数 `N` 在编译期捕获 C 风格数组长度，并将其内容复制到 `std::vector`，便于后续使用迭代器与标准算法：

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

## 5. 异常体系（exception.h）

模块定义了六个派生自 `std::runtime_error` 的异常类型，使错误的语义由类型名直接表达，并在构造时统一消息格式：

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

| 异常类型             | 触发场景       | 示例消息                                          |
| -------------------- | -------------- | ------------------------------------------------- |
| `file_open_error`    | 文件打开失败   | `Fail to open file: input.wav.`                   |
| `header_check_error` | 文件头校验失败 | `Header: xxx is not same as shine.`               |
| `file_version_error` | 配置指纹不一致 | `Please Regenerate Audio Model Version Mismatch.` |
| `parameter_error`    | 参数校验失败   | `Parameter Error: offset exceeds audio length.`   |
| `type_error`         | 类型转换错误   | `Type Error: invalid FFT size value.`             |
| `audio_file_error`   | 音频处理错误   | `Audio File Error: unsupported format.`           |

各模块在检测到异常条件时直接抛出对应类型，顶层 `main` 函数统一捕获并输出错误信息：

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

## 6. 条件编译开关

调试、数据转存与性能评估三类输出由 `DEBUG_MODE`、`DUMP_DATA`、`TIME_EVAL` 三个宏控制，可在 CMake 的 Debug 构建类型下统一开启，亦可通过 `lessconfig.ini` 的 `[config] debug = 1` 在运行期启用调试模式：

```cmake
if(CMAKE_BUILD_TYPE MATCHES Debug)
    target_compile_definitions(lessampler PRIVATE DEBUG_MODE DUMP_DATA TIME_EVAL)
endif()
```

```ini
[config]
debug = 1
```
