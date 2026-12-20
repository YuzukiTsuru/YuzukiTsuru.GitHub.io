---
title: 'Debugging an Immediate Boot Crash of FreeRTOS on T-Head C907'
date: 2026-09-28 00:00:00
tags: [Allwinner, RISC-V, FreeRTOS, Debug]
---

## Background

The target hardware is a YuzukiNeko board (Allwinner F101 SoC with a T-Head C907 RV32 core) running FreeRTOS. During development, instead of booting from flash via boot0/SPL, the image is loaded directly into memory via **xfel (FES)** and **GDB + CKLink**.

Symptom: **Immediate crash upon execution, with zero output on the UART console.**

Tracing the failure revealed two independent issues, both representative of direct-memory boot pitfalls.

## Environment

| Item      | Version                                                     |
| --------- | ----------------------------------------------------------- |
| Board     | YuzukiNeko (`f101s3/yuzukineko`)                            |
| SoC       | Allwinner F101 (`AWUSBFEX ID=0x00193700`)                   |
| Core      | T-Head C907, RV32ACDFIMSUVX                                 |
| Toolchain | XTGccElfNewlib V3.2.0                                       |
| Debugger  | CKLink-Lite (Firmware App_ver 3.5) + XT-DebugServer V5.18.5 |
| Loader    | xfel v1.3.6                                                 |

---

## Issue 1: PMP Locked the Code Section as Non-Executable

### Symptom

Attaching GDB showed the PC halted on the very first instruction of `mtvec`:

```
pc      = 0x40000100        ← equals mtvec, the trap handler entry
mcause  = 0x1               ← Instruction access fault
mepc    = 0x40000100
mtval   = 0x40000100
```

Having `mepc == mtval == mtvec` indicates that **even the exception handler entry cannot be fetched**, trapping the core in an infinite double-fault loop.

### Diagnosis

Inspecting `pmpcfg0` immediately revealed the cause:

```
pmpcfg0   = 0x00898b88
pmpaddr0  = 0x8000        → 0x20000
pmpaddr1  = 0x10000000    → 0x40000000
pmpaddr2  = 0x10004000    → 0x40010000
```

Breaking `pmpcfg0` down byte by byte:

| entry | cfg    | Meaning                    |
| ----- | ------ | -------------------------- |
| 0     | `0x88` | L=1, A=TOR, no permissions |
| 1     | `0x8b` | L=1, A=TOR, R+X            |
| 2     | `0x89` | L=1, A=TOR, **R only**     |

With `CONFIG_PMP_USE_TOR_MODE=y`, TOR regions are **contiguous**, resulting in the following physical layout:

| region | Range                          | Permissions                 |
| ------ | ------------------------------ | --------------------------- |
| 0      | `[0x00000000, 0x00020000)`     | None                        |
| 1      | `[0x00020000, 0x40000000)`     | R+X                         |
| 2      | **`[0x40000000, 0x40010000)`** | **R only, locked with L=1** |

However, `_start`, the trap handler (`0x40000100`), and `pmp_enable()` (`0x400031c4`) **all reside within this 64 KB range**.

`pmp_enable()` writes each PMP entry sequentially with `PMP_L` set. The moment entry `i=2` writes `0x89` into `pmpcfg2`, the memory region containing `pmp_enable()` itself becomes read-only, non-executable, and locked. **The very next instruction fetch faults immediately**; jumping to `mtvec` faults again because the handler lies in the same region, and with `L=1` the entry cannot be cleared before a reset.

### Root Cause

`CONFIG_ARCH_START_ADDRESS` had been modified locally to `0x40000000`, colliding with `CONFIG_SYS_CONFIG_PACK_ADDRESS=0x40000000`:

```c
/* arch/risc-v/sun252iw2/sun252i.c */
#ifdef CONFIG_SYS_CONFIG_PACK
    /*sys_config: 0x40000000~0x40010000, 64K size*/
    pmp_add_region(CONFIG_SYS_CONFIG_PACK_ADDRESS,
        CONFIG_SYS_CONFIG_PACK_ADDRESS + CONFIG_SYS_CONFIG_PACK_DATA_SIZE, PMP_R);   // Read-only
#endif

    /* code region */
    pmp_add_region((unsigned long)__text_start__,
                    (unsigned long)__etext, PMP_R | PMP_X);                          // R|X
```

