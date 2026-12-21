---
title: 'Adding Sv32 MMU and Demand Paging to Zephyr on RISC-V Without SBI'
date: 2026-10-04 00:00:00
tags: [Zephyr, MMU, RISC-V, Linker, Allwinner, F101]
---

The target platform is a YuzukiNeko development board powered by a T-Head C907 RISC-V core (`rv32imafdcv`) with 16 MB PSRAM, no SBI, and a kernel running directly in Machine mode (M-mode).

The objective is to let mGBA read a 16 MiB GBA game ROM as a contiguous 16 MiB memory buffer on a board that has only 16 MB of physical RAM in total.

This is achieved by adding Sv32 MMU support and demand paging to Zephyr for RISC-V, backed by a file on the SD card. mGBA itself remains unmodified.

# MMU Fundamentals

Readers already familiar with MMUs may skip this section; later sections build only on the concepts summarized here.

## Virtual and Physical Addresses

When the CPU executes `lw a0, 0(a1)`, register `a1` holds a virtual address. With the MMU enabled, hardware translates that virtual address into a physical address prior to memory access. Translation rules reside in in-memory page tables populated by the OS.

Mappings do not need to be one-to-one:

- Two distinct virtual addresses can map to the same physical memory.
- A virtual address may temporarily have no backing physical memory, with its data residing on the SD card.
- The virtual address space can exceed physical memory capacity.

The ROM window relies on the latter two properties: 16 MiB of contiguous virtual address space is allocated, while only a subset is resident in physical RAM at any time.

## Pages

Translation operates at page granularity. In Sv32, each page is 4 KiB. A 32-bit virtual address splits into a 20-bit virtual page number (VPN) and a 12-bit page offset that passes through translation unchanged.

```d2
direction: right

va: "32-bit Virtual Address (VA)"
vpn1: "VPN[1]\nbits 31..22 (10 bits)"
vpn0: "VPN[0]\nbits 21..12 (10 bits)"
off: "Page Offset\nbits 11..0 (12 bits)"

l1: "Index Root Table\nby VPN[1]"
l2: "Index L2 Table\nby VPN[0]"
ppn: "Physical Page Number\n(PPN)"
pa: "Physical Address (PA)\nPPN || Page Offset"

va -> vpn1
va -> vpn0
va -> off
vpn1 -> l1
l1 -> l2
vpn0 -> l2
l2 -> ppn
ppn -> pa
off -> pa
```

## Sv32: Two-Level Page Tables

Sv32 is RISC-V's 32-bit paging scheme using two levels:

- Root page table: 1024 entries × 4 bytes = 4 KiB (one page), indexed by `VPN[1]` (bits 31..22).
- Level-2 (L2) page table: also 1024 entries × 4 KiB, indexed by `VPN[0]` (bits 21..12) when pointed to by a root entry.

One L2 table covers 1024 pages, or 4 MiB of virtual space. A root entry can also act directly as a leaf, mapping a 4 MiB megapage without a second-level lookup. Megapages are used for peripherals and the kernel image.

```d2
direction: down

satp: "satp Register\nholds PPN of root table"
root: "Root Page Table (L1)\n1024 entries"
l2: "L2 Page Table (L2)\n1024 entries"
p4: "Direct Physical Address\n(4 MiB megapage)"
p1: "Obtain PPN\n(4 KiB page)"
fault: "Page Fault"

satp -> root
root -> l2: "Pointer entry: L2 table"
root -> p4: "Leaf entry: 4 MiB megapage"
root -> fault: "V = 0: Invalid"
l2 -> p1: "Leaf entry: 4 KiB page"
l2 -> fault: "V = 0: Invalid"
```

Each Page Table Entry (PTE) is 32 bits wide:

- `31..10`: PPN (physical address = PPN × 4096)
- `9..8`: RSW, two bits reserved for software and ignored by hardware; bit 8 is used here to mark a paged-out page
- `7`: D (Dirty), set when written
- `6`: A (Accessed), set when accessed
- `5`: G (Global)
- `4`: U (User-accessible)
- `3`: X (Executable)
- `2`: W (Writable)
- `1`: R (Readable)
- `0`: V (Valid); accessing a `V=0` entry always triggers a page fault

When `R=W=X=0`, the entry points to a next-level table; if any of `R/W/X` is 1, the entry is a leaf.

The `satp` CSR specifies the translation mode and root table location: `MODE=1` (top bit) selects Sv32, and the lower 22 bits store the root table's PPN. At runtime on this board, `satp = 0x80040126`, meaning `MODE=1` with the root table at `0x40126000`.

## TLB

Performing two memory reads per access is too expensive, so hardware caches recent `VPN → PPN` translations in the Translation Lookaside Buffer (TLB). This has two implications:

- Modifying a PTE requires executing `sfence.vma` to invalidate stale TLB entries. For simplicity, this implementation flushes the entire TLB on every PTE update rather than optimizing per-page invalidations.
- TLB capacity is limited (~256 entries on this CPU). Scattered 4 KiB page accesses increase miss rates, whereas a single 4 MiB megapage occupies only one TLB slot instead of 1024. The image mapping section presents measured differences.

## Page Faults

When `V=0` (or permissions/A/D bits are unsatisfied), memory access is aborted and the CPU traps to the exception handler with:

- `mcause`: exception cause (13 for load page fault, 15 for store page fault)
- `mtval`: faulting virtual address
- `mepc`: address of the faulting instruction; returning via `mret` re-executes that instruction

Demand paging relies on this mechanism: the fault handler can perform arbitrary work — such as reading 4 KiB from the SD card — update the PTE to valid, and return so the re-executed instruction succeeds transparently.

## Demand Paging

The standard demand paging workflow:

1. A virtual memory region is registered with all PTEs marked invalid, indicating data is not yet resident.
2. Code accesses a page and triggers a page fault.
3. The kernel allocates a free page frame (4 KiB of physical RAM), loads data into it, updates the PTE, and retries the instruction.
4. When no free frames remain, an in-use page is evicted (page replacement); if dirty, it is written back first.
5. The backing store holds the underlying page contents for page-in reads and dirty page-out writes.

Zephyr already provides generic demand paging logic (`kernel/mmu.c` and eviction policies under `subsys/demand_paging/eviction/`). What is missing is the architecture layer: PTE manipulation and invoking generic fault handling from the trap path. Zephyr 4.2 lacked this support for RISC-V, so it had to be implemented from scratch.

# Requirements and Constraints

## Requirements

mGBA loads a ROM by opening a `VFile` and calling `map()` to obtain a pointer covering the entire ROM, through which the emulator performs all reads. GBA cartridge ROMs reach up to 32 MiB, with major titles commonly sized at 16 MiB.

Board memory is partitioned as follows:

```d2
psram: "16 MB PSRAM Allocation (Paged Configuration)" {
  grid-rows: 1
  grid-gap: 12

  code: "Code, data, stacks, etc.\n4,208 KiB (~4.1 MiB)\n25.8%"
  heap: "Static malloc arena\n5,120 KiB (5.0 MiB)\n31.4%"
  frames: "Page frame pool (ROM & mappings)\n6,992 KiB (~6.8 MiB)\n42.8%"
}
```

