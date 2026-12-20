---
title: 'RISC-V Basic Architecture'
tags: [RISC-V]
date: 2026-04-19 00:00:00
---

This article summarizes the foundational concepts of the RISC-V architecture, covering instruction set composition, general-purpose registers and calling conventions, privilege levels and exception/interrupt handling, Control and Status Registers (CSRs), PLIC/CLINT interrupt controllers, cache maintenance (using Andes A27L2 as an example), the machine timer, and toolchain naming conventions. Code flows referenced throughout are based on implementations in the Linux kernel, OpenSBI, and U-Boot.

## 1. Architecture Overview, Registers, Calling Convention, and Stack

### 1.1 Architecture Introduction

#### 1.1.1 Origins of RISC-V

RISC (Reduced Instruction Set Computer) improves execution efficiency by reducing the number and complexity of instructions. Proposed by the University of California, Berkeley, RISC-V is an open-source instruction set architecture characterized by the following properties:

| Feature              | Description                                     |
| -------------------- | ----------------------------------------------- |
| Openness             | BSD open-source license; no licensing fees      |
| Simplicity           | Streamlined instruction set, easy to understand |
| Extensibility        | Supports custom instruction extensions          |
| Commercial Viability | Suitable for commercial deployment              |

#### 1.1.2 RISC vs. CISC

| Feature                | RISC (Reduced Instruction Set) | CISC (Complex Instruction Set) |
| ---------------------- | ------------------------------ | ------------------------------ |
| Instruction Count      | Small, fixed length            | Large, variable length         |
| Instruction Complexity | Low, single-cycle execution    | High, multi-cycle execution    |
| Register Count         | Many                           | Few                            |
| Hardware Complexity    | Low                            | High                           |
| Compiler Optimization  | Straightforward                | Difficult                      |

#### 1.1.3 RISC-V vs. ARM

| Feature                        | RISC-V                           | ARM                                     |
| ------------------------------ | -------------------------------- | --------------------------------------- |
| Instruction Set Size           | Streamlined                      | Rich                                    |
| Instruction Set Width          | Supports 128-bit extensions      | Up to 64-bit (v8-A)                     |
| Instruction Complexity         | Simple, readable assembly        | Relatively complex                      |
| Execution Efficiency           | Focused on efficiency and power  | Focused on generality and compatibility |
| Micro-operation Count          | Typically single micro-op        | Variable; some multi-micro-op           |
| Openness                       | BSD open-source, royalty-free    | Licensed, closed-source                 |
| Power/Performance Optimization | Evolving, progressively maturing | Broadly optimized                       |

#### 1.1.4 RISC-V Instruction Set Modules

RISC-V adopts a modular ISA design, allowing processor implementations to select only the required extension modules. In contrast, traditional incremental ISAs require newer processors to implement all historical extensions to preserve backward compatibility. The RISC-V instruction set modules are partitioned as follows:

| Category                  | Identifier | Description                      |
| ------------------------- | ---------- | -------------------------------- |
| Base Integer ISA          | I          | Complete integer instruction set |
| Embedded Integer ISA      | E          | Embedded scenarios               |
| Integer Multiply/Divide   | M          | Multiplication and division      |
| Atomic Operations         | A          | Atomic memory operations         |
| Single-Precision Floating | F          | 32-bit floating point            |
| Double-Precision Floating | D          | 64-bit floating point            |
| Compressed Instructions   | C          | 16-bit compressed instructions   |

For example, `rv64imac` denotes a 64-bit architecture implementing the I, M, A, and C extensions.

#### 1.1.5 XuanTie Processor Series Examples

| Series                        | Characteristics     | Representative Models    |
| ----------------------------- | ------------------- | ------------------------ |
| C Series (High Performance)   | High-performance    | C906/C907/C908/C910/C920 |
| E Series (Ultra-Low Power)    | MCU-level low power | E902/E906/E907           |
| R Series (Reliable Real-Time) | Real-time enhanced  | R910                     |

### 1.2 Registers

#### 1.2.1 General-Purpose Registers

A 64-bit architecture provides **32 64-bit general-purpose registers** (`x0`–`x31`), whereas a 32-bit architecture provides 32 32-bit registers.

