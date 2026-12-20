---
title: 'dt2c: Handing the Device Tree to the C Compiler'
date: 2026-08-09 00:00:00
tags: [Rust, DTS]
---

# dt2c: Handing a Fixed Device Tree to the C Compiler

Many embedded projects rely on the same device tree pipeline: `dtc` compiles DTS into a DTB, the firmware carries that DTB to the target board, and drivers query it with libfdt. This works well and allows an earlier bootloader stage to patch the tree before handoff.

Some firmware images do not need that flexibility. A fixed-hardware MCU board, an SPL running out of on-chip SRAM, a board-specific bootloader build, or management-core firmware inside an SoC often targets a single device tree fixed at build time. For these programs, parsing a DTB at boot repeatedly interprets a configuration that was already known before linking.

dt2c moves that work onto the build host. It performs preprocessing, parsing, and validation ahead of time, emitting read-only data directly visible to the C compiler. The target no longer carries a full DTB or links a generic DTB parser, while drivers continue to call the familiar read-only `fdt_*` API.

This article first breaks down the design and evaluates which firmware projects fit this model. The second half walks through a runnable UART example from scratch, followed by CMake integration and migration guidance for existing libfdt codebases.

## The Traditional DTB Model

The conventional pipeline looks like this:

```mermaid
flowchart LR
    DTS["DTS / DTSI"] --> CPP["Preprocessing"]
    CPP --> DTC["dtc"]
    DTC --> DTB["DTB Binary"]
    DTB --> EMBED["Embed into Firmware Image"]
    DRIVER["Driver C Code"] --> CC["C Compiler"]
    LIBFDT["Generic libfdt"] --> LINK["Linker"]
    CC --> LINK
    EMBED --> LINK
    LINK --> IMAGE["Firmware: Drivers + DTB + Query Engine"]
```

Because the DTB is independent of the program, it can be swapped, patched, or overlaid at runtime, allowing a single image to consume different hardware descriptions. Firmware pays a corresponding cost for that generality:

- The image must store the DTB along with the generic libfdt code actually referenced;
- Paths, property names, and `compatible` strings—even when constant in source—are queried generically at runtime;
- Issues spanning DTS references, property types, and driver coverage tend to surface across both build and boot stages;
- The compiler cannot inspect DTB semantics and therefore cannot fold fixed queries into direct data accesses.

dt2c accepts the trade-off under one strict premise: a single firmware image corresponds to one fixed device tree. Rather than another `dtc` or a tool that translates DTS into register macros, dt2c acts as a build-time binder: it binds the device tree on the host and exposes a read-only libfdt facade on the target.

This distinction shapes integration. dt2c does not generate `DT_*`, `DT_INST_*`, or `struct device`, nor does it take over driver initialization. Existing driver lifecycles remain intact; only how configuration data reaches the drivers changes.

## What Runs on Which Side

In addition to DTS, dt2c reads bindings and the driver sources selected for the current firmware build:

```mermaid
flowchart TB
    subgraph HOST["Build Host"]
        INPUT["DTS / DTSI / -I / -D"] --> PRE["Preprocessing"]
        PRE --> PARSE["DTS Parsing"]
        PARSE --> RESOLVE["Reference, phandle, overlay, and delete resolution"]
        BINDING["YAML bindings"] --> VALIDATE["Validate types, required, enum, and defaults"]
        RESOLVE --> VALIDATE
        DRIVERS["drivers.list + Driver C Sources"] --> MATCH["Scan FDT_DRIVER_COMPAT"]
        VALIDATE --> MATCH
        MATCH --> LAYOUT["FDT Offset Layout and C Data Generation"]
        LAYOUT --> HEADER["fdt_generated.h"]
        LAYOUT --> REPORT["devicetree.json"]
        LAYOUT --> DEPFILE["devicetree.d"]
    end

    subgraph TARGET["Target Firmware"]
        SOURCE["Driver and Application C/C++"] --> COMPILER["Optimizing Compilation"]
        HEADER --> COMPILER
        FACADE["Read-only libfdt C Facade"] --> COMPILER
        COMPILER --> FIRMWARE["Firmware Without Embedded Full DTB"]
    end
```