Values are in KiB, totaling 16320 KiB — matching the SRAM region known to Zephyr (the first 64 KiB from `0x40000000` is excluded from Zephyr's SRAM node).

Because a 16 MiB ROM exceeds the available page frame pool, three options exist:

1. Load the entire ROM into RAM: insufficient capacity.
2. Modify the emulator to manage an internal software cache: requires patching hundreds of ROM read sites across mGBA and slows down every instruction fetch.
3. Let the OS handle it via virtual memory: map the ROM as a demand-paged virtual window backed by the SD card, leaving mGBA untouched.

This work adopts the third approach.

## Hardware Constraints

The following hardware constraints shape the design:

- **No SBI.** After `xfel` loads the binary into RAM and runs `exec`, the CPU starts in M-mode. Without an SBI layer, the kernel must remain in M-mode rather than using a standard S-mode + SBI split.
- **M-mode instruction fetches bypass page-table translation.** Code cannot be paged out; the entire program image must remain resident in RAM.
- **CLINT and PLIC accept only M-mode accesses.** Translated accesses carry U-mode privilege on the bus and are rejected, requiring dedicated untranslated read/write helpers.
- **Drivers pass buffer pointers directly as bus addresses** (SD card, DMA, display), so any memory handed to hardware must be identity-mapped (1:1).
- **Single core.** Mutual exclusion is simpler, but the fault handler must be allowed to sleep while waiting on SD card I/O, requiring a small modification to Zephyr's generic MMU code.

## Goals

1. Keep the kernel and drivers unmodified so addresses visible to them remain unchanged.
2. Restrict non-1:1 mappings exclusively to pages mapped via `k_mem_map`.
3. Expose the ROM as a read-only file-backed mapping where pages are read from disk and never written back.
4. Require zero changes to the emulator core's ROM access logic.

# Overall Architecture

```d2
direction: down

app: "Application Layer" {
  g: "mGBA Core\nreads ROM pointer"
  v: "VFile\nmap returns window pointer"
  g -> v
}

win: "ROM Window (16 MiB Virtual Memory)" {
  w: "4096 pages\nPTEs initially invalid"
}

arch: "RISC-V Arch Layer (Added)" {
  pt: "Page tables: root + 9 L2 tables (static)"
  fh: "Fault handler\nz_riscv_mm_page_fault"
  ad: "Software A/D bit emulation"
  ad -> pt
}

kernel: "Zephyr Generic MM" {
  dpf: "do_page_fault"
  ev: "Eviction: LRU"
  pfd: "Page frame database"
  dpf -> ev
  dpf -> pfd
}

bs: "Backing Store (Added)" {
  bsf: "backing_store_fs"
  buf: "4 KiB aligned 1:1 bounce buffer"
  buf -> bsf
}

storage: "Storage Stack" {
  fs: "FatFS Filesystem"
  sd: "SD Card Driver (DMA)"
  fs -> sd
}

app.v -> win.w
win.w -> arch.fh: "Access invalid page"
arch.fh -> kernel.dpf
kernel.dpf -> arch.pt: "Update PTE"
kernel.dpf -> bs.bsf
bs.bsf -> storage.fs
storage.sd -> bs.buf
```

Files added or modified:

- Page tables, `arch_mem_map` and arch hooks, fault entry, A/D handling: `arch/riscv/core/mmu.c`, `include/zephyr/arch/riscv/mm.h`
- CPU privilege state transitions on fault/switch: `arch/riscv/core/switch.S`, `thread.c`, `fatal.c`
- Untranslated CLINT/PLIC accesses: `z_riscv_mmode_read32/write32` in `mm.h`, plus `drivers/timer/riscv_machine_timer.c` and `drivers/interrupt_controller/intc_plic.c`
- SoC 1:1 peripheral regions: `soc/allwinner/sun252i_f101/mmu_regions.c`
- Sleeping inside page faults on UP: `kernel/mmu.c`, `kernel/Kconfig.vm`
- Filesystem backing store: `subsys/demand_paging/backing_store/backing_store_fs.c`
- mGBA integration: `zephyr-components/mgba/src/gba_player.c`, `src/gba_memory.c`

Generic paging orchestration and LRU eviction (`kernel/mmu.c`, `subsys/demand_paging/eviction/lru.c`) come directly from Zephyr.

# Using the MMU in an M-Mode Kernel Without SBI

## The Problem

RISC-V defines three privilege levels: Machine (M, highest, used by SBI firmware), Supervisor (S, OS kernels), and User (U, applications).

Standard systems like Linux place SBI in M-mode, the kernel in S-mode, and applications in U-mode, since `satp` translation applies only to S-mode and U-mode.

Because this board has no SBI and `xfel` jumps to the kernel in M-mode, the RISC-V spec dictates that M-mode instruction fetches and normal loads/stores bypass `satp`. Simply writing `satp` in M-mode has no effect.

Two solutions exist:

1. **Drop to S-mode.** Execute `mret` into S-mode, write an M-mode SBI shim (timer, IPI, peripheral proxies), and handle trap delegation. Upstream Zephyr lacks an S-mode RISC-V port, so every CSR access (`mstatus`, `mepc`, `mtvec`, etc.) and trap entry would need S-mode variants, plus an M-mode proxy for CLINT/PLIC. This requires substantial surgery.
2. **Stay in M-mode using `MPRV`.** This implementation uses `MPRV` to alter effective data-access privilege.

## MPRV and MPP

Two fields in `mstatus` control this behavior:

- `MPP` (bits 11..12): previous privilege mode before entering an M-mode trap; `mret` returns to the privilege in `MPP`.
- `MPRV` (bit 17): when `MPRV = 1`, load and store instructions (data accesses only, not instruction fetches) are translated and checked using the privilege level in `MPP`, while the CPU itself remains in M-mode.

Setting `MPRV = 1` and `MPP = U(0)` forces every M-mode load/store to walk the Sv32 page tables with U-mode privilege (so leaf PTEs must set the `U` bit). Instruction fetches are unaffected and continue using physical addresses.

Consequently, data can live at non-1:1 virtual addresses mapped flexibly via page tables, while code must remain 1:1 and resident in memory. At ~4 MB for the image, keeping code resident is acceptable, while the ROM window is purely data and works seamlessly under `MPRV`.

## State Transitions Across Traps

Whether translation is active depends on `MPP`, which hardware updates automatically on traps and `mret`.

Per the RISC-V specification:

- **On trapping into M-mode**, hardware writes the prior privilege into `MPP`. Since the kernel runs in M-mode, `MPP = M(3)`. With `MPRV = 1` and `MPP = M`, loads/stores execute with M-mode privilege and **bypass translation**.
- **On `mret`**, the CPU returns to `MPP` (M-mode) and hardware sets `MPP` to the lowest supported mode (U). Because the target is M-mode, `MPRV` is not cleared, leaving `MPRV = 1, MPP = U` and **re-enabling translation**.

Thus, thread code runs with translation enabled, while trap entry/exit code and ISRs run with translation disabled, toggled automatically by hardware.

```d2
direction: right

start: "" {
  shape: circle
  width: 16
  height: 16
}

thread: "Thread Running\nMPRV=1, MPP=U\nData accesses translated" {
  style.border-radius: 12
}

trap: "In Trap\nMPP=M\nData accesses untranslated" {
  style.border-radius: 12
}

fault: "Page Fault Handling\nMPP cleared to U\nData accesses translated" {
  style.border-radius: 12
}

start -> thread: "New thread mstatus includes MPRV"
thread -> trap: "Interrupt/exception: HW sets MPP=M"
trap -> thread: "mret (HW sets MPP=U) / context switch clears MPP"
trap -> fault: "SW clears MPP (write via scratch page)"
fault -> trap: "SW restores MPP=M"
```

Three design rules follow from this state machine:

1. **ISRs run with translation off**, so every address accessed in an ISR (register bases, globals, stacks) must be 1:1. Peripherals therefore use 1:1 mappings and `device_map()` returns physical addresses directly.
2. **Page-fault handling must re-enable translation manually.** Fault handlers run in trap context with translation off, yet backing-store `memcpy` writes to a non-1:1 scratch page (`K_MEM_SCRATCH_PAGE`). The handler clears `MPP` during `k_mem_page_fault()` and sets `MPP` back to `M` afterward. Restoring `MPP=M` is not needed for normal `mret` return (Zephyr's trap exit pops `mstatus` with `MPP=M` from the stack frame), but ensures that an unresolved fault entering the fatal error handler stays in the standard untranslated trap state — and prevents an accidental `mret` with `MPP=U` from dropping the kernel into user mode.
3. **Context switches must restore translation.** If thread A is interrupted and thread B is scheduled out from trap context, switching back to A leaves `MPP=M` from the trap until the next `mret`, running A with translation disabled. Clearing `MPP` at the end of `z_riscv_switch` avoids this.

## Implementation Code

Enabling translation at the end of `z_riscv_mm_init`:

```c
csr_write(satp, SATP_SV32 | ((uintptr_t)root_table >> 12));
tlb_flush();

/* From this point on, loads/stores in this thread are translated */
csr_clear(mstatus, MSTATUS_MPP);   /* MPP = U */
csr_set(mstatus, MSTATUS_MPRV);    /* MPRV = 1 */
```

New threads start with translation active on their first instruction (`arch_new_thread`). Since a new thread enters via the trap-exit path, `MPP=M` in the initial frame becomes `MPP=U` after `mret` while `MPRV` stays 1:

```c
#if defined(CONFIG_RISCV_MMU)
	stack_init->mstatus |= MSTATUS_MPRV;
#endif
```

Restoring translation on context switch (end of `z_riscv_switch` in `switch.S`, right before `ret`):

```asm
#if defined(CONFIG_RISCV_MMU)
	li t0, 0x1800 /* MSTATUS_MPP */
	csrc mstatus, t0
#endif
	ret
```

Physical Memory Protection (PMP) must also be configured. Normally M-mode accesses bypass PMP, but with `MPRV=1, MPP=U`, data accesses are checked against PMP as U-mode accesses; without a matching entry, U-mode accesses fail with load/store access faults (`mcause` 5 or 7). A single NAPOT entry covering the entire address space with `R/W/X` permissions is installed:

```c
#define PMP_ALL_ADDR	0x3fffffffUL	/* NAPOT, entire 34-bit physical space */
#define PMP_ALL_CFG	0x1fUL		/* NAPOT, R, W, X */
csr_write(pmpaddr0, PMP_ALL_ADDR);
csr_write(pmpcfg0, PMP_ALL_CFG);
```

Because this occupies PMP, Zephyr's built-in PMP driver (`CONFIG_RISCV_PMP`) cannot be enabled simultaneously (`depends on !RISCV_PMP` in `RISCV_MMU` Kconfig).

## Comparison Against Dropping to S-Mode

- **Staying in M-mode (`MPRV`):** Code cannot be paged; requires page-table code, fault entry, and minimal assembly; CLINT/PLIC need untranslated helpers; existing drivers work largely untouched; cannot support true U-mode processes later.
- **Dropping to S-mode + SBI shim:** Code can be paged; requires updating all CSR accesses, trap entries, timer, PLIC, and IPI; requires an M-mode SBI shim for CLINT/PLIC; drivers likewise untouched; supports full U-mode later.

For mapping a 16 MiB data file as memory, the M-mode `MPRV` design meets the goal with a fraction of the invasiveness. Full user mode or code paging belongs in a separate S-mode effort.

## Bare-Metal Validation

Before writing the Zephyr integration, a bare-metal test program verified each hardware assumption:

1. Build a minimal page table in M-mode, write `satp`, and set `MPRV=1, MPP=U`.
2. Access a non-1:1 mapped page and verify data correctness.
3. Access a `V=0` page and verify `mcause` (13/15), `mtval` (faulting address), and `mepc` (faulting instruction).
4. Remove the PMP allow-all entry and confirm `mcause` 5/7 occurs.
5. Clear the `A` bit in a PTE and confirm a fault triggers (verifying hardware does not auto-set `A`).

All five behaviors matched expectations, forming the basis for the Zephyr design.

# Address Space and Page Table Layout

## Physical Memory

The 16 MB PSRAM begins at `0x40000000`. Zephyr's SRAM region starts at `0x40010000`; the initial 64 KiB lies outside the devicetree SRAM node, though it is physically identical RAM.

```d2
phys: "Physical Memory 0x40000000 .. 0x40ffffff (16 MB)" {
  grid-columns: 1
  grid-gap: 8

  r0: "0x40000000 .. 0x4000ffff | First 64 KiB (outside Zephyr SRAM)"
  r1: "0x40010000 .. 0x4092c000 | Kernel image (~9.1 MiB, incl. 5 MiB static malloc arena, 1:1)"
  r2: "0x4092c000 .. 0x40ffffff | Page frame pool (~6.8 MiB, kernel-managed)"
}
```

The static `malloc` arena inside the image supplies DMA buffers for drivers and must remain 1:1. Using `CONFIG_COMMON_LIBC_MALLOC_ARENA_SIZE=-1` (all remaining RAM) would consume the page frame pool, handing non-1:1 `k_mem_map` frames to DMA and corrupting transfers. Therefore, the `malloc` arena is fixed to 5 MiB when the MMU is enabled.

## Virtual Address Space

Zephyr's MMU abstraction defines a kernel virtual address space (`CONFIG_KERNEL_VM_BASE` and `CONFIG_KERNEL_VM_SIZE`), configured here as 32 MiB starting at `0x40010000` (`0x40010000 .. 0x4200ffff`). Extending beyond physical RAM (`0x40ffffff`) allows `k_mem_map` to carve out contiguous virtual windows backed by arbitrary physical frames.

```d2
va: "Virtual Address Space (Kernel View)" {
  grid-columns: 1
  grid-gap: 8

  p0: "0x01c00000 ... | Peripherals in 4 MiB megapages (1:1)"
  p1: "0x10000000 PLIC, 0x14000000 CLINT (1:1)"
  img: "0x40010000 .. 0x4092c000 | Program image (1:1)"
  frames: "0x4092c000 .. 0x40ffffff | Virtual range with invalid PTEs (physical frames kernel-managed)"
  win: "0x41000000 .. 0x4200ffff | Virtual-only space (k_mem_map windows allocated here)"
}
```

For instance, FireRed's ROM window is mapped at `0x4100e000` — an address with no corresponding physical RAM at that offset, backed dynamically by paged frames.

## Static Preallocation of Page Tables

Because Zephyr's `arch_mem_map()` returns `void` and cannot fail or allocate dynamically, all L2 page tables covering the kernel VM range are statically preallocated:

```c
#define VM_START	ROUND_DOWN(CONFIG_KERNEL_VM_BASE, RISCV_SV32_MEGAPAGE)
#define VM_END		ROUND_UP(CONFIG_KERNEL_VM_BASE + CONFIG_KERNEL_VM_SIZE, RISCV_SV32_MEGAPAGE)
#define L2_TABLES	((VM_END - VM_START) / RISCV_SV32_MEGAPAGE)

static uint32_t root_table[PTES] __aligned(4096);
static uint32_t l2_tables[L2_TABLES][PTES] __aligned(4096);
```

With the current parameters (`VM_START = 0x40000000`, `VM_END = 0x42400000`, `L2_TABLES = 9`), the nine L2 tables consume 36 KiB plus 4 KiB for the root table. As static arrays inside the 1:1 image, hardware page-table walks and software updates share identical addresses.

At boot, `z_riscv_mm_init` links these nine L2 tables into the root table:

```c
for (unsigned int i = 0; i < L2_TABLES; i++) {
    root_table[(VM_START >> ROOT_SHIFT) + i] = pte_ppn((uintptr_t)l2_tables[i]) | RISCV_PTE_V;
}
```

With `ROOT_SHIFT = 22`, `0x40000000 >> 22 = 256`, populating root entries 256 through 264.

`leaf_pte()` resolves the L2 PTE pointer for a virtual address:

```c
static uint32_t *leaf_pte(uintptr_t va)
{
	uint32_t root;

	if (va < VM_START || va >= VM_END) {
		return NULL;
	}
	root = root_table[va >> ROOT_SHIFT];
	if (!pte_is_table(root)) {
		return NULL;
	}

	return &((uint32_t *)pte_phys(root))[(va >> 12) & (PTES - 1U)];
}
```

`pte_is_table` checks `V=1` and `R=W=X=0`, indicating a pointer to a second-level table.

## 1:1 Mappings: Peripherals, Image, and Megapages

Peripheral register blocks are identity-mapped as 4 MiB leaf megapages in the root table (`soc/allwinner/sun252i_f101/mmu_regions.c`):

```c
const struct riscv_mmu_region riscv_mmu_regions[] = {
	RISCV_MMU_REGION("ve",    0x01c00000, 0x00400000),  /* video engine */
	RISCV_MMU_REGION("apb0",  0x02000000, 0x00400000),  /* GPIO, PWM, CCU, ADC, audio, I2S */
	RISCV_MMU_REGION("uart",  0x02400000, 0x00400000),
	RISCV_MMU_REGION("sys",   0x03000000, 0x00400000),  /* system control, DMA, SID, MBUS */
	RISCV_MMU_REGION("ahb",   0x04000000, 0x00400000),  /* SD host, SPI, USB */
	RISCV_MMU_REGION("de",    0x05000000, 0x00400000),  /* display engine */
	RISCV_MMU_REGION("disp",  0x05400000, 0x00400000),  /* G2D, MIPI DSI, TCON */
	RISCV_MMU_REGION("wdt",   0x06000000, 0x00400000),
	RISCV_MMU_REGION("plic",  0x10000000, 0x00400000),
	RISCV_MMU_REGION("clint", 0x14000000, 0x00400000),
};
```

Each 4 MiB megapage occupies a single root entry:

```c
root_table[(r->base + off) >> ROOT_SHIFT] =
    pte_ppn(r->base + off) | RISCV_PTE_V | RISCV_PTE_R | RISCV_PTE_W |
    RISCV_PTE_U | RISCV_PTE_A | RISCV_PTE_D;
```

`A` and `D` are pre-set because hardware does not set them automatically; leaving them clear would fault on first access.

The kernel image must also be mapped 1:1. Mapping the ~9 MB image solely with 4 KiB pages (`make_leaf(va, K_MEM_PERM_RW)`) causes frequent TLB misses because the ~256-entry TLB covers less than 1 MiB of scattered heap and table accesses, increasing emulator frame time by 4.5%.

Instead, any full 4 MiB block within the image is mapped with a megapage rather than 1024 4 KiB PTEs. For an image spanning `0x40010000..0x4092c000`, `0x40000000..0x40400000` (including the initial 64 KiB of RAM) and `0x40400000..0x40800000` become megapages, while the trailing `0x40800000..0x4092c000` (1.2 MiB, 300 pages) uses 4 KiB pages:

```c
mega_start = ROUND_DOWN((uintptr_t)z_mapped_start, RISCV_SV32_MEGAPAGE);
mega_end = mega_start;
while (mega_end + RISCV_SV32_MEGAPAGE <= (uintptr_t)z_mapped_end) {
    root_table[mega_end >> ROOT_SHIFT] = pte_ppn(mega_end) | RISCV_PTE_V |
        RISCV_PTE_R | RISCV_PTE_W | RISCV_PTE_U | RISCV_PTE_A | RISCV_PTE_D;
    mega_end += RISCV_SV32_MEGAPAGE;
}
for (va = (uintptr_t)z_mapped_start; va < (uintptr_t)z_mapped_end; va += PAGE_SIZE) {
    if (va < mega_start || va >= mega_end) {
        *leaf_pte(va) = make_leaf(va, K_MEM_PERM_RW);
    }
}
```

The final partial block cannot be promoted to a megapage because the page frame pool starts immediately after `z_mapped_end`: keeping a 1:1 mapping over free frames while also mapping them into the ROM window would introduce cache aliasing.

Boot output confirms the layout:

```
mmu: 1:1 image     0x40010000-0x4092c000, 9328 KiB, 8 MiB in 4 MiB pages, the rest 4 KiB pages
mmu: 300 pages mapped, 0 paged out, 6992 KiB of page frames free
```

The 300-page count matches `(0x4092c000 - 0x40800000) / 4096 = 300`.

On the Zelda benchmark, frame times measured: 12.98 ms without MMU; 13.56 ms (+4.5%) with 4 KiB pages; and 13.32 ms (+2.6%) with 4 MiB megapages — with identical framebuffer CRCs across all three configurations.

To handle megapages during virtual-to-physical lookups, `arch_page_phys_get()` checks first whether the root entry is a leaf:

```c
uint32_t root = root_table[va >> ROOT_SHIFT], *pte;

/* 4 MiB leaf: image megapage or peripheral block */
if ((root & RISCV_PTE_V) != 0U && !pte_is_table(root)) {
    if (phys != NULL) {
        *phys = pte_phys(root) | (va & (RISCV_SV32_MEGAPAGE - 1U));
    }
    return 0;
}
```

## Boot Sequence

Page tables are initialized and enabled in `z_prep_c` (once C is ready, before kernel startup):

```c
#if CONFIG_ARCH_CACHE
	arch_cache_init();
#endif
#if defined(CONFIG_RISCV_MMU)
	z_riscv_mm_init();
#endif
	z_cstart();
```

`z_mem_manage_init()` then builds the page frame database, marking image frames as pinned/reserved and the remainder as free.

To expose the image bounds to generic code, `include/zephyr/arch/riscv/common/linker.ld` defines:

```ld
#ifdef CONFIG_MMU
    z_mapped_start = __rom_region_start;
#endif
...
#ifdef CONFIG_MMU
/* Page-align the end of the image */
#define LAST_RAM_ALIGN . = ALIGN(CONFIG_MMU_PAGE_SIZE);
#endif
```

Aligning the image end ensures the final image page is never shared with the free page frame pool.

This stage can be verified independently before enabling demand paging: check the `mmu:` boot lines, match page counts against the formula above, and run the mGBA player to confirm identical frame CRCs with and without MMU enabled.

# Three States of a Page Table Entry

Under demand paging, each PTE transitions among three states:

```d2
direction: right

start: "" {
  shape: circle
  width: 16
  height: 16
}

unmapped: "Unmapped\nall zeros (V=0, RSW=0)" {
  style.border-radius: 12
}

paged_out: "PagedOut\nV=0, RSW=1\nPPN holds location" {
  style.border-radius: 12
}

mapped: "Mapped\nV=1, A=0, D=0\nPPN holds frame" {
  style.border-radius: 12
}

start -> unmapped
unmapped -> paged_out: "k_mem_map_unpaged registers window"
paged_out -> mapped: "page fault loads frame"
mapped -> paged_out: "evicted (V=0, RSW=1)"
mapped -> unmapped: "k_mem_unmap"
```

- **Unmapped:** `V=0`, software bit = 0, PPN = 0. Accessing it triggers a fatal error.
- **Paged out:** `V=0`, software bit (bit 8) = 1, and the PPN field stores the backing-store location rather than a physical frame. Accesses enter demand paging.
- **Mapped (paged in):** `V=1`, PPN holds a physical page frame. Accesses proceed normally (or fault for A/D tracking).

Because hardware ignores bits 31..1 when `V=0`, software can store the backing-store location directly inside the PPN field. For the file backing store, location equals file offset in 4 KiB pages, so FireRed's window PTEs store PPNs 0, 1, 2, ..., 4095.

```c
#define RISCV_PTE_PAGED_OUT	BIT(8)   /* Software bit, low bit of RSW */
#define RISCV_PTE_PPN_SHIFT	10

static inline uint32_t pte_ppn(uintptr_t phys)  { return (uint32_t)(phys >> 12) << RISCV_PTE_PPN_SHIFT; }
static inline uintptr_t pte_phys(uint32_t pte)  { return (uintptr_t)(pte >> RISCV_PTE_PPN_SHIFT) << 12; }
```

## Updating PTEs on Page-Out and Page-In

Page-out (`arch_mem_page_out`): releases the frame, records the backing-store location, clears `V`, and preserves permission bits (`R/W/X/U`) so page-in need not recompute them:

```c
*pte = pte_ppn(location) | RISCV_PTE_PAGED_OUT | (*pte & RISCV_PTE_PERM_MASK);
pte_sync(pte);
tlb_flush();
```

Page-in (`arch_mem_page_in`): after data is loaded into `phys`, installs the PPN with `V=1, A=0, D=0`:

```c
/* Clean and unaccessed: first access faults to track A/D bits */
*pte = pte_ppn(phys) | RISCV_PTE_V | (*pte & RISCV_PTE_PERM_MASK);
pte_sync(pte);
tlb_flush();
```

Registering an unpaged window (`arch_mem_map` with `K_MEM_MAP_UNPAGED`) initializes PTEs directly in the paged-out state via `make_leaf`, where `phys` carries the starting location incrementing by 4096 per page:

```c
if ((flags & K_MEM_MAP_UNPAGED) != 0U) {
    return pte_ppn(phys) | RISCV_PTE_PAGED_OUT | pte;
}
```

## `pte_sync`

The RISC-V hardware page-table walker reads directly from memory, whereas CPU stores to PTEs pass through the D-cache. Without flushing the cache line, the walker may observe stale PTEs. Every PTE write is therefore flushed and fenced:

```c
static inline void pte_sync(uint32_t *pte)
{
	sys_cache_data_flush_range(pte, sizeof(*pte));
	__asm__ volatile("fence" ::: "memory");
}
```

Without `pte_sync`, modified mappings intermittently behave as if the old PTE were still active.

## Page Frame States

While PTEs map virtual pages to physical frames, Zephyr's generic layer tracks per-frame state in the page frame database:

```d2
direction: right

start: "" {
  shape: circle
  width: 16
  height: 16
}

free: "Free" {
  style.border-radius: 12
}

evictable: "MappedEvictable\n(in LRU queue)" {
  style.border-radius: 12
}

pinned: "Pinned\n(removed from LRU)" {
  style.border-radius: 12
}

backed: "Copy in backing store\n(BACKED)" {
  style.border-radius: 12
}

start -> free: "z_mem_manage_init"
free -> evictable: "allocated on fault, loaded, added to LRU"
evictable -> free: "k_mem_unmap"
evictable -> evictable: "evicted & immediately reused"
evictable -> pinned: "k_mem_pin"
pinned -> evictable: "k_mem_unpin"
evictable -> backed: "marked by backing store finalize"
```

The `BACKED` flag is central to the read-only file backing store: it indicates an identical copy already exists on disk, so an unmodified frame can be discarded immediately on eviction without writeback. Image frames are marked reserved/pinned and excluded from paging.

# A/D Bits and LRU Eviction

## Hardware Faults When `A=0`

The RISC-V specification allows hardware either to set `A` and `D` automatically or to trap with a page fault whenever `A=0` (or `D=0` on stores) so software can update them. As confirmed in bare-metal testing, the C907 uses software-managed `A/D` bits.

Consequently, a newly paged-in mapping with `A=0` faults on its first access. Rather than being an obstacle, this provides the exact hook required by page replacement: clearing `A` lets the kernel detect when a page is next touched, triggering a lightweight fault that updates LRU recency.

Rather than emulating `A/D` bits purely for compatibility, the fault path uses them directly to track page usage.

## Fault Handler

Load/store page faults (`mcause` 13 and 15) enter `z_riscv_fault` (`arch/riscv/core/fatal.c`), checked right after Zephyr's PMP and user-mode checks:

```c
#ifdef CONFIG_RISCV_MMU
	{
		unsigned long mcause = csr_read(mcause) & CONFIG_RISCV_MCAUSE_EXCEPTION_MASK;

		if ((mcause == RISCV_EXC_LOAD_PAGE_FAULT || mcause == RISCV_EXC_STORE_PAGE_FAULT) &&
		    z_riscv_mm_page_fault(esf, mcause, csr_read(mtval))) {
			return;
		}
	}
#endif /* CONFIG_RISCV_MMU */
```

Returning `true` retries the faulting instruction; returning `false` proceeds to the fatal error handler. Logic of `z_riscv_mm_page_fault` (`arch/riscv/core/mmu.c`):

```d2
direction: down

entry: "z_riscv_mm_page_fault\n(addr, is_store)"
lookup: "Lookup L2 PTE"
is_null: "pte == NULL?\n(outside kernel VM)" {shape: diamond}
is_valid: "V == 1?" {shape: diamond}
perm_err: "Permission error?\n(no R, store w/o W, or A/D set)" {shape: diamond}
is_po: "PAGED_OUT == 1?" {shape: diamond}

set_ad: "Set A (and D on store)\npte_sync + sfence.vma"
acc: "Notify LRU\nk_mem_paging_eviction_accessed"
page_in: "page_in\n(see fault flow)"
ret_false: "return false (real fault)"
ret_true: "return true (retry)"

entry -> lookup -> is_null
is_null -> ret_false: "Yes"
is_null -> is_valid: "No"
is_valid -> perm_err: "Yes (resident)"
is_valid -> is_po: "No"
perm_err -> ret_false: "Yes"
perm_err -> set_ad: "No (missing A/D)"
set_ad -> acc -> ret_true
is_po -> ret_false: "No"
is_po -> page_in: "Yes"
page_in -> ret_true
```

Implementation:

```c
bool z_riscv_mm_page_fault(struct arch_esf *esf, unsigned long mcause, unsigned long addr)
{
	uintptr_t va = ROUND_DOWN(addr, PAGE_SIZE);
	bool store = (mcause == RISCV_EXC_STORE_PAGE_FAULT);
	uint32_t *pte = leaf_pte(va);
	uint32_t entry;

	if (pte == NULL) {
		return false;
	}
	entry = *pte;

	if ((entry & RISCV_PTE_V) != 0U) {
		/* Page is resident: hardware needs A (and D for stores), which we track */
		uint32_t want = RISCV_PTE_A | (store ? RISCV_PTE_D : 0U);

		if ((entry & RISCV_PTE_R) == 0U || (store && (entry & RISCV_PTE_W) == 0U) ||
		    (entry & want) == want) {
			return false;
		}
		*pte = entry | want;
		pte_sync(pte);
		tlb_flush();
#ifdef CONFIG_EVICTION_TRACKING
		k_mem_paging_eviction_accessed(pte_phys(entry));
#endif
		return true;
	}
	...
```

## Two Faults on First Access

Because `arch_mem_page_in` sets `V=1, A=0, D=0`, retrying the faulting instruction immediately triggers a second fault (`V=1, A=0`), during which the handler sets `A=1`; the instruction then succeeds on its third execution. The second fault involves no SD card I/O — only a few dozen instructions — and is negligible, while kernel page-fault statistics count only the first fault.

Leaving `A=0` upon page-in is intentional so LRU distinguishes newly loaded pages and promotes them on actual access.

## LRU: Selecting Victims Using the `A` Bit

Zephyr's LRU (`subsys/demand_paging/eviction/lru.c`) maintains an array-backed doubly linked list indexed by page frame number:

```c
/* Each frame stores previous and next indices in the LRU queue */
struct lru_pf_idx {
	uint32_t next : PF_IDX_BITS;
	uint32_t prev : PF_IDX_BITS;
};
```

Rules:

- **Add** (`k_mem_paging_eviction_add`): appends a newly paged-in frame to the tail.
- **Accessed** (`k_mem_paging_eviction_accessed`): when an `A=0` fault sets `A=1`, moves the frame to the tail.
- **Select** (`k_mem_paging_eviction_select`): evicts the head frame (least recently used) and checks its `D` bit to determine whether it is dirty.
- **Clear `A` on head advance**: whenever the head frame is removed (evicted or promoted to tail), the new head frame's `A` bit is cleared via `arch_page_info_get(..., clear_accessed=true)` inside `lru_pf_remove`. If the new head is still actively used, it immediately triggers an `A=0` fault and moves back to the tail rather than being evicted.

```d2
direction: down

q: "LRU Queue (head on left, evicted first)" {
  direction: right
  h: "Frame 7\nA=0 (head)"
  m1: "Frame 3\nA=1"
  m2: "Frame 9\nA=1"
  t: "Frame 1\nA=1 (tail)"
  h -> m1 -> m2 -> t
}

x: "Access page in Frame 3\nfaults on A=0"
y: "Need free frame\ntake head Frame 7"

x -> q: "Set A, move to tail" {style.stroke-dash: 4}
y -> q: "Evict, clear A on new head" {style.stroke-dash: 4}
```

Cold pages migrate toward the head while hot pages stay near the tail. Operations are O(1) and cause no extra faults once the working set stabilizes.

## Standalone Verification

`samples/subsys/demand_paging_anon` maps 64 anonymous pages via `k_mem_map` while reserving only 24 physical page frames. Each page is filled with a deterministic pattern and verified on readback. Expected result: `0 wrong words` with non-zero `eviction.dirty` counts (confirming dirty pages are written out to and read back from the RAM backing store).

Passing this test validates all three PTE states, `A/D` handling, LRU eviction, and page-in/page-out mechanics without involving the SD card.

# Complete Page-Fault Flow

Trace of reading a byte from the ROM window when the target page is not in memory:

```d2
shape: sequence_diagram

t: "Thread (mGBA)\ntranslation on"
hw: "CPU Hardware"
x: "z_riscv_fault &\nz_riscv_mm_page_fault"
k: "Zephyr MM\ndo_page_fault"
b: "backing_store_fs"
f: "FatFS & SD Card"

t -> hw: "lw reads address in window"
hw -> hw: "Walk page table: V=0, RSW=1"
hw -> x: "Trap mcause=13, mtval=addr, MPP=M (translation off)"
x -> x: "leaf_pte finds entry, RSW=1 (paged out)"
x -> x: "page_in: clear MPP (translation on), re-enable IRQs if enabled"
x -> k: "k_mem_page_fault(addr)"
k -> k: "Acquire paging mutex; arch_page_location_get returns file offset"
k -> k: "Get free frame or LRU evict; arch_mem_page_out + scratch map"
k -> b: "do_backing_store_page_in(offset)"
b -> f: "fs_seek (if needed) + fs_read 4 KiB into 1:1 buffer"
b."Thread sleeps waiting on SD DMA; other threads continue running"
f -> b: "Data ready in bounce buffer" {style.stroke-dash: 3}
b -> b: "memcpy to scratch page (new physical frame)"
b -> k: "Return" {style.stroke-dash: 3}
k -> k: "arch_mem_page_in: V=1, A=0, D=0; finalize(BACKED) + LRU tail"
k -> x: "Return true" {style.stroke-dash: 3}
x -> x: "Restore MPP=M"
x -> hw: "Trap exit restores mstatus, mret" {style.stroke-dash: 3}
hw -> t: "Re-execute lw"
t -> hw: "V=1, A=0 -> second fault sets A"
hw -> t: "Third execution of lw succeeds"
```

Step-by-step details:

1. **Access.** The thread loads from a window virtual address; translation is active, the walker sees `V=0`, and a load page fault fires.
2. **Trap.** Hardware saves `mepc`, `mcause=13`, `mtval`, sets `MPP=M` (translation off), and clears `MIE` (preserving prior state in `MPIE`). `_isr_wrapper` (`arch/riscv/core/isr.S`) saves registers to the stack and calls `z_riscv_fault(esf)`.
3. **Dispatch.** `z_riscv_fault` invokes `z_riscv_mm_page_fault`, identifies `V=0` and `PAGED_OUT=1`, and calls `page_in`:

```c
static bool page_in(uintptr_t va, const struct arch_esf *esf)
{
	bool irq_on = (esf->mstatus & MSTATUS_MPIE_EN) != 0U;
	bool ok;

	/* Handler runs untranslated, but backing store writes via scratch page;
	 * enable translation here */
	csr_clear(mstatus, MSTATUS_MPP);

	/* Re-enable IRQs only if enabled when faulting; k_mem_page_fault() requires IRQs on */
	if (irq_on) {
		arch_irq_unlock(MSTATUS_IEN);
	}
	ok = k_mem_page_fault((void *)va);
	(void)arch_irq_lock();

	/* Return to untranslated state in case fault failed */
	csr_set(mstatus, MSTATUS_MPP);

	return ok;
}
```

Clearing `MPP` enables translation for scratch-page access; conditionally unlocking interrupts avoids enabling IRQs if a fault occurred under a spinlock, matching Zephyr's generic requirement.

4. **Generic paging.** `k_mem_page_fault` calls `do_page_fault` in `kernel/mmu.c`:

```d2
direction: down

a: "do_page_fault(addr)"
l1: "Acquire paging lock (mutex or k_sched_lock)"
l2: "Acquire spinlock, record current thread"
q: "arch_page_location_get\nget location and status"
st_chk: "Status?" {shape: diamond}
r0: "return false (fatal fault)"
out: "No-op, return true"
st: "Increment pagefault counter"
free_chk: "Free frame available?" {shape: diamond}
ev: "do_eviction_select\nLRU picks frame & dirty status"
prep: "page_frame_prepare_locked\nmap scratch, mark old PTE paged-out"
ul: "Release spinlock (IRQs enabled)"
dirty_chk: "Old page dirty?" {shape: diamond}
po: "do_backing_store_page_out(old_loc)"
pi: "do_backing_store_page_in(new_loc)"
rl: "Re-acquire spinlock, clear BUSY"
mp: "frame_mapped_set\nbind frame to VA"
ap: "arch_mem_page_in\nV=1, A=0, D=0"
fin: "page_finalize (set BACKED)\n+ eviction_add (LRU tail)"
unl: "Unlock, return true"

a -> l1 -> l2 -> q -> st_chk
st_chk -> r0: "BAD"
st_chk -> out: "Already resident"
st_chk -> st: "Paged out"
st -> free_chk
free_chk -> prep: "Yes"
free_chk -> ev: "No"
ev -> prep -> ul -> dirty_chk
dirty_chk -> po: "Yes"
dirty_chk -> pi: "No (clean or BACKED)"
po -> pi -> rl -> mp -> ap -> fin -> unl
```

5. **Backing-store read.** `fs_read` loads 4 KiB into a 1:1 aligned bounce buffer and `memcpy`s into `K_MEM_SCRATCH_PAGE` (a reserved kernel VA mapped to the target frame via `arch_mem_scratch(phys)`), decoupling the backing store from the final target VA.
6. **Return.** `page_in` sets `MPP=M`, unwinds to trap exit (which restores `mstatus` with `MPP=M`), and `mret` returns to re-execute the faulting load.

## Sleeping During Page Faults

Reading the SD card uses DMA and interrupts: the thread sleeps until the DMA completion IRQ wakes it. However, on uniprocessor (UP) builds, Zephyr's generic paging code uses `k_sched_lock()` instead of a mutex. Sleeping while the scheduler is locked causes a deadlock because no other thread can run and wakeups cannot proceed.

SMP builds already serialize paging with a mutex (`z_mm_paging_lock`). Adding `CONFIG_DEMAND_PAGING_BACKING_STORE_SLEEPS` (`kernel/Kconfig.vm`) enables the mutex path on UP as well:

```c
/*
 * On SMP, serialize paging with a mutex since the scheduler cannot be locked;
 * on UP, also use a mutex if the backing store can sleep.
 */
#if defined(CONFIG_SMP) || defined(CONFIG_DEMAND_PAGING_BACKING_STORE_SLEEPS)
#define Z_MM_PAGING_LOCK_IS_MUTEX 1
#endif
```

Three `#ifdef CONFIG_SMP` guards in `kernel/mmu.c` (`do_page_fault`, `do_mem_evict`, `k_mem_page_frame_evict`) were switched to `#ifdef Z_MM_PAGING_LOCK_IS_MUTEX`.

While one thread sleeps on SD I/O, other threads run normally; if another thread hits an unmapped page, it queues on the paging mutex. Video and audio playback threads run undisturbed while the emulator thread faults in ROM pages.

Note that code holding a filesystem lock must never touch the paged window: FatFS holds its own mutex, so faulting inside a FatFS critical section would deadlock. mGBA only reads the window, avoiding this hazard.

## Interrupts and Page Faults

With `CONFIG_DEMAND_PAGING_ALLOW_IRQ` enabled, Zephyr forbids page faults inside ISRs (`__ASSERT(!k_is_in_isr(), "ISR page faults are forbidden")`). Because ISRs execute with translation disabled and touch only 1:1 memory, they never fault.

## Standalone Verification

`samples/subsys/demand_paging_fs` mounts the SD card, maps a 16 MiB file with `k_mem_paging_map_file`, computes CRC32 sequentially through the window pointer, and compares it against a direct `fs_read` pass, followed by 512 random page reads to measure latency. Both CRCs matched (`84ee4776`) with `PASS`.

# SD Card File Backing Store

Zephyr provides only RAM and semihosting backing stores by default. Here a third backing store is added (`subsys/demand_paging/backing_store/backing_store_fs.c`) implementing the callbacks declared in `include/zephyr/kernel/mm/demand_paging.h`.

Key design points:

- **Location equals file offset.** Window page `N` corresponds directly to byte offset `N × 4096` without auxiliary lookup tables.
- **Read-only; clean pages are discarded directly.** Because ROM contents never change on disk, frames marked `BACKED` are treated as clean upon eviction and reused without writeback.
- **One file, one static bounce buffer.** Because paging operations are serialized by the kernel, a single static buffer suffices.

```d2
direction: right

backing_store_fs: {
  shape: class
  file: "struct fs_file_t"
  opened: "bool"
  base: "void*"
  mapped: "size_t"
  file_pos: "off_t"
  buffer: "uint8_t[4096] (64-byte aligned)"
}

api: "API Functions" {
  shape: class
  "k_mem_paging_map_file(path, size, flags)": "void* (window VA)"
  "k_mem_paging_unmap_file(addr)": "void"
  "location_get(pf, location)": "frame -> file offset"
  "location_query(addr)": "VA -> file offset"
  "page_in(location)": "read file to scratch page"
  "page_out(location)": "warn only, no writeback"
  "page_finalize(pf, location)": "set BACKED flag"
}

backing_store_fs -> api
```

```c
static struct fs_file_t file;
static bool opened;
static void *base;               /* Starting virtual address of window */
static size_t mapped;            /* Window size rounded up to page boundary */
/* Current file cursor to elide fs_seek during sequential reads */
static off_t file_pos = -1;
static uint8_t buffer[PAGE] __aligned(64);
```

## Mapping a File to a Window

```c
void *k_mem_paging_map_file(const char *path, size_t *size, uint32_t flags)
{
	...
	if (fs_open(&file, path, FS_O_READ) != 0) { return NULL; }
	mapped = ROUND_UP(st.size, PAGE);
	opened = true;
	file_pos = 0;

	/* First page starts at offset 0; K_MEM_MAP_UNINIT prevents zeroing */
	addr = k_mem_map_unpaged(0, mapped, K_MEM_MAP_UNINIT | flags);
	...
	base = addr;
	*size = st.size;
	return addr;
}
```

`k_mem_map_unpaged(location, size, flags)` reserves `size` bytes of virtual space flanked by unmapped guard pages and populates each PTE via `arch_mem_map` with `K_MEM_MAP_UNPAGED`, generating paged-out PTEs whose PPN encodes `location + page_index × 4096`.

`K_MEM_MAP_UNINIT` is essential. Without it, `k_mem_map_phys_guard` calls `memset(..., 0)` across the entire mapping (standard for anonymous memory), which would fault through all 16 MiB and overwrite every loaded page with zeros. The first hardware run failed precisely at `memset(0x4100e000, 0, 16 MiB)` with `mcause=15` until `K_MEM_MAP_UNINIT` was added.

## Location Queries

```c
int k_mem_paging_backing_store_location_query(void *addr, uintptr_t *location)
{
	if (!opened || (uintptr_t)addr < (uintptr_t)base ||
	    (uintptr_t)addr >= (uintptr_t)base + mapped) {
		return -EFAULT;
	}
	*location = (uintptr_t)addr - (uintptr_t)base;
	return 0;
}

int k_mem_paging_backing_store_location_get(struct k_mem_page_frame *pf, uintptr_t *location,
					    bool page_fault)
{
	if (k_mem_page_frame_is_backed(pf)) {
		return k_mem_paging_backing_store_location_query(k_mem_page_frame_to_virt(pf), location);
	}
	/* Read-only backing store: non-file pages cannot be paged out */
	return -ENOMEM;
}
```

Only `BACKED` frames have a file offset. Other anonymous `k_mem_map` pages return `-ENOMEM`, which triggers "out of backing store memory" if selected for eviction; any other `k_mem_map` allocations in the system must therefore pass `K_MEM_MAP_LOCK`.

## Page-In: Reading the File

```c
void k_mem_paging_backing_store_page_in(uintptr_t location)
{
	ssize_t n;

	if ((off_t)location != file_pos) {
		if (fs_seek(&file, (off_t)location, FS_SEEK_SET) != 0) { ... k_panic(); }
	}
	n = fs_read(&file, buffer, PAGE);
	if (n < 0) { ... k_panic(); }
	file_pos = (off_t)location + n;
	/* Partial final page */
	if ((size_t)n < PAGE) {
		memset(buffer + n, 0, PAGE - n);
	}
	memcpy(K_MEM_SCRATCH_PAGE, buffer, PAGE);
}
```

Design notes:

1. **Bounce buffer.** The SD driver uses DMA requiring a 1:1, 64-byte-aligned buffer. Because `K_MEM_SCRATCH_PAGE` is non-1:1, passing it directly to DMA would write to the wrong physical address. Copying 4 KiB from the static bounce buffer adds negligible overhead relative to the ~0.7–1 ms SD read.
2. **Sequential optimization (`file_pos`).** Skipping `fs_seek` when `location == file_pos` avoids FatFS cluster-chain traversal overhead, which grows linearly with file offset.
3. **Partial last page.** If file size is not a 4 KiB multiple, trailing bytes are zero-padded.

## Page-Out: Never Written Back

```c
void k_mem_paging_backing_store_page_out(uintptr_t location)
{
	/* File is read-only; writable unpinned pages lose modifications on eviction */
	LOG_WRN("modified page at %#lx dropped", location);
}
```

Read-only mappings never set `D=1`. When writable mappings are required (as for mGBA), pages whose writes must persist are pinned via `k_mem_pin`.

## Marking `BACKED`

```c
void k_mem_paging_backing_store_page_finalize(struct k_mem_page_frame *pf, uintptr_t location)
{
	k_mem_page_frame_set(pf, K_MEM_PAGE_FRAME_BACKED);
}
```

Called after each page-in, signaling that the frame matches disk contents and can be discarded cleanly on eviction.

## Readahead

Currently each fault reads 4 KiB. On this SD card, 4 KiB random reads take ~1.0 ms, 16 KiB takes ~1.44 ms, and 64 KiB takes ~3.8 ms — fetching 16 KiB takes only 40% longer while loading four times as much data. Multi-page readahead is a clear optimization target not yet implemented.

## Verification

In `demand_paging_fs`, free frames totaled 15552 KiB (3888 pages) for a 4096-page window. A sequential scan should produce 4096 faults and `4096 - 3888 = 208` clean evictions. Target output printed `4096 page faults, 208 clean pages dropped`, matching exactly.

# Scope of 1:1 Mappings

Because threads execute with translation on and traps/ISRs with translation off, the boundary rules are:

- **Thread code:** unrestricted virtual addresses.
- **ISRs:** physical addresses only; every accessed buffer and register must be 1:1.
- **Trap entry/exit assembly:** uses physical addresses; stacks and exception frames must be 1:1 (satisfied naturally inside the image).
- **DMA engines and SD controller:** use physical bus addresses; all buffers must be 1:1.
- **Cache maintenance (`th.dcache.*`):** takes physical addresses; must not be invoked on non-1:1 window pages unless translated via `arch_page_phys_get`.
- **Window pages:** strictly virtual; never pass them to drivers, DMA, cache ops, or ISRs.

## CLINT and PLIC Require M-Mode Accesses

On this SoC, CLINT (`mtime`/`mtimecmp`) and PLIC reject U-mode bus transactions, returning all-ones (`0xffffffff`) when accessed through `MPRV=1, MPP=U`. Consequently, once translation was enabled, system time froze and `mtime` read `0xffffffff`.

Dedicated helpers in `include/zephyr/arch/riscv/mm.h` temporarily clear `MPRV` around individual accesses:

```c
static inline uint32_t z_riscv_mmode_read32(mem_addr_t addr)
{
	unsigned long mprv = 0x00020000UL; /* MSTATUS_MPRV */
	unsigned long saved;
	uint32_t val;

	__asm__ volatile("csrrc %[s], mstatus, %[m]\n"   /* Read mstatus and clear MPRV */
			 "lw %[v], 0(%[a])\n"            /* Untranslated load */
			 "and %[s], %[s], %[m]\n"        /* Mask original MPRV bit */
			 "csrs mstatus, %[s]"            /* Restore MPRV */
			 : [s] "=&r"(saved), [v] "=&r"(val)
			 : [m] "r"(mprv), [a] "r"(addr)
			 : "memory");

	return val;
}
```

`csrrc` atomically reads and clears `MPRV`; if an interrupt fires mid-sequence, trap entry saves `MPRV=0`, `mret` restores `MPRV=0`, and the final `csrs` restores the original `MPRV` bit. When MMU is disabled, these macros expand to standard `sys_read32`/`sys_write32`. All `mtime`/`mtimecmp` accesses in `drivers/timer/riscv_machine_timer.c` and PLIC accesses in `drivers/interrupt_controller/intc_plic.c` were converted to these helpers.

## `device_map()` Address Mismatch: Debugging an Interrupt Storm

By default with `CONFIG_MMU`, Zephyr's `device_map()` allocates a fresh virtual address via `k_mem_map_phys_bare()`. Threads translate that VA back to the physical register, whereas ISRs execute untranslated and hit invalid addresses.

This manifested as a hang inside `fs_mount`:

```d2
direction: down

a: "Shell backend enables UART TX IRQ"
b: "uart_ns16550_isr runs untranslated"
c: "Attempts to clear TX enable in IER\nvia device_map VA 0x4200ec04"
d: "Translation off: 0x4200ec04 treated as PA\nwrites nowhere"
e: "Real IER remains set, UART TX IRQ stays asserted"
f: "External IRQ priority > timer IRQ, preempts continuously"
g: "Timer IRQ starved, mtimecmp far behind mtime"
h: "Sleeping main thread never wakes\nhangs in fs_mount"

a -> b -> c -> d -> e -> f -> g -> h
```

JTAG diagnosis steps:

1. Connected CKLink (built a separate SD-disabled image muxing `PF0/1/3/5` to JTAG).
2. Halting consistently landed inside `uart_tx_handle` / `plic_irq_handler`.
3. `mip` read `0x880` (both timer bit 7 and external bit 11 pending), while `mtime = 0x883296cd` and `mtimecmp = 0x0af53fc0` showed an overdue timer tick.
4. `z_main_thread` was `SLEEPING` waiting on the timer.
5. UART `IER` (`0x02500c04`) stayed at `3` even after `uart_ns16550_irq_tx_disable`; disassembly revealed the driver was writing `0x4200ec04` instead of `0x02500c04`.

Fix: add a hidden option `RISCV_MMU_MMIO_IDENTITY` so `device_map()` returns `phys_addr` directly:

```c
config RISCV_MMU_MMIO_IDENTITY
	bool
	default y if RISCV_MMU
```

```c
static inline void device_map(mm_reg_t *virt_addr, uintptr_t phys_addr,
			      size_t size, uint32_t flags)
{
#if defined(CONFIG_RISCV_MMU_MMIO_IDENTITY)
	/* Registers are 1:1 mapped and accessed untranslated inside ISRs */
	ARG_UNUSED(size);
	ARG_UNUSED(flags);
	*virt_addr = phys_addr;
#elif defined(CONFIG_MMU)
	...
```

Rule of thumb for this architecture: whenever code works in thread context but fails inside an ISR, verify 1:1 mapping first.

## DMA and Caches

- **Static malloc arena:** Driver DMA buffers (display, audio, SD) come from libc `malloc` inside the 1:1 image (`CONFIG_COMMON_LIBC_MALLOC_ARENA_SIZE=5242880`).
- **Bounce buffer:** `backing_store_fs` reads SD sectors into a 64-byte-aligned static 1:1 buffer before copying to the scratch page.
- **Cache ops:** `th.dcache.*` accepts physical addresses; window pages must not be passed to cache ops without `arch_page_phys_get`.
- **Page tables:** Always flushed via `pte_sync` on updates and `sys_cache_data_flush_all()` after initial table construction.

## Verification

After enabling the MMU, subsystems were verified sequentially: system clock (`k_uptime_get`), interrupt-driven UART shell, SD card I/O, display, and audio.

# Integrating mGBA

With `k_mem_paging_map_file(path, &size, flags)` available, connecting mGBA requires minimal changes.

## How mGBA Loads a ROM

`GBALoadROM(gba, vf)` accepts a `VFile` and:

1. Reads ROM size via `vf->size(vf)`.
2. Inspects the byte at `0xAC`.
3. Calls `vf->map(vf, size, MAP_READ)` and stores the pointer in `gba->memory.rom`.
4. Computes CRC32 (`doCrc32`) across the entire ROM to identify the game.
5. Uses that pointer for all subsequent instruction fetches and reads.

Passing the window pointer into mGBA's `VFileFromConstMemory(mem, size)` makes `map()` return the window pointer transparently.

## `gba_open`

In `zephyr-components/mgba/src/gba_player.c`:

```c
#ifdef CONFIG_MGBA_ROM_DEMAND_PAGED
	g.rom = k_mem_paging_map_file(rom_path, &rom_len, K_MEM_PERM_RW);
	if (g.rom != NULL) {
		g.rom_mapped = true;
		/* Cartridges with RTC/solar sensors map GPIO ports in page 0; pin to retain writes */
		k_mem_pin(g.rom, CONFIG_MMU_PAGE_SIZE);
		ret = 0;
	} else
#endif
	{
		ret = read_file(rom_path, &g.rom, &rom_len);     /* Fallback: load full file */
	}
	...
	if (!g.core->loadROM(g.core, VFileFromConstMemory(g.rom, rom_len))) {
```

Two details:

- **Writable mapping (`K_MEM_PERM_RW`):** Cartridges with RTC or solar sensors (e.g., Pokémon Ruby/Emerald) expose GPIO registers at ROM offset `0xC4`, which the emulator writes to directly. A read-only mapping would fault fatally on those stores.
- **Pinning page 0 (`k_mem_pin`):** Because the backing store never writes dirty pages back to disk, pinning page 0 keeps offset `0xC4` resident so GPIO state is preserved.

## Writes to the ROM Region: Copy-on-Write

FireRed initially crashed shortly after boot with a null destination in `_pristineCow`'s `memcpy`. Games write magic debug strings to the AGB debug print port in upper ROM space; to emulate writable flash carts, mGBA calls `_pristineCow` to allocate a private 32 MiB anonymous copy of the ROM. That 32 MiB allocation failed and returned `NULL`, causing a fault at address 0.

Copying `gba/memory.c` to `mgba/src/gba_memory.c` (keeping the mGBA submodule clean) and stubbing `_pristineCow` under `MGBA_ROM_DEMAND_PAGED` lets harmless debug writes target the window directly:

```c
void _pristineCow(struct GBA* gba) {
#ifdef MGBA_ROM_DEMAND_PAGED
	/* ROM is demand-paged: private COW would allocate 32 MiB.
	 * Let debug/cart writes hit the window directly (unpinned pages drop changes). */
	return;
#endif
	if (!gba->isPristine) {
		return;
	}
	...
```

## Load Timeline

```d2
shape: sequence_diagram

m: "gba_open"
k: "Kernel"
g: "mGBA GBALoadROM"
p: "Fault Path"

m -> k: "k_mem_paging_map_file(path, RW)"
k -> k: "Open file, register 4096 paged-out pages"
k -> m: "Window pointer (e.g. 0x4100e000)" {style.stroke-dash: 3}
m -> k: "k_mem_pin(page 0), page in and pin"
m -> g: "loadROM(VFileFromConstMemory(window, size))"
g -> g: "vf->map returns window pointer"
g -> p: "doCrc32 scans entire ROM sequentially"
p -> p: "4096 faults (~0.7 ms each), LRU evicts oldest pages"
g -> m: "Done (~3 seconds)" {style.stroke-dash: 3}
m -> g: "Emulation begins; subsequent reads mostly hit RAM"
```

Initial load takes ~3 seconds, dominated by the full 16 MiB CRC32 pass. During gameplay, strong locality keeps paging down to a handful of faults every 5 seconds.

## Configuration

`paged.conf` (`zephyr-components/mgba/samples/gba_player/paged.conf`):

```
CONFIG_SUN252I_F101_MMU=y
CONFIG_DEMAND_PAGING=y
CONFIG_DEMAND_PAGING_ALLOW_IRQ=y
CONFIG_EVICTION_LRU=y
CONFIG_BACKING_STORE_FS=y
CONFIG_MGBA_ROM_DEMAND_PAGED=y
CONFIG_MGBA_MAX_ROM_SIZE_MB=32
# Bounded arena: leave remaining RAM for ROM page frames
CONFIG_COMMON_LIBC_MALLOC_ARENA_SIZE=5242880
```

Applied via `-DEXTRA_CONF_FILE=.../paged.conf`.

## Memory Budget

- Image (code, data, stacks): ~4.1 MiB (LVGL, display, audio, SD, etc.)
- Static `malloc` arena: 5 MiB (mGBA state, framebuffers, audio buffers)
- Page frames: ~6.8 MiB (1748 frames) for ROM pages
- ROM window: 16 MiB (4096 pages), virtual only

The virtual window is 2.3× larger than the physical frame pool; strong ROM access locality keeps the active working set comfortably below 6.8 MiB, minimizing paging.

The boot log should show `ROM /SD:/xxx.gba, 16777216 bytes`, matching the CRC loaded in `demand_paging_fs`, and the game starts with audio working normally.

# Implementation Roadmap

Staged bring-up from a working Sv32 RISC-V Zephyr port:

```d2
direction: right

s0: "Bare-metal probe\nverify HW behavior"
m1: "Stage 1\n1:1 MMU only\nno paging"
m2: "Stage 2\nFault handler +\nanon paging"
m3: "Stage 3\nFile backing store"
m4: "Stage 4\nApp integration"
done: "Done"

s0 -> m1
m1 -> m2: "existing demos identical"
m2 -> m3: "anon test passes"
m3 -> m4: "fs test & CRC match"
m4 -> done: "game runs & frame CRCs match"
```

1. **Bare-metal probe:** Confirm `MPRV=1, MPP=U` translates data only, traps set `MPP=M` and `mret` restores `U`, missing PMP faults, `A=0` faults, and CLINT/PLIC return `0xffffffff` under translation.
2. **Kconfig:** Add `RISCV_MMU`, `RISCV_MMU_MMIO_IDENTITY`, and `RISCV_MMU_BOOT_INFO` in `arch/riscv/Kconfig`, plus `SUN252I_F101_MMU` and `KERNEL_VM_SIZE=0x2000000` (32 MiB) in SoC Kconfig.
3. **Linker script:** Define `z_mapped_start` and page-align image end in `linker.ld`.
4. **Header `include/zephyr/arch/riscv/mm.h`:** Define PTE bits, `struct riscv_mmu_region`, `ARCH_DATA_PAGE_*`, `ARCH_UNPAGED_ANON_*`, and `z_riscv_mmode_read32/write32`; add fault codes to `irq.h`:

```c
#define RISCV_EXC_LOAD_PAGE_FAULT 13
#define RISCV_EXC_STORE_PAGE_FAULT 15
```

5. **`arch/riscv/core/mmu.c`:** Implement page tables, helpers, `z_riscv_mm_init()`, and SoC `mmu_regions.c`.
6. **Boot hook:** Call `z_riscv_mm_init()` inside `z_prep_c()` between `arch_cache_init()` and `z_cstart()`.
7. **Generic MM hooks:** Implement `arch_mem_map`, `arch_mem_unmap`, and `arch_page_phys_get`.
8. **Fault hook:** Wire `z_riscv_mm_page_fault` into `fatal.c` starting with `A/D` bit updates.
9. **Privilege state updates:** Update `arch_new_thread` (`thread.c`) and `z_riscv_switch` (`switch.S`).
10. **CLINT/PLIC/MMIO:** Convert timer and PLIC register accesses to `z_riscv_mmode_*` and enable `RISCV_MMU_MMIO_IDENTITY` in `device_map()`. _(Stage 1 checkpoint)_
11. **Demand paging core:** Enable `CONFIG_DEMAND_PAGING` and `CONFIG_EVICTION_LRU`; implement `arch_mem_page_out`, `arch_mem_page_in`, `arch_page_location_get`, `arch_page_info_get`, `arch_mem_scratch`, and `page_in()`. Verify with `demand_paging_anon`. _(Stage 2 checkpoint)_
12. **Kernel sleep support:** Add `CONFIG_DEMAND_PAGING_BACKING_STORE_SLEEPS` and `Z_MM_PAGING_LOCK_IS_MUTEX` in `kernel/Kconfig.vm` and `kernel/mmu.c`.
13. **Filesystem backing store:** Add `backing_store_fs.c`, `Kconfig`, `CMakeLists.txt`, and `backing_store_fs.h`. Verify with `demand_paging_fs` (with `CONFIG_SDHC`, `CONFIG_FILE_SYSTEM`, FatFS, `CONFIG_MAIN_STACK_SIZE=8192`). _(Stage 3 checkpoint)_
14. **Application integration:** Wire `k_mem_paging_map_file` into mGBA, cap the malloc arena, and verify frame CRCs. _(Stage 4 checkpoint)_

## Running on Hardware

Load over USB FEL without boot0 or U-Boot:

1. Power-cycle the board (FEL exits after `exec`).
2. Run `xfel ddr f101-s3`, `xfel write 0x40010000 zephyr.bin`, and `xfel exec 0x40010000`.
3. Observe UART3 (`PE08/PE09`, 115200 baud).

Build commands:

```
west build -b f101_evb -d build/dp-fs zephyr/samples/subsys/demand_paging_fs
west build -b f101_evb -d build/gba-kirby zephyr-components/mgba/samples/gba_player \
    -- -DEXTRA_CONF_FILE=$PWD/zephyr-components/mgba/samples/gba_player/paged.conf \
       -DCONFIG_SAMPLE_GBA_ROM=\"/SD:/Kirby.gba\"
```

# Debugging and Issues Encountered

## Resolved Issues

- **Immediate fault (`mcause` 5/7) on first memory access after enabling MMU:** U-mode effective accesses failed PMP checks until an allow-all NAPOT PMP entry was added.
- **Frozen system clock (`mtime == 0xffffffff`):** CLINT rejected translated accesses; resolved with `z_riscv_mmode_read32/write32`.
- **Hang after display init:** Caused by overflowing the default 1 KiB `main` stack rather than the MMU; fixed with `CONFIG_MAIN_STACK_SIZE=8192`.
- **Hang in `fs_mount` stuck in UART ISR:** `device_map()` returned a non-1:1 VA; fixed with `RISCV_MMU_MMIO_IDENTITY`.
- **`mcause=15` during `memset` over 16 MiB window:** Missing `K_MEM_MAP_UNINIT`.
- **SD card unavailable under JTAG:** `PF0/1/3/5` are shared; debug builds disable SD and mux those pins to JTAG (function 4).

Prevented at design time (never triggered in practice):

- Stale PTEs read by the hardware walker (`pte_sync`).
- `mret` dropping to U-mode (`page_in` restoring `MPP=M`, plus trap-exit frame).
- Resumed threads running untranslated (`z_riscv_switch` clearing `MPP`).
- DMA targeting non-1:1 buffers (bounded static malloc arena + 1:1 bounce buffer).
- Silent loss of modified ROM header writes (`k_mem_pin` on page 0).

## Diagnostic Techniques

1. Boot map summary (`CONFIG_RISCV_MMU_BOOT_INFO`) checked against page formulas.
2. Paging statistics (`CONFIG_DEMAND_PAGING_STATS` / `k_mem_paging_stats_get`).
3. Fatal fault dumps (`mcause`, `mtval`, `mepc`, `mstatus`) resolved via `addr2line`.
4. JTAG + GDB (`info registers pc mstatus mcause mepc mtval satp mip`, inspecting `mtime`/`mtimecmp` and `z_main_thread`), essential for hang diagnosis.
5. PC sampling thread aggregating `mepc` in 64-byte buckets to separate stalls from CPU hotspots.
6. Incremental test samples (`demand_paging_anon` → `demand_paging_fs` → full app).

## Unresolved Sporadic Hang

Twice across dozens of runs of the FireRed paged image (once during boot, once 7 seconds into gameplay), the board hung without a reproducible trigger. Possible causes include CPU overclocking to 960 MHz (later 1008 MHz) without voltage adjustment, occasional SD read timeouts, or a rare race in the paging path. Lowering CPU clock frequency is the first check for similar hangs.

# Benchmarks

All measurements were recorded on hardware (F101 EVB, SD card, UART logs). `demand_paging_fs` ran at the default 600 MHz FEL clock; mGBA numbers were measured at 960 MHz (later raised to 1008 MHz with slightly improved audio/frame pacing).

## Anonymous Demand Paging

`demand_paging_anon` (64 mapped pages, 24 physical frames): `0 wrong words`, with dirty evictions exercised via the RAM backing store.

## File Backing Store

`demand_paging_fs` on a 16 MiB file (FireRed ROM) with 15552 KiB (3888 pages) free:

- Sequential window scan: 2850–2879 ms, 4096 faults, 208 clean evictions.
- Direct `fs_read` scan: 1504–1508 ms.
- CRC32 for both: `84ee4776` (`PASS`).

The window scan is roughly 2× slower than `fs_read` because it reads 4 KiB per fault (vs. 64 KiB chunks in `fs_read`) and incurs trap, page-in, and double-fault overhead (~0.7 ms per fault).

512 random page reads averaged 25–29 µs because the 3888 frames already cached most pages from the preceding sequential pass; a cold random fault is governed by the ~1.0 ms 4 KiB SD read time.

## SD Card Read Latency

Average random read latency across ROM files:

- 4 KiB: ~1.0 ms (FireRed 1063 µs, Kirby 1001 µs)
- 16 KiB: ~1.44–1.5 ms
- 64 KiB: ~3.8 ms
- 256 KiB: ~13.6 ms

Reading 16 KiB adds only 40% latency for 4× the data, making multi-page readahead worthwhile.

## mGBA Player

- Both FireRed and Kirby boot and run with audio and video from the paged window (heavy cutscene frames exceed budget, noted below).
- Initial CRC pass: ~4166 faults (FireRed) to ~4246 faults (Kirby), with ~2418–2505 clean evictions (1748 frames < 4096 ROM pages).
- Steady state: single-digit to tens of faults per 5 seconds, spiking briefly above 80 on scene transitions.
- Zelda benchmark frame time: 12.98 ms without MMU; 13.56 ms (+4.5%) with 4 KiB pages; 13.32 ms (+2.6%) with 4 MiB megapages.
- Zelda framebuffer CRCs (frames 400, 600, 800, 1000, 1200): identical across all three configurations.
- Heavy scenes (~105 s in Kirby intro, segments in FireRed intro): ~18 ms/frame while paging stays at 0–30 faults per 5 seconds, confirming the bottleneck is the emulator interpreter rather than demand paging.

When frame drops occur, it is important to first verify whether paging is responsible; the measurements above demonstrate that heavy-scene frame times are unrelated to paging.

## Reproducibility

- Paging stats: `CONFIG_DEMAND_PAGING_STATS=y` with `k_mem_paging_stats_get(&s)`.
- Zelda benchmark: `CONFIG_SAMPLE_GBA_BENCH=y` (prints CRC every 200 frames, uncapped 1200-frame run).
- SD read benchmark: `CONFIG_SAMPLE_GBA_ROM_DIAG=y`.