| Register | Alias | Purpose                        | Notes                                              |
| -------- | ----- | ------------------------------ | -------------------------------------------------- |
| x0       | zero  | Hardwired to 0                 | Used for compiler optimizations                    |
| x1       | ra    | Return address                 | Stores function return address (similar to ARM LR) |
| x2       | sp    | Stack pointer                  | Points to the top of the stack                     |
| x3       | gp    | Global pointer                 | Compiler optimization, points to global data       |
| x4       | tp    | Thread pointer                 | Holds the `task_struct` pointer                    |
| x5       | t0    | Temporary register             | Caller-saved across function calls                 |
| x6       | t1    | Temporary register             | Caller-saved across function calls                 |
| x7       | t2    | Temporary register             | Caller-saved across function calls                 |
| x8       | s0/fp | Saved register / frame pointer | Callee-saved across calls, similar to ARM FP       |
| x9       | s1    | Saved register                 | Callee-saved across function calls                 |
| x10      | a0    | Argument / return value        | 1st argument, function return value                |
| x11      | a1    | Argument / return value        | 2nd argument, function return value                |
| x12      | a2    | Argument register              | 3rd argument                                       |
| x13      | a3    | Argument register              | 4th argument                                       |
| x14      | a4    | Argument register              | 5th argument                                       |
| x15      | a5    | Argument register              | 6th argument                                       |
| x16      | a6    | Argument register              | 7th argument                                       |
| x17      | a7    | Argument register              | 8th argument                                       |
| x18      | s2    | Saved register                 | Callee-saved across function calls                 |
| x19      | s3    | Saved register                 | Callee-saved across function calls                 |
| x20      | s4    | Saved register                 | Callee-saved across function calls                 |
| x21      | s5    | Saved register                 | Callee-saved across function calls                 |
| x22      | s6    | Saved register                 | Callee-saved across function calls                 |
| x23      | s7    | Saved register                 | Callee-saved across function calls                 |
| x24      | s8    | Saved register                 | Callee-saved across function calls                 |
| x25      | s9    | Saved register                 | Callee-saved across function calls                 |
| x26      | s10   | Saved register                 | Callee-saved across function calls                 |
| x27      | s11   | Saved register                 | Callee-saved across function calls                 |
| x28      | t3    | Temporary register             | Caller-saved across function calls                 |
| x29      | t4    | Temporary register             | Caller-saved across function calls                 |
| x30      | t5    | Temporary register             | Caller-saved across function calls                 |
| x31      | t6    | Temporary register             | Caller-saved across function calls                 |

According to the calling convention, registers are categorized as follows:

| Category     | Registers        | Calling Convention                              |
| ------------ | ---------------- | ----------------------------------------------- |
| Temporary    | t0–t6            | Caller-saved; freely usable inside functions    |
| Saved        | s0–s11           | Callee-saved; must be saved to stack before use |
| Argument     | a0–a7            | Pass function arguments                         |
| Return Value | a0–a1            | Hold function return values                     |
| Special      | zero/ra/sp/gp/tp | Dedicated fixed roles                           |

#### 1.2.2 System Registers (CSRs)

When handling traps in M-mode and S-mode, `mepc`/`sepc` record the address of the instruction in the original program where the trap occurred. `mtval` (Machine Trap Value) assists software trap handling: when a trap is caused by a breakpoint, misaligned address, access fault, or page fault, the hardware writes the faulting virtual address into this register. `mepc` holds the instruction address that triggered the exception, while `mtval` holds the accessed virtual address; the two are used together.

### 1.3 Function Calling Convention

#### 1.3.1 Key Calling Convention Rules

| #   | Rule                                                                                           |
| --- | ---------------------------------------------------------------------------------------------- |
| 1   | The first 8 arguments are passed in `a0`–`a7`; additional arguments are passed on the stack    |
| 2   | Arguments narrower than XLEN are sign-extended to 32 bits, then to 64 bits                     |
| 3   | 128-bit arguments are passed in an aligned register pair                                       |
| 4   | Return values are placed in `a0` and `a1`                                                      |
| 5   | The return address is stored in `ra`                                                           |
| 6   | Any `s0`–`s11` register modified by a function must be saved to the stack and restored on exit |
| 7   | The stack grows downward, and `sp` must remain 16-byte aligned                                 |
| 8   | When compiled with `-fno-omit-frame-pointer`, `s0` serves as the frame pointer                 |

#### 1.3.2 Stack Frame Layout

Function stack layout (the stack grows downward):

| Region          | Contents                     | Location                  |
| --------------- | ---------------------------- | ------------------------- |
| Argument Area   | Arguments beyond the first 8 | Starts at `SP` offset 0   |
| Saved Area      | Saved registers (`s0`–`s11`) | Above the argument area   |
| Local Variables | Function local variables     | Above the saved area      |
| Return Address  | Value of the `ra` register   | Above the local variables |

**Stack Manipulation Instructions**:

RISC-V has no dedicated `push`/`pop` instructions and uses `addi` instead:

