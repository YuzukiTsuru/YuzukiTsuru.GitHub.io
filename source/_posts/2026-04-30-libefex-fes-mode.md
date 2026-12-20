---
title: libefex FES 模式操作与闪存数据传输机制
tags: [Embedded, Allwinner, Firmware, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-fes-mode/
---

本文分析 libefex 中 FES（Firmware Extraction Stage）模式的协议交互、闪存读写与完整性校验机制。与运行于芯片 BootROM 的 FEL 模式不同，FES 模式需先在 FEL 阶段加载并运行专用的引导固件（通常为 U-Boot FES 组件），由固件接管 USB 通信后向主机暴露存储介质探测、大块分区烧录、CRC 校验及系统复位等高层接口。

## 1. FES 模式特性与前置条件

FEL 模式与 FES 模式在运行环境与能力边界上的差异如下表所示。

| 特性         | FEL 模式         | FES 模式                    |
| ------------ | ---------------- | --------------------------- |
| 设备运行状态 | 芯片内置 BootROM | 已加载并运行的 FES 固件     |
| 内存访问方式 | 直接物理地址读写 | 通过固件协议代理            |
| 闪存介质操作 | 不支持           | 完整支持（NAND/SPI/SD/MMC） |
| 代码执行方式 | 直接跳转执行     | 通过固件接口调度            |

在执行任何 FES 传输前，底层函数 `sunxi_usb_fes_xfer`（`src/efex-usb.c:106-108`）均会校验设备上下文是否处于 `DEVICE_MODE_SRV` 状态，否则直接返回 `EFEX_ERR_INVALID_PARAM`：

```c
// FES 传输函数中的模式检查
if (ctx->resp.mode != DEVICE_MODE_SRV) {
    return EFEX_ERR_INVALID_PARAM;
}
```

## 2. 设备与存储介质查询接口

FES 模式下的所有查询与控制命令均统一经由 `sunxi_usb_fes_xfer` 封装下发。以存储类型查询 `sunxi_efex_fes_query_storage`（`src/efex-fes.c:13-16`）为例，其向设备发送 `EFEX_CMD_FES_QUERY_STORAGE`（`0x0209`）并接收 4 字节存储介质枚举值：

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

其协议交互时序如下图所示。

```mermaid
sequenceDiagram
    participant API as sunxi_efex_fes_query_storage
    participant USB as sunxi_usb_fes_xfer
    participant Device as FES 固件

    API->>USB: 调用 fes_xfer(FES_XFER_RECV)
    USB->>Device: 发送 QUERY_STORAGE 命令
    USB->>Device: cmd=0x0209, magic=AWUC

    Device->>Device: 检测存储类型

    Device-->>USB: 返回存储类型值
    USB-->>API: 接收 4 字节响应

    API-->>API: 返回 storage_type
```

同文件（`src/efex-fes.c:18-39`）还实现了安全启动状态查询、闪存容量探测、闪存电源/访问开关以及 129 字节芯片唯一标识读取接口：

```c
// 查询安全状态
int sunxi_efex_fes_query_secure(const struct sunxi_efex_ctx_t *ctx,
                                 uint32_t *secure_type) {
    return sunxi_usb_fes_xfer(ctx, FES_XFER_RECV,
                              EFEX_CMD_FES_QUERY_SECURE,
                              NULL, 0,
                              (char *) secure_type,
                              sizeof(uint32_t));
}

// 探测闪存大小
int sunxi_efex_fes_probe_flash_size(const struct sunxi_efex_ctx_t *ctx,
                                     uint32_t *flash_size) {
    return sunxi_usb_fes_xfer(ctx, FES_XFER_RECV,
                              EFEX_CMD_FES_FLASH_SIZE_PROBE,
                              NULL, 0,
                              (char *) flash_size,
                              sizeof(uint32_t));
}

// 设置闪存开关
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

// 获取芯片 ID
int sunxi_efex_fes_get_chipid(const struct sunxi_efex_ctx_t *ctx,
                               const char *chip_id) {
    return sunxi_usb_fes_xfer(ctx, FES_XFER_RECV,
                              EFEX_CMD_FES_GET_CHIPID,
                              NULL, 0,
                              chip_id, 129);
}
```

## 3. 闪存数据上传与下载实现

FES 块传输请求头由紧缩结构体 `sunxi_fes_trans_t`（`includes/efex-protocol.h:175-181`）描述，包含目标地址 `addr`、单次传输长度 `len` 及组合标志位 `flags`（编码数据类型与末尾块结束标记）：

```c
EFEX_PACKED_BEGIN
struct sunxi_fes_trans_t {
    uint32_t addr;     // 目标地址
    uint32_t len;      // 数据长度
    uint32_t flags;    // 传输标志 (数据类型 + 完成标记)
} EFEX_PACKED;
EFEX_PACKED_END
```

数据下载（`sunxi_efex_fes_down`）与上传（`sunxi_efex_fes_up`）共享同一内部实现 `sunxi_efex_fes_up_down`（`src/efex-fes.c:41-101`）。该函数按单块上限 64 KB（`EFEX_CODE_MAX_SIZE`）拆分待传数据；当处理至最后一块（`remain_data == 0`）时，在 `flags` 中叠加 `SUNXI_EFEX_TRANS_FINISH_TAG` 通知固件提交写入。值得注意的是地址递增策略：若数据类型标志匹配 `SUNXI_EFEX_DATA_TYPE_MASK`（如 DRAM 或逻辑数据类型），地址按字节长度递增；否则按 512 字节扇区数递增（`length / 512`）：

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
        // 计算本次传输长度 (最大 64KB)
        const uint32_t length = (remain_data > EFEX_CODE_MAX_SIZE)
                               ? EFEX_CODE_MAX_SIZE
                               : remain_data;
        remain_data -= length;

        // 如果是最后一块数据，添加完成标记
        if (remain_data == 0) {
            current_type |= SUNXI_EFEX_TRANS_FINISH_TAG;
        }

        // 构建传输结构
        const struct sunxi_fes_trans_t trans = {
            .addr = addr_cur,
            .len = length,
            .flags = current_type,
        };

        // 根据命令类型确定传输方向
        const enum sunxi_usb_fes_xfer_type_t xfer_type =
            (cmd == EFEX_CMD_FES_DOWN) ? FES_XFER_SEND : FES_XFER_RECV;

        // 执行 USB 传输
        ret = sunxi_usb_fes_xfer(ctx, xfer_type, cmd,
                                 (const char *) &trans, sizeof(trans),
                                 buff_ptr, length);

        // 根据数据类型更新地址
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

分块传输的迭代交互过程如下图所示。

```mermaid
sequenceDiagram
    participant API as sunxi_efex_fes_up_down
    participant Iter as 分块迭代
    participant USB as sunxi_usb_fes_xfer
    participant Device as FES 固件

    API->>API: 参数检查
    API->>API: 初始化 remain_data, addr_cur

    API->>Iter: 进入 while 循环

    loop 每个数据块
        Iter->>Iter: 计算本次长度 max 64KB
        Iter->>Iter: remain_data -= length

        Iter->>Iter: 检查最后一块?
        Iter->>Iter: 添加 FINISH_TAG

        Iter->>Iter: 构建 trans 结构<br/>addr, len, flags

        Iter->>USB: sunxi_usb_fes_xfer
        USB->>Device: 发送 trans 结构
        USB->>Device: 发送/接收数据块

        Device-->>USB: 状态响应
        USB-->>Iter: 返回结果

        Iter->>Iter: 更新 addr_cur, buff_ptr
        Iter->>Iter: 检查错误?
    end

    Iter-->>API: 循环结束
    API-->>API: 返回 SUCCESS
```

## 4. 烧录校验与工具模式切换

### 4.1 CRC 校验协议

数据写入完成后，主机可按区间地址与长度（`EFEX_CMD_FES_VERIFY_VALUE`）或按状态标签（`EFEX_CMD_FES_VERIFY_STATUS`）查询固件侧计算出的校验结果。相关请求与响应结构定义于 `includes/efex-protocol.h:184-204`，对应实现位于 `src/efex-fes.c:103-133`：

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

### 4.2 工具模式切换

烧录流程结束时，通过 `sunxi_efex_fes_tool_mode`（`src/efex-fes.c:135-144`）向固件下发目标模式（如重启、关机或直接引导系统），模式枚举定义于 `includes/efex-protocol.h:105-111`：

```c
enum sunxi_fes_tool_mode_t {
    TOOL_MODE_NORMAL = 0x1,    // 正常模式
    TOOL_MODE_REBOOT = 0x2,    // 重启
    TOOL_MODE_POWEROFF = 0x3,  // 关机
    TOOL_MODE_REUPDATE = 0x4,  // 重新更新
    TOOL_MODE_BOOT = 0x5,      // 启动系统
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

## 5. 调用示例

下例演示了在 FES 模式下完成存储介质探测、闪存镜像下载及设备重启的典型流程：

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
