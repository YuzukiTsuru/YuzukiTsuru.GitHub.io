---
title: libefex 分层架构与核心数据结构
tags: [Embedded, Allwinner, USB, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-architecture/
---

本文分析全志平台 USB 烧录与底层调试库 libefex 的分层体系结构、核心数据结构及各子模块的职责划分。libefex 将跨平台 USB 批量传输、EFEX 协议封包、FEL 内存读写、FES 闪存操作及目标架构机器码注入组织为松耦合的五层抽象，向上为命令行工具、测试程序及多语言绑定提供一致的 C 语言接口。

## 1. 总体分层架构

libefex 自顶向下划分为应用层、API 层、协议层、USB 通信层与 USB 后端层，最底层对接操作系统相关的 USB 驱动依赖（`libusb-1.0` 与 Windows `SetupAPI`/WinUSB）。各层之间的依赖关系如下图所示。

```mermaid
graph TB
    subgraph Application["应用层"]
        A1[CLI Tools]
        A2[Test Programs]
        A3[Rust Bindings]
    end

    subgraph API["API 层"]
        B1[efex-fel.h<br/>FEL 操作接口]
        B2[efex-fes.h<br/>FES 操作接口]
        B3[efex-common.h<br/>通用接口]
    end

    subgraph Protocol["协议层"]
        C1[efex-fel.c<br/>FEL 协议实现]
        C2[efex-fes.c<br/>FES 协议实现]
        C3[efex-payloads.c<br/>Payload 调度]
    end

    subgraph USB["USB 通信层"]
        D1[efex-usb.c<br/>请求/响应处理]
        D2[efex-protocol.h<br/>数据包定义]
    end

    subgraph Backend["USB 后端层"]
        E1[usb_layer.c<br/>后端调度器]
        E2[usb_layer_libusb.c<br/>libusb 后端]
        E3[usb_layer_winusb.c<br/>WinUSB 后端]
    end

    subgraph External["外部依赖"]
        F1[libusb-1.0]
        F2[Windows SetupAPI]
    end

    A1 --> B1
    A1 --> B2
    A2 --> B1
    A2 --> B2
    A3 --> B1
    A3 --> B2

    B1 --> C1
    B2 --> C2
    B3 --> C1

    C1 --> D1
    C2 --> D1
    C3 --> C1

    D1 --> E1
    D2 --> D1

    E1 --> E2
    E1 --> E3

    E2 --> F1
    E3 --> F2
```

在该分层设计中，协议层仅依赖 USB 通信层提供的逻辑读写原语，不感知底层传输库实现；USB 后端层则通过统一的调度接口屏蔽不同操作系统的驱动差异。

## 2. 核心数据结构

### 2.1 设备上下文 `sunxi_efex_ctx_t`

上下文结构定义于 `includes/efex-protocol.h:240-247`，作为全部公开 API 的状态载体，集中维护底层 USB 句柄、后端上下文、设备路径、批量传输端点地址以及握手阶段返回的设备响应信息：

```c
struct sunxi_efex_ctx_t {
    void *hdl;                       // USB 设备句柄
    void *usb_context;               // libusb 上下文
    char *dev_name;                  // 设备路径/名称
    int epout;                       // OUT 端点地址
    int epin;                        // IN 端点地址
    struct sunxi_efex_device_resp_t resp;  // 设备响应信息
};
```

### 2.2 设备响应结构与运行模式

设备响应结构定义于 `includes/efex-protocol.h:229-238`，在协议初始化验证阶段由目标设备返回，记录协议魔数 `"AWUSBEFEX"`、芯片标识、固件版本及当前所处的工作模式：

```c
struct sunxi_efex_device_resp_t {
    char magic[8];                   // "AWUSBEFEX"
    uint32_t id;                     // 芯片 ID
    uint32_t firmware;               // 固件版本
    uint16_t mode;                   // 设备模式 (FEL/FES)
    uint8_t data_flag;               // 数据标志
    uint8_t data_length;             // 数据长度
    uint32_t data_start_address;     // 数据起始地址
    uint8_t reserved[8];             // 保留字段
};
```

字段 `mode` 的合法取值由 `includes/efex-protocol.h:97-103` 中的枚举 `sunxi_verify_device_mode_t` 界定，用于区分 BootROM 阶段的 FEL 模式与固件接管后的 FES/SRV 模式：

```c
enum sunxi_verify_device_mode_t {
    DEVICE_MODE_NULL = 0x0,          // 无效模式
    DEVICE_MODE_FEL = 0x1,           // FEL 模式
    DEVICE_MODE_SRV = 0x2,           // FES/SRV 模式
    DEVICE_MODE_UPDATE_COOL = 0x3,   // 冷更新模式
    DEVICE_MODE_UPDATE_HOT = 0x4,    // 热更新模式
};
```

## 3. 跨层交互时序

以应用层发起一次 FEL 内存读取请求为例，调用请求自上而下穿越各层的交互过程如下图所示。`efex-fel.c` 按单次最大 64 KB 粒度对读取长度进行分块；每个分块经 `efex-usb.c` 封装为带 `AWUC` 魔数的协议请求包，由 `usb_layer.c` 分派至具体后端执行批量传输，最终收回数据并向上返回。

```mermaid
sequenceDiagram
    participant App as 应用程序
    participant FEL as efex-fel.c
    participant USB as efex-usb.c
    participant Layer as usb_layer.c
    participant Libusb as libusb
    participant Device as USB 设备

    App->>FEL: sunxi_efex_fel_read(addr, buf, len)
    FEL->>FEL: 分块处理 (max 64KB)

    loop 每个数据块
        FEL->>USB: sunxi_send_efex_request(EFEX_CMD_FEL_READ)
        USB->>USB: 构建请求包 (AWUC magic)
        USB->>Layer: sunxi_usb_bulk_send(请求包)
        Layer->>Libusb: libusb_bulk_transfer(EP_OUT)
        Libusb->>Device: USB 批量传输
        Device-->>Libusb: 响应数据
        Libusb-->>Layer: 返回数据
        Layer-->>USB: sunxi_usb_bulk_recv(响应)
        USB-->>FEL: 解析响应数据
    end

    FEL-->>App: 返回读取的数据
```

## 4. 模块职责与接口定义

### 4.1 公共控制与错误码体系（`efex-common.c/h`）

公共模块（`includes/efex-common.h:31-96`）承担设备扫描、EFEX 握手初始化、通用命令请求发送、状态读取及错误码字符串转换职责：

```c
int sunxi_send_efex_request(const struct sunxi_efex_ctx_t *ctx,
                            enum sunxi_efex_cmd_t type,
                            uint32_t addr, uint32_t length);

int sunxi_read_efex_status(const struct sunxi_efex_ctx_t *ctx);

int sunxi_scan_usb_device(struct sunxi_efex_ctx_t *ctx);

enum sunxi_verify_device_mode_t sunxi_efex_get_device_mode(
    const struct sunxi_efex_ctx_t *ctx);

int sunxi_efex_init(struct sunxi_efex_ctx_t *ctx);

const char *sunxi_efex_strerror(int error_code);
```

全库统一采用负整数错误码（定义于 `includes/efex-protocol.h:17-59`），按通用错误、USB 通信错误、协议错误、闪存访问错误、校验错误及文件操作错误分段编码，便于调用方定位故障来源：

```c
enum sunxi_efex_error_t {
    /* Generic Errors */
    EFEX_ERR_SUCCESS = 0,        /**< Success */
    EFEX_ERR_INVALID_PARAM = -1, /**< Invalid parameter */
    EFEX_ERR_NULL_PTR = -2,      /**< Null pointer error */
    EFEX_ERR_MEMORY = -3,        /**< Memory allocation error */
    EFEX_ERR_NOT_SUPPORT = -4,   /**< Operation not supported */

    /* USB Communication Errors */
    EFEX_ERR_USB_INIT = -10,             /**< USB initialization failed */
    EFEX_ERR_USB_DEVICE_NOT_FOUND = -11, /**< Device not found */
    EFEX_ERR_USB_OPEN = -12,             /**< Failed to open device */
    EFEX_ERR_USB_TRANSFER = -13,         /**< USB transfer failed */
    EFEX_ERR_USB_TIMEOUT = -14,          /**< USB transfer timeout */
    EFEX_ERR_USB_WRONG_DRIVER = -15,     /**< Wrong USB driver installed */

    /* Protocol Errors */
    EFEX_ERR_PROTOCOL = -20,            /**< Protocol error */
    EFEX_ERR_INVALID_RESPONSE = -21,    /**< Invalid response from device */
    EFEX_ERR_UNEXPECTED_STATUS = -22,   /**< Unexpected status code */
    EFEX_ERR_INVALID_DEVICE_MODE = -24, /**< Invalid device mode */

    /* Flash Related Errors */
    EFEX_ERR_FLASH_ACCESS = -40,     /**< Flash access error */
    EFEX_ERR_FLASH_SIZE_PROBE = -41, /**< Flash size probing failed */
    EFEX_ERR_FLASH_SET_ONOFF = -42,  /**< Failed to set flash on/off */

    /* Verification Errors */
    EFEX_ERR_VERIFICATION = -50, /**< Verification failed */
    EFEX_ERR_CRC_MISMATCH = -51, /**< CRC mismatch error */

    /* File Operation Errors */
    EFEX_ERR_FILE_OPEN = -60,  /**< Failed to open file */
    EFEX_ERR_FILE_READ = -61,  /**< Failed to read file */
    EFEX_ERR_FILE_WRITE = -62, /**< Failed to write file */
};
```

### 4.2 USB 协议层（`efex-usb.c/h`）

USB 协议层（`includes/efex-usb.h`）负责将上层读写请求与 FES 事务封装为 `AWUC`/`AWUS` 数据包并执行状态校验：

```c
int sunxi_usb_write(const struct sunxi_efex_ctx_t *ctx,
                    const void *buf, size_t len);

int sunxi_usb_read(const struct sunxi_efex_ctx_t *ctx,
                   void *buf, size_t len);

int sunxi_usb_fes_xfer(const struct sunxi_efex_ctx_t *ctx,
                       enum sunxi_usb_fes_xfer_type_t type,
                       uint32_t cmd, const char *request_buf,
                       ssize_t request_len, const char *buf,
                       ssize_t len);
```

### 4.3 FEL 与 FES 协议操作层（`efex-fel.c/h`、`efex-fes.c/h`）

FEL 模块（`includes/efex-fel.h`）面向 BootROM 阶段提供直接内存读写与指定地址跳转执行原语；FES 模块（`includes/efex-fes.h`）面向固件运行阶段提供存储类型探测、闪存数据上传与下载等高层烧录接口：

```c
/* FEL 模式接口 */
int sunxi_efex_fel_read(const struct sunxi_efex_ctx_t *ctx,
                        uint32_t addr, char *buf, ssize_t len);
int sunxi_efex_fel_write(const struct sunxi_efex_ctx_t *ctx,
                         uint32_t addr, const char *buf, ssize_t len);
int sunxi_efex_fel_exec(const struct sunxi_efex_ctx_t *ctx,
                        uint32_t addr);

/* FES 模式接口 */
int sunxi_efex_fes_query_storage(const struct sunxi_efex_ctx_t *ctx,
                                 uint32_t *storage_type);
int sunxi_efex_fes_down(const struct sunxi_efex_ctx_t *ctx,
                        const char *buf, ssize_t len,
                        uint32_t addr, enum sunxi_fes_data_type_t type);
int sunxi_efex_fes_up(const struct sunxi_efex_ctx_t *ctx,
                      const char *buf, ssize_t len,
                      uint32_t addr, enum sunxi_fes_data_type_t type);
```

### 4.4 架构相关 Payload 层（`efex-payloads.c/h`）

由于 FEL 协议本身仅支持批量内存传输与代码执行而不直接提供 32 位寄存器读写指令，Payload 模块（`includes/efex-payloads.h`）通过向目标 SRAM 注入极简机器码并触发执行，为上层提供跨架构的 `readl`/`writel` 原语：

```c
int sunxi_efex_fel_payloads_init(enum sunxi_efex_fel_payloads_arch arch);

int sunxi_efex_fel_payloads_readl(const struct sunxi_efex_ctx_t *ctx,
                                  uint32_t addr, uint32_t *val);

int sunxi_efex_fel_payloads_writel(const struct sunxi_efex_ctx_t *ctx,
                                   uint32_t value, uint32_t addr);

struct payloads_ops *sunxi_efex_fel_get_current_payload(void);
```

当前各目标处理器架构的支持状态如下表所示。

| 架构            | 实现文件             | 支持状态 |
| --------------- | -------------------- | -------- |
| ARM32 (ARMv7)   | `src/arch/arm.c`     | 完整实现 |
| AARCH64 (ARMv8) | `src/arch/aarch64.c` | 待实现   |
| RISC-V (E907)   | `src/arch/riscv.c`   | 完整实现 |

### 4.5 跨平台 USB 后端层（`src/usb/*.c`）

USB 后端层（`includes/usb_layer.h`）抽象了设备枚举、句柄初始化、资源释放及原始批量收发操作，并支持运行期显式切换底层后端实现：

```c
int sunxi_usb_bulk_send(void *handle, int ep, const char *buf, ssize_t len);
int sunxi_usb_bulk_recv(void *handle, int ep, char *buf, ssize_t len);
int sunxi_scan_usb_device(struct sunxi_efex_ctx_t *ctx);
int sunxi_usb_init(struct sunxi_efex_ctx_t *ctx);
int sunxi_usb_exit(struct sunxi_efex_ctx_t *ctx);
int sunxi_efex_set_usb_backend(enum usb_backend_type backend);
```

## 5. 公开 API 表面汇总

外部应用程序通常按照“设备扫描与上下文初始化 → 依据设备模式执行 FEL/FES/Payload 操作 → 释放 USB 资源”的顺序调用库接口。除上文列出的 FEL、FES 与 Payload 函数外，生命周期管理入口还包含 `sunxi_efex_close(struct sunxi_efex_ctx_t *ctx)` 以统一关闭会话。这种分层接口布局将硬件协议细节严格收敛于库内部，便于上层工具（如 Rust 封装或自动化产线烧录程序）进行复用与扩展。
