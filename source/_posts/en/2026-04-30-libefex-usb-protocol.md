---
title: 'libefex USB Communication Protocol: Frame Structure and Transaction Flow'
tags: [Embedded, Allwinner, USB, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-usb-protocol/
---

This article analyzes the frame formats, command encoding scheme, and transaction implementation of the low-level USB protocol layer in libefex. All communication between libefex and Allwinner SoCs is built on USB Bulk Transfers. The protocol layer (`src/efex-usb.c` and `includes/efex-protocol.h`) defines a three-phase request-data-status transaction model anchored by the `AWUC` and `AWUS` magic numbers, providing a reliable byte-stream encapsulation for upper-layer FEL memory operations and FES flash programming.

## 1. Protocol Data Frame Structures

The protocol layer uses packed structures (`EFEX_PACKED`) to map directly onto wire bytes, eliminating compiler- and platform-dependent padding discrepancies.

### 1.1 USB Transfer Request Header and Status Response Packet

Each generic USB read/write transaction starts with `sunxi_usb_request_t` (`includes/efex-protocol.h:115-127`), carrying the 4-byte magic `"AWUC"` (Allwinner USB Command), a transaction tag, a data length, and a 16-byte embedded command packet. Upon completion, the device returns `sunxi_usb_response_t` (`includes/efex-protocol.h:130-141`), containing the `"AWUS"` (Allwinner USB Status) magic, a matching tag, the residual byte count, and a status code:

```c
EFEX_PACKED_BEGIN
struct sunxi_usb_request_t {
    union {
        char magic[4];           // "AWUC" (Allwinner USB Command)
        uint32_t magics;
    };
    uint32_t tab;                // Tag / sequence number
    uint32_t data_length;        // Data length
    uint16_t resvered1;          // Reserved
    uint8_t resvered2;           // Reserved
    uint8_t cmd_length;          // Command length
    uint8_t cmd_package[16];     // Command packet
} EFEX_PACKED;
EFEX_PACKED_END

EFEX_PACKED_BEGIN
struct sunxi_usb_response_t {
    union {
        char magic[4];           // "AWUS" (Allwinner USB Status)
        uint32_t magics;
    };
    uint32_t tag;                // Tag (matches request)
    uint32_t residue;            // Residual data
    uint8_t status;              // Operation status code
} EFEX_PACKED;
EFEX_PACKED_END
```

### 1.2 EFEX Command Packet and FES Transfer Packet

Upper-layer FEL command payloads use the 16-byte `sunxi_efex_request_t` (`includes/efex-protocol.h:143-151`), which encodes the command ID, tag, 32-bit target address, length, and flags. FES-mode transactions use the 20-byte `sunxi_fes_xfer_t` (`includes/efex-protocol.h:214-224`), carrying a 12-byte parameter buffer alongside the `AWUC` magic inside the structure itself:

```c
EFEX_PACKED_BEGIN
struct sunxi_efex_request_t {
    uint16_t cmd;       // Command type
    uint16_t tag;       // Tag
    uint32_t address;   // Memory address
    uint32_t len;       // Data length
    uint32_t flags;     // Flags
} EFEX_PACKED;
EFEX_PACKED_END

EFEX_PACKED_BEGIN
struct sunxi_fes_xfer_t {
    uint16_t cmd;       // Command type
    uint16_t tag;       // Tag
    char buf[12];       // Parameter buffer
    union {
        char magic[4];  // Magic number
        uint32_t magics;
    };
} EFEX_PACKED;
EFEX_PACKED_END
```

## 2. Command Code Definitions

EFEX protocol command codes (`includes/efex-protocol.h:62-95`) are partitioned by their high byte into common handshake commands (`0x00xx`), FEL memory operation commands (`0x01xx`), and FES flash programming commands (`0x02xx`):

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

In addition, `includes/efex-protocol.h:227` caps each protocol data block at 64 KB (`#define EFEX_CODE_MAX_SIZE (64 * 1024)`). Reads and writes exceeding this limit are chunked by the upper-layer FEL/FES modules.

## 3. Transaction Mechanism Implementation

### 3.1 Generic Read/Write Transaction Flow

Generic USB read and write transactions follow a strict three-phase sequence: issue the `AWUC` request header, bulk-send or bulk-receive the data payload, and read and validate the `AWUS` status packet, as shown below.

```mermaid
sequenceDiagram
    participant Host as Host
    participant USB as USB Protocol Layer
    participant Device as Sunxi Device

    Host->>USB: Build sunxi_usb_request_t (magic="AWUC")
    USB->>Device: Bulk OUT Transfer (Request Packet)
    USB->>Device: Bulk OUT/IN Transfer (Data Payload)
    Device-->>USB: Bulk IN Transfer (Response Packet magic="AWUS")
    USB->>USB: Verify magic and status
    USB-->>Host: Return execution status
```

Request transmission, response validation, and generic read/write interfaces (`src/efex-usb.c:14-97`) are implemented as follows:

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

### 3.2 FES-Specific Transaction Function

`sunxi_usb_fes_xfer` (`src/efex-usb.c:99-149`) encapsulates unified command-data-status interaction for FES mode. It first verifies that the device mode is `DEVICE_MODE_SRV`, then copies up to 12 bytes of command parameters into `sunxi_fes_xfer_t.buf` and sends it via Bulk OUT. Depending on the direction enum `type` (`FES_XFER_SEND`, `FES_XFER_RECV`, or `FES_XFER_NONE`), it performs an optional data-stage transfer, and finally calls `sunxi_read_usb_response` to confirm transaction completion:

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

## 4. Integration with Underlying Backends

These protocol primitives only invoke `sunxi_usb_bulk_send` and `sunxi_usb_bulk_recv` exposed by `usb_layer.c`. As a result, the protocol logic remains completely decoupled from `libusb_bulk_transfer` (the libusb backend) and `WinUsb_WritePipe`/`WinUsb_ReadPipe` (the WinUSB backend), ensuring consistent behavior across all supported operating systems.