The `sys_config` region is registered first, followed by the code region, and the two **completely overlap**. When `mem_region_add()` merges or splits regions, the overlapping area retains the earlier read-only attribute, **stripping the `X` permission from the code section**.

Comparing against other board configurations makes this clear:

| board                                                    | `CONFIG_ARCH_START_ADDRESS`                 | Result              |
| -------------------------------------------------------- | ------------------------------------------- | ------------------- |
| f101s3/evb1, f101s3/pro, f101s3/evb1_hal_v2, f101s2/evb1 | `0x40010000`                                | ✅ No overlap       |
| **f101s3/yuzukineko**                                    | **`0x40000000`** (uncommitted local change) | ❌ Complete overlap |

In the original `add yuzukineko board` commit, this value was **`0x40010000`**.

### Fix

Restored `CONFIG_ARCH_START_ADDRESS` to `0x40010000` and rebuilt. The resulting PMP table entry was verified on hardware:

```
PMP 4: TOR L [0x40010000 - 0x4014A000) : R X : pmpaddr:0x10052800 prot:0x8d
```

**The code region regained `X` permission, and `pmp_enable()` completed cleanly.**

---

## Issue 2: Missing sys_config Pack

After fixing the PMP overlap, the infinite fault loop disappeared, yet the UART still produced no output. Single-stepping with GDB traced execution to:

```
_start  →  start_kernel  →  prvSetupHardware  →  pmp_init ✅  →  hal_cfg_init ❌
```

It crashed inside `hal_cfg_init()`:

```
EXC_LOAD_ACCESS
mcause = 0x5            ← Load access fault
mepc   = 0x400173ac
mtval  = 0x6d82d820     ← Out-of-bounds address
```

The faulting instruction:

```asm
400173a8:  mul     a4,a1,a3        # a4 = (a1-1) * 40
400173ac:  th.lrw  a4,s0,a4,0      # Load *(s0 + a4) → fault
```

Backtrace:

```
#1  script_parser_init (script_buf=0x40000030, @entry=0x40000000)
#2  __init_sys_config (data_start_addr=0x40000000, data_size=0x10000)
#3  init_sys_config
#4  hal_cfg_init
#5  prvSetupHardware
#6  start_kernel
#7  _start
```

Inspecting `0x40000000` directly showed:

```
0x40000000:  0x01234567  0x01234568  0x01234569  0x0123456a
0x40000010:  0x0123456b  0x0123456c  0x0123456d  0x0123456e
```

**An incrementing test pattern** — residual data from PSRAM power-on initialization, not a valid `sys_config` pack.

### Root Cause

`hal_cfg_init()` reads and parses the `sys_config` pack from `CONFIG_SYS_CONFIG_PACK_ADDRESS` (`0x40000000`). In a normal boot flow, **boot0/SPL performs this step**: it loads the pack from the `sys_config` flash partition to `0x40000000` before jumping to the RTOS.

When loading the RTOS directly via xfel/GDB, nothing populates `0x40000000`. The parser interprets uninitialized PSRAM garbage as a header, extracts an invalid offset, computes `s0 + a4 = 0x6d82d820`, and triggers a load access fault.

### Fix

Write the packaged `sys_config` binary to `0x40000000` before starting the RTOS:

```
xfel write 0x40000000 out/f101s3/yuzukineko/image/config.fex
```

`config.fex` is the compiled binary form of `sys_config.fex` (subtype `SYS_CONFIG_BIN00` in `image.cfg`), with a distinctive header:

```
000000: 31 00 00 00   ← 49 entries
        00 58 00 00   ← 0x5800 = 22528 bytes, matching the file size
        01 00 00 00
        02 00 00 00
000010: "product"     ← first section name
```

### Result

```
** Welcome to F101_C907 FreeRTOS V1.6.0 **
SystemInit Done: cost 37262 us
free run success!
```

---

## Operational Pitfalls Encountered

These behaviors are worth documenting because overlooking them easily leads debugging in the wrong direction.

### 1. xfel (FES) and the JTAG Debugger Are Mutually Exclusive

Both tools control the same CPU core and must be used in **strict sequence**:

| Board State                            | xfel Available?                  | GDB Available? |
| -------------------------------------- | -------------------------------- | -------------- |
| Freshly powered on, halted in BROM/FES | ✅                               | Partial        |
| DebugServer holding the core (halt)    | ❌ Reports `No FEL device found` | ✅             |
| RTOS already running                   | ❌                               | ✅             |

