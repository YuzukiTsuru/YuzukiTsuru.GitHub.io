---
title: libefex USB 通信协议：帧结构与事务流程
tags: [Embedded, Allwinner, USB, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-usb-protocol/
---

本文分析 libefex 底层 USB 协议层的数据帧格式、命令编码体系及事务收发实现。libefex 与全志芯片之间的全部通信均构建于 USB 批量传输（Bulk Transfer）之上，协议层（`src/efex-usb.c` 与 `includes/efex-protocol.h`）定义了基于 `AWUC`/`AWUS` 魔数的请求-数据-状态三阶段事务模型，为上层 FEL 内存操作与 FES 闪存烧录提供可靠的字节流封装。

## 1. 协议数据帧结构

协议层使用紧缩对齐结构体（`EFEX_PACKED`）精确映射字节流，确保跨编译器与跨平台下不存在结构体填充字节差异。

### 1.1 USB 传输请求头与状态响应包

每次通用 USB 读写事务均以 `sunxi_usb_request_t`（`includes/efex-protocol.h:115-127`）起始，携带 4 字节魔数 `"AWUC"`（Allwinner USB Command）、事务标签、数据长度及 16 字节嵌入式命令包；事务结束时由设备返回 `sunxi_usb_response_t`（`includes/efex-protocol.h:130-141`），携带 `"AWUS"`（Allwinner USB Status）魔数、匹配标签、未传输剩余字节数及状态码：

```c
EFEX_PACKED_BEGIN
struct sunxi_usb_request_t {
    union {
        char magic[4];           // "AWUC" (Allwinner USB Command)
        uint32_t magics;
    };
    uint32_t tab;                // 标签/序列号
    uint32_t data_length;        // 数据长度
    uint16_t resvered1;          // 保留字段
    uint8_t resvered2;           // 保留字段
    uint8_t cmd_length;          // 命令长度
    uint8_t cmd_package[16];     // 命令包
} EFEX_PACKED;
EFEX_PACKED_END

EFEX_PACKED_BEGIN
struct sunxi_usb_response_t {
    union {
        char magic[4];           // "AWUS" (Allwinner USB Status)
        uint32_t magics;
    };
    uint32_t tag;                // 标签 (与请求匹配)
    uint32_t residue;            // 剩余数据
    uint8_t status;              // 操作状态码
} EFEX_PACKED;
EFEX_PACKED_END
```

### 1.2 EFEX 命令包与 FES 传输包

上层 FEL 命令载荷采用 16 字节的 `sunxi_efex_request_t`（`includes/efex-protocol.h:143-151`），编码命令号、标签、32 位目标地址、长度与标志位；FES 模式事务则采用 20 字节的 `sunxi_fes_xfer_t`（`includes/efex-protocol.h:214-224`），在结构体内部直接携带 12 字节参数缓冲区与 `AWUC` 魔数：

```c
EFEX_PACKED_BEGIN
struct sunxi_efex_request_t {
    uint16_t cmd;       // 命令类型
    uint16_t tag;       // 标签
    uint32_t address;   // 内存地址
    uint32_t len;       // 数据长度
    uint32_t flags;     // 标志位
} EFEX_PACKED;
EFEX_PACKED_END

EFEX_PACKED_BEGIN
struct sunxi_fes_xfer_t {
    uint16_t cmd;       // 命令类型
    uint16_t tag;       // 标签
    char buf[12];       // 参数缓冲区
    union {
        char magic[4];  // 魔数
        uint32_t magics;
    };
} EFEX_PACKED;
EFEX_PACKED_END
```

## 2. 命令码定义

EFEX 协议命令码（`includes/efex-protocol.h:62-95`）按高字节空间划分为公共握手命令（`0x00xx`）、FEL 内存操作命令（`0x01xx`）与 FES 闪存烧录命令（`0x02xx`）三类：

```c
enum sunxi_efex_cmd_t {
    /* Common Commands */
    EFEX_CMD_VERIFY_DEVICE = 0x0001,
    EFEX_CMD_SWITCH_ROLE = 0x0002,
    EFEX_CMD_IS_READY = 0x0003,
    EFEX_CMD_DISCONNECT = 0x0010,

    /* FEL Commands */
    EFEX_CMD_FEL_WRITE = 0x0101,
    EFEX_CMD_FEL_EXEC = 0x0102,
    EFEX_CMD_FEL_READ = 0x0103,

    /* FES Commands */
    EFEX_CMD_FES_TRANS = 0x0201,
    EFEX_CMD_FES_RUN = 0x0202,
    EFEX_CMD_FES_INFO = 0x0203,
    EFEX_CMD_FES_DOWN = 0x0206,
    EFEX_CMD_FES_UP = 0x0207,
    EFEX_CMD_FES_VERIFY = 0x0208,
    EFEX_CMD_FES_QUERY_STORAGE = 0x0209,
    EFEX_CMD_FES_FLASH_SET_ON = 0x020A,
    EFEX_CMD_FES_FLASH_SET_OFF = 0x020B,
    EFEX_CMD_FES_FLASH_SIZE_PROBE = 0x020E,
    EFEX_CMD_FES_TOOL_MODE = 0x020F,
    EFEX_CMD_FES_QUERY_SECURE = 0x0230,
    EFEX_CMD_FES_GET_CHIPID = 0x0232
};
```

此外，`includes/efex-protocol.h:227` 定义单次协议数据块上限为 64 KB（`#define EFEX_CODE_MAX_SIZE (64 * 1024)`），超出该长度的读写操作由上层 FEL/FES 模块负责分块。

## 3. 事务收发机制实现

### 3.1 通用读写事务流程

通用 USB 读写事务严格遵循“下发 `AWUC` 请求头 → 批量发送或接收数据载荷 → 读取并校验 `AWUS` 状态包”的三阶段时序，如下图所示。

```mermaid
sequenceDiagram
    participant Host as 主机
    participant USB as USB 协议层
    participant Device as Sunxi 设备

    Host->>USB: 构建 sunxi_usb_request_t (magic="AWUC")
    USB->>Device: Bulk OUT Transfer (请求包)
    USB->>Device: Bulk OUT/IN Transfer (数据载荷)
    Device-->>USB: Bulk IN Transfer (响应包 magic="AWUS")
    USB->>USB: 校验魔数与 status
    USB-->>Host: 返回执行状态
```

请求发送、响应校验及通用读写接口（`src/efex-usb.c:14-97`）实现如下：

```c
int sunxi_send_usb_request(const struct sunxi_efex_ctx_t *ctx,
                           const enum sunxi_efex_usb_request_t type,
                           const size_t length) {
    if (!ctx || !ctx->hdl) return EFEX_ERR_NULL_PTR;

    struct sunxi_usb_request_t req = {
        .magics = SUNXI_USB_REQ_MAGIC_INT,
        .tab = 0x0,
        .data_length = cpu_to_le32(length),
        .cmd_length = SUNXI_EFEX_CMD_LEN,
        .cmd_package[0] = type,
    };
    req.cmd_length = (uint8_t) req.data_length;

    const int ret = sunxi_usb_bulk_send(ctx->hdl, ctx->epout,
                                        (const char *) &req,
                                        sizeof(struct sunxi_usb_request_t));
    return (ret != 0) ? EFEX_ERR_USB_TRANSFER : EFEX_ERR_SUCCESS;
}

int sunxi_read_usb_response(const struct sunxi_efex_ctx_t *ctx) {
    if (!ctx || !ctx->hdl) return EFEX_ERR_NULL_PTR;

    struct sunxi_usb_response_t resp = {0};
    const int ret = sunxi_usb_bulk_recv(ctx->hdl, ctx->epin,
                                        (char *) &resp, sizeof(resp));
    if (ret != 0) return EFEX_ERR_USB_TRANSFER;
    if (strncmp(resp.magic, SUNXI_USB_RSP_MAGIC, 4) != 0) {
        return EFEX_ERR_INVALID_RESPONSE;
    }
    return resp.status;
}

int sunxi_usb_write(const struct sunxi_efex_ctx_t *ctx,
                    const void *buf, const size_t len) {
    if (!ctx || !buf) return EFEX_ERR_NULL_PTR;

    int ret = sunxi_send_usb_request(ctx, AW_USB_WRITE, len);
    if (ret != EFEX_ERR_SUCCESS) return ret;

    if (sunxi_usb_bulk_send(ctx->hdl, ctx->epout, buf, len) != 0) {
        return EFEX_ERR_USB_TRANSFER;
    }
    return (sunxi_read_usb_response(ctx) != 0) ? EFEX_ERR_PROTOCOL : EFEX_ERR_SUCCESS;
}

int sunxi_usb_read(const struct sunxi_efex_ctx_t *ctx,
                   const void *data, const size_t len) {
    if (!ctx || !data) return EFEX_ERR_NULL_PTR;

    int ret = sunxi_send_usb_request(ctx, AW_USB_READ, len);
    if (ret != EFEX_ERR_SUCCESS) return ret;

    if (sunxi_usb_bulk_recv(ctx->hdl, ctx->epin, (char *) data, len) != 0) {
        return EFEX_ERR_USB_TRANSFER;
    }
    return (sunxi_read_usb_response(ctx) != 0) ? EFEX_ERR_PROTOCOL : EFEX_ERR_SUCCESS;
}
```

### 3.2 FES 专用事务函数

`sunxi_usb_fes_xfer`（`src/efex-usb.c:99-149`）面向 FES 模式封装了统一的命令-数据-状态交互：首先校验设备模式为 `DEVICE_MODE_SRV`，随后将最长 12 字节的命令参数拷入 `sunxi_fes_xfer_t.buf` 并通过 Bulk OUT 发送；依据方向枚举 `type`（`FES_XFER_SEND`、`FES_XFER_RECV` 或 `FES_XFER_NONE`）执行可选的数据阶段传输；最终调用 `sunxi_read_usb_response` 确认事务完成：

```c
int sunxi_usb_fes_xfer(const struct sunxi_efex_ctx_t *ctx,
                       const enum sunxi_usb_fes_xfer_type_t type,
                       const uint32_t cmd, const char *request_buf,
                       const ssize_t request_len, const char *buf,
                       const ssize_t len) {
    if (!ctx) return EFEX_ERR_NULL_PTR;
    if (ctx->resp.mode != DEVICE_MODE_SRV) return EFEX_ERR_INVALID_PARAM;

    struct sunxi_fes_xfer_t fes_xfer = {
        .cmd = cpu_to_le16((uint16_t) cmd),
        .tag = 0x0,
        .magics = SUNXI_USB_REQ_MAGIC_INT,
    };
    if (request_len > 0 && (size_t)request_len <= sizeof(fes_xfer.buf)) {
        memcpy(fes_xfer.buf, request_buf, request_len);
    }

    if (sunxi_usb_bulk_send(ctx->hdl, ctx->epout,
                            (const char *) &fes_xfer, sizeof(fes_xfer)) != 0) {
        return EFEX_ERR_USB_TRANSFER;
    }

    if (type == FES_XFER_SEND && len > 0) {
        if (!buf) return EFEX_ERR_NULL_PTR;
        if (sunxi_usb_bulk_send(ctx->hdl, ctx->epout, buf, len) != 0) {
            return EFEX_ERR_USB_TRANSFER;
        }
    } else if (type == FES_XFER_RECV && len > 0) {
        if (!buf) return EFEX_ERR_NULL_PTR;
        if (sunxi_usb_bulk_recv(ctx->hdl, ctx->epin, (char *) buf, len) != 0) {
            return EFEX_ERR_USB_TRANSFER;
        }
    }

    return (sunxi_read_usb_response(ctx) != 0) ? EFEX_ERR_PROTOCOL : EFEX_ERR_SUCCESS;
}
```

## 4. 与底层后端的衔接

上述协议原语仅调用 `usb_layer.c` 暴露的 `sunxi_usb_bulk_send` 与 `sunxi_usb_bulk_recv`，从而与 `libusb_bulk_transfer`（libusb 后端）及 `WinUsb_WritePipe`/`WinUsb_ReadPipe`（WinUSB 后端）完全解耦，保证协议逻辑在全部受支持操作系统上保持一致。