```asm
addi sp, sp, -32    // Expand stack downward by 32 bytes
addi sp, sp, 32     // Shrink stack upward by 32 bytes
```

#### 1.3.3 Parameter Passing Example

C code:

```c
#include <stdio.h>

int main(void)
{
    printf("data: %d, %d, %d, %d, %d, %d, %d, %d, %d, %d\n",
           1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
    return 0;
}
```

Assembly output (generated by GCC):

```asm
    .file   "test2.c"
    .option nopic
    .text
    .section        .rodata
    .align  3
.LC0:
    .string "data: %d, %d, %d, %d, %d, %d, %d, %d, %d, %d\n"
    .text
    .align  1
    .align  4
    .globl  main
    .type   main, @function
main:
    addi    sp, sp, -48       // Allocate stack space
    sd      ra, 40(sp)        // Save return address
    sd      s0, 32(sp)        // Save frame pointer
    addi    s0, sp, 48        // Set frame base address
    li      a5, 10            // 10th argument
    sd      a5, 16(sp)        // Store on stack
    li      a5, 9             // 9th argument
    sd      a5, 8(sp)         // Store on stack
    li      a5, 8             // 8th argument
    sd      a5, 0(sp)         // Store on stack
    li      a7, 7             // Pass 7th integer argument in a7
    li      a6, 6             // Pass 6th integer argument in a6
    li      a5, 5             // Pass 5th integer argument in a5
    li      a4, 4             // Pass 4th integer argument in a4
    li      a3, 3             // Pass 3rd integer argument in a3
    li      a2, 2             // Pass 2nd integer argument in a2
    li      a1, 1             // Pass 1st integer argument in a1
    lui     a0, %hi(.LC0)     // Pass format string address in a0
    addi    a0, a0, %lo(.LC0)
    call    printf            // Call printf
    li      a5, 0
    mv      a0, a5            // Return value 0
    ld      ra, 40(sp)        // Restore return address
    ld      s0, 32(sp)        // Restore frame pointer
    addi    sp, sp, 48        // Reclaim stack space
    jr      ra                // Return
```

As shown in the assembly, the first 7 integer arguments are passed via `a1`–`a7` (`a0` holds the format string address), while the remaining arguments are passed on the stack.

#### 1.3.4 Function Call and Jump Example

C code:

```c
#include <stdio.h>

static int test = 0;

int func2(void)
{
    int a = 0;
    return 0;
}

int func1(void)
{
    int b = 0;
    func2();
    return 0;
}

int main(void)
{
    int a = 0, b = 1, c = 2, d = 3, e = 4, f = 5, g = 6, h = 7, i = 8, j = 9;
    b = a + a;
    func1();
    return 0;
}
```

Assembly output:

```asm
    .file   "test.c"
    .option nopic
    .text
    .local  test
    .comm   test, 4, 4
    .align  1
    .align  4
    .globl  func2
    .type   func2, @function
func2:
    addi    sp, sp, -32       // Allocate stack space
    sd      s0, 24(sp)        // Save s0 (leaf function does not save ra)
    addi    s0, sp, 32        // Set up stack frame
    sw      zero, -20(s0)     // Local variable a = 0
    li      a5, 0
    mv      a0, a5            // Return value
    ld      s0, 24(sp)        // Restore s0
    addi    sp, sp, 32        // Reclaim stack
    jr      ra                // Return

func1:
    addi    sp, sp, -32
    sd      ra, 24(sp)        // Save ra (required for non-leaf functions)
    sd      s0, 16(sp)        // Save s0
    addi    s0, sp, 32
    sw      zero, -20(s0)     // Local variable b = 0
    call    func2             // Call func2
    li      a5, 0
    mv      a0, a5
    ld      ra, 24(sp)        // Restore ra
    ld      s0, 16(sp)        // Restore s0
    addi    sp, sp, 32
    jr      ra

main:
    addi    sp, sp, -64       // Allocate 64 bytes of stack space
    sd      ra, 56(sp)        // Save ra
    sd      s0, 48(sp)        // Save s0
    addi    s0, sp, 64
    sw      zero, -20(s0)     // a = 0
    li      a5, 1
    sw      a5, -24(s0)       // b = 1
    li      a5, 2
    sw      a5, -28(s0)       // c = 2
    ...                       // Remaining local variable initialization
    lw      a5, -20(s0)
    slliw   a5, a5, 1         // b = a + a
    sw      a5, -24(s0)
    call    func1             // Call func1
    li      a5, 0
    mv      a0, a5
    ld      ra, 56(sp)
    ld      s0, 48(sp)
    addi    sp, sp, 64
    jr      ra
```