The complete generation pipeline lives in [`src/lib.rs`](../src/lib.rs). It first handles `#include`, object-like and function-like macros, conditional compilation, and integer expressions, with `-I` and `-D` behaving much like standard C preprocessor flags. It then parses the node tree, resolving labels, absolute path references, phandles, overlays, delete directives, `/omit-if-no-ref/`, and `/memreserve/`.

Once the tree stabilizes, the generator looks up bindings by `compatible`, checks `required`, types, and `const`/`enum` constraints, and fills missing properties from binding defaults. Next, it scans the source files listed in `drivers.list` for `FDT_DRIVER_COMPAT("vendor,device")`. If a node with `status = "okay"` is marked as a device by its binding but no selected driver claims it, generation fails immediately.

The final step computes FDT offsets for nodes, properties, strings, phandles, and memory reservations, and writes three output files:

| Artifact          | Consumer               | Purpose                                                                             |
| ----------------- | ---------------------- | ----------------------------------------------------------------------------------- |
| `fdt_generated.h` | C/C++ compiler         | Read-only data, offset relationships, and X-macro rows                              |
| `devicetree.json` | Engineers, CI, tooling | Auditing normalized nodes, properties, status, and driver binding results           |
| `devicetree.d`    | Make/CMake/Ninja       | Triggering regeneration when DTSI, bindings, driver lists, or driver sources change |

Driver source files appear in the depfile because although the compatibility marker emits no target code, changes to it affect build-time driver coverage checks.

## What Is Generated on the Target

### `FDT_COMPILED_TREE` Is Only a Token

Target code can still be written as:

```c
node = fdt_path_offset(FDT_COMPILED_TREE, "/soc/serial@2500000");
reg = fdt_getprop(FDT_COMPILED_TREE, node, "reg", &length);
```

However, its definition in [`include/fdt.h`](../include/fdt.h) is effectively:

```c
#define FDT_COMPILED_TREE ((const void *)(uintptr_t)1)
```

This value only confirms that the caller is querying the compiled-in tree. It is never dereferenced and does not point to an FDT header. All of the following usages will fail:

- Treating `FDT_COMPILED_TREE` as a DTB base address to write to storage or send over a network;
- Performing pointer arithmetic on the token;
- Passing it to third-party code outside the dt2c facade that directly dereferences a DTB;
- Expecting to copy `fdt_totalsize()` bytes from that address to obtain a valid DTB.

dt2c still provides header queries such as `fdt_totalsize()` to preserve supported read-only API semantics. This does not imply that a complete copyable blob exists in memory.

### Two Data Views and a Relational Index

The generated header retains a contiguous structure/string block for low-level APIs such as `fdt_offset_ptr()`, `fdt_next_tag()`, and `fdt_get_string()`. This view adheres to standard FDT byte layout and offset semantics.

Each property also has its own read-only C object. Standard `fdt_getprop()` calls can return the data inside that object directly, without retaining or scanning the entire structure block just to read a single property.

Relationships among nodes are recorded via X-macro rows, capturing parent, first child, next sibling, path, and phandle. Property rows record owning node, name, next property, and related metadata.

Conceptually, X-macro node rows look like this:

```c
/* index, offset, parent, depth, first_child, next_sibling, ... name, path */
#define __DT2C_FOREACH_NODE(M)                                      \
    M(0, 0, -1, 0, 8,  -1, /* ... */ "",    "/",    0)            \
    M(1, 8,  0, 1, 20, -1, /* ... */ "soc", "/soc", 0)
```

Actual rows also include fields such as first property, property count, next node, and phandle. The target facade expands queries over these rows: for instance, `fdt_parent_offset()` compares offsets and returns the precomputed parent offset, while `fdt_get_property_namelen()` matches the node offset and property name to return the corresponding property object.

