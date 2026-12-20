---
title: 'libefex FES Mode Operations and Flash Data Transfer Mechanism'
tags: [Embedded, Allwinner, Firmware, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-fes-mode/
---

This article analyzes the protocol interactions, flash read/write transfers, and integrity verification mechanisms of FES (Firmware Extraction Stage) mode in `libefex`. Unlike FEL mode, which executes inside the SoC BootROM, FES mode requires first loading and running dedicated boot firmware during the FEL stage (typically the U-Boot FES component). Once this firmware takes over USB communication, it exposes high-level interfaces to the host for storage medium probing, bulk partition flashing, CRC verification, and system reset.

## 1. FES Mode Characteristics and Preconditions

The differences in execution environment and capability boundaries between FEL mode and FES mode are summarized below.

| Characteristic   | FEL Mode            | FES Mode                               |
| ---------------- | ------------------- | -------------------------------------- |
| Device State     | On-chip BootROM     | Loaded and running FES firmware        |
| Memory Access    | Direct physical R/W | Proxied through firmware protocol      |
| Flash Operations | Not supported       | Full support (NAND/SPI/SD/MMC)         |
| Code Execution   | Direct jump         | Dispatched through firmware interfaces |

Before executing any FES transfer, the underlying function `sunxi_usb_fes_xfer` (`src/efex-usb.c:106-108`) verifies that the device context is in the `DEVICE_MODE_SRV` state, returning `EFEX_ERR_INVALID_PARAM` otherwise:

```c
// Mode check in the FES transfer function
if (ctx->resp.mode != DEVICE_MODE_SRV) {
    return EFEX_ERR_INVALID_PARAM;
}
```

## 2. Device and Storage Medium Query Interfaces

All query and control commands in FES mode are uniformly dispatched through `sunxi_usb_fes_xfer`. Taking the storage type query `sunxi_efex_fes_query_storage` (`src/efex-fes.c:13-16`) as an example, it sends `EFEX_CMD_FES_QUERY_STORAGE` (`0x0209`) to the device and receives a 4-byte storage medium enumeration value:

```c
int sunxi_efex_fes_query_storage(const struct sunxi_efex_ctx_t *ctx,
                                  uint32_t *storage_type) {
    return sunxi_usb_fes_xfer(ctx, FES_XFER_RECV,
                              EFEX_CMD_FES_QUERY_STORAGE,
                              NULL, 0,
                              (char *) storage_type,
                              sizeof(uint32_t));
}
```

Its protocol interaction sequence is shown below.

```mermaid
sequenceDiagram
    participant API as sunxi_efex_fes_query_storage
    participant USB as sunxi_usb_fes_xfer
    participant Device as FES Firmware

    API->>USB: Call fes_xfer(FES_XFER_RECV)
    USB->>Device: Send QUERY_STORAGE command
    USB->>Device: cmd=0x0209, magic=AWUC

    Device->>Device: Detect storage type

    Device-->>USB: Return storage type value
    USB-->>API: Receive 4-byte response

    API-->>API: Return storage_type
```

The same file (`src/efex-fes.c:18-39`) also implements interfaces for secure boot status querying, flash capacity probing, flash power/access switching, and reading the 129-byte chip unique identifier:

```c
// Query secure status
int sunxi_efex_fes_query_secure(const struct sunxi_efex_ctx_t *ctx,
                                 uint32_t *secure_type) {
    return sunxi_usb_fes_xfer(ctx, FES_XFER_RECV,
                              EFEX_CMD_FES_QUERY_SECURE,
                              NULL, 0,
                              (char *) secure_type,
                              sizeof(uint32_t));
}

// Probe flash size
int sunxi_efex_fes_probe_flash_size(const struct sunxi_efex_ctx_t *ctx,
                                     uint32_t *flash_size) {
    return sunxi_usb_fes_xfer(ctx, FES_XFER_RECV,
                              EFEX_CMD_FES_FLASH_SIZE_PROBE,
                              NULL, 0,
                              (char *) flash_size,
                              sizeof(uint32_t));
}

// Set flash on/off
int sunxi_efex_fes_flash_set_onoff(const struct sunxi_efex_ctx_t *ctx,
                                   const uint32_t *storage_type,
                                   const uint32_t on_off) {
    const struct sunxi_fes_flash_t fes_flash = {
        .flash_type = cpu_to_le32(*storage_type),
    };

    const enum sunxi_efex_cmd_t cmd = on_off
        ? EFEX_CMD_FES_FLASH_SET_ON
        : EFEX_CMD_FES_FLASH_SET_OFF;

    return sunxi_usb_fes_xfer(ctx, FES_XFER_NONE, cmd,
                              (const char *) &fes_flash,
                              sizeof(fes_flash),
                              NULL, 0);
}

// Get chip ID
int sunxi_efex_fes_get_chipid(const struct sunxi_efex_ctx_t *ctx,
                               const char *chip_id) {
    return sunxi_usb_fes_xfer(ctx, FES_XFER_RECV,
                              EFEX_CMD_FES_GET_CHIPID,
                              NULL, 0,
                              chip_id, 129);
}
```

## 3. Flash Data Upload and Download Implementation

The FES block transfer request header is described by the packed structure `sunxi_fes_trans_t` (`includes/efex-protocol.h:175-181`), containing the target address `addr`, per-transfer length `len`, and combined `flags` (encoding both the data type and the end-of-transfer completion tag):

```c
EFEX_PACKED_BEGIN
struct sunxi_fes_trans_t {
    uint32_t addr;     // Target address
    uint32_t len;      // Data length
    uint32_t flags;    // Transfer flags (data type + finish tag)
} EFEX_PACKED;
EFEX_PACKED_END
```

Data download (`sunxi_efex_fes_down`) and upload (`sunxi_efex_fes_up`) share the same internal implementation `sunxi_efex_fes_up_down` (`src/efex-fes.c:41-101`). This function splits payload data into chunks capped at 64 KB (`EFEX_CODE_MAX_SIZE`); when processing the final chunk (`remain_data == 0`), it sets `SUNXI_EFEX_TRANS_FINISH_TAG` in `flags` to notify the firmware to commit the write. Note the address increment rule: if the data type flag matches `SUNXI_EFEX_DATA_TYPE_MASK` (such as DRAM or logical data types), the address increments by byte length; otherwise, it increments by the number of 512-byte sectors (`length / 512`):

```c
static int sunxi_efex_fes_up_down(const struct sunxi_efex_ctx_t *ctx,
                                  const char *buf, const ssize_t len,
                                  const uint32_t addr,
                                  const enum sunxi_fes_data_type_t type,
                                  const enum sunxi_efex_cmd_t cmd) {
    if (!ctx || !buf) {
        return EFEX_ERR_NULL_PTR;
    }

    int ret = EFEX_ERR_SUCCESS;
    if (len <= 0) {
        return EFEX_ERR_INVALID_PARAM;
    }

    uint32_t remain_data = (uint32_t) len;
    const char *buff_ptr = (char *) buf;
    uint32_t addr_cur = addr;
    enum sunxi_fes_data_type_t current_type = type;
    const bool is_data_type = (type & SUNXI_EFEX_DATA_TYPE_MASK) != 0;

    while (remain_data > 0) {
        // Compute current transfer length (max 64KB)
        const uint32_t length = (remain_data > EFEX_CODE_MAX_SIZE)
                               ? EFEX_CODE_MAX_SIZE
                               : remain_data;
        remain_data -= length;

        // Add finish tag if this is the final chunk
        if (remain_data == 0) {
            current_type |= SUNXI_EFEX_TRANS_FINISH_TAG;
        }

        // Build transfer structure
        const struct sunxi_fes_trans_t trans = {
            .addr = addr_cur,
            .len = length,
            .flags = current_type,
        };

        // Determine transfer direction from command type
        const enum sunxi_usb_fes_xfer_type_t xfer_type =
            (cmd == EFEX_CMD_FES_DOWN) ? FES_XFER_SEND : FES_XFER_RECV;

        // Perform USB transfer
        ret = sunxi_usb_fes_xfer(ctx, xfer_type, cmd,
                                 (const char *) &trans, sizeof(trans),
                                 buff_ptr, length);

        // Advance address according to data type
        addr_cur += is_data_type ? length : (length / 512);
        buff_ptr += length;

        if (ret != EFEX_ERR_SUCCESS) {
            return ret;
        }
    }

    return EFEX_ERR_SUCCESS;
}

int sunxi_efex_fes_down(const struct sunxi_efex_ctx_t *ctx,
                        const char *buf, const ssize_t len,
                        const uint32_t addr,
                        const enum sunxi_fes_data_type_t type) {
    return sunxi_efex_fes_up_down(ctx, buf, len, addr, type,
                                  EFEX_CMD_FES_DOWN);
}

int sunxi_efex_fes_up(const struct sunxi_efex_ctx_t *ctx,
                      const char *buf, const ssize_t len,
                      const uint32_t addr,
                      const enum sunxi_fes_data_type_t type) {
    return sunxi_efex_fes_up_down(ctx, buf, len, addr, type,
                                  EFEX_CMD_FES_UP);
}
```

The iterative interaction sequence for chunked transfers is shown below.

```mermaid
sequenceDiagram
    participant API as sunxi_efex_fes_up_down
    participant Iter as Chunk Iteration
    participant USB as sunxi_usb_fes_xfer
    participant Device as FES Firmware

    API->>API: Parameter check
    API->>API: Initialize remain_data, addr_cur

    API->>Iter: Enter while loop

    loop Each data chunk
        Iter->>Iter: Compute chunk length (max 64KB)
        Iter->>Iter: remain_data -= length

        Iter->>Iter: Final chunk?
        Iter->>Iter: Add FINISH_TAG

        Iter->>Iter: Build trans struct<br/>addr, len, flags

        Iter->>USB: sunxi_usb_fes_xfer
        USB->>Device: Send trans struct
        USB->>Device: Send/receive data chunk

        Device-->>USB: Status response
        USB-->>Iter: Return result

        Iter->>Iter: Update addr_cur, buff_ptr
        Iter->>Iter: Check for error?
    end

    Iter-->>API: Loop completed
    API-->>API: Return SUCCESS
```

## 4. Flashing Verification and Tool Mode Switching

### 4.1 CRC Verification Protocol

After data writing finishes, the host can query the verification result computed on the firmware side either by address range and length (`EFEX_CMD_FES_VERIFY_VALUE`) or by status tag (`EFEX_CMD_FES_VERIFY_STATUS`). The corresponding request and response structures are defined in `includes/efex-protocol.h:184-204`, with their implementations in `src/efex-fes.c:103-133`:

```c
EFEX_PACKED_BEGIN
struct sunxi_fes_verify_value_t {
    uint32_t addr;
    uint64_t size;
} EFEX_PACKED;
EFEX_PACKED_END

EFEX_PACKED_BEGIN
struct sunxi_fes_verify_status_t {
    uint32_t addr;
    uint32_t size;
    uint32_t tag;
} EFEX_PACKED;
EFEX_PACKED_END

EFEX_PACKED_BEGIN
struct sunxi_fes_verify_resp_t {
    uint32_t flag;
    int32_t fes_crc;
    int32_t media_crc;
} EFEX_PACKED;
EFEX_PACKED_END

int sunxi_efex_fes_verify_value(const struct sunxi_efex_ctx_t *ctx,
                                const uint32_t addr, const uint64_t size,
                                const struct sunxi_fes_verify_resp_t *buf) {
    const struct sunxi_fes_verify_value_t verify_value = {
        .addr = cpu_to_le32(addr),
        .size = cpu_to_le64(size),
    };

    return sunxi_usb_fes_xfer(ctx, FES_XFER_RECV,
                              EFEX_CMD_FES_VERIFY_VALUE,
                              (const char *) &verify_value,
                              sizeof(verify_value),
                              (const char *) buf,
                              sizeof(struct sunxi_fes_verify_resp_t));
}

int sunxi_efex_fes_verify_status(const struct sunxi_efex_ctx_t *ctx,
                                 const uint32_t tag,
                                 const struct sunxi_fes_verify_resp_t *buf) {
    const struct sunxi_fes_verify_status_t verify_status = {
        .addr = 0x0,
        .size = 0x0,
        .tag = cpu_to_le32(tag),
    };

    return sunxi_usb_fes_xfer(ctx, FES_XFER_RECV,
                              EFEX_CMD_FES_VERIFY_STATUS,
                              (const char *) &verify_status,
                              sizeof(verify_status),
                              (const char *) buf,
                              sizeof(struct sunxi_fes_verify_resp_t));
}
```

### 4.2 Tool Mode Switching

At the end of the flashing workflow, `sunxi_efex_fes_tool_mode` (`src/efex-fes.c:135-144`) instructs the firmware to transition to the target mode (such as reboot, power-off, or direct system boot), with mode enumerations defined in `includes/efex-protocol.h:105-111`:

```c
enum sunxi_fes_tool_mode_t {
    TOOL_MODE_NORMAL = 0x1,    // Normal mode
    TOOL_MODE_REBOOT = 0x2,    // Reboot
    TOOL_MODE_POWEROFF = 0x3,  // Power off
    TOOL_MODE_REUPDATE = 0x4,  // Re-update
    TOOL_MODE_BOOT = 0x5,      // Boot system
};

int sunxi_efex_fes_tool_mode(const struct sunxi_efex_ctx_t *ctx,
                             const enum sunxi_fes_tool_mode_t tool_mode,
                             const enum sunxi_fes_tool_mode_t next_mode) {
    const struct sunxi_fes_set_tool_mode_t fes_tool_mode = {
        .tool_mode = cpu_to_le32(tool_mode),
        .next_mode = cpu_to_le32(next_mode),
        .reserved = 0x0,
    };

    return sunxi_usb_fes_xfer(ctx, FES_XFER_NONE,
                              EFEX_CMD_FES_TOOL_MODE,
                              (const char *) &fes_tool_mode,
                              sizeof(fes_tool_mode),
                              NULL, 0);
}
```

## 5. Usage Example

The example below demonstrates a typical FES-mode workflow covering storage medium probing, flash image download, and device reboot:

```c
#include <libefex.h>

void fes_workflow_example(struct sunxi_efex_ctx_t *ctx,
                          const char *firmware_data, size_t len) {
    uint32_t storage_type = 0, flash_size = 0;
    char chip_id[129] = {0};

    if (sunxi_efex_fes_query_storage(ctx, &storage_type) == EFEX_ERR_SUCCESS) {
        printf("Storage type: %u (1=NAND, 2=SPI, 3=SDC)\n", storage_type);
    }
    if (sunxi_efex_fes_probe_flash_size(ctx, &flash_size) == EFEX_ERR_SUCCESS) {
        printf("Flash size: %u MB\n", flash_size / (1024 * 1024));
    }
    if (sunxi_efex_fes_get_chipid(ctx, chip_id) == EFEX_ERR_SUCCESS) {
        printf("Chip ID: %s\n", chip_id);
    }

    int ret = sunxi_efex_fes_down(ctx, firmware_data, (ssize_t) len,
                                  0x00000000, SUNXI_EFEX_DATA_TYPE_DATA);
    if (ret != EFEX_ERR_SUCCESS) {
        printf("Download failed: %s\n", sunxi_efex_strerror(ret));
        return;
    }

    sunxi_efex_fes_tool_mode(ctx, TOOL_MODE_REBOOT, TOOL_MODE_NORMAL);
}
```