In this code, `func2` is a leaf function (calls no other functions) and thus does not need to save `ra`; `func1` is a non-leaf function and must save `ra`; `main` allocates a larger stack frame because it holds more local variables.

## 2. RISC-V Instruction Set

The RISC-V ISA is divided into unprivileged and privileged instructions: the former execute in user mode (low privilege) for general computation, while the latter support modern operating systems for resource management and control.

### 2.1 Privileged ISA

#### 2.1.1 Privilege Levels

| Privilege Mode   | Abbreviation | Privilege Level     | Primary Use                           |
| ---------------- | ------------ | ------------------- | ------------------------------------- |
| User/Application | U            | Lowest              | User program execution                |
| Supervisor       | S            | Intermediate        | Operating system kernel               |
| Reserved         | H            | -                   | Virtualization extension              |
| Machine          | M            | Highest (mandatory) | Boot configuration, low-level control |
| Debug            | D            | Can exceed M        | Debug mode                            |

Permission differences across modes are summarized below:

| Permission Type         | U-mode            | S-mode            | M-mode |
| ----------------------- | ----------------- | ----------------- | ------ |
| Register Access         | Restricted        | Intermediate      | Full   |
| Privileged Instructions | Prohibited        | Partial           | Full   |
| Memory Access           | Restricted by PMP | Restricted by PMP | Full   |

In a typical Linux system, user-space applications run in U-mode, the kernel runs in S-mode, and OpenSBI and U-Boot run in M-mode.

#### 2.1.2 Privileged Instructions

| Instruction | Function                     | Description                                        |
| ----------- | ---------------------------- | -------------------------------------------------- |
| ECALL       | Raise synchronous exception  | Traps from U/S-mode into M-mode (system calls)     |
| EBREAK      | Raise breakpoint exception   | Transfers control into Debug mode                  |
| mret        | Return from M-mode exception | Restores M-mode execution context                  |
| sret        | Return from S-mode exception | Restores S-mode execution context                  |
| uret        | Return from U-mode exception | Restores U-mode execution context                  |
| sfence.vma  | Flush TLB                    | Invalidates TLB entries on the current hart        |
| WFI         | Wait for interrupt           | Stalls the hart until an interrupt becomes pending |

The FENCE instruction family:

| Instruction | Function            | Description                                        |
| ----------- | ------------------- | -------------------------------------------------- |
| FENCE       | Memory barrier      | Enforces ordering of memory ops visible externally |
| FENCE.I     | Instruction barrier | Synchronizes I$ and D$ (for self-modifying code)   |

CSR read/write instructions:

| Instruction | Function                    | Example                   |
| ----------- | --------------------------- | ------------------------- |
| csrr        | Read CSR into GPR           | `csrr t0, mstatus`        |
| csrw        | Write CSR                   | `csrw mstatus, t0`        |
| csrs        | Set specified bits in CSR   | `csrsi mstatus, (1 << 2)` |
| csrc        | Clear specified bits in CSR | `csrci mstatus, (1 << 2)` |
| csrrw       | Atomic read and write CSR   | `csrrw t0, mstatus, t0`   |
| csrrs       | Atomic read and set bits    | -                         |
| csrrc       | Atomic read and clear bits  | -                         |

### 2.2 Exceptions and Interrupts

#### 2.2.1 Exception Classification

| Type                     | Definition                        | Examples                               |
| ------------------------ | --------------------------------- | -------------------------------------- |
| Synchronous Exception    | Directly caused by executing insn | Illegal instruction, ECALL, breakpoint |
| Asynchronous (Interrupt) | Unrelated to current instruction  | External interrupt, timer interrupt    |

Terminologically, a _trap_ refers to a transfer of control to a handler caused by an exception or interrupt. A trap that raises the privilege level is termed a _vertical trap_, whereas one that stays at the same privilege level is termed a _horizontal trap_.

#### 2.2.2 Exception Handling Flow

When an exception occurs, CPU hardware automatically performs the following steps:

| Step | Action                                                  |
| ---- | ------------------------------------------------------- |
| 1    | Save current PC to `mepc`                               |
| 2    | Write exception cause to `mcause`                       |
| 3    | Write exception-related virtual address to `mtval`      |
| 4    | Save interrupt state: `MIE` → `MPIE` (in `mstatus`)     |
| 5    | Save prior privilege mode to `MPP` field (in `mstatus`) |
| 6    | Disable local interrupts: set `MIE = 0`                 |
| 7    | Set processor mode to M-mode                            |
| 8    | Jump to trap vector table: `mtvec` value → `PC`         |