While the two data views appear redundant at the C source level, they serve different API tiers. With compiler optimization and section GC enabled, programs that only perform high-level fixed queries typically drop the contiguous low-level block from the final image. Programs invoking low-level traversal APIs retain the corresponding view to preserve compatible behavior.

### Rust Generates Data; C Maintains the API

The Rust generator handles parsing, validation, layout, and data encoding, without emitting a separate copy of `fdt_*` functions per tree. All target-side functions live in [`include/dt2c/libfdt_runtime.h`](../include/dt2c/libfdt_runtime.h) as plain `static inline` C implementations.

Consequently, the target requires no Rust runtime, C and C++ share the exact same public headers, and the API implementation stays centralized in readable C code amenable to differential testing. The generated header holds only tree-specific data, placing fixed calls and data within the same compilation optimization context.

## Why Fixed Queries Become Faster

Consider looking up a UART node:

```c
int node = fdt_node_offset_by_compatible(
    FDT_COMPILED_TREE, -1, "demo,uart");
```

Here, `FDT_COMPILED_TREE`, the starting offset, and `"demo,uart"` are all constants. Once the function is inlined, the compiler sees a known table of `compatible` rows, allowing most `__builtin_strcmp()` branches to be resolved at compile time. The resulting code often collapses to a single constant offset, and subsequent fixed property lookups can fold further into direct addresses of the property objects.

```mermaid
flowchart LR
    CALL["fdt_* Calls with Constant Arguments"] --> INLINE["Inline Facade and X-macro Rows"]
    INLINE --> FOLD["Constant Propagation, String Comparison Folding, Dead Branch Elimination"]
    FOLD --> DIRECT["Constant Offset or Direct Property Address"]
    DIRECT --> GC["Section GC Removes Unreferenced Data"]

    DYNAMIC["Runtime path / Property Name"] --> INLINE
    INLINE --> SEARCH["Retain Necessary Comparison and Traversal Logic"]
```

Dynamic queries remain functional, though they do not collapse into constants:

| Call Pattern                                 | Behavior                                         | Typical Cost                                        |
| -------------------------------------------- | ------------------------------------------------ | --------------------------------------------------- |
| Fixed path, property, compatible             | Compiler folds along generated rows              | Best chance of direct access and minimal image size |
| Fixed compatible, dynamic offset iteration   | String comparisons fold; iteration state remains | Well suited for enumerating homogeneous devices     |
| Runtime user-supplied path/property          | Compares generated metadata at runtime           | Functional, but retains more strings and branches   |
| Low-level traversal (`fdt_next_tag()`, etc.) | Uses contiguous FDT view                         | Retains the corresponding structure/string storage  |

This optimization relies on the target toolchain. Compiler and linker flags should at minimum include:

```text
-O2 -ffunction-sections -fdata-sections
-Wl,--gc-sections
```

LTO can also be evaluated where supported by the toolchain. Without optimization or data sections, or if query arguments are all passed as runtime strings, the program still produces correct results, though the size and speed gains shrink significantly.

The repository's reference benchmark uses the 172-node Linux v6.15 Pine H64 device tree. Under x86-64/GCC 13.3 Release, total image size (`text + data + bss`) drops from 34,564 B to 5,105 B, and a fixed complex query drops from 23,018.8 ns to 14.4 ns. These figures only demonstrate that the optimization path works in that environment; they do not transfer directly to another MCU, compiler, or linker script. Actual firmware ELF sections and target measurements remain the definitive metric.

## How Bindings Match Drivers

With DTS alone, the generator knows what hardware is declared, but not which nodes the project treats as devices or what constraints apply to each property. dt2c supplies this information through a simplified YAML binding format.

```mermaid
flowchart LR
    NODE["DTS Node compatible = demo,uart"] --> BIND["Match YAML Binding"]
    BIND --> CHECK["Validate required / type / enum and Apply Defaults"]
    CHECK --> DEVICE{"dt2c,device: true and status = okay?"}
    DEVICE -- No --> DONE["Generate and Record"]
    DEVICE -- Yes --> OWNER{"Selected Driver Declares Compatible?"}
    OWNER -- Yes --> BOUND["driver_bound = true"]
    OWNER -- No --> ERROR["Generation Fails"]
```

