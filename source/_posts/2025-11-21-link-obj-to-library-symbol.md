---
title: 'Archiving Object Files into a Static Library and Renaming Symbols'
tags: [Linux, Embedded, Toolchain]
date: 2025-11-21 00:00:00 +0800
---

In embedded development and systems programming, we frequently work with object files (OBJ) and static archive libraries. Especially when dealing with legacy binaries or customizing function behavior without source access, archiving object files into a static library and renaming symbols within the library is a common and important task. This post walks through the full workflow, covering file type identification, static archive creation, and symbol redefinition.

## Background

In practice, operations on object files and static libraries typically arise in scenarios such as:

1. Packaging multiple object files into a single static library for easier management and distribution
2. Resolving symbol collisions by renaming functions inside a library
3. Debugging or wrapping/customizing the behavior of specific functions
4. Optimizing code size and binary layout in embedded systems

The sections below demonstrate these steps using a real-world ARM platform example.

## Step 1: Identify File Types

Before modifying any binary artifact, verify its file format and type. On Linux/Unix systems, `readelf` can inspect ELF header metadata to determine the exact file type.

### Inspecting the Object File

```bash
# Inspect object file header information
readelf -h libdram
```

Output:

```
ELF Header:
  Magic:   7f 45 4c 46 01 01 01 00 00 00 00 00 00 00 00 00
  Class:                             ELF32
  Data:                              2's complement, little endian
  Version:                           1 (current)
  OS/ABI:                            UNIX - System V
  ABI Version:                       0
  Type:                              REL (Relocatable file)
  Machine:                           ARM
  Version:                           0x1
  Entry point address:               0x0
  Start of program headers:          0 (bytes into file)
  Start of section headers:          285904 (bytes into file)
  Flags:                             0x5000000, Version5 EABI
  Size of this header:               52 (bytes)
  Size of program headers:           0 (bytes)
  Number of program headers:         0
  Size of section headers:           40 (bytes)
  Number of section headers:         179
  Section header string table index: 178
```

Key fields:

- `Type: REL (Relocatable file)` - Indicates this is a relocatable object file (OBJ)
- `Machine: ARM` - Compiled for the ARM architecture
- `Class: ELF32` - 32-bit ELF format

### Inspecting the Archive Library

For files already packaged into a static library, the same command can inspect the archive members:

```bash
# Inspect static library header information
readelf -h libdram.a
```

Output:

```
File: libdram.a(libdram)
ELF Header:
  Magic:   7f 45 4c 46 01 01 01 00 00 00 00 00 00 00 00 00
  Class:                             ELF32
  Data:                              2's complement, little endian
  Version:                           1 (current)
  OS/ABI:                            UNIX - System V
  ABI Version:                       0
  Type:                              REL (Relocatable file)
  Machine:                           ARM
  Version:                           0x1
  Entry point address:               0x0
  Start of program headers:          0 (bytes into file)
  Start of section headers:          285904 (bytes into file)
  Flags:                             0x5000000, Version5 EABI
  Size of this header:               52 (bytes)
  Size of program headers:           0 (bytes)
  Number of program headers:         0
  Size of section headers:           40 (bytes)
  Number of section headers:         179
  Section header string table index: 178
```

Notice the first line displays `File: libdram.a(libdram)`, which indicates that `readelf` is inspecting the `libdram` member object file inside the static archive `libdram.a`.

## Step 2: Package the Object File into a Static Library

Once the file type is confirmed, use `ar` to package the object file into a static library. For the ARM bare-metal toolchain, use `arm-none-eabi-ar`:

```bash
# Add the object file to the static library
arm-none-eabi-ar -rsc libdram.a libdram
```

Option breakdown:

- `-r` - Insert the file into the archive, replacing any existing member with the same name
- `-s` - Create or update the archive symbol index, enabling the linker to resolve symbols efficiently
- `-c` - Create the archive silently if it does not yet exist without emitting a warning

## Step 3: Rename Symbols in the Library

When symbol collisions occur or a function's behavior needs to be intercepted or customized, `objcopy` can redefine symbol names directly inside the library:

```bash
# Redefine symbol name
arm-none-eabi-objcopy --redefine-sym printf=printf_dram libdram.a libdram.a
```

This command renames all occurrences of the `printf` symbol in `libdram.a` to `printf_dram`. When linking against this modified library, calls from its object members resolve to `printf_dram` instead of colliding with the standard library's `printf`.
