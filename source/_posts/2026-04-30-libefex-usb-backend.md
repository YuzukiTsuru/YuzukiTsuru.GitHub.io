---
title: libefex 跨平台 USB 后端抽象与实现
tags: [Embedded, USB, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-usb-backend/
---

本文阐述 libefex 跨平台 USB 后端抽象层的设计与实现。为同时兼容 Linux、macOS 与 Windows 三个操作系统，libefex 通过统一的操作函数表 `usb_backend_ops` 将协议层与底层驱动解耦：在 Linux 与 macOS 平台默认采用 `libusb`，在 Windows 平台则支持原生 `WinUSB`（基于 SetupAPI 枚举）与可选的 `libusb` 两种后端，并允许调用方在运行期切换。

## 1. 后端抽象架构与调度机制

USB 后端层位于协议层（`efex-usb.c`）与平台驱动之间，由统一调度模块 `usb_layer.c` 依据编译目标平台及运行期配置路由至具体的操作表实现，其结构如下图所示。

```mermaid
graph TB
    subgraph Application["应用层"]
        A1[libefex API]
    end

    subgraph Abstraction["抽象层 - usb_layer.c"]
        B1[后端接口定义]
        B2[平台检测]
        B3[后端调度]
    end

    subgraph Libusb["libusb 后端"]
        C1[Linux 实现]
        C2[macOS 实现]
        C3[Windows 实现（可选）]
    end

    subgraph WinUSB["WinUSB 后端"]
        D1[SetupAPI 设备枚举]
        D2[WinUSB 驱动接口]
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

后端接口契约定义于 `includes/usb_layer.h`，涵盖批量收发、单/多设备扫描、热插拔快照及生命周期管理：

```c
enum usb_backend_type {
    USB_BACKEND_AUTO = 0,    // 自动选择
    USB_BACKEND_LIBUSB = 1,  // 强制使用 libusb
    USB_BACKEND_WINUSB = 2,  // 强制使用 WinUSB (仅 Windows)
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

调度器 `src/usb/usb_layer.c` 维护静态变量 `current_backend`（初始为 `USB_BACKEND_AUTO`）。在非 Windows 平台上，`get_backend_ops()` 恒返回 `&usb_libusb_ops`；在 Windows 平台上，仅当显式选择 `USB_BACKEND_LIBUSB` 时返回 `libusb` 后端，否则默认返回 `&usb_winusb_ops`。所有对外 USB 包装函数均通过该函数表分发调用，并在指针为空时返回 `EFEX_ERR_NOT_SUPPORT`：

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

## 2. `libusb` 后端实现分析

### 2.1 批量传输分块收发

在 `src/usb/usb_layer_libusb.c:16-60` 中，批量发送函数 `libusb_bulk_send` 以 128 KB（`max_chunk`）为单次传输上限循环调用 `libusb_bulk_transfer`，直至全部字节发送完毕；批量接收函数 `libusb_bulk_recv` 则循环读取直至满足目标长度，并在每次传输前后通过 `sunxi_usb_hex_dump` 输出可选的十六进制调试转储：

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

### 2.2 设备枚举、接口声明与端点发现

设备扫描函数 `libusb_scan_device`（`src/usb/usb_layer_libusb.c:72-105`）初始化 `libusb_context` 并遍历总线设备列表，匹配厂商标识 `SUNXI_USB_VENDOR`（`0x1f3a`）与产品标识 `SUNXI_USB_PRODUCT`（`0xefe8`），打开首个匹配设备并将句柄存入上下文 `ctx->hdl`。

随后的 `libusb_backend_init`（`src/usb/usb_layer_libusb.c:299-350`）负责分离可能占用的内核驱动、声明 0 号接口，并遍历当前活动配置描述符下的全部端点，筛选出 `LIBUSB_TRANSFER_TYPE_BULK` 类型的 IN/OUT 端点地址分别记录至 `ctx->epin` 与 `ctx->epout`；退出阶段由 `libusb_backend_exit` 释放接口、关闭设备并销毁上下文：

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

### 2.3 热插拔快照与设备路径规范

为支持上层交互界面的设备列表实时刷新，`libusb_hotplug_snapshot`（`src/usb/usb_layer_libusb.c:179-258`）在临时上下文中扫描所有匹配 VID/PID 的设备，提取总线号（`bus_id`）、设备地址（`usb_device_id`）及端口号（`port`），并按 `"libusb:<bus>:<port>"` 格式生成唯一设备路径字符串：

```c
char buf[32];
snprintf(buf, sizeof(buf), "libusb:%u:%u",
         (unsigned)result[idx].bus_id,
         (unsigned)result[idx].port);
result[idx].device_path = strdup(buf);
```

## 3. 操作系统平台差异

各平台在设备权限、枚举接口与路径表示上存在如下差异：

| 平台    | 枚举与驱动机制                                       | 设备路径格式示例                | 权限与配置要求                             |
| ------- | ---------------------------------------------------- | ------------------------------- | ------------------------------------------ |
| Linux   | `libusb` 直接访问 `/dev/bus/usb`，必要时分离内核驱动 | `1:2`（或 `libusb:1:2`）        | 需配置 udev 规则授予普通用户读写权限       |
| macOS   | `libusb` 底层依托 IOKit 框架                         | `1:2`（或 `libusb:1:2`）        | 受系统权限与代码签名策略约束               |
| Windows | 默认 SetupAPI + WinUSB，可选 `libusb`                | `\\?\USB#VID_1f3a&PID_efe8#...` | 需为目标设备绑定 WinUSB 或 libusb 兼容驱动 |

在 Linux 环境下，通常在 `/etc/udev/rules.d/99-sunxi.rules` 中添加如下规则以避免每次操作均需特权身份：

```bash
SUBSYSTEM=="usb", ATTR{idVendor}=="1f3a", ATTR{idProduct}=="efe8", MODE="0666"
```

## 4. 后端选择与热插拔快照示例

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