A typical binding looks like:

```yaml
$schema: http://devicetree.org/meta-schemas/core.yaml#
title: Demo UART

properties:
  compatible:
    const: demo,uart
  reg:
    type: reg
  current-speed:
    type: uint32
  status:
    type: string
    enum: [okay, disabled]

required: [compatible, reg, current-speed]
dt2c,device: true
```

`dt2c,device: true` is build-time metadata and emits no driver objects. It specifies that every enabled node matching this binding must be claimed by a driver selected in the current firmware build. Drivers declare supported compatibles with a marker:

```c
#include <libfdt.h>

FDT_DRIVER_COMPAT("demo,uart");
```

This macro expands to nothing on the target and adds no data. The generator only reads the marker's string literal and matches it against node compatibles. Several subtle boundaries apply here:

- dt2c scans only the source files listed in `drivers.list`, not the entire source tree; this list should match the drivers actually selected by the build system.
- Nodes without a `status` property are treated as `okay`; `disabled` nodes do not require a driver in the current image.
- Bindings implement only the schema subset needed by the project (`required`, types, `enum`/`const`, and defaults), rather than full dt-schema composition.
- The marker only proves compatible ownership; it does not invoke probe/init for the project, nor does it verify that the driver internally reads every property.

The generated JSON report records `binding_device`, `status`, `driver_bound`, and `selected_drivers`, allowing CI to audit board-level configurations.

## Compatibility Scope

dt2c preserves read-only libfdt usage across the following areas:

- Header fields, endian helpers, and error codes;
- Path, alias, parent/depth, subnode, and full-tree traversal;
- Reading and iterating properties by name or offset;
- Queries for `compatible`, arbitrary property values, phandles, and string lists;
- Address/size cells and memory reservation queries;
- Low-level read-only structure access such as `fdt_offset_ptr()` and `fdt_next_tag()`.

Node and property offsets follow the FDT layout of the generated tree and can be passed across supported APIs. The full API inventory and differential testing boundaries are documented in [`docs/libfdt-compatibility.md`](libfdt-compatibility.md).

Write operations are outside the compatibility target, specifically:

- Write APIs such as `fdt_setprop*()`, append, delete, and add-node operations;
- `fdt_open_into()`, move, resize, pack, and empty-tree construction;
- Writable pointer accessors;
- Boot-time overlay application;
- Exporting the compiled tree back into a DTB.

On the input side, `/incbin/`, plugin overlays, property labels, full YAML schema composition, and exact `dtc` diagnostic parity are currently unsupported.

If existing drivers only call read-only `fdt_*` functions, migration effort is generally small. If code stores raw DTB addresses, parses the FDT header directly, mutates the tree, or hands the DTB off to another execution environment, it cannot be switched directly to dt2c.

## Suitable Use Cases

| Scenario                                                                     | Suitability    | Rationale                                                                     |
| ---------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------- |
| Fixed-board SPL or bootloader stage                                          | High           | Tight on-chip SRAM budget; board tree is fixed per image                      |
| MCU, RTOS, or bare-metal firmware                                            | High           | Avoids generic runtime parser while reusing libfdt-style drivers              |
| SoC management, security, or coprocessor firmware                            | High           | Small, fixed hardware view with predictable boot path requirements            |
| Products built and released per SKU                                          | High           | Independent generated headers and audit reports per SKU                       |
| Existing projects migrating incrementally from read-only libfdt              | Medium to High | Query code is reusable after auditing write APIs and raw-blob assumptions     |
| Multi-board image with build-time known configurations                       | Medium         | Can build one image per board; cannot swap trees on the same token at runtime |
| Bootloader receiving and patching a DTB from a prior stage                   | Low            | The runtime DTB is the system contract and cannot be statically bound         |
| Workloads relying on runtime overlays, hotplug descriptions, or field config | Unsuitable     | A dt2c tree is immutable                                                      |
| Standard DTB boot handoff to the Linux kernel                                | Unsuitable     | Kernel and boot chain require a real, passable DTB                            |
| Device tree editors, dumpers, or conversion tools                            | Unsuitable     | Require a full blob and write operations                                      |

