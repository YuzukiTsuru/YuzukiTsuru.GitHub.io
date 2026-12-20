---
title: libefex FEL 模式：内存读写与代码执行
tags: [Embedded, Allwinner, Firmware, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-fel-mode/
---

本文分析 libefex 中 FEL（Firmware Extraction Level）模式的实现机制。FEL 是全志芯片 BootROM 内置的底层恢复与引导子程序，在设备处于该模式时，主机可通过 USB 直接读写片上 SRAM 或已初始化的外部内存，并控制处理器跳转至任意指定地址执行机器码。libefex 将上述能力抽象为内存读取（`sunxi_efex_fel_read`）、内存写入（`sunxi_efex_fel_write`）与代码执行（`sunxi_efex_fel_exec`）三类核心操作。

## 1. 代码执行原语（`sunxi_efex_fel_exec`）

`sunxi_efex_fel_exec`（位于 `src/efex-fel.c:12-32`）负责指示目标处理器跳转至指定物理地址执行已加载的代码。函数首先校验上下文指针有效性及设备当前模式是否为 `DEVICE_MODE_FEL`，随后下发 `EFEX_CMD_FEL_EXEC` 命令并读取执行状态响应：

```c
int sunxi_efex_fel_exec(const struct sunxi_efex_ctx_t *ctx,
                        const uint32_t addr) {
    if (!ctx) {
        return EFEX_ERR_NULL_PTR;
    }

    // 检查设备必须在 FEL 模式
    if (ctx->resp.mode != DEVICE_MODE_FEL) {
        return EFEX_ERR_INVALID_DEVICE_MODE;
    }

    // 发送执行命令
    int ret = sunxi_send_efex_request(ctx, EFEX_CMD_FEL_EXEC, addr, 0);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // 读取执行状态
    ret = sunxi_read_efex_status(ctx);
    if (ret < 0) {
        return ret;
    }

    return EFEX_ERR_SUCCESS;
}
```

其控制流与错误返回路径如下图所示。

```mermaid
flowchart TD
    A[sunxi_efex_fel_exec] --> B{ctx 有效?}

    B -->|否| C[返回 NULL_PTR]

    B -->|是| D{mode == FEL?}

    D -->|否| E[返回 INVALID_DEVICE_MODE]

    D -->|是| F[发送 FEL_EXEC 命令]

    F --> G[sunxi_send_efex_request<br/>cmd=0x0102 addr=目标地址]

    G --> H{请求成功?}

    H -->|否| I[返回 USB_TRANSFER 错误]

    H -->|是| J[读取执行状态]

    J --> K[sunxi_read_efex_status]

    K --> L{状态正常?}

    L -->|否| M[返回错误状态]

    L -->|是| N[返回 SUCCESS]
```

## 2. 内存读取与分块传输机制

受限于 BootROM 内部缓冲区容量与 USB 单次事务约束，FEL 内存访问不能无限制地单次传输大块数据，而是以 `EFEX_CODE_MAX_SIZE`（64 KB）为上限进行分块。

### 2.1 单块读取事务

内部辅助函数 `sunxi_efex_fel_read_data`（`src/efex-fel.c:34-52`）实现单个数据块的完整三阶段协议交互：发送 `EFEX_CMD_FEL_READ` 请求头、接收指定长度的数据载荷，并读取设备返回的状态包加以确认：

```c
static inline int sunxi_efex_fel_read_data(
        const struct sunxi_efex_ctx_t *ctx,
        const uint32_t addr,
        const char *buf,
        const ssize_t size) {
    int ret = 0;

    // 1. 发送读取请求
    ret = sunxi_send_efex_request(ctx, EFEX_CMD_FEL_READ, addr, size);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // 2. 接收读取的数据
    ret = sunxi_usb_read(ctx, (void *) buf, size);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // 3. 读取状态确认
    ret = sunxi_read_efex_status(ctx);
    if (ret < 0) {
        return ret;
    }

    return EFEX_ERR_SUCCESS;
}
```

单块读取的时序交互如下图所示。

```mermaid
sequenceDiagram
    participant API as sunxi_efex_fel_read_data
    participant USB as USB 协议层
    participant Device as Sunxi 设备

    API->>USB: sunxi_send_efex_request(FEL_READ, addr, size)
    USB->>Device: 发送读取命令包

    Device-->>USB: 准备数据
    USB->>API: sunxi_usb_read(buf, size)
    USB->>Device: 批量 IN 传输
    Device-->>USB: 返回数据
    USB-->>API: 数据写入 buf

    API->>USB: sunxi_read_efex_status
    USB->>Device: 读取状态
    Device-->>USB: 状态响应
    USB-->>API: 返回状态值

    API-->>API: 检查状态并返回结果
```

### 2.2 分块循环控制

对外接口 `sunxi_efex_fel_read`（`src/efex-fel.c:74-100`）在完成参数与模式检查后，循环以 `min(len, 64 KB)` 为步长调用 `sunxi_efex_fel_read_data`，并同步推进目标地址、主机缓冲区指针与剩余字节计数：

```c
int sunxi_efex_fel_read(const struct sunxi_efex_ctx_t *ctx,
                        uint32_t addr, char *buf, ssize_t len) {
    if (!ctx || !buf) {
        return EFEX_ERR_NULL_PTR;
    }

    // 检查设备模式
    if (ctx->resp.mode != DEVICE_MODE_FEL) {
        return EFEX_ERR_INVALID_DEVICE_MODE;
    }

    if (len <= 0) {
        return EFEX_ERR_INVALID_PARAM;
    }

    int ret = EFEX_ERR_SUCCESS;

    // 分块读取循环
    while (len > 0) {
        // 计算本次传输大小 (最大 64KB)
        const uint32_t n = len > EFEX_CODE_MAX_SIZE
                          ? EFEX_CODE_MAX_SIZE
                          : (uint32_t) len;

        // 执行单次读取
        ret = sunxi_efex_fel_read_data(ctx, addr, buf, n);
        if (ret < 0)
            return ret;

        // 更新地址和缓冲区指针
        addr += n;
        buf += n;
        len -= n;
    }

    return ret;
}
```

## 3. 内存写入与带回调接口

内存写入与读取具有对称的三阶段结构。内部函数 `sunxi_efex_fel_write_data`（`src/efex-fel.c:54-72`）依次下发 `EFEX_CMD_FEL_WRITE` 请求、发送数据载荷并读取状态确认；对外接口 `sunxi_efex_fel_write`（`src/efex-fel.c:102-128`）同样以 64 KB 为上限执行分块写入循环：

```c
static inline int sunxi_efex_fel_write_data(
        const struct sunxi_efex_ctx_t *ctx,
        const uint32_t addr,
        const char *buf,
        const ssize_t size) {
    int ret = 0;

    // 1. 发送写入请求
    ret = sunxi_send_efex_request(ctx, EFEX_CMD_FEL_WRITE, addr, size);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // 2. 发送要写入的数据
    ret = sunxi_usb_write(ctx, buf, size);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // 3. 读取状态确认
    ret = sunxi_read_efex_status(ctx);
    if (ret < 0) {
        return ret;
    }

    return EFEX_ERR_SUCCESS;
}

int sunxi_efex_fel_write(const struct sunxi_efex_ctx_t *ctx,
                         uint32_t addr, const char *buf, ssize_t len) {
    if (!ctx || !buf) {
        return EFEX_ERR_NULL_PTR;
    }

    // 检查设备模式
    if (ctx->resp.mode != DEVICE_MODE_FEL) {
        return EFEX_ERR_INVALID_DEVICE_MODE;
    }

    if (len <= 0) {
        return EFEX_ERR_INVALID_PARAM;
    }

    int ret = EFEX_ERR_SUCCESS;

    // 分块写入循环
    while (len > 0) {
        // 计算本次传输大小 (最大 64KB)
        const uint32_t n = len > EFEX_CODE_MAX_SIZE
                          ? EFEX_CODE_MAX_SIZE
                          : (uint32_t) len;

        // 执行单次写入
        ret = sunxi_efex_fel_write_data(ctx, addr, buf, n);
        if (ret < 0)
            return ret;

        // 更新地址和缓冲区指针
        addr += n;
        buf += n;
        len -= n;
    }

    return ret;
}
```

分块写入的控制流程如下图所示。

```mermaid
flowchart TD
    A[sunxi_efex_fel_write] --> B{参数检查}

    B -->|ctx/buf 为空| C[返回 NULL_PTR]
    B -->|len <= 0| D[返回 INVALID_PARAM]
    B -->|mode != FEL| E[返回 INVALID_DEVICE_MODE]

    B -->|检查通过| F[进入分块循环]

    F --> G{len > 0?}

    G -->|否| H[返回 SUCCESS]

    G -->|是| I[计算本次大小 n<br/>min len, 64KB]

    I --> J[sunxi_efex_fel_write_data]

    J --> K[发送 FEL_WRITE 命令<br/>addr + size]

    K --> L[发送数据块到设备]

    L --> M[读取状态确认]

    M --> N{状态正常?}

    N -->|否| O[返回错误]

    N -->|是| P[更新指针<br/>addr += n<br/>buf += n<br/>len -= n]

    P --> G
```

针对大镜像传输场景，模块额外提供了带进度回调的变体 `sunxi_efex_fel_read_cb` 与 `sunxi_efex_fel_write_cb`（`src/efex-fel.c:130-192`），每完成一个 64 KB 分块即向调用方汇报本次传输的字节数：

```c
int sunxi_efex_fel_read_cb(const struct sunxi_efex_ctx_t *ctx,
                           uint32_t addr, const char *buf, ssize_t len,
                           void (*callback)(ssize_t done)) {
    // ... 初始化检查 ...

    int ret = EFEX_ERR_SUCCESS;
    while (len > 0) {
        const uint32_t n = len > EFEX_CODE_MAX_SIZE
                          ? EFEX_CODE_MAX_SIZE
                          : (uint32_t) len;

        ret = sunxi_efex_fel_read_data(ctx, addr, buf, n);
        if (ret < 0)
            return ret;

        if (callback)
            callback((ssize_t) n);

        addr += n;
        buf += n;
        len -= n;
    }
    return ret;
}

int sunxi_efex_fel_write_cb(const struct sunxi_efex_ctx_t *ctx,
                            uint32_t addr, const char *buf, ssize_t len,
                            void (*callback)(ssize_t done)) {
    // ... 初始化检查 ...

    int ret = EFEX_ERR_SUCCESS;
    while (len > 0) {
        const uint32_t n = len > EFEX_CODE_MAX_SIZE
                          ? EFEX_CODE_MAX_SIZE
                          : (uint32_t) len;

        ret = sunxi_efex_fel_write_data(ctx, addr, buf, n);
        if (ret < 0)
            return ret;

        if (callback)
            callback((ssize_t) n);

        addr += n;
        buf += n;
        len -= n;
    }
    return ret;
}
```

## 4. 底层请求封包与状态读取

FEL 操作依赖公共模块 `src/efex-common.c:13-45` 中的两个基础原语。`sunxi_send_efex_request` 将命令类型、目标地址与传输长度转换为小端序并封装为 `sunxi_efex_request_t` 发送；`sunxi_read_efex_status` 则接收 `sunxi_efex_response_t` 并返回设备执行状态字段：

```c
int sunxi_send_efex_request(const struct sunxi_efex_ctx_t *ctx,
                            const enum sunxi_efex_cmd_t type,
                            const uint32_t addr,
                            const uint32_t length) {
    if (!ctx) {
        return EFEX_ERR_NULL_PTR;
    }

    // 构建 EFEX 请求结构
    const struct sunxi_efex_request_t req = {
        .cmd = cpu_to_le16(type),      // 命令类型
        .tag = 0x0,                    // 标签
        .address = cpu_to_le32(addr),  // 目标地址
        .len = cpu_to_le32(length),    // 数据长度
    };

    // 发送请求
    const int ret = sunxi_usb_write(ctx, &req,
                                    sizeof(struct sunxi_efex_request_t));
    if (ret != 0) {
        return EFEX_ERR_USB_TRANSFER;
    }

    return EFEX_ERR_SUCCESS;
}

int sunxi_read_efex_status(const struct sunxi_efex_ctx_t *ctx) {
    if (!ctx) {
        return EFEX_ERR_NULL_PTR;
    }

    // 读取响应状态
    const struct sunxi_efex_response_t resp = {0};
    const int ret = sunxi_usb_read(ctx, &resp, sizeof(resp));
    if (ret != 0) {
        return EFEX_ERR_USB_TRANSFER;
    }

    return resp.status;
}
```

结合内存读写与代码执行原语，主机可实现如远程寄存器读取（Payload 注入）等复合操作：先通过 `fel_write` 写入短小的机器码与参数地址，再调用 `fel_exec` 触发设备侧读取并回写结果，最后由 `fel_read` 取回返回值，其交互时序如下图所示。

```mermaid
sequenceDiagram
    participant Host as 主机
    participant Memory as 设备内存
    participant CPU as 设备 CPU

    Note over Host,CPU: readl 操作示例

    Host->>Memory: sunxi_efex_fel_write(addr, payload_code)
    Host->>Memory: sunxi_efex_fel_write(addr+offset, target_addr)

    Host->>CPU: sunxi_efex_fel_exec(addr)
    CPU->>Memory: Payload 执行: 从 target_addr 读取值
    Memory->>CPU: 返回读取的值
    CPU->>Memory: Payload 将值写入 result_addr

    Host->>Memory: sunxi_efex_fel_read(result_addr, &value)
    Memory-->>Host: 返回寄存器值
```

## 5. 调用示例

完整生命周期中的设备扫描、初始化、FEL 内存访问及进度回调写入示例如下：

```c
#include <libefex.h>

void progress_callback(ssize_t done) {
    printf("Transferred %zd bytes\n", done);
}

int main() {
    struct sunxi_efex_ctx_t ctx = {0};

    // 1. 扫描并连接设备
    int ret = sunxi_scan_usb_device(&ctx);
    if (ret != EFEX_ERR_SUCCESS) {
        printf("Device not found: %s\n", sunxi_efex_strerror(ret));
        return -1;
    }

    // 2. 初始化 USB 与 EFEX 协议
    if ((ret = sunxi_usb_init(&ctx)) != EFEX_ERR_SUCCESS ||
        (ret = sunxi_efex_init(&ctx)) != EFEX_ERR_SUCCESS) {
        printf("Init failed: %s\n", sunxi_efex_strerror(ret));
        return -1;
    }

    printf("Device mode: %s, Chip ID: 0x%08x\n",
           sunxi_efex_get_device_mode_str(&ctx), ctx.resp.id);

    // 3. 内存读写与代码执行
    char buf[1024];
    ret = sunxi_efex_fel_read(&ctx, 0x40000000, buf, sizeof(buf));

    char data[] = {0x01, 0x02, 0x03, 0x04};
    ret = sunxi_efex_fel_write(&ctx, 0x40010000, data, sizeof(data));
    ret = sunxi_efex_fel_exec(&ctx, 0x40010000);

    // 4. 带进度回调的大块写入
    static char large_data[1024 * 1024];
    ret = sunxi_efex_fel_write_cb(&ctx, 0x40000000, large_data,
                                  sizeof(large_data), progress_callback);

    sunxi_usb_exit(&ctx);
    return ret;
}
```