When executing `mret` to return, hardware automatically performs:

| Step | Action                                       |
| ---- | -------------------------------------------- |
| 1    | Restore interrupt enable: `MPIE` → `MIE`     |
| 2    | Restore privilege mode: `MPP` → current mode |
| 3    | Return to exception site: `mepc` → `PC`      |

On the OS side, the exception handling flow is:

| Step | Action                                    |
| ---- | ----------------------------------------- |
| 1    | Save context (GPRs + CSRs) onto the stack |
| 2    | Inspect `mcause` and dispatch to handler  |
| 3    | Execute exception/interrupt handler       |
| 4    | Restore context from the stack            |
| 5    | Execute `mret` to return                  |

#### 2.2.3 Exception Vector Table

Trap handler registration entry:

```
trap_init    : /arch/riscv/kernel/traps.c
    -> csr_write(CSR_STVEC, &handle_exception);
```

Main exception dispatch branches:

```
handle_exception    : /arch/riscv/kernel/entry.S
    -> Determine exception type from scause
        -> do_irq (interrupt handling)
        -> handle_syscall (system call)
        -> excp_vect_table (synchronous exceptions)
```

Exception vector table entries:

| Vector # | Exception Type              | Handler                  |
| -------- | --------------------------- | ------------------------ |
| 0        | Instruction addr misaligned | do_trap_insn_misaligned  |
| 1        | Instruction access fault    | do_trap_insn_fault       |
| 2        | Illegal instruction         | do_trap_insn_illegal     |
| 3        | Breakpoint                  | do_trap_break            |
| 4        | Load address misaligned     | do_trap_load_misaligned  |
| 5        | Load access fault           | do_trap_load_fault       |
| 6        | Store address misaligned    | do_trap_store_misaligned |
| 7        | Store access fault          | do_trap_store_fault      |
| 8        | ECALL from U-mode           | do_trap_ecall_u          |
| 9        | ECALL from S-mode           | do_trap_ecall_s          |
| 11       | ECALL from M-mode           | do_trap_ecall_m          |
| 12       | Instruction page fault      | do_page_fault            |
| 13       | Load page fault             | do_page_fault            |
| 15       | Store page fault            | do_page_fault            |

#### 2.2.4 Trap Delegation

By default, all exceptions and interrupts are handled in M-mode. Through delegation, selected traps can be forwarded directly to S-mode to avoid mode-switching overhead.

Delegation registers:

| Register | Function                    |
| -------- | --------------------------- |
| mideleg  | Interrupt delegation config |
| medeleg  | Exception delegation config |

### 2.3 CSR Registers

#### 2.3.1 CSR Address Encoding

CSR address encoding rules (12-bit address):

| Bit Field | Meaning                                                           |
| --------- | ----------------------------------------------------------------- |
| [11:10]   | Read/write access (`00`/`01` = read/write, `10`/`11` = read-only) |
| [9:8]     | Lowest privilege level allowed to access                          |

Note that RISC-V does not use banked/shadow CSRs, whereas on ARM the same register encoding can map to different physical registers across exception levels.

#### 2.3.2 U-mode CSRs

| Address | Name     | Function                        |
| ------- | -------- | ------------------------------- |
| 0x000   | ustatus  | User status register            |
| 0x004   | uie      | User interrupt-enable           |
| 0x005   | utvec    | User trap-handler base address  |
| 0x040   | uscratch | User scratch register           |
| 0x041   | uepc     | User exception program counter  |
| 0x042   | ucause   | User trap cause                 |
| 0x043   | utval    | User bad address or instruction |
| 0x044   | uip      | User interrupt pending          |

#### 2.3.3 S-mode CSRs

| Address | Name     | Function                              |
| ------- | -------- | ------------------------------------- |
| 0x100   | sstatus  | Supervisor status register            |
| 0x104   | sie      | Supervisor interrupt-enable           |
| 0x105   | stvec    | Supervisor trap-handler base address  |
| 0x140   | sscratch | Supervisor scratch register           |
| 0x141   | sepc     | Supervisor exception program counter  |
| 0x142   | scause   | Supervisor trap cause                 |
| 0x143   | stval    | Supervisor bad address or instruction |
| 0x144   | sip      | Supervisor interrupt pending          |

Bit fields of `sstatus`:

| Field | Bit  | Description                                |
| ----- | ---- | ------------------------------------------ |
| SIE   | BIT1 | Enables interrupts in S-mode               |
| SPIE  | BIT5 | Prior interrupt-enable state (S-mode trap) |
| SPP   | BIT8 | Previous privilege mode before S-mode trap |