The rule of thumb is straightforward: if changing the DTS already requires rebuilding the firmware, dt2c likely fits the system model. If changing the DTS should only swap a runtime data artifact, stick with a real DTB.

## Running a UART Example from Scratch

This small program prints a UART configuration on the host to exercise generation, compilation, and querying end to end. When moving to bare metal, the device tree reading code stays unchanged; only `printf()` and `main()` need to be replaced with the target initialization entry point.

Directory layout:

```text
demo/
  app.c
  board.dts
  bindings/
    demo,uart.yaml
  drivers.list
```

### DTS

`board.dts`:

```dts
/dts-v1/;

/ {
    model = "dt2c UART demo";
    #address-cells = <1>;
    #size-cells = <1>;

    soc {
        #address-cells = <1>;
        #size-cells = <1>;
        ranges;

        serial@2500000 {
            compatible = "demo,uart";
            reg = <0x02500000 0x400>;
            current-speed = <115200>;
            status = "okay";
        };
    };
};
```

### Binding

`bindings/demo,uart.yaml`:

```yaml
$schema: http://devicetree.org/meta-schemas/core.yaml#
title: Demo UART

properties:
  compatible:
    const: demo,uart
  reg:
    type: reg
  current-speed:
    type: uint32
  status:
    type: string
    enum: [okay, disabled]

required: [compatible, reg, current-speed]
dt2c,device: true
```

Removing `current-speed` causes dt2c to report a missing required property during generation. Writing it as a string causes type validation to fail before C compilation begins.

### Selected Drivers

Paths in `drivers.list` are relative to the list file itself:

```text
app.c
```

Real projects typically list one driver source file per line as selected by Kconfig, CMake, or Make.

### Reading Configuration

`app.c`:

```c
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

#include <libfdt.h>

FDT_DRIVER_COMPAT("demo,uart");

struct uart_config {
    uint32_t base;
    uint32_t size;
    uint32_t baud_rate;
};

static int uart_config_from_fdt(struct uart_config *config)
{
    const fdt32_t *current_speed;
    const fdt32_t *reg;
    int length;
    int node;

    node = fdt_node_offset_by_compatible(
        FDT_COMPILED_TREE, -1, "demo,uart");
    if (node < 0)
        return node;

    reg = fdt_getprop(FDT_COMPILED_TREE, node, "reg", &length);
    if (!reg || length != 2 * (int)sizeof(*reg))
        return -FDT_ERR_BADVALUE;

    current_speed = fdt_getprop(
        FDT_COMPILED_TREE, node, "current-speed", &length);
    if (!current_speed || length != (int)sizeof(*current_speed))
        return -FDT_ERR_BADVALUE;

    config->base = fdt32_to_cpu(reg[0]);
    config->size = fdt32_to_cpu(reg[1]);
    config->baud_rate = fdt32_to_cpu(current_speed[0]);
    return 0;
}

int main(void)
{
    struct uart_config config;
    int error = uart_config_from_fdt(&config);

    if (error < 0) {
        fprintf(stderr, "cannot read UART config: %s\n", fdt_strerror(error));
        return 1;
    }

    printf("UART: base=0x%08" PRIx32 " size=0x%" PRIx32
           " baud=%" PRIu32 "\n",
           config.base, config.size, config.baud_rate);
    return 0;
}
```

Property cells still use FDT big-endian encoding and must be decoded with `fdt32_to_cpu()`. Generating the data at compile time does not change its wire endianness to host endianness.

### Generating, Compiling, and Running

Set `DT2C_ROOT` to the absolute path of the dt2c source directory, then run the following in `demo/`:

```sh
DT2C_ROOT=/absolute/path/to/dt2c

cargo build --release --manifest-path "$DT2C_ROOT/Cargo.toml"
mkdir -p build/include/generated

"$DT2C_ROOT/target/release/dt2c" generate \
  --dts board.dts \
  --bindings bindings \
  --drivers drivers.list \
  --header build/include/generated/fdt_generated.h \
  --depfile build/devicetree.d \
  --report build/devicetree.json

cc -std=c11 -O2 -ffunction-sections -fdata-sections \
  -I"$DT2C_ROOT/include" -Ibuild/include \
  app.c -Wl,--gc-sections -o build/demo

./build/demo
```

The output should be:

```text
UART: base=0x02500000 size=0x400 baud=115200
```

Device binding status can be checked via the JSON report:

```sh
jq '.nodes[] | select(.binding_device)' build/devicetree.json
```

Include ordering is critical here. dt2c's own `include/` directory provides `<libfdt.h>` and `<fdt.h>`, while the parent of the generated directory makes `<generated/fdt_generated.h>` visible. If a system-installed upstream libfdt appears earlier on the include path, compilation will pick up the wrong public headers.

## CMake Integration

The snippet below assumes the host `dt2c` release binary is already built and the source directory is passed via `-DDT2C_ROOT=/absolute/path/to/dt2c`:

```cmake
cmake_minimum_required(VERSION 3.20)
project(dt2c_demo LANGUAGES C)

if(NOT DT2C_ROOT)
  message(FATAL_ERROR "configure with -DDT2C_ROOT=/path/to/dt2c")
endif()

set(DT2C_BINARY "${DT2C_ROOT}/target/release/dt2c")
set(DT2C_OUTPUT_DIR "${CMAKE_BINARY_DIR}/dt2c/include")
set(DT2C_HEADER "${DT2C_OUTPUT_DIR}/generated/fdt_generated.h")
set(DT2C_DEPFILE "${CMAKE_BINARY_DIR}/dt2c/devicetree.d")
set(DT2C_REPORT "${CMAKE_BINARY_DIR}/dt2c/devicetree.json")

add_custom_command(
  OUTPUT "${DT2C_HEADER}" "${DT2C_DEPFILE}" "${DT2C_REPORT}"
  COMMAND "${CMAKE_COMMAND}" -E make_directory
          "${DT2C_OUTPUT_DIR}/generated"
  COMMAND "${DT2C_BINARY}" generate
          --dts "${CMAKE_CURRENT_SOURCE_DIR}/board.dts"
          --bindings "${CMAKE_CURRENT_SOURCE_DIR}/bindings"
          --drivers "${CMAKE_CURRENT_SOURCE_DIR}/drivers.list"
          --header "${DT2C_HEADER}"
          --depfile "${DT2C_DEPFILE}"
          --report "${DT2C_REPORT}"
  DEPENDS
          "${CMAKE_CURRENT_SOURCE_DIR}/board.dts"
          "${CMAKE_CURRENT_SOURCE_DIR}/bindings/demo,uart.yaml"
          "${CMAKE_CURRENT_SOURCE_DIR}/drivers.list"
          "${CMAKE_CURRENT_SOURCE_DIR}/app.c"
  DEPFILE "${DT2C_DEPFILE}"
  VERBATIM)

add_executable(dt2c-demo app.c "${DT2C_HEADER}")
target_include_directories(dt2c-demo PRIVATE
  "${DT2C_ROOT}/include"
  "${DT2C_OUTPUT_DIR}")
target_compile_options(dt2c-demo PRIVATE
  -O2 -ffunction-sections -fdata-sections)
target_link_options(dt2c-demo PRIVATE -Wl,--gc-sections)
```

Configure and build:

```sh
cmake -S . -B build -DDT2C_ROOT=/absolute/path/to/dt2c \
  -DCMAKE_BUILD_TYPE=Release
cmake --build build
./build/dt2c-demo
```

In cross-compilation builds, `dt2c` executes on the build host and must not be compiled with the target compiler. Release packages provide prebuilt binaries for major host platforms, or it can be built with Cargo in a separate host-tools stage.

## Migrating from an Existing libfdt Project

Suppose existing code takes `const void *fdt` and performs read-only queries:

```c
int uart_config_from_fdt(const void *fdt, struct uart_config *config)
{
    int node = fdt_node_offset_by_compatible(fdt, -1, "demo,uart");
    /* Continue calling fdt_getprop() and decode properties. */
}
```

Migration does not require rewriting into a different set of device tree macros. Four steps usually suffice:

1. Replace `dtc` + DTB embedding with `dt2c generate`;
2. Provide the required bindings and record the selected drivers in `drivers.list`;
3. Add `FDT_DRIVER_COMPAT()` markers to the drivers;
4. Pass `FDT_COMPILED_TREE` at the entry point instead of a DTB address.

During migration, both builds can be kept temporarily so the same query source links against upstream libfdt and dt2c side by side, allowing decoded outputs to be compared. [`examples/migration`](../examples/migration/README.md) in the repository provides an executable test for this:

```sh
make examples
ctest --test-dir build/examples \
  -R examples.migration --output-on-failure
```

CTest verifies that the traditional DTB program and the dt2c program produce identical output. Checking compilation alone cannot catch discrepancies in lengths, endianness, or error codes, whereas differential testing does.

When enumerating multiple nodes of the same type, the standard iteration idiom still applies:

```c
int offset = -1;

while ((offset = fdt_node_offset_by_compatible(
            FDT_COMPILED_TREE, offset, "demo,uart")) >= 0) {
    /* Read reg, interrupts, and other properties for each UART. */
}

if (offset != -FDT_ERR_NOTFOUND)
    handle_fdt_error(offset);
```

Here, `compatible` remains a compile-time constant so string comparisons fold cleanly, while `offset` varies across iterations so the compiler preserves the necessary loop state.

## Printing and Debugging the Device Tree

`fdt_print()` is not part of the public libfdt or dt2c API. The repository includes an example built on the read-only interface that prints the whole tree, a subtree, or a single property:

```c
#include <libfdt.h>
#include "fdt_print.h"

fdt_print(FDT_COMPILED_TREE, "/", NULL, FDT_PRINT_MAX_DEPTH);
fdt_print(FDT_COMPILED_TREE, "/soc", NULL, 2);
fdt_print(FDT_COMPILED_TREE,
          "/soc/serial@2500000", "reg", 0);
```

Formatting and stdio code are pulled in only when [`examples/fdt_print/fdt_print.c`](../examples/fdt_print/fdt_print.c) is explicitly compiled and linked. Including `<libfdt.h>` in normal firmware adds no printing overhead. The example can be run directly from the repository:

```sh
make example-fdt-print
```

## Pre-Adoption Checklist

If any of the following questions yields an ambiguous answer, verify it before switching:

- Is the device tree truly fixed per firmware image, with no boot-stage code modifying or handing off a DTB?
- Are all calls slated for migration within the read-only compatibility scope, without raw pointer parsing or serialization?
- Is `drivers.list` derived from the actual build selection rather than a stale handwritten superset?
- Does every device category requiring a driver have a binding with `dt2c,device: true`?
- Do hot-path queries keep paths, properties, and `compatible` strings as source constants?
- Are optimization, function/data sections, and section GC enabled in Release builds?
- Does the build system consume the generated depfile so changes to DTSI, bindings, and drivers trigger regeneration?
- Have final ELF sections, map files, and boot times been compared on the target architecture?
- Is a differential test suite against traditional libfdt retained for critical drivers?
- Does CI archive or check the JSON report to audit driver ownership for every enabled device?

## Is the Trade-Off Worth It

Replacing DTB solely for attractive benchmark numbers is not recommended. First confirm whether the device tree is genuinely a build-time configuration. When the answer is yes, keeping parsing, reference resolution, binding validation, and driver coverage checks on the host is usually more sensible than repeatedly interpreting a fixed blob on the target, and most existing read-only libfdt query code can remain intact.

If the device tree must be swapped, patched at boot, or passed to a subsequent execution environment, continue using upstream `dtc` and `libfdt`. dt2c's size and speed advantages derive from static binding; bypassing that premise puts the tool at odds with the system architecture.