The correct workflow is: **complete all memory preparation with xfel first, then hand control over to the debugger**. Do not interleave them.

### 2. Once Locked, PMP Also Blocks Debugger Writes

A PMP entry with `L=1` cannot be modified. When a RISC-V debugger performs memory access via abstract commands, it **executes loads/stores on behalf of the hart, which remain subject to PMP enforcement**.

This produced a misleading symptom during debugging:

```
(gdb) restore C:/Users/gloom/config.fex binary 0x40000000
Restoring binary file ... into memory (0x40000000 to 0x40005800)

(gdb) x/4xw 0x40000000
0x40000000: 0x01234567 0x01234568 ...     ← still the old values
```

`restore` reported success, yet reading back showed unchanged memory — because `[0x40000000, 0x40010000)` was configured as **R-only + L**, **readable but non-writable**.

**Conclusion: the `sys_config` pack must be written before the RTOS boots and configures PMP.**

### 3. Reading Uninitialized DRAM Hangs DebugServer

Reading `0x40000000` before PSRAM initialization yields:

```
ERROR: After reading memory region with start_addr 0x40000000,
       end_addr 0x40000004 gets ABSTRACTCS.busy == 1 ...
Connection to CPU 0 is lost
```

`ABSTRACTCS.busy` stalls and drops the debug connection. **Use `xfel hexdump` (which runs over FES without touching the debugger) to verify memory instead of reading uninitialized DRAM from GDB.**

---

## Appendix: Can `sys_config` Be Bundled into the Binary?

**Not in the current layout, though it can be concatenated manually.**

```
0x40000000 ┌──────────────────────┐
           │ sys_config pack 64K  │  ← CONFIG_SYS_CONFIG_PACK_ADDRESS
0x40010000 ├──────────────────────┤
           │ rt_system.bin (1.3MB)│  ← CONFIG_ARCH_START_ADDRESS / entry
0x4015BBF8 └──────────────────────┘
```

`rt_system.bin` is a flat binary and **must be laid out contiguously starting from its link address**. Because it begins at `0x40010000`, it cannot contain data at `0x40000000`. In a standard boot flow, these are two separate firmware artifacts loaded independently by boot0/SPL.

To combine them into a single image, pad `config.fex` to 64 KiB and append `rt_system.bin`:

```
config.fex padded to 65536 bytes  ||  rt_system.bin   →  combined.bin

xfel write 0x40000000 combined.bin
xfel exec  0x40010000          ← Note: entry is 0x40010000, not 0x40000000
```

This reduces loading to a single `write` command, effectively replicating on the host what boot0 does on the target.

> This also explains why **the initial `ARCH_START=0x40000000` change was fatal** — it placed the RTOS image directly inside the `sys_config` pack slot, where PMP then locked it down.

---

## Appendix: SPI NOR Errors Are Expected

The boot log also prints alarming-looking SPI NOR errors:

```
spinor: spinor info magic err!, magic: ծʪ꺪@
spinor: boot_param header magic err!, magic:
[E] spif_boot_try_delay_param()710 - spif update delay param error
spinor: enable write failed
spinor: write lock all failed
spinor: init nor flash failed
```

This is **expected behavior** — there is no `boot_param` partition in this direct-load setup, so failing to read the magic value is normal and not a bug.

(Side note: `init nor flash failed` is actually followed by a null-pointer dereference crash: `mcause=0x5, mtval=0x2c`, caused by reading `NULL->field_0x2C`, indicating that the caller failed to check the `spinor` initialization return value. This is a minor independent bug unrelated to the two root causes above.)

---

## Summary

| Issue                         | Root Cause                                                                                 | Fix                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Immediate crash, no output    | `ARCH_START` collided with `SYS_CONFIG_PACK_ADDRESS`; PMP locked `.text` as non-executable | Restore `ARCH_START` to `0x40010000`                  |
| Still no output after PMP fix | Direct loading via xfel/GDB left `0x40000000` without a `sys_config` pack                  | Run `xfel write 0x40000000 config.fex` before loading |

Both failures stemmed from **bypassing the standard boot flow**: skipping boot0/SPL meant manually fulfilling the two prerequisites it normally handles silently — maintaining the expected PMP region layout and loading the `sys_config` pack.
