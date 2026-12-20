---
title: 'Running Arduino on Zephyr: Link-Time Tricks with a Prebuilt Core'
date: 2026-10-02 00:00:00
tags: [Zephyr, Arduino, RISC-V, Linker, Allwinner, F101]
---

## Motivation: Arduino Expects Sub-Second Builds, Zephyr Does Not

The Arduino workflow is simple: click "Upload," and seconds later the board runs your `.ino`. Under the hood, the IDE invokes `gcc`, links according to recipes in `platform.txt`, and calls an upload tool to flash the firmware. There is no configuration system and no dependency graph — just a few command lines.

Zephyr operates in a completely different paradigm: `west` + CMake + Ninja, thousands of Kconfig symbols, devicetrees compiled into C macros prior to the build, and external modules (CherryUSB, OpenCORE AAC, etc.). While effective for kernel developers, this setup is prohibitive for users who just want to blink an LED: editing one line around `digitalWrite` forces a kernel relink, and users must first install a Python virtualenv, `dtc`, and the full source tree.

Accordingly, a strict design constraint was established from the start:

> **The user machine should only need Arduino IDE (or `arduino-cli`), a RISC-V GCC toolchain, and `xfel`.**

That totals roughly 85 MB, works out of the box, and requires zero knowledge of Zephyr. Everything else — kernel, drivers, protocol stacks, and decoders — must be resolved on the maintainer side and shipped inside the platform package.

## Breaking Down the Problem: What a Sketch Actually Needs from Zephyr

Deconstructing the dependency reveals that a Sketch requires only three things from Zephyr:

1. **Function addresses** — the memory locations of `digitalWrite`, `Serial.print`, `malloc`, etc.
2. **Header files** — `Arduino.h` transitively includes Zephyr GPIO headers, `k_sleep`, and `CONFIG_*` macros from `autoconf.h`.
3. **libc** — `memcpy`, `printf`, and related functions must share the exact same implementation used by the Core.

Every design decision in this system stems from addressing these three requirements and managing their side effects.

| Requirement        | Solution                                                                      |
| ------------------ | ----------------------------------------------------------------------------- |
| Function addresses | Treat the Core as a symbol table at link time: `ld --just-symbols=core.elf`   |
| Header files       | Probe-export referenced headers into `prebuilt/include` during Core build     |
| libc               | `-nostdinc` / `-nostdlib`, forcing Sketch and Core onto the same minimal libc |

## Overall Architecture

```mermaid
flowchart LR
    subgraph maint["Maintainer Side (rarely executed)"]
        Z["Zephyr Source Tree<br/>Drivers / Kernel / Modules"]
        L["Arduino Core + Library Impl<br/>src/core, libsrc/*"]
        BC["tools/build-core<br/>west build + second link"]
        Z --> BC
        L --> BC
        BC --> CE["core.elf<br/>(with symbols, for linking)"]
        BC --> CF["core.flash<br/>(header page + core.bin)"]
        BC --> HD["Staged Headers<br/>prebuilt/include"]
    end

    subgraph user["User Side (every Upload)"]
        INO[".ino / .cpp"] --> GCC["riscv-none-elf-gcc<br/>-nostdinc -mno-relax"]
        HD --> GCC
        GCC --> LD["ld -T sketch.ld<br/>--just-symbols=core.elf"]
        CE --> LD
        LD --> SK["sketch.bin<br/>(fixed window 0x40E00000)"]
    end

    SK --> UP["upload.sh / xfel"]
    CF --> UP
    UP --> FL[("SPI NOR")]
```

The Core is built only once: the Zephyr kernel, all drivers, Arduino API implementations, and libraries such as Display, Audio, USBHost, and MP4Player are compiled into a single ELF. Each Sketch is linked into a fixed memory window, using `--just-symbols` to treat the Core as an external address directory so calls to `digitalWrite` resolve directly to absolute addresses inside the Core.

There is no dynamic linker, no runtime relocation, and no ELF loader: every address is finalized at link time.

## Compilation: Extracting Zephyr Headers for the User

A Sketch writes `#include <Arduino.h>`, which pulls in Zephyr headers, yet the user does not have the Zephyr source tree.

The workaround is straightforward and effective: after building the Core, `tools/build-core` performs a **probe compilation** using `gcc -M -MG` on a `.cpp` file that includes all library headers. This collects the exact list of referenced headers and copies them into `prebuilt/include` (shared headers) and `prebuilt/<variant>-core/include` (board-specific headers such as `autoconf.h` and `devicetree_generated.h`). The distributed Core package thus bundles everything needed for compilation.