#### 2.3.4 M-mode CSRs

| Address | Name     | Function                           |
| ------- | -------- | ---------------------------------- |
| 0x300   | mstatus  | Machine status register            |
| 0x304   | mie      | Machine interrupt-enable           |
| 0x305   | mtvec    | Machine trap-handler base address  |
| 0x340   | mscratch | Machine scratch register           |
| 0x341   | mepc     | Machine exception program counter  |
| 0x342   | mcause   | Machine trap cause                 |
| 0x343   | mtval    | Machine bad address or instruction |
| 0x344   | mip      | Machine interrupt pending          |
| 0x302   | medeleg  | Machine exception delegation       |
| 0x303   | mideleg  | Machine interrupt delegation       |

Bit fields of `mstatus`:

| Field | Bit        | Description                                |
| ----- | ---------- | ------------------------------------------ |
| SIE   | BIT1       | Enables interrupts in S-mode               |
| MIE   | BIT3       | Enables interrupts in M-mode               |
| SPIE  | BIT5       | Prior interrupt-enable state (S-mode trap) |
| MPIE  | BIT7       | Prior interrupt-enable state (M-mode trap) |
| SPP   | BIT8       | Previous privilege mode (S-mode trap)      |
| MPP   | BIT[12:11] | Previous privilege mode (M-mode trap)      |

`MIE`/`SIE` in `mstatus` act as global interrupt switches, while `mie`/`sie` control individual interrupt sources. When configuring interrupts, individual sources should be enabled before turning on the global switch.

Bit fields of `mtvec`:

| Field | Bit            | Description                               |
| ----- | -------------- | ----------------------------------------- |
| BASE  | BIT[MXLEN-1:2] | Trap vector table base address            |
| MODE  | BIT[1:0]       | Vector mode: `0` = direct, `1` = vectored |

In direct mode, software reads `mcause` and branches to the corresponding handler. In vectored mode, hardware automatically jumps to `BASE + 4 * exception_code` based on `mcause`.

Bit fields of `mcause`:

| Field          | Bit            | Description                      |
| -------------- | -------------- | -------------------------------- |
| Interrupt      | BIT[MXLEN-1]   | `1` = interrupt, `0` = exception |
| Exception Code | BIT[MXLEN-2:0] | Exception or interrupt code      |

Delegation bits of `mideleg`:

| Field | Bit    | Description                                  |
| ----- | ------ | -------------------------------------------- |
| SSIP  | BIT[1] | Delegate supervisor software interrupts to S |
| STIP  | BIT[5] | Delegate supervisor timer interrupts to S    |

### 2.4 Unprivileged ISA

The unprivileged ISA comprises instructions executable in user mode, including arithmetic and logic operations, data transfer (loads and stores), and branch/jump instructions.

## 3. Interrupts and Exceptions

### 3.1 Interrupt Hardware Fundamentals

RISC-V supports two classes of interrupts:

| Type             | Controller | Interrupt Sources          | Characteristics                                     |
| ---------------- | ---------- | -------------------------- | --------------------------------------------------- |
| Local Interrupt  | CLINT      | Software, timer interrupts | Delivered directly to a single hart, no arbitration |
| Global Interrupt | PLIC       | All peripheral devices     | Routable to any hart, requires arbitration          |

#### 3.1.1 CLINT (Core-Local Interruptor)

CLINT provides two local interrupt types: software interrupts (`SSIP`) for inter-processor communication, and timer interrupts (`STIP`) for scheduled timer events.

#### 3.1.2 PLIC (Platform-Level Interrupt Controller)

Key characteristics of the PLIC:

| Feature                  | Description                                                  |
| ------------------------ | ------------------------------------------------------------ |
| Interrupt Source Gateway | Each source has a dedicated Gateway; PLIC tracks pending bit |
| Non-cancellable Request  | Once a Gateway issues a request, it cannot be cancelled      |
| Priority Configuration   | Each source has a configurable priority; `0` masks it        |
| Threshold Mechanism      | Requests are forwarded only when priority exceeds threshold  |

Interrupt data flow:

| Step | Action                                                            |
| ---- | ----------------------------------------------------------------- |
| 1    | Gateway sends an Interrupt Request signal to the PLIC             |
| 2    | PLIC sets the corresponding IP (Interrupt Pending) bit            |
| 3    | CPU receives Interrupt Notification and issues a Claim to PLIC    |
| 4    | PLIC returns the interrupt ID and clears the corresponding IP bit |
| 5    | CPU services the interrupt                                        |
| 6    | CPU sends a Completion signal to the Gateway                      |
| 7    | Gateway permits the next interrupt to enter                       |

