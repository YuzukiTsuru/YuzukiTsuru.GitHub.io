---
title: Cross-Platform USB Backend Abstraction and Implementation in libefex
tags: [Embedded, USB, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-usb-backend/
---

This article describes the design and implementation of the cross-platform USB backend abstraction layer in libefex. To support Linux, macOS, and Windows simultaneously, libefex decouples the protocol layer from underlying platform drivers through a unified operations table, `usb_backend_ops`. Linux and macOS default to `libusb`, while Windows supports both native `WinUSB` (via SetupAPI enumeration) and an optional `libusb` backend, with runtime switching between them.

## 1. Backend Abstraction Architecture and Dispatch Mechanism

The USB backend layer sits between the protocol layer (`efex-usb.c`) and platform-specific drivers. A unified dispatch module, `usb_layer.c`, routes calls to the concrete operations table based on the compilation target and runtime configuration, as illustrated below.

```mermaid
graph TB
    subgraph Application["Application Layer"]
        A1[libefex API]
    end

    subgraph Abstraction["Abstraction Layer - usb_layer.c"]
        B1[Backend Interface Definition]
        B2[Platform Detection]
        B3[Backend Dispatch]
    end

    subgraph Libusb["libusb Backend"]
        C1[Linux Implementation]
        C2[macOS Implementation]
        C3["Windows Implementation (Optional)"]
    end

    subgraph WinUSB["WinUSB Backend"]
        D1[SetupAPI Device Enumeration]
        D2[WinUSB Driver Interface]
    end

    A1 --> B1
    B1 --> B2
    B2 --> B3

    B3 -->|Linux/macOS| C1
    B3 -->|Linux/macOS| C2
    B3 -->|Windows + libusb| C3
    B3 -->|Windows + WinUSB| D1
    B3 -->|Windows + WinUSB| D2
```

The backend interface contract is defined in `includes/usb_layer.h`, covering bulk transfers, single/multi-device scanning, hotplug snapshots, and lifecycle management:

```c
enum usb_backend_type {
    USB_BACKEND_AUTO = 0,    // Auto-select
    USB_BACKEND_LIBUSB = 1,  // Force libusb
    USB_BACKEND_WINUSB = 2,  // Force WinUSB (Windows only)
};

struct usb_backend_ops {
    int (*bulk_send)(void *handle, int ep, const char *buf, ssize_t len);
    int (*bulk_recv)(void *handle, int ep, char *buf, ssize_t len);

    int (*scan_device)(struct sunxi_efex_ctx_t *ctx);
    int (*scan_device_at)(struct sunxi_efex_ctx_t *ctx, uint8_t bus, uint8_t port);
    int (*scan_devices)(struct sunxi_scanned_device_t **devices, size_t *count);

    int (*hotplug_snapshot)(struct sunxi_hotplug_device_t **devices, size_t *count);

    int (*init)(struct sunxi_efex_ctx_t *ctx);
    int (*exit)(struct sunxi_efex_ctx_t *ctx);
};
```

The dispatcher in `src/usb/usb_layer.c` maintains a static variable `current_backend` (initialized to `USB_BACKEND_AUTO`). On non-Windows platforms, `get_backend_ops()` always returns `&usb_libusb_ops`. On Windows, it returns the `libusb` backend only when `USB_BACKEND_LIBUSB` is explicitly selected, and defaults to `&usb_winusb_ops` otherwise. All public USB wrapper functions dispatch through this operations table and return `EFEX_ERR_NOT_SUPPORT` if the corresponding function pointer is null:

```c
static enum usb_backend_type current_backend = USB_BACKEND_AUTO;

extern const struct usb_backend_ops usb_libusb_ops;
extern const struct usb_backend_ops usb_winusb_ops;

static const struct usb_backend_ops *get_backend_ops(void) {
#ifdef _WIN32
    if (current_backend == USB_BACKEND_LIBUSB) {
        return &usb_libusb_ops;
    } else {
        return &usb_winusb_ops;
    }
#else
    return &usb_libusb_ops;
#endif
}

int sunxi_usb_bulk_send(void *handle, int ep, const char *buf, ssize_t len) {
    const struct usb_backend_ops *ops = get_backend_ops();
    if (!ops || !ops->bulk_send) return EFEX_ERR_NOT_SUPPORT;
    return ops->bulk_send(handle, ep, buf, len);
}

int sunxi_usb_bulk_recv(void *handle, int ep, char *buf, ssize_t len) {
    const struct usb_backend_ops *ops = get_backend_ops();
    if (!ops || !ops->bulk_recv) return EFEX_ERR_NOT_SUPPORT;
    return ops->bulk_recv(handle, ep, buf, len);
}

int sunxi_efex_set_usb_backend(enum usb_backend_type backend) {
#ifdef _WIN32
    if (backend == USB_BACKEND_LIBUSB ||
        backend == USB_BACKEND_WINUSB ||
        backend == USB_BACKEND_AUTO) {
        current_backend = backend;
        return EFEX_ERR_SUCCESS;
    }
#else
    if (backend == USB_BACKEND_LIBUSB || backend == USB_BACKEND_AUTO) {
        current_backend = backend;
        return EFEX_ERR_SUCCESS;
    }
#endif
    return EFEX_ERR_INVALID_PARAM;
}
```

## 2. `libusb` Backend Implementation

### 2.1 Chunked Bulk Send and Receive

In `src/usb/usb_layer_libusb.c:16-60`, `libusb_bulk_send` transfers data in chunks of at most 128 KB (`max_chunk`) by invoking `libusb_bulk_transfer` in a loop until all bytes are sent. Conversely, `libusb_bulk_recv` loops until the requested length is read, emitting optional hexadecimal debug dumps via `sunxi_usb_hex_dump` around each transfer:

```c
static int libusb_bulk_send(void *handle, int ep,
                            const char *buf, ssize_t len) {
    if (!handle || !buf || len <= 0) {
        return EFEX_ERR_NULL_PTR;
    }

    libusb_device_handle *hdl = (libusb_device_handle *) handle;
    const size_t max_chunk = 128 * 1024;
    int bytes;

    while (len > 0) {
        const size_t chunk = (size_t)len < max_chunk ? (size_t)len : max_chunk;
        sunxi_usb_hex_dump(buf, chunk, "SEND");

        const int r = libusb_bulk_transfer(hdl, ep, (void *) buf,
                                           (int) chunk, &bytes,
                                           DEFAULT_USB_TIMEOUT);
        if (r != 0) {
            return EFEX_ERR_USB_TRANSFER;
        }
        len -= bytes;
        buf += bytes;
    }
    return EFEX_ERR_SUCCESS;
}

static int libusb_bulk_recv(void *handle, int ep,
                            char *buf, ssize_t len) {
    if (!handle || !buf || len <= 0) {
        return EFEX_ERR_NULL_PTR;
    }

    libusb_device_handle *hdl = (libusb_device_handle *) handle;
    int bytes;

    while (len > 0) {
        const int r = libusb_bulk_transfer(hdl, ep, (uint8_t *) buf,
                                           (int) len, &bytes,
                                           DEFAULT_USB_TIMEOUT);
        if (r != 0) {
            return EFEX_ERR_USB_TRANSFER;
        }
        sunxi_usb_hex_dump(buf, (size_t) bytes, "RECV");
        len -= bytes;
        buf += bytes;
    }
    return EFEX_ERR_SUCCESS;
}
```

### 2.2 Device Enumeration, Interface Claiming, and Endpoint Discovery

The `libusb_scan_device` function (`src/usb/usb_layer_libusb.c:72-105`) initializes a `libusb_context` and iterates over the USB device list to match vendor ID `SUNXI_USB_VENDOR` (`0x1f3a`) and product ID `SUNXI_USB_PRODUCT` (`0xefe8`), opening the first matching device and storing its handle in `ctx->hdl`.

Subsequently, `libusb_backend_init` (`src/usb/usb_layer_libusb.c:299-350`) detaches any active kernel driver, claims interface 0, and inspects all endpoints in the active configuration descriptor to record the `LIBUSB_TRANSFER_TYPE_BULK` IN and OUT endpoint addresses in `ctx->epin` and `ctx->epout`. During teardown, `libusb_backend_exit` releases the interface, closes the device, and destroys the context:

```c
static int libusb_scan_device(struct sunxi_efex_ctx_t *ctx) {
    if (!ctx) return EFEX_ERR_NULL_PTR;

    libusb_device **list = NULL;
    libusb_context *context = NULL;
    libusb_init(&context);
    ctx->usb_context = context;

    const size_t count = libusb_get_device_list(context, &list);
    for (size_t i = 0; i < count; i++) {
        libusb_device *device = list[i];
        struct libusb_device_descriptor desc;
        if (libusb_get_device_descriptor(device, &desc) != 0) {
            return EFEX_ERR_USB_DEVICE_NOT_FOUND;
        }

        if (desc.idVendor == SUNXI_USB_VENDOR &&
            desc.idProduct == SUNXI_USB_PRODUCT) {
            libusb_device_handle *libusb_hdl = NULL;
            int rc = libusb_open(device, &libusb_hdl);
            if (rc != 0) {
                libusb_free_device_list(list, 1);
                return libusb_open_error_to_efex(rc);
            }
            ctx->hdl = libusb_hdl;
            libusb_free_device_list(list, 1);
            return EFEX_ERR_SUCCESS;
        }
    }

    libusb_free_device_list(list, 1);
    return EFEX_ERR_USB_DEVICE_NOT_FOUND;
}

static int libusb_backend_init(struct sunxi_efex_ctx_t *ctx) {
    if (ctx && ctx->hdl) {
        libusb_device_handle *libusb_hdl = (libusb_device_handle *) ctx->hdl;
        struct libusb_config_descriptor *config;

        if (libusb_kernel_driver_active(libusb_hdl, 0))
            libusb_detach_kernel_driver(libusb_hdl, 0);

        if (libusb_claim_interface(libusb_hdl, 0) == 0 &&
            libusb_get_active_config_descriptor(libusb_get_device(libusb_hdl), &config) == 0) {
            for (int if_idx = 0; if_idx < config->bNumInterfaces; if_idx++) {
                const struct libusb_interface *iface = config->interface + if_idx;
                for (int set_idx = 0; set_idx < iface->num_altsetting; set_idx++) {
                    const struct libusb_interface_descriptor *setting = iface->altsetting + set_idx;
                    for (int ep_idx = 0; ep_idx < setting->bNumEndpoints; ep_idx++) {
                        const struct libusb_endpoint_descriptor *ep = setting->endpoint + ep_idx;
                        if ((ep->bmAttributes & LIBUSB_TRANSFER_TYPE_MASK) != LIBUSB_TRANSFER_TYPE_BULK)
                            continue;
                        if ((ep->bEndpointAddress & LIBUSB_ENDPOINT_DIR_MASK) == LIBUSB_ENDPOINT_IN)
                            ctx->epin = ep->bEndpointAddress;
                        else
                            ctx->epout = ep->bEndpointAddress;
                    }
                }
            }
            libusb_free_config_descriptor(config);
            return EFEX_ERR_SUCCESS;
        }
    }
    return EFEX_ERR_USB_INIT;
}

static int libusb_backend_exit(struct sunxi_efex_ctx_t *ctx) {
    if (!ctx) return EFEX_ERR_NULL_PTR;
    if (ctx->hdl) {
        libusb_device_handle *libusb_hdl = (libusb_device_handle *) ctx->hdl;
        libusb_release_interface(libusb_hdl, 0);
        libusb_close(libusb_hdl);
        ctx->hdl = NULL;
    }
    if (ctx->usb_context) {
        libusb_exit((libusb_context *) ctx->usb_context);
        ctx->usb_context = NULL;
    }
    return EFEX_ERR_SUCCESS;
}

const struct usb_backend_ops usb_libusb_ops = {
    .bulk_send = libusb_bulk_send,
    .bulk_recv = libusb_bulk_recv,
    .scan_device = libusb_scan_device,
    .scan_device_at = libusb_scan_device_at,
    .scan_devices = libusb_scan_devices,
    .hotplug_snapshot = libusb_hotplug_snapshot,
    .init = libusb_backend_init,
    .exit = libusb_backend_exit,
};
```

### 2.3 Hotplug Snapshots and Device Path Convention

To support real-time device list refreshing in upper-level interactive interfaces, `libusb_hotplug_snapshot` (`src/usb/usb_layer_libusb.c:179-258`) scans all devices matching the target VID/PID within a temporary context, extracts the bus number (`bus_id`), device address (`usb_device_id`), and port number (`port`), and formats a unique device path string as `"libusb:<bus>:<port>"`:

```c
char buf[32];
snprintf(buf, sizeof(buf), "libusb:%u:%u",
         (unsigned)result[idx].bus_id,
         (unsigned)result[idx].port);
result[idx].device_path = strdup(buf);
```

## 3. Operating System Platform Differences

The supported platforms differ in device permissions, enumeration interfaces, and path representations as follows:

| Platform | Enumeration and Driver Mechanism                                                   | Example Device Path Format      | Permission and Configuration Requirements                                  |
| -------- | ---------------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------- |
| Linux    | `libusb` accesses `/dev/bus/usb` directly, detaching kernel drivers when necessary | `1:2` (or `libusb:1:2`)         | Requires udev rules to grant read/write access to non-root users           |
| macOS    | `libusb` backed by the IOKit framework                                             | `1:2` (or `libusb:1:2`)         | Subject to system permission and code-signing policies                     |
| Windows  | SetupAPI + WinUSB by default, optional `libusb`                                    | `\\?\USB#VID_1f3a&PID_efe8#...` | Requires binding WinUSB or a libusb-compatible driver to the target device |

On Linux, a rule such as the following is typically added to `/etc/udev/rules.d/99-sunxi.rules` to avoid requiring root privileges for every operation:

```bash
SUBSYSTEM=="usb", ATTR{idVendor}=="1f3a", ATTR{idProduct}=="efe8", MODE="0666"
```

## 4. Backend Selection and Hotplug Snapshot Example

```c
#include <libefex.h>

void example_backend_and_snapshot(void) {
#ifdef _WIN32
    sunxi_efex_set_usb_backend(USB_BACKEND_WINUSB);
#endif

    struct sunxi_hotplug_device_t *devices = NULL;
    size_t count = 0;
    if (sunxi_hotplug_snapshot(&devices, &count) == EFEX_ERR_SUCCESS) {
        for (size_t i = 0; i < count; i++) {
            printf("Device %zu: VID=%04x PID=%04x path=%s\n",
                   i, devices[i].vid, devices[i].pid, devices[i].device_path);
        }
        sunxi_free_hotplug_devices(devices, count);
    }

    struct sunxi_efex_ctx_t ctx = {0};
    if (sunxi_scan_usb_device(&ctx) == EFEX_ERR_SUCCESS &&
        sunxi_usb_init(&ctx) == EFEX_ERR_SUCCESS &&
        sunxi_efex_init(&ctx) == EFEX_ERR_SUCCESS) {
        printf("Active backend: %d\n", sunxi_efex_get_usb_backend());
        sunxi_usb_exit(&ctx);
    }
}
```