Key flags in `platform.txt`:

```ini
compiler.common.flags=-mno-relax -msmall-data-limit=0 -Os \
    -ffunction-sections -fdata-sections -fno-common -fno-pic -fno-pie \
    -fno-asynchronous-unwind-tables -nostdinc -D__ZEPHYR__=1 ...

compiler.sys.includes=\
    -imacros{prebuilt.path}/{variant}-core/include/zephyr/autoconf.h \
    -imacros{prebuilt.path}/include/zephyr/toolchain/zephyr_stdint.h \
    -I.../include -isystem .../libc-minimal -isystem .../libc-common -isystem .../cpp-minimal

compiler.cpp.flags=-std=gnu++17 -nostdinc++ -fno-exceptions -fno-rtti -fcheck-new -fpermissive
```

Several non-obvious details matter here:

- **`-nostdinc` is mandatory.** Toolchain-bundled newlib headers must be excluded so the Sketch and Core use the exact same libc (Zephyr minimal libc). Otherwise, struct layouts such as `struct stat`, `FILE`, or `errno` diverge, causing silent corruption when calling Core functions — builds and links succeed, but data is misaligned at runtime.
- **`-imacros autoconf.h`.** Zephyr headers rely heavily on `CONFIG_*` conditionals, so the Sketch must see the exact configuration used when building the Core. `-imacros` implicitly injects macro definitions into every translation unit without introducing declarations.
- **`-fno-exceptions -fno-rtti`.** The Core lacks a C++ exception runtime; disabling both avoids ABI mismatches.
- **Bounded C++ support.** Classes, templates, and `new`/`delete` (backed by the Core heap) work normally, while exceptions and RTTI are unavailable. This is an inherent trade-off of the prebuilt ABI model rather than a configuration issue.

## Linking: Turning the Core into an Address Book with `--just-symbols`

The Sketch link command (`recipe.c.combine.pattern`) looks like this:

```bash
g++ -mabi=ilp32d -march=rv32imafdc... -nostdlib -static \
    -Wl,--no-relax -Wl,--gc-sections \
    -Wl,-u,f101_sketch_header \
    -Wl,-T,prebuilt/sketch.ld \
    -Wl,--just-symbols=prebuilt/<variant>-core/core.elf \
    -o sketch.elf  sketch.o ... core.a  -lm -lgcc
```

`--just-symbols=core.elf` is the core mechanism: `ld` reads only the symbol table of `core.elf` and treats those entries as **absolute symbols**, without merging any Core sections. The resulting `sketch.elf` contains only Sketch sections, while calls such as `digitalWrite` are already patched with their real Core addresses.

With `-nostdlib`, libc calls (`memcpy`, `printf`, etc.) resolve to the Core's implementation; only `libm` and `libgcc` (soft-float helpers, `__muldi3`, etc.) are linked from the toolchain.

`-u f101_sketch_header` prevents a subtle trap: because the Sketch header is referenced only by the linker script and not by C/C++ code, `--gc-sections` would strip it unless forced via `-u`, leaving an empty window on the target.

### An Easily Overlooked Detail: 14 MiB Exceeds `jal` Range

The Sketch resides at `0x40E00000` and the Core at `0x40000000`, a distance of 14 MiB. The `jal` instruction has a 20-bit immediate with an implicit zero LSB, limiting its reach to ±2^20 bytes (±1 MiB). A single instruction cannot bridge the gap, so cross-window calls split into an `auipc` + `jalr` pair:

```
# Before relocation (in object file): both immediates are 0, pending linker resolution
auipc  ra, 0        # R_RISCV_CALL
jalr   ra, 0(ra)    # R_RISCV_CALL

# After linking (assuming call site at 0x40E00010, digitalWrite at 0x40000000)
40e00010:  auipc  ra, 0xff200    # ra = 0x40E00010 - 0xE00000 = 0x40000010
40e00014:  jalr   ra, -16(ra)    # 0x40000010 - 16           = 0x40000000
```

`auipc` shifts its 20-bit immediate left by 12 bits to span ±2 GiB, and `jalr` adds a 12-bit signed offset, decomposing the negative 14 MiB displacement into a high-20-bit adjustment and a low-12-bit correction. Because `hi20` adds `0x800` before arithmetic right-shifting, the upper 20 bits are compensated by the signed negative offset in `jalr`.

