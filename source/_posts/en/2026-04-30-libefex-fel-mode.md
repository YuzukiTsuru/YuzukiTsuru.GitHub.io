---
title: 'libefex FEL Mode: Memory Access and Code Execution'
tags: [Embedded, Allwinner, Firmware, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-fel-mode/
---

This article analyzes the implementation of FEL (Firmware Extraction Level) mode in `libefex`. FEL is a low-level recovery and boot subroutine built into the Allwinner SoC BootROM. When a device is in this mode, the host can directly read from and write to on-chip SRAM or initialized external memory over USB, and direct the processor to jump to an arbitrary address to execute machine code. `libefex` abstracts these capabilities into three core operations: memory read (`sunxi_efex_fel_read`), memory write (`sunxi_efex_fel_write`), and code execution (`sunxi_efex_fel_exec`).

## 1. Code Execution Primitive (`sunxi_efex_fel_exec`)

`sunxi_efex_fel_exec` (in `src/efex-fel.c:12-32`) instructs the target processor to jump to a specified physical address to execute loaded code. The function first validates the context pointer and verifies that the device is currently in `DEVICE_MODE_FEL`, then issues the `EFEX_CMD_FEL_EXEC` command and reads the execution status response:

```c
int sunxi_efex_fel_exec(const struct sunxi_efex_ctx_t *ctx,
                        const uint32_t addr) {
    if (!ctx) {
        return EFEX_ERR_NULL_PTR;
    }

    // Verify that the device is in FEL mode
    if (ctx->resp.mode != DEVICE_MODE_FEL) {
        return EFEX_ERR_INVALID_DEVICE_MODE;
    }

    // Send execute command
    int ret = sunxi_send_efex_request(ctx, EFEX_CMD_FEL_EXEC, addr, 0);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // Read execution status
    ret = sunxi_read_efex_status(ctx);
    if (ret < 0) {
        return ret;
    }

    return EFEX_ERR_SUCCESS;
}
```

Its control flow and error return paths are shown below.

```mermaid
flowchart TD
    A[sunxi_efex_fel_exec] --> B{ctx valid?}

    B -->|No| C[Return NULL_PTR]

    B -->|Yes| D{mode == FEL?}

    D -->|No| E[Return INVALID_DEVICE_MODE]

    D -->|Yes| F[Send FEL_EXEC command]

    F --> G[sunxi_send_efex_request<br/>cmd=0x0102 addr=target address]

    G --> H{Request succeeded?}

    H -->|No| I[Return USB_TRANSFER error]

    H -->|Yes| J[Read execution status]

    J --> K[sunxi_read_efex_status]

    K --> L{Status OK?}

    L -->|No| M[Return error status]

    L -->|Yes| N[Return SUCCESS]
```

## 2. Memory Read and Chunked Transfer Mechanism

Constrained by the internal buffer capacity of the BootROM and per-transaction USB limits, FEL memory access cannot transfer arbitrarily large blocks in a single operation and is instead chunked at an upper limit of `EFEX_CODE_MAX_SIZE` (64 KB).

### 2.1 Single-Chunk Read Transaction

The internal helper `sunxi_efex_fel_read_data` (`src/efex-fel.c:34-52`) implements the complete three-phase protocol exchange for a single data chunk: sending the `EFEX_CMD_FEL_READ` request header, receiving the specified payload length, and reading the device-returned status packet for confirmation:

```c
static inline int sunxi_efex_fel_read_data(
        const struct sunxi_efex_ctx_t *ctx,
        const uint32_t addr,
        const char *buf,
        const ssize_t size) {
    int ret = 0;

    // 1. Send read request
    ret = sunxi_send_efex_request(ctx, EFEX_CMD_FEL_READ, addr, size);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // 2. Receive read data
    ret = sunxi_usb_read(ctx, (void *) buf, size);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // 3. Read status confirmation
    ret = sunxi_read_efex_status(ctx);
    if (ret < 0) {
        return ret;
    }

    return EFEX_ERR_SUCCESS;
}
```

The sequence diagram for a single-chunk read is shown below.

```mermaid
sequenceDiagram
    participant API as sunxi_efex_fel_read_data
    participant USB as USB Protocol Layer
    participant Device as Sunxi Device

    API->>USB: sunxi_send_efex_request(FEL_READ, addr, size)
    USB->>Device: Send read command packet

    Device-->>USB: Prepare data
    USB->>API: sunxi_usb_read(buf, size)
    USB->>Device: Bulk IN transfer
    Device-->>USB: Return data
    USB-->>API: Write data into buf

    API->>USB: sunxi_read_efex_status
    USB->>Device: Read status
    Device-->>USB: Status response
    USB-->>API: Return status value

    API-->>API: Check status and return result
```

### 2.2 Chunked Loop Control

After completing parameter and mode checks, the public interface `sunxi_efex_fel_read` (`src/efex-fel.c:74-100`) invokes `sunxi_efex_fel_read_data` in a loop with a step size of `min(len, 64 KB)`, advancing the target address, host buffer pointer, and remaining byte count in lockstep:

```c
int sunxi_efex_fel_read(const struct sunxi_efex_ctx_t *ctx,
                        uint32_t addr, char *buf, ssize_t len) {
    if (!ctx || !buf) {
        return EFEX_ERR_NULL_PTR;
    }

    // Check device mode
    if (ctx->resp.mode != DEVICE_MODE_FEL) {
        return EFEX_ERR_INVALID_DEVICE_MODE;
    }

    if (len <= 0) {
        return EFEX_ERR_INVALID_PARAM;
    }

    int ret = EFEX_ERR_SUCCESS;

    // Chunked read loop
    while (len > 0) {
        // Compute current transfer size (max 64KB)
        const uint32_t n = len > EFEX_CODE_MAX_SIZE
                          ? EFEX_CODE_MAX_SIZE
                          : (uint32_t) len;

        // Perform single read
        ret = sunxi_efex_fel_read_data(ctx, addr, buf, n);
        if (ret < 0)
            return ret;

        // Advance address and buffer pointer
        addr += n;
        buf += n;
        len -= n;
    }

    return ret;
}
```

## 3. Memory Write and Callback-Enabled Interfaces

Memory writes share a symmetric three-phase structure with memory reads. The internal helper `sunxi_efex_fel_write_data` (`src/efex-fel.c:54-72`) sequentially sends the `EFEX_CMD_FEL_WRITE` request, transmits the data payload, and reads the status confirmation; the public interface `sunxi_efex_fel_write` (`src/efex-fel.c:102-128`) likewise runs a chunked write loop capped at 64 KB:

```c
static inline int sunxi_efex_fel_write_data(
        const struct sunxi_efex_ctx_t *ctx,
        const uint32_t addr,
        const char *buf,
        const ssize_t size) {
    int ret = 0;

    // 1. Send write request
    ret = sunxi_send_efex_request(ctx, EFEX_CMD_FEL_WRITE, addr, size);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // 2. Send data to write
    ret = sunxi_usb_write(ctx, buf, size);
    if (ret != EFEX_ERR_SUCCESS) {
        return ret;
    }

    // 3. Read status confirmation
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

    // Check device mode
    if (ctx->resp.mode != DEVICE_MODE_FEL) {
        return EFEX_ERR_INVALID_DEVICE_MODE;
    }

    if (len <= 0) {
        return EFEX_ERR_INVALID_PARAM;
    }

    int ret = EFEX_ERR_SUCCESS;

    // Chunked write loop
    while (len > 0) {
        // Compute current transfer size (max 64KB)
        const uint32_t n = len > EFEX_CODE_MAX_SIZE
                          ? EFEX_CODE_MAX_SIZE
                          : (uint32_t) len;

        // Perform single write
        ret = sunxi_efex_fel_write_data(ctx, addr, buf, n);
        if (ret < 0)
            return ret;

        // Advance address and buffer pointer
        addr += n;
        buf += n;
        len -= n;
    }

    return ret;
}
```

The control flow for chunked writes is illustrated below.

```mermaid
flowchart TD
    A[sunxi_efex_fel_write] --> B{Parameter check}

    B -->|ctx/buf is NULL| C[Return NULL_PTR]
    B -->|len <= 0| D[Return INVALID_PARAM]
    B -->|mode != FEL| E[Return INVALID_DEVICE_MODE]

    B -->|Checks passed| F[Enter chunk loop]

    F --> G{len > 0?}

    G -->|No| H[Return SUCCESS]

    G -->|Yes| I[Compute chunk size n<br/>min len, 64KB]

    I --> J[sunxi_efex_fel_write_data]

    J --> K[Send FEL_WRITE command<br/>addr + size]

    K --> L[Send data chunk to device]

    L --> M[Read status confirmation]

    M --> N{Status OK?}

    N -->|No| O[Return error]

    N -->|Yes| P[Update pointers<br/>addr += n<br/>buf += n<br/>len -= n]

    P --> G
```

For large image transfer scenarios, the module additionally provides progress-callback variants `sunxi_efex_fel_read_cb` and `sunxi_efex_fel_write_cb` (`src/efex-fel.c:130-192`), reporting the number of bytes transferred to the caller after each 64 KB chunk completes:

```c
int sunxi_efex_fel_read_cb(const struct sunxi_efex_ctx_t *ctx,
                           uint32_t addr, const char *buf, ssize_t len,
                           void (*callback)(ssize_t done)) {
    // ... initialization checks ...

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
    // ... initialization checks ...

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

## 4. Low-Level Request Packetization and Status Reading

FEL operations rely on two foundational primitives in the common module (`src/efex-common.c:13-45`). `sunxi_send_efex_request` converts the command type, target address, and transfer length to little-endian order and sends them packed in `sunxi_efex_request_t`; `sunxi_read_efex_status` receives `sunxi_efex_response_t` and returns the device execution status field:

```c
int sunxi_send_efex_request(const struct sunxi_efex_ctx_t *ctx,
                            const enum sunxi_efex_cmd_t type,
                            const uint32_t addr,
                            const uint32_t length) {
    if (!ctx) {
        return EFEX_ERR_NULL_PTR;
    }

    // Build EFEX request structure
    const struct sunxi_efex_request_t req = {
        .cmd = cpu_to_le16(type),      // Command type
        .tag = 0x0,                    // Tag
        .address = cpu_to_le32(addr),  // Target address
        .len = cpu_to_le32(length),    // Data length
    };

    // Send request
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

    // Read response status
    const struct sunxi_efex_response_t resp = {0};
    const int ret = sunxi_usb_read(ctx, &resp, sizeof(resp));
    if (ret != 0) {
        return EFEX_ERR_USB_TRANSFER;
    }

    return resp.status;
}
```

Combining the memory read/write and code execution primitives enables composite host operations such as remote register reads (payload injection): the host first writes short machine code and the target address via `fel_write`, invokes `fel_exec` to trigger the device-side read and result write-back, and finally retrieves the return value with `fel_read`, as illustrated below.

```mermaid
sequenceDiagram
    participant Host as Host
    participant Memory as Device Memory
    participant CPU as Device CPU

    Note over Host,CPU: readl operation example

    Host->>Memory: sunxi_efex_fel_write(addr, payload_code)
    Host->>Memory: sunxi_efex_fel_write(addr+offset, target_addr)

    Host->>CPU: sunxi_efex_fel_exec(addr)
    CPU->>Memory: Payload executes: read value from target_addr
    Memory->>CPU: Return read value
    CPU->>Memory: Payload writes value to result_addr

    Host->>Memory: sunxi_efex_fel_read(result_addr, &value)
    Memory-->>Host: Return register value
```

## 5. Usage Example

An example covering device scanning, initialization, FEL memory access, and progress-callback writes across the full lifecycle is shown below:

```c
#include <libefex.h>

void progress_callback(ssize_t done) {
    printf("Transferred %zd bytes\n", done);
}

int main() {
    struct sunxi_efex_ctx_t ctx = {0};

    // 1. Scan and connect to device
    int ret = sunxi_scan_usb_device(&ctx);
    if (ret != EFEX_ERR_SUCCESS) {
        printf("Device not found: %s\n", sunxi_efex_strerror(ret));
        return -1;
    }

    // 2. Initialize USB and EFEX protocol
    if ((ret = sunxi_usb_init(&ctx)) != EFEX_ERR_SUCCESS ||
        (ret = sunxi_efex_init(&ctx)) != EFEX_ERR_SUCCESS) {
        printf("Init failed: %s\n", sunxi_efex_strerror(ret));
        return -1;
    }

    printf("Device mode: %s, Chip ID: 0x%08x\n",
           sunxi_efex_get_device_mode_str(&ctx), ctx.resp.id);

    // 3. Memory read/write and code execution
    char buf[1024];
    ret = sunxi_efex_fel_read(&ctx, 0x40000000, buf, sizeof(buf));

    char data[] = {0x01, 0x02, 0x03, 0x04};
    ret = sunxi_efex_fel_write(&ctx, 0x40010000, data, sizeof(data));
    ret = sunxi_efex_fel_exec(&ctx, 0x40010000);

    // 4. Large block write with progress callback
    static char large_data[1024 * 1024];
    ret = sunxi_efex_fel_write_cb(&ctx, 0x40000000, large_data,
                                  sizeof(large_data), progress_callback);

    sunxi_usb_exit(&ctx);
    return ret;
}
```
