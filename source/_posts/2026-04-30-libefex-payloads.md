---
title: libefex Payload 机制：ARM 与 RISC-V 机器码注入实现
tags: [Embedded, RISC-V, Arm, Firmware, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-payloads/
---

本文分析 libefex 在 FEL 模式下基于机器码注入（Payload）的远程寄存器访问机制。由于 BootROM 内置的 FEL 协议仅暴露基础的内存读写与跳转执行原语，无法直接对映射外设寄存器执行精确的 32 位原子访存与缓存维护，libefex 通过向目标 SRAM 写入特定处理器架构的精简机器码并触发执行，在主机侧抽象出统一的 `readl`/`writel` 寄存器访问接口。

## 1. 总体机制与架构调度

Payload 机制的运行流程可归纳为四个阶段：依据目标芯片架构选取对应的机器码操作集；将指令序列与输入参数（目标寄存器地址及待写入值）写入设备响应指定的 `data_start_address` 起始区域；调用 `sunxi_efex_fel_exec` 触发目标处理器执行；若为读操作，则从紧随参数区之后的结果槽位读回 32 位返回值。整体控制流程如下图所示。

```mermaid
flowchart TD
    A[需要硬件操作] --> B[选择 CPU 架构]

    B --> C{架构类型?}

    C -->|ARM32| D[ARM Payload]
    C -->|RISC-V| E[RISC-V Payload]
    C -->|AARCH64| F[暂不支持]

    D --> G[写入机器码到内存]
    E --> G

    G --> H[写入参数地址/值]

    H --> I[执行 Payload]

    I --> J[读取执行结果]
```

调度器接口定义于 `includes/efex-payloads.h`，通过函数指针表 `payloads_ops` 隔离不同指令集架构的实现差异，其核心实现位于 `src/efex-payloads.c`：

```c
struct payloads_ops {
    const char *name;                          // 架构名称
    enum sunxi_efex_fel_payloads_arch arch;    // 架构类型
    int (*readl)(const struct sunxi_efex_ctx_t *ctx,
                 uint32_t addr, uint32_t *val);
    int (*writel)(const struct sunxi_efex_ctx_t *ctx,
                  uint32_t value, uint32_t addr);
};

extern struct payloads_ops riscv_ops;
extern struct payloads_ops aarch64_ops;
extern struct payloads_ops arm_ops;

static struct payloads_ops *payloads[] = {
    &aarch64_ops,
    &arm_ops,
    &riscv_ops,
};

static struct payloads_ops *current_payload;

int sunxi_efex_fel_payloads_init(const enum sunxi_efex_fel_payloads_arch arch) {
    for (size_t i = 0; i < sizeof(payloads) / sizeof(payloads[0]); ++i) {
        struct payloads_ops *p = payloads[i];
        if (p->arch == arch) {
            current_payload = p;
            return EFEX_ERR_SUCCESS;
        }
    }
    return EFEX_ERR_INVALID_PARAM;
}

struct payloads_ops *sunxi_efex_fel_get_current_payload() {
    return current_payload;
}

int sunxi_efex_fel_payloads_readl(const struct sunxi_efex_ctx_t *ctx,
                                  const uint32_t addr, uint32_t *val) {
    if (!ctx || !val) {
        return EFEX_ERR_NULL_PTR;
    }
    if (ctx->resp.mode != DEVICE_MODE_FEL) {
        return EFEX_ERR_INVALID_DEVICE_MODE;
    }
    if (!current_payload || !current_payload->readl) {
        return EFEX_ERR_NOT_SUPPORT;
    }
    return current_payload->readl(ctx, addr, val);
}

int sunxi_efex_fel_payloads_writel(const struct sunxi_efex_ctx_t *ctx,
                                   const uint32_t value, const uint32_t addr) {
    if (!ctx) {
        return EFEX_ERR_NULL_PTR;
    }
    if (ctx->resp.mode != DEVICE_MODE_FEL) {
        return EFEX_ERR_INVALID_DEVICE_MODE;
    }
    if (!current_payload || !current_payload->writel) {
        return EFEX_ERR_NOT_SUPPORT;
    }
    return current_payload->writel(ctx, value, addr);
}
```

各目标处理器架构的支持状态如下表所示。

| 架构    | 实现文件             | 支持状态 | 典型适用芯片           |
| ------- | -------------------- | -------- | ---------------------- |
| ARM32   | `src/arch/arm.c`     | 完整实现 | A10/A13/A20/A23/A33 等 |
| RISC-V  | `src/arch/riscv.c`   | 完整实现 | D1/D1s 等              |
| AARCH64 | `src/arch/aarch64.c` | 待实现   | A64/A80/H3/H5 等       |

## 2. ARM32（ARMv7）Payload 实现

ARM32 后端（`src/arch/arm.c:15-139`）在执行访存前先通过 CP15 协处理器指令序列完成 TLB、指令缓存、分支预测器与数据缓存的无效化及同步屏障，以防止刚写入 SRAM 的机器码或后续外设寄存器读写受旧缓存行干扰；随后利用 PC 相对寻址加载紧随指令流末尾的参数地址，完成 `ldr`/`str` 操作后由 `bx lr` 返回 BootROM。注意指令数组未声明为 `static`，以避免部分 Windows 驱动环境下的符号访问异常。

```c
static int payloads_readl(const struct sunxi_efex_ctx_t *ctx,
                          const uint32_t addr, uint32_t *val) {
    const uint32_t payload[] = {
        WARP_INST(0b11100011101000000000000000000000), /* mov r0, #0 */
        WARP_INST(0b11101110000010000000111100010111), /* mcr 15, 0, r0, cr8, cr7, {0} */
        WARP_INST(0b11101110000001110000111100010101), /* mcr 15, 0, r0, cr7, cr5, {0} */
        WARP_INST(0b11101110000001110000111111010101), /* mcr 15, 0, r0, cr7, cr5, {6} */
        WARP_INST(0b11101110000001110000111110011010), /* mcr 15, 0, r0, cr7, cr10, {4} */
        WARP_INST(0b11101110000001110000111110010101), /* mcr 15, 0, r0, cr7, cr5, {4} */
        WARP_INST(0b11101010111111111111111111111111), /* b 0x4 */
        WARP_INST(0b11100101100111110000000000001100), /* ldr r0, [pc, #12] */
        WARP_INST(0b11100010100011110001000000001100), /* add r1, pc, #12 */
        WARP_INST(0b11100101100100000010000000000000), /* ldr r2, [r0] */
        WARP_INST(0b11100101100000010010000000000000), /* str r2, [r1] */
        WARP_INST(0b11100001001011111111111100011110), /* bx lr */
    };

    if (!val) {
        return EFEX_ERR_NULL_PTR;
    }

    uint32_t addr_le32 = cpu_to_le32(addr);
    uint32_t tmp_val = 0;
    int ret = sunxi_efex_fel_write(ctx, ctx->resp.data_start_address,
                                   (void *) payload, sizeof(payload));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    ret = sunxi_efex_fel_write(ctx, ctx->resp.data_start_address + sizeof(payload),
                               (void *) &addr_le32, sizeof(addr_le32));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    ret = sunxi_efex_fel_exec(ctx, ctx->resp.data_start_address);
    if (ret != EFEX_ERR_SUCCESS) return ret;

    ret = sunxi_efex_fel_read(ctx,
                              ctx->resp.data_start_address + sizeof(payload) + sizeof(addr_le32),
                              (void *) &tmp_val, sizeof(tmp_val));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    *val = le32_to_cpu(tmp_val);
    return EFEX_ERR_SUCCESS;
}

static int payloads_writel(const struct sunxi_efex_ctx_t *ctx,
                           const uint32_t value, const uint32_t addr) {
    const uint32_t payload[] = {
        WARP_INST(0b11100011101000000000000000000000), /* mov r0, #0 */
        WARP_INST(0b11101110000010000000111100010111), /* mcr 15, 0, r0, cr8, cr7, {0} */
        WARP_INST(0b11101110000001110000111100010101), /* mcr 15, 0, r0, cr7, cr5, {0} */
        WARP_INST(0b11101110000001110000111111010101), /* mcr 15, 0, r0, cr7, cr5, {6} */
        WARP_INST(0b11101110000001110000111110011010), /* mcr 15, 0, r0, cr7, cr10, {4} */
        WARP_INST(0b11101110000001110000111110010101), /* mcr 15, 0, r0, cr7, cr5, {4} */
        WARP_INST(0b11101010111111111111111111111111), /* b 0x4 */
        WARP_INST(0b11100101100111110000000000001000), /* ldr r0, [pc, #8] */
        WARP_INST(0b11100101100111110001000000001000), /* ldr r1, [pc, #8] */
        WARP_INST(0b11100101100000000001000000000000), /* str r1, [r0] */
        WARP_INST(0b11100001001011111111111100011110), /* bx lr */
    };

    const uint32_t params[2] = { cpu_to_le32(addr), cpu_to_le32(value) };
    int ret = sunxi_efex_fel_write(ctx, ctx->resp.data_start_address,
                                   (void *) payload, sizeof(payload));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    ret = sunxi_efex_fel_write(ctx, ctx->resp.data_start_address + sizeof(payload),
                               (void *) params, sizeof(params));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    return sunxi_efex_fel_exec(ctx, ctx->resp.data_start_address);
}

struct payloads_ops arm_ops = {
    .name = "arm32",
    .arch = ARCH_ARM32,
    .readl = payloads_readl,
    .writel = payloads_writel,
};
```

ARM32 `readl` 操作的主机与目标处理器交互时序如下图所示。

```mermaid
sequenceDiagram
    participant API as payloads_readl
    participant FEL as FEL API
    participant Memory as 设备内存
    participant CPU as ARM CPU

    API->>FEL: sunxi_efex_fel_write (48B 机器码)
    FEL->>Memory: 写入 Payload 代码区
    API->>FEL: sunxi_efex_fel_write (4B 目标地址)
    FEL->>Memory: 写入参数区
    API->>FEL: sunxi_efex_fel_exec
    FEL->>CPU: 跳转至 data_start_address
    CPU->>CPU: CP15 缓存/TLB 无效化与同步
    CPU->>Memory: ldr r2, [r0] 读取目标寄存器
    CPU->>Memory: str r2, [r1] 回写结果区
    CPU->>CPU: bx lr 返回 BootROM
    API->>FEL: sunxi_efex_fel_read (4B 结果)
    Memory-->>API: 返回 tmp_val 并转换字节序
```

ARM32 关键指令编码与语义汇总于下表。

| 指令                            | 机器码                      | 作用                         |
| ------------------------------- | --------------------------- | ---------------------------- |
| `mov r0, #0`                    | `0xe3a00000`                | 清零 `r0` 寄存器             |
| `mcr p15, 0, r0, c8, c7, {0}`   | `0xee080f17`                | 统一 TLB 无效化              |
| `mcr p15, 0, r0, c7, c5, {0}`   | `0xee071f15`                | 指令缓存无效化               |
| `mcr p15, 0, r0, c7, c5, {6}`   | `0xee071f55`                | 分支预测器无效化             |
| `mcr p15, 0, r0, c7, c10, {4}`  | `0xee071f9a`                | 数据同步屏障（DSB）          |
| `mcr p15, 0, r0, c7, c5, {4}`   | `0xee071f15`                | 指令同步屏障（ISB）          |
| `ldr r0, [pc, #offset]`         | `0xe59f0xxx`                | 相对 PC 加载参数地址         |
| `ldr r2, [r0]` / `str r2, [r1]` | `0xe5902000` / `0xe5812000` | 读取目标寄存器并写入结果槽位 |
| `bx lr`                         | `0xe12fff1e`                | 返回调用方                   |

## 3. RISC-V Payload 实现

RISC-V 后端（`src/arch/riscv.c:15-140`）采用相同的 SRAM 注入与参数布局模式。指令流开头通过 `csrs mxstatus, t1` 置位玄铁扩展状态位并执行 `fence.i` 保证指令缓存一致性，随后利用 `auipc` 与 `addi` 构造位置无关的参数与结果区地址，经 `lw`/`sw` 完成 32 位寄存器访存后由 `ret` 返回：

```c
static int payloads_readl(const struct sunxi_efex_ctx_t *ctx,
                          const uint32_t addr, uint32_t *val) {
    const uint32_t payload[] = {
        WARP_INST(0b00000000010000000000001100110111), /* lui t1, 0x400 */
        WARP_INST(0b01111100000000110010000001110011), /* csrs mxstatus, t1 */
        WARP_INST(0b00000000000000000001000000001111), /* fence.i */
        WARP_INST(0b00000000010000000000000001101111), /* j +4 */
        WARP_INST(0b00000000000000000000001010010111), /* auipc t0, 0x0 */
        WARP_INST(0b00000010000000101000001010010011), /* addi t0, t0, 32 */
        WARP_INST(0b00000000000000101010001010000011), /* lw t0, 0(t0) */
        WARP_INST(0b00000000000000101010001010000011), /* lw t0, 0(t0) */
        WARP_INST(0b00000000000000000000001100010111), /* auipc t1, 0x0 */
        WARP_INST(0b00000001010000110000001100010011), /* addi t1, t1, 20 */
        WARP_INST(0b00000000010100110010000000100011), /* sw t0, 0(t1) */
        WARP_INST(0b00000000000000001000000001100111), /* ret */
    };

    if (!val) return EFEX_ERR_NULL_PTR;

    uint32_t addr_le32 = cpu_to_le32(addr);
    uint32_t tmp_val = 0;
    int ret = sunxi_efex_fel_write(ctx, ctx->resp.data_start_address,
                                   (void *) payload, sizeof(payload));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    ret = sunxi_efex_fel_write(ctx, ctx->resp.data_start_address + sizeof(payload),
                               (void *) &addr_le32, sizeof(addr_le32));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    ret = sunxi_efex_fel_exec(ctx, ctx->resp.data_start_address);
    if (ret != EFEX_ERR_SUCCESS) return ret;

    ret = sunxi_efex_fel_read(ctx,
                              ctx->resp.data_start_address + sizeof(payload) + sizeof(addr_le32),
                              (void *) &tmp_val, sizeof(tmp_val));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    *val = le32_to_cpu(tmp_val);
    return EFEX_ERR_SUCCESS;
}

static int payloads_writel(const struct sunxi_efex_ctx_t *ctx,
                           const uint32_t value, const uint32_t addr) {
    const uint32_t payload[] = {
        WARP_INST(0b00000000010000000000001100110111), /* lui t1, 0x400 */
        WARP_INST(0b01111100000000110010000001110011), /* csrs mxstatus, t1 */
        WARP_INST(0b00000000000000000001000000001111), /* fence.i */
        WARP_INST(0b00000000010000000000000001101111), /* j +4 */
        WARP_INST(0b00000000000000000000001010010111), /* auipc t0, 0x0 */
        WARP_INST(0b00000010000000101000001010010011), /* addi t0, t0, 32 */
        WARP_INST(0b00000000000000101010001010000011), /* lw t0, 0(t0) */
        WARP_INST(0b00000000000000000000001100010111), /* auipc t1, 0x0 */
        WARP_INST(0b00000001100000110000001100010011), /* addi t1, t1, 24 */
        WARP_INST(0b00000000000000110010001100000011), /* lw t1, 0(t1) */
        WARP_INST(0b00000000011000101010000000100011), /* sw t1, 0(t0) */
        WARP_INST(0b00000000000000001000000001100111), /* ret */
    };

    const uint32_t params[2] = { cpu_to_le32(addr), cpu_to_le32(value) };
    int ret = sunxi_efex_fel_write(ctx, ctx->resp.data_start_address,
                                   (void *) payload, sizeof(payload));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    ret = sunxi_efex_fel_write(ctx, ctx->resp.data_start_address + sizeof(payload),
                               (void *) params, sizeof(params));
    if (ret != EFEX_ERR_SUCCESS) return ret;

    return sunxi_efex_fel_exec(ctx, ctx->resp.data_start_address);
}

struct payloads_ops riscv_ops = {
    .name = "riscv",
    .arch = ARCH_RISCV,
    .readl = payloads_readl,
    .writel = payloads_writel,
};
```

RISC-V 指令序列中关键指令的功能对照如下表所示。

| 指令                | 机器码                      | 作用                           |
| ------------------- | --------------------------- | ------------------------------ |
| `lui t1, 0x400`     | `0x40000337`                | 构造高位掩码                   |
| `csrs mxstatus, t1` | `0xfc003110`                | 置位扩展状态寄存器             |
| `fence.i`           | `0x0000100f`                | 刷新指令缓存以同步新写入代码   |
| `auipc` / `addi`    | `0x00001297` / `0x02028293` | 计算 PC 相对参数区与结果区偏移 |
| `lw` / `sw`         | `0x0002a283` / `0x00531023` | 读取或写入 32 位外设寄存器     |
| `ret`               | `0x00008067`                | 返回 BootROM                   |

## 4. SRAM 内存布局与调用示例

无论目标架构为 ARM32 还是 RISC-V，Payload 在 `data_start_address` 处均采用统一的连续三段布局：代码区（约 44–48 字节）、参数区（4–8 字节）与结果区（4 字节）。

| 区域           | 相对偏移                             | 大小       | 用途                        |
| -------------- | ------------------------------------ | ---------- | --------------------------- |
| Payload 代码区 | `data_start_address`                 | 44–48 字节 | 存放位置无关机器码          |
| 参数区         | `+ sizeof(payload)`                  | 4–8 字节   | 存放小端序目标地址与待写值  |
| 结果区         | `+ sizeof(payload) + sizeof(params)` | 4 字节     | 存放 `readl` 读回的寄存器值 |

典型调用流程如下：在完成 EFEX 握手后，依据芯片 ID 判定目标架构并初始化 Payload 调度器，随后即可直接读写 CCU、GPIO 等外设寄存器：

```c
#include <libefex.h>

int main() {
    struct sunxi_efex_ctx_t ctx = {0};
    sunxi_scan_usb_device(&ctx);
    sunxi_usb_init(&ctx);
    sunxi_efex_init(&ctx);

    enum sunxi_efex_fel_payloads_arch arch;
    uint16_t chip = ctx.resp.id & 0xffff;
    if (chip == 0x1623 || chip == 0x1651) {
        arch = ARCH_ARM32;
    } else if (chip == 0x1700) {
        arch = ARCH_RISCV;
    } else {
        return -1;
    }

    if (sunxi_efex_fel_payloads_init(arch) != EFEX_ERR_SUCCESS) {
        return -1;
    }

    uint32_t clk_value = 0;
    if (sunxi_efex_fel_payloads_readl(&ctx, 0x01c20000, &clk_value) == EFEX_ERR_SUCCESS) {
        printf("CCU register: 0x%08x\n", clk_value);
    }
    sunxi_efex_fel_payloads_writel(&ctx, 0x12345678, 0x01c20800);

    sunxi_usb_exit(&ctx);
    return 0;
}
```