`-mno-relax` and `-msmall-data-limit=0` specifically support this sequence. Since the 14 MiB distance exceeds `jal` range, linker relaxation cannot shorten the sequence anyway; disabling relaxation preserves `auipc`/`jalr` intact and keeps section sizes deterministic. `-msmall-data-limit=0` disables small-data addressing because `gp` is not initialized to Zephyr's small-data base when Sketch code runs, making any `gp`-relative access invalid.

As a result, the Sketch image layout (`.header` at offset 0 and `image_end` determining copy length) remains completely predictable.

## Pitfall 1: `--gc-sections` Strips Unused Core Symbols

When linking a Sketch, undefined reference errors appear if `--gc-sections` pruned functions from `core.elf` that the Core itself never called — such as `strtok` from libc, a driver public API, or Zephyr's `k_mutex_lock`.

`build-core` resolves this by **linking twice**:

```mermaid
flowchart TD
    A["west build (1st pass)<br/>produces app.dir/*.obj and libc/libcpp .a"] --> B["nm -g --defined-only -P<br/>collect global symbols<br/>(exclude __device_dts_ord*, z_*)"]
    B --> C["generate exports.rsp<br/>one -u symbol per line"]
    C --> D["cmake -DARDUINO_EXPORTS=exports.rsp<br/>zephyr_ld_options(-Wl,@exports.rsp)"]
    D --> E["ninja relink<br/>all symbols forced via -u"]
    E --> F["core.elf: ~2700 exported global symbols"]
```

First, a normal build runs. `nm` extracts all defined global symbols from the application object files and static libraries (excluding internal devicetree and Zephyr internal symbols), writes them as `-u` flags into an export list, and relinks the Core. `core.elf` thus exposes a **complete, stable ABI** covering the Arduino API, libc, C++ runtime support, and public Zephyr APIs.

## Pitfall 2: Version Mismatch Between Sketch and Core

A Sketch hardcodes Core function addresses directly into its instruction stream. If a different Core image is flashed on the board, every call jumps to an arbitrary offset and crashes without warning.

Protection is provided by an absolute symbol `core_id`:

- During Core linking, `--defsym=f101_core_id_value=<id>` defines an absolute symbol holding the build ID.
- The Sketch header records this value in its `core_id` field (populated by `sketch_entry.cpp` and resolved via `--just-symbols` from the `core.elf` used at link time).
- On startup, the Core compares its own ID against the Sketch header's `core_id`; on mismatch, it prints `the sketch was built for another core (id ..., core ...)` and halts.

Because the ABI is statically bound, explicit version validation is essential to fail loudly rather than execute garbage instructions.

## The Contract: One Header Struct and One Linker Script

A Sketch has no `main()` and no startup code of its own; it is driven by the Core's `main()`. The contract between them is defined by `sketch_abi.h`:

```c
#define F101_SKETCH_BASE  0x40E00000u
#define F101_SKETCH_SIZE  0x00200000u
#define F101_SKETCH_MAGIC 0x31303146u   /* "F101" */

struct f101_sketch_header {
    uint32_t magic, abi, core_id;
    void (*setup)(void);
    void (*loop)(void);
    void (*serial_event)(void);
    void (*serial_event1)(void);
    void (**init_array_start)(void);   /* C++ global constructor table */
    void (**init_array_end)(void);
    uint32_t bss_start, bss_end;       /* zeroed by Core */
    uint32_t image_end;                /* used by loader to determine copy size */
};
```

This struct is populated by `sketch_entry.cpp` (compiled into every Sketch), placed in `.f101_header`, and positioned at the very start of the window by `sketch.ld`.

Consequently, `setup` and `loop` are not located by symbol name; instead, the Core reads a struct at a fixed address. The Core requires zero knowledge of Sketch symbols — coupling is reduced strictly to a known base address and struct layout.

Section layout in `sketch.ld`:

```
0x40E00000  .header       f101_sketch_header
            .text         code
            .rodata       read-only data
            .init_array   C++ constructor table (__init_array_start/end)
            .data         initialized data   ← __sketch_image_end
            .bss (NOLOAD) omitted from binary; zeroed by Core before Sketch start
0x41000000  Window end (2 MiB)
```

`.eh_frame`, `.comment`, and `.note` are discarded via `/DISCARD/`. `.bss` is marked `NOLOAD`, so `sketch.bin` omits zero-filled bytes while reserving address space in the window. `-fpic` is unnecessary: the SoC MMU is disabled, all addresses are physical, and fixed-address static linking is both simplest and most reliable.