Handling flow by trigger type:

| Trigger Type    | Handling Flow                                               |
| --------------- | ----------------------------------------------------------- |
| Level-Triggered | Device pulls line low → Gateway converts → waits Completion |
| Edge-Triggered  | Gateway generates request immediately upon receiving signal |

### 3.2 Vector Mode

Vector mode flow implemented by Andes:

| Step | Action                                                                  |
| ---- | ----------------------------------------------------------------------- |
| 1    | PLIC captures the interrupt signal                                      |
| 2    | PLIC resolves the interrupt ID and notifies the CPU                     |
| 3    | CPU hardware acknowledges automatically and signals back to the PLIC    |
| 4    | CPU automatically jumps into the interrupt vector table by interrupt ID |
| 5    | After handling completes, software notifies the PLIC of completion      |

### 3.3 Interrupt Routing

By default, all exceptions and interrupts are taken in M-mode. After OpenSBI configures delegation, selected interrupts and exceptions are routed to S-mode.

Delegation configuration:

| Type       | Delegated Items                                |
| ---------- | ---------------------------------------------- |
| Interrupts | SSIP (software), STIP (timer), SEIP (external) |
| Exceptions | Misaligned fetch, breakpoint, U-mode ECALL     |

Corresponding OpenSBI code flow:

```
sbi_init
    -> sbi_hart_init
        -> sbi_hart_reinit
            -> delegate_traps
                -> interrupts = MIP_SSIP | MIP_STIP | MIP_SEIP
                -> exceptions = (1U << CAUSE_MISALIGNED_FETCH) |
                                (1U << CAUSE_BREAKPOINT) |
                                (1U << CAUSE_USER_ECALL)
```

### 3.4 Interrupt Code Flow

Primary interrupt controller registration:

```
Primary interrupt controller: "riscv,cpu-intc"
    -> rc = set_handle_irq(&riscv_intc_irq)
        -> handle_arch_irq = riscv_intc_irq
```

Interrupt handling flow:

```
handle_exception    : /arch/riscv/kernel/entry.S
    -> Determine exception type from scause
        -> do_irq
            -> handle_arch_irq = riscv_intc_irq
                -> generic_handle_domain_irq(regs->cause)
                    -> desc->handle_irq(desc)
```

Here the `hwirq` number corresponds directly to the value in `mcause` (matching the RISC-V trap cause number).

## 4. Cache Principles

The official RISC-V ISA specifies only `FENCE.I` for instruction-cache synchronization; data cache management is left to vendor-specific implementations.

### 4.1 Cache Write Policies

| Policy        | Operation                                        | Advantages            | Disadvantages          |
| ------------- | ------------------------------------------------ | --------------------- | ---------------------- |
| Write Through | Writes to cache and main memory synchronously    | Simple, coherent data | Slower write latency   |
| Post Write    | Writes to a write buffer, deferring memory write | Improved speed        | Limited buffer depth   |
| Write Back    | Marks dirty bit; writes memory only on eviction  | High efficiency       | Complex implementation |

### 4.2 Implementation Example (Andes-A27L2)

#### 4.2.1 Fence / Cache Control Operations

| Operation | Description                            |
| --------- | -------------------------------------- |
| CCTL      | Cache Control registers and operations |

#### 4.2.2 Chip Initialization

Initialization code:

```c
unsigned long long mcache_ctl_val = csr_read(CSR_MCACHE_CTL);
unsigned long long mmisc_ctl_val = csr_read(CSR_MMISC_CTL);

mcache_ctl_val |= (V5_MCACHE_CTL_DC_COHEN_EN |
                   V5_MCACHE_CTL_IC_EN |
                   V5_MCACHE_CTL_DC_EN |
                   V5_MCACHE_CTL_CCTL_SUEN |
                   V5_MCACHE_CTL_L1I_PREFETCH_EN |
                   V5_MCACHE_CTL_L1D_PREFETCH_EN |
                   V5_MCACHE_CTL_DC_WAROUND_1_EN |
                   V5_MCACHE_CTL_L2C_WAROUND_1_EN);

csr_write(CSR_MCACHE_CTL, mcache_ctl_val);

// Wait for DC_COHSTA to be set
mcache_ctl_val = csr_read(CSR_MCACHE_CTL);
if ((mcache_ctl_val & V5_MCACHE_CTL_DC_COHEN_EN)) {
    while (!(mcache_ctl_val & V5_MCACHE_CTL_DC_COHSTA_EN))
        mcache_ctl_val = csr_read(CSR_MCACHE_CTL);
}

mmisc_ctl_val |= V5_MMISC_CTL_NON_BLOCKING_EN;
csr_write(CSR_MMISC_CTL, mmisc_ctl_val);
```

