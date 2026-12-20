---
title: libefex Layered Architecture and Core Data Structures
tags: [Embedded, Allwinner, USB, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-architecture/
---

This article analyzes the layered architecture, core data structures, and submodule responsibilities of `libefex`, a USB flashing and low-level debugging library for Allwinner platforms. `libefex` organizes cross-platform USB bulk transfers, EFEX protocol packetization, FEL memory access, FES flash operations, and target-architecture machine code injection into five loosely coupled abstraction layers, exposing a consistent C interface to command-line tools, test programs, and multi-language bindings.

## 1. Overall Layered Architecture

From top to bottom, `libefex` is divided into the Application layer, API layer, Protocol layer, USB Communication layer, and USB Backend layer, with the bottom layer interfacing with OS-specific USB driver dependencies (`libusb-1.0` and Windows `SetupAPI`/WinUSB). The dependencies across layers are illustrated below.

```mermaid
graph TB
    subgraph Application["Application Layer"]
        A1[CLI Tools]
        A2[Test Programs]
        A3[Rust Bindings]
    end

    subgraph API["API Layer"]
        B1[efex-fel.h<br/>FEL Operations Interface]
        B2[efex-fes.h<br/>FES Operations Interface]
        B3[efex-common.h<br/>Common Interface]
    end

    subgraph Protocol["Protocol Layer"]
        C1[efex-fel.c<br/>FEL Protocol Implementation]
        C2[efex-fes.c<br/>FES Protocol Implementation]
        C3[efex-payloads.c<br/>Payload Dispatcher]
    end

    subgraph USB["USB Communication Layer"]
        D1[efex-usb.c<br/>Request/Response Handling]
        D2[efex-protocol.h<br/>Packet Definitions]
    end

    subgraph Backend["USB Backend Layer"]
        E1[usb_layer.c<br/>Backend Dispatcher]
        E2[usb_layer_libusb.c<br/>libusb Backend]
        E3[usb_layer_winusb.c<br/>WinUSB Backend]
    end

    subgraph External["External Dependencies"]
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

In this layered design, the protocol layer relies solely on the logical read/write primitives exposed by the USB communication layer without awareness of the underlying transport library implementation. Meanwhile, the USB backend layer abstracts away driver differences across operating systems through a unified dispatch interface.

## 2. Core Data Structures

### 2.1 Device Context `sunxi_efex_ctx_t`

Defined in `includes/efex-protocol.h:240-247`, this context structure serves as the state carrier for all public APIs, centrally maintaining the underlying USB handle, backend context, device path, bulk transfer endpoint addresses, and the device response information returned during the handshake phase:

```c
struct sunxi_efex_ctx_t {
    void *hdl;                       // USB device handle
    void *usb_context;               // libusb context
    char *dev_name;                  // Device path/name
    int epout;                       // OUT endpoint address
    int epin;                        // IN endpoint address
    struct sunxi_efex_device_resp_t resp;  // Device response info
};
```

### 2.2 Device Response Structure and Operating Modes

Defined in `includes/efex-protocol.h:229-238`, the device response structure is returned by the target device during protocol initialization and verification, recording the protocol magic `"AWUSBEFEX"`, chip identifier, firmware version, and current operating mode:

```c
struct sunxi_efex_device_resp_t {
    char magic[8];                   // "AWUSBEFEX"
    uint32_t id;                     // Chip ID
    uint32_t firmware;               // Firmware version
    uint16_t mode;                   // Device mode (FEL/FES)
    uint8_t data_flag;               // Data flag
    uint8_t data_length;             // Data length
    uint32_t data_start_address;     // Data start address
    uint8_t reserved[8];             // Reserved fields
};
```

Valid values for the `mode` field are specified by the enumeration `sunxi_verify_device_mode_t` in `includes/efex-protocol.h:97-103`, distinguishing the BootROM-stage FEL mode from the firmware-controlled FES/SRV mode:

```c
enum sunxi_verify_device_mode_t {
    DEVICE_MODE_NULL = 0x0,          // Invalid mode
    DEVICE_MODE_FEL = 0x1,           // FEL mode
    DEVICE_MODE_SRV = 0x2,           // FES/SRV mode
    DEVICE_MODE_UPDATE_COOL = 0x3,   // Cold update mode
    DEVICE_MODE_UPDATE_HOT = 0x4,    // Hot update mode
};
```

## 3. Cross-Layer Interaction Sequence

Taking a FEL memory read request initiated by the application layer as an example, the top-down interaction across layers is illustrated in the sequence diagram below. `efex-fel.c` splits the read length into chunks of at most 64 KB; each chunk is encapsulated by `efex-usb.c` into a protocol request packet carrying the `AWUC` magic, dispatched by `usb_layer.c` to the concrete backend for bulk transfer, and finally returned upward once the data is received.

```mermaid
sequenceDiagram
    participant App as Application
    participant FEL as efex-fel.c
    participant USB as efex-usb.c
    participant Layer as usb_layer.c
    participant Libusb as libusb
    participant Device as USB Device

    App->>FEL: sunxi_efex_fel_read(addr, buf, len)
    FEL->>FEL: Chunking (max 64KB)

    loop Each data chunk
        FEL->>USB: sunxi_send_efex_request(EFEX_CMD_FEL_READ)
        USB->>USB: Build request packet (AWUC magic)
        USB->>Layer: sunxi_usb_bulk_send(request packet)
        Layer->>Libusb: libusb_bulk_transfer(EP_OUT)
        Libusb->>Device: USB bulk transfer
        Device-->>Libusb: Response data
        Libusb-->>Layer: Return data
        Layer-->>USB: sunxi_usb_bulk_recv(response)
        USB-->>FEL: Parse response data
    end

    FEL-->>App: Return read data
```

## 4. Module Responsibilities and Interface Definitions

### 4.1 Common Control and Error Code System (`efex-common.c/h`)

The common module (`includes/efex-common.h:31-96`) handles device scanning, EFEX handshake initialization, generic command request transmission, status reading, and error-code-to-string conversion:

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

The library consistently uses negative integer error codes (defined in `includes/efex-protocol.h:17-59`), partitioned into generic, USB communication, protocol, flash access, verification, and file operation errors to facilitate fault localization by callers:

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

### 4.2 USB Protocol Layer (`efex-usb.c/h`)

The USB protocol layer (`includes/efex-usb.h`) encapsulates upper-layer read/write requests and FES transactions into `AWUC`/`AWUS` packets and performs status validation:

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

### 4.3 FEL and FES Protocol Operations Layer (`efex-fel.c/h`, `efex-fes.c/h`)

The FEL module (`includes/efex-fel.h`) provides direct memory read/write and jump-to-address execution primitives for the BootROM stage; the FES module (`includes/efex-fes.h`) provides high-level flashing interfaces for the firmware runtime stage, including storage type probing as well as flash data upload and download:

```c
/* FEL mode interface */
int sunxi_efex_fel_read(const struct sunxi_efex_ctx_t *ctx,
                        uint32_t addr, char *buf, ssize_t len);
int sunxi_efex_fel_write(const struct sunxi_efex_ctx_t *ctx,
                         uint32_t addr, const char *buf, ssize_t len);
int sunxi_efex_fel_exec(const struct sunxi_efex_ctx_t *ctx,
                        uint32_t addr);

/* FES mode interface */
int sunxi_efex_fes_query_storage(const struct sunxi_efex_ctx_t *ctx,
                                 uint32_t *storage_type);
int sunxi_efex_fes_down(const struct sunxi_efex_ctx_t *ctx,
                        const char *buf, ssize_t len,
                        uint32_t addr, enum sunxi_fes_data_type_t type);
int sunxi_efex_fes_up(const struct sunxi_efex_ctx_t *ctx,
                      const char *buf, ssize_t len,
                      uint32_t addr, enum sunxi_fes_data_type_t type);
```

### 4.4 Architecture-Specific Payload Layer (`efex-payloads.c/h`)

Because the FEL protocol itself supports only bulk memory transfers and code execution without direct 32-bit register read/write commands, the Payload module (`includes/efex-payloads.h`) injects minimal machine code into target SRAM and triggers its execution, providing cross-architecture `readl`/`writel` primitives to upper layers:

```c
int sunxi_efex_fel_payloads_init(enum sunxi_efex_fel_payloads_arch arch);

int sunxi_efex_fel_payloads_readl(const struct sunxi_efex_ctx_t *ctx,
                                  uint32_t addr, uint32_t *val);

int sunxi_efex_fel_payloads_writel(const struct sunxi_efex_ctx_t *ctx,
                                   uint32_t value, uint32_t addr);

struct payloads_ops *sunxi_efex_fel_get_current_payload(void);
```

The current support status for each target processor architecture is summarized below.

| Architecture    | Implementation File  | Support Status    |
| --------------- | -------------------- | ----------------- |
| ARM32 (ARMv7)   | `src/arch/arm.c`     | Fully implemented |
| AARCH64 (ARMv8) | `src/arch/aarch64.c` | To be implemented |
| RISC-V (E907)   | `src/arch/riscv.c`   | Fully implemented |

### 4.5 Cross-Platform USB Backend Layer (`src/usb/*.c`)

The USB backend layer (`includes/usb_layer.h`) abstracts device enumeration, handle initialization, resource cleanup, and raw bulk send/receive operations, and supports explicit runtime switching of the underlying backend implementation:

```c
int sunxi_usb_bulk_send(void *handle, int ep, const char *buf, ssize_t len);
int sunxi_usb_bulk_recv(void *handle, int ep, char *buf, ssize_t len);
int sunxi_scan_usb_device(struct sunxi_efex_ctx_t *ctx);
int sunxi_usb_init(struct sunxi_efex_ctx_t *ctx);
int sunxi_usb_exit(struct sunxi_efex_ctx_t *ctx);
int sunxi_efex_set_usb_backend(enum usb_backend_type backend);
```

## 5. Summary of Public API Surface

External applications typically invoke the library interfaces in the sequence: "device scan and context initialization → execute FEL/FES/Payload operations based on device mode → release USB resources." In addition to the FEL, FES, and Payload functions listed above, the lifecycle management entry points include `sunxi_efex_close(struct sunxi_efex_ctx_t *ctx)` for uniform session teardown. This layered interface layout encapsulates hardware protocol details strictly inside the library, facilitating reuse and extension by higher-level tools such as Rust wrappers or automated production-line flashing utilities.