## Memory Layout

Although the F101 has an MMU, the Core leaves it disabled — no address translation, no page tables, and no process isolation. Core, Sketch, heap, and stacks operate directly in a single flat physical address space.

### PSRAM (16 MiB)

```
0x41000000 ┬──────────────────────────────  PSRAM End
           │
           │   Sketch Window  2 MiB
           │   .header / .text / .rodata / .init_array / .data / .bss
0x40E00000 ┼──────────────────────────────  F101_SKETCH_BASE
           │
           │   libc Heap (CONFIG_COMMON_LIBC_MALLOC_ARENA_SIZE=-1)
           │   — occupies all space between Core image end and Sketch window
           │     used by String, new, malloc, SD buffers, framebuffers
           │
0x400E7xxx ┼──────────────────────────────  Core Image End (~925 KB)
           │   datas / sw_isr_table
0x4008C2C0 ┤   noinit   ~358 KiB (stacks, DMA buffers, etc.)
0x40071000 ┤   bss      ~109 KiB
           │   rodata   ~76 KiB
           │   driver API area, device_area, init_array, etc.
           │   text     ~370 KiB   (Zephyr kernel + drivers + Arduino API + libs)
0x40000640 ┤
0x40000000 ┴──────────────────────────────  Core Entry __start (rom_start)
```

> Sizes are taken from `size -A core.elf`; exact values vary per build and serve as order-of-magnitude references.

Two points stand out here:

**First, `prebuilt.overlay` shrinks Zephyr's `&sram0` to `0x40000000 .. 0x40E00000` (14 MiB).** Because Zephyr's libc malloc arena spans "all available RAM above the link end," capping SRAM at the Sketch window boundary ensures the heap stops right below the Sketch window and never overwrites it — requiring only a single devicetree node change with zero libc edits.

**Second, `bss`/`noinit` are placed before `datas`.** In this flat binary layout, `core.bin` pads zero-initialized sections into the image file, inflating `core.bin` to ~925 KB (far larger than `text + rodata`). This trades download speed for RAM partitioning simplicity — acceptable because the Core is flashed rarely.

### SPI NOR (16 MiB)

```
0x000000  ┬ Stage-1 Loader (SyterKit app)  Copy 1
0x010000  ┤                                Copy 2
0x020000  ┤                                Copy 3     ← boots even if a copy is corrupted
0x030000  ┼ Core Header Page (4 KiB, "FARD")
0x031000  ┤ core.bin (max 0x4CF000)
0x500000  ┼ sketch.bin (max 2 MiB, starts with f101_sketch_header)
0x700000+ │ Free
```

The Core header page is an 8-word little-endian `struct arduino_boot_header`:

```
+0x00  magic        0x44524146 "FARD"
+0x04  version      1
+0x08  core_load    0x40000000    PSRAM address and entry point
+0x0C  core_size    core.bin size in bytes
+0x10  core_id      build ID
+0x14  sketch_load  0x40E00000
+0x18  sketch_max   0x00200000
+0x1C  reserved
(padded with 0xFF to 4 KiB)
```

## Boot Sequence

```mermaid
sequenceDiagram
    autonumber
    participant ROM as BROM
    participant SPL as Loader (SRAM)
    participant NOR as SPI NOR
    participant PS as PSRAM
    participant Core as Zephyr Core
    participant SK as Sketch

    ROM->>NOR: Read loader at 0x0 (fallback 0x10000/0x20000 on error)
    ROM->>SPL: Load into SRAM and execute
    SPL->>SPL: Init UART3 / PSRAM / SPIF
    SPL->>NOR: Read 0x30000 header page, verify "FARD" and version
    NOR-->>PS: core.bin → 0x40000000
    SPL->>NOR: Read 0x500000 sketch header, get image_end
    NOR-->>PS: sketch.bin → 0x40E00000
    SPL->>Core: Jump to core_load (__start)
    Note over Core: SoC early init: CPU CSRs, caches, console clocks<br/>Zephyr boot: PRE_KERNEL / POST_KERNEL / APPLICATION init
    Core->>Core: main(): init(), initVariant()
    Core->>Core: Flush D-cache, invalidate I-cache
    Core->>SK: Check magic / abi / core_id
    alt Verification failed
        Core->>Core: printk warning and idle loop
    else Passed
        Core->>SK: memset(.bss)
        Core->>SK: Invoke init_array (C++ global constructors)
        Core->>SK: setup()
        loop forever
            Core->>SK: loop()
            Core->>SK: serialEvent / serialEvent1 (if data available)
            Core->>Core: yield()
        end
    end
```