#### 4.2.3 Enabling Cache

Enabling the L1 cache:

```c
asm volatile (
    "csrr t1, 0x7ca\n\t"
    "ori t0, t1, 0x2\n\t"
    "csrw 0x7ca, t0\n\t"
);
// Or via an SBI call
sbi_ecall(SBI_EXT_ANDES, SBI_EXT_ANDES_DCACHE_OP, 1, 0, 0, 0, 0, 0);
```

Enabling the L2 cache:

```c
writel(0x49000008, BIT(0));
writel(readl((void *)0x49000008) | 0x1, (void *)0x49000008);
```

#### 4.2.4 Cache Flush Interface

```c
flush_dcache_all // inval + wb
{
    csr_write(CCTL_REG_MCCTLCOMMAND_NUM, CCTL_L1D_WBINVAL_ALL);

    volatile struct l2cache *regs = gd->arch.l2c;
    u8 hart = gd->arch.boot_hart;
    void __iomem *cctlcmd = (void __iomem *)CCTL_CMD_REG(regs, hart);
    void __iomem *cctlstat = (void __iomem *)CCTL_STATUS_REG(regs, hart);

    if (regs) {
        writel(L2_WBINVAL_ALL, cctlcmd);
        while (readl(cctlstat) & CCTL_STATUS_MSK(hart)) {
            if (readl(cctlstat) & CCTL_STATUS_ILLEGAL(hart)) {
                printf("L2 flush illegal! hanging...");
                hang();
            }
        }
    }
}
```

#### 4.2.5 MSB Mechanism

Because of MMU constraints where PTEs lack a bit indicating whether a page is cacheable, an MSB mechanism is used that treats the most significant bit of the physical address as a no-cache flag. For example, `0x8000a000` represents a non-cacheable mapping of physical address `0xa000`.

## 5. Machine Timer

S-mode timer events are routed to S-mode for execution.

### 5.1 Timer Initialization

```
plmt_cold_timer_init
    -> sbi_timer_set_device
```

### 5.2 Timer Write Operation

Writing the timer invokes the SBI interface:

```
sbi_ecall_time_handler(SBI_EXT_TIME_SET_TIMER)
    -> sbi_timer_event_start
```

### 5.3 Timer Read Operation

Reading the timer raises an illegal-instruction exception that is trapped and emulated in SBI:

```
sbi_illegal_insn_handler
    -> illegal_insn_table[28]: system_opcode_insn
        -> sbi_emulate_csr_read
            -> sbi_timer_virt_value:
                case CSR_TIME: sbi_timer_virt_value()/sbi_timer_value()
                case CSR_TIMEH: sbi_timer_virt_value/sbi_timer_value
```

## 6. Compiler Toolchain

### 6.1 Processor Architecture Naming

Using `rv32imac` as an example:

| Prefix | Meaning                 |
| ------ | ----------------------- |
| rv     | RISC-V architecture     |
| 32     | 32-bit architecture     |
| i      | Base integer ISA        |
| m      | Integer multiply/divide |
| a      | Atomic instructions     |
| c      | Compressed instructions |

Other supported widths include `rv64` (64-bit) and `rv128` (128-bit).

### 6.2 Andes Toolchain

| Toolchain Prefix | Purpose                  | Description                                   |
| ---------------- | ------------------------ | --------------------------------------------- |
| nds32-elf        | Bare-metal embedded      | No OS; runs directly on hardware              |
| nds32-linux      | Linux system development | Builds the kernel and user-space applications |

### 6.3 Xuantie Toolchain

| Toolchain Prefix | Purpose                  | Description                                   |
| ---------------- | ------------------------ | --------------------------------------------- |
| riscv64-elf      | Bare-metal embedded      | No OS; runs directly on hardware              |
| riscv64-linux    | Linux system development | Builds the kernel and user-space applications |

## References

- https://tinylab.org/riscv-privileged/
- The_RISC-V_Instruction_Set_Manual_Volume_I_User-Level_ISA_TD001_V2.2.pdf
- The_RISC-V_Instruction_Set_Manual_Volume_II_Privileged_Architecture_TD002_V1.10.pdf
- https://tinylab.org/cpu-design-part1-riscv-privilleged-instruction/
- https://blog.csdn.net/zhangshangjie1/article/details/135003940
- https://blog.csdn.net/u011011827/article/details/125387460
