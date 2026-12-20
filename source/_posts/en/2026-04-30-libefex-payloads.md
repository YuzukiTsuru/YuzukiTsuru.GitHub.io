---
title: 'libefex Payload Mechanism: ARM and RISC-V Machine Code Injection'
tags: [Embedded, RISC-V, Arm, Firmware, C, libefex]
date: 2026-04-30 00:00:00
permalink: /posts/libefex-payloads/
---

This article analyzes the remote register access mechanism in `libefex` based on machine code injection (Payloads) under FEL mode. Because the BootROM-resident FEL protocol exposes only basic memory read/write and jump-to-execution primitives—making it unable to directly perform exact 32-bit atomic accesses and cache maintenance on memory-mapped peripheral registers—`libefex` writes compact, architecture-specific machine code into target SRAM and triggers its execution, abstracting a unified `readl`/`writel` register access interface on the host side.

## 1. Overall Mechanism and Architecture Dispatch

The Payload execution workflow can be summarized into four stages: selecting the corresponding machine-code operation set according to the target SoC architecture; writing the instruction sequence and input parameters (target register address and value to write) to the region starting at `data_start_address` reported in the device response; calling `sunxi_efex_fel_exec` to trigger execution on the target processor; and, for read operations, reading back the 32-bit return value from the result slot immediately following the parameter region. The overall control flow is shown below.

```mermaid
flowchart TD
    A[Hardware operation required] --> B[Select CPU architecture]

    B --> C{Architecture type?}

    C -->|ARM32| D[ARM Payload]
    C -->|RISC-V| E[RISC-V Payload]
    C -->|AARCH64| F[Not yet supported]

    D --> G[Write machine code to memory]
    E --> G

    G --> H[Write parameter address/value]

    H --> I[Execute Payload]

    I --> J[Read execution result]
```

The dispatcher interface is declared in `includes/efex-payloads.h`, isolating implementation differences across instruction set architectures through the function pointer table `payloads_ops`, with the core implementation located in `src/efex-payloads.c`:

```c
struct payloads_ops {
    const char *name;                          // Architecture name
    enum sunxi_efex_fel_payloads_arch arch;    // Architecture type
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

The support status across target processor architectures is summarized below.

| Architecture | Implementation File  | Support Status    | Typical Target SoCs      |
| ------------ | -------------------- | ----------------- | ------------------------ |
| ARM32        | `src/arch/arm.c`     | Fully implemented | A10/A13/A20/A23/A33 etc. |
| RISC-V       | `src/arch/riscv.c`   | Fully implemented | D1/D1s etc.              |
| AARCH64      | `src/arch/aarch64.c` | To be implemented | A64/A80/H3/H5 etc.       |

## 2. ARM32 (ARMv7) Payload Implementation

Before performing memory accesses, the ARM32 backend (`src/arch/arm.c:15-139`) executes a CP15 coprocessor instruction sequence to invalidate the TLB, instruction cache, and branch predictor, along with synchronization barriers, preventing stale cache lines from interfering with newly written SRAM machine code or subsequent peripheral register accesses. It then uses PC-relative addressing to load the parameter address placed at the end of the instruction stream, performs the `ldr`/`str` operation, and returns to the BootROM via `bx lr`. Note that the instruction array is not declared `static` to avoid symbol access anomalies in certain Windows driver environments.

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

The interaction sequence between the host and target processor for an ARM32 `readl` operation is shown below.

```mermaid
sequenceDiagram
    participant API as payloads_readl
    participant FEL as FEL API
    participant Memory as Device Memory
    participant CPU as ARM CPU

    API->>FEL: sunxi_efex_fel_write (48B machine code)
    FEL->>Memory: Write Payload code region
    API->>FEL: sunxi_efex_fel_write (4B target address)
    FEL->>Memory: Write parameter region
    API->>FEL: sunxi_efex_fel_exec
    FEL->>CPU: Jump to data_start_address
    CPU->>CPU: CP15 cache/TLB invalidation and sync
    CPU->>Memory: ldr r2, [r0] read target register
    CPU->>Memory: str r2, [r1] write back to result slot
    CPU->>CPU: bx lr return to BootROM
    API->>FEL: sunxi_efex_fel_read (4B result)
    Memory-->>API: Return tmp_val and convert endianness
```

Key ARM32 instruction encodings and semantics are summarized in the following table.

| Instruction                     | Machine Code                | Purpose                                    |
| ------------------------------- | --------------------------- | ------------------------------------------ |
| `mov r0, #0`                    | `0xe3a00000`                | Clear `r0` register                        |
| `mcr p15, 0, r0, c8, c7, {0}`   | `0xee080f17`                | Invalidate unified TLB                     |
| `mcr p15, 0, r0, c7, c5, {0}`   | `0xee071f15`                | Invalidate instruction cache               |
| `mcr p15, 0, r0, c7, c5, {6}`   | `0xee071f55`                | Invalidate branch predictor                |
| `mcr p15, 0, r0, c7, c10, {4}`  | `0xee071f9a`                | Data Synchronization Barrier (DSB)         |
| `mcr p15, 0, r0, c7, c5, {4}`   | `0xee071f15`                | Instruction Synchronization Barrier (ISB)  |
| `ldr r0, [pc, #offset]`         | `0xe59f0xxx`                | Load parameter address PC-relatively       |
| `ldr r2, [r0]` / `str r2, [r1]` | `0xe5902000` / `0xe5812000` | Read target register and store result slot |
| `bx lr`                         | `0xe12fff1e`                | Return to caller                           |

## 3. RISC-V Payload Implementation

The RISC-V backend (`src/arch/riscv.c:15-140`) follows the same SRAM injection and parameter layout pattern. At the start of the instruction stream, it sets the T-Head extended status bit via `csrs mxstatus, t1` and executes `fence.i` to ensure instruction cache coherency, then constructs position-independent parameter and result addresses using `auipc` and `addi`, performs 32-bit register access via `lw`/`sw`, and returns with `ret`:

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

Key instructions in the RISC-V sequence and their roles are summarized below.

| Instruction         | Machine Code                | Purpose                                          |
| ------------------- | --------------------------- | ------------------------------------------------ |
| `lui t1, 0x400`     | `0x40000337`                | Construct upper bitmask                          |
| `csrs mxstatus, t1` | `0xfc003110`                | Set extended status register bits                |
| `fence.i`           | `0x0000100f`                | Flush instruction cache to synchronize new code  |
| `auipc` / `addi`    | `0x00001297` / `0x02028293` | Compute PC-relative parameter and result offsets |
| `lw` / `sw`         | `0x0002a283` / `0x00531023` | Read from or write to 32-bit peripheral register |
| `ret`               | `0x00008067`                | Return to BootROM                                |

## 4. SRAM Memory Layout and Usage Example

For both ARM32 and RISC-V targets, the Payload uses a uniform contiguous three-part layout at `data_start_address`: the code region (approximately 44–48 bytes), the parameter region (4–8 bytes), and the result region (4 bytes).

| Region       | Relative Offset                      | Size    | Purpose                                         |
| ------------ | ------------------------------------ | ------- | ----------------------------------------------- |
| Payload Code | `data_start_address`                 | 44–48 B | Position-independent machine code               |
| Parameters   | `+ sizeof(payload)`                  | 4–8 B   | Little-endian target address and value to write |
| Result       | `+ sizeof(payload) + sizeof(params)` | 4 B     | Register value read back by `readl`             |

A typical invocation sequence proceeds as follows: after completing the EFEX handshake, the host determines the target architecture from the chip ID, initializes the Payload dispatcher, and then directly reads or writes peripheral registers such as CCU and GPIO:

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