**1. Why caches must be flushed.** The loader writes the Sketch into PSRAM via CPU/DMA, leaving stale lines in the Core's I-cache and D-cache. `main()` calls `sys_cache_data_flush_and_invd_all()` followed by `sys_cache_instr_invd_all()` so the CPU fetches the newly loaded instructions. Omitting this causes intermittent, hard-to-diagnose crashes.

**2. Why `.bss` is zeroed by the Core.** A Sketch has no `crt0`, and `.bss` is marked `NOLOAD`; the loader copies nothing for it, and the binary contains no trailing zeros. The Core therefore runs `memset` over `bss_start..bss_end` from the header.

**3. C++ global objects.** The Core iterates through `init_array_start..init_array_end`, equivalent to standard CRT `__libc_init_array`, ensuring globals such as `String s = "x";` are properly constructed.

**4. `setup`/`loop` run in Zephyr's main thread.** `main()` is Zephyr's main thread, given a 16 KiB stack (`CONFIG_MAIN_STACK_SIZE=16384`) because Sketches frequently allocate large stack buffers that would silently overflow a 1 KiB default stack. Calling `yield()` cedes CPU time to background Zephyr threads (USB, audio, display refresh, etc.), allowing Arduino's single-threaded model to coexist with the RTOS.

**5. Deferred device initialization.** Display, backlight PWM, MIPI DBI, and USB PHY nodes are marked `zephyr,deferred-init` in the devicetree so Zephyr skips them at boot — many share pins and power rails (e.g., display and DBI share PD0..PD5 and are mutually exclusive). `device_init()` is invoked only when the corresponding library's `begin()` is called, so unused peripherals never claim pins.

**6. Exclusive `Serial` console.** `prj.conf` disables Zephyr Shell and UART logging backends so kernel logs never interleave with `Serial` output.

## Uploading: From IDE to Board

```bash
xfel version                                # verify FEL mode
xfel spinor write 0x0       boot.img
xfel spinor write 0x30000   core.flash
xfel spinor write 0x500000  sketch.bin
xfel write 0x20000 arduino_boot_fel.bin && xfel exec 0x20000
```

The final step loads the stage-1 loader into SRAM at `0x20000` and executes it directly, **eliminating the need for a power cycle**. Flashing requires holding the FEL button at power-on, and FEL exits once `exec` runs, making each upload self-contained. On subsequent resets, the board boots autonomously from SPI NOR without a host PC.

## Trade-offs

- **The Sketch is strictly a client of the Core.** Any desired functionality must already be compiled into the Core. Precompiled libraries consume Flash and RAM even when unused by a given Sketch, requiring unused drivers to be disabled in the Core's Kconfig.
- **Fragile ABI.** Rebuilding the Core shifts every symbol address, requiring all Sketches to be relinked — hence `core_id`.
- **Headers must stay strictly synchronized with the Core.** Any mismatch in `autoconf.h`, struct layout, or libc version manifests as subtle runtime corruption rather than compile-time errors.
- **Fixed window.** Sketches are capped at 2 MiB, and heap capacity is 14 MiB minus the Core image size.
- **Restricted C++.** No exceptions and no RTTI.

In return, the user-side toolchain stays around 85 MB, compilation touches only the Sketch itself, and there is no runtime relocation, no GOT/PLT, and no page tables or virtual memory overhead.

## Summary

Encapsulating Zephyr's build complexity inside a prebuilt `core.elf` lets a Sketch build with a single standard GCC compile and link step, bound together by three mechanisms:

1. **`--just-symbols=core.elf`** — symbols resolve directly to fixed addresses, eliminating dynamic loading.
2. **Fixed window + header struct** (`0x40E00000` + `f101_sketch_header`) — lets the Core invoke `setup`/`loop`, run global constructors, and clear `.bss` without knowing any Sketch symbols.
3. **`core_id` absolute symbol + two-pass `-u` export** — ensures complete symbol availability and enforces version consistency.

Combined with SyterKit's two-stage boot (BROM → SRAM loader → Core in PSRAM → Sketch), this delivers an Arduino workflow backed by the Zephyr kernel.
