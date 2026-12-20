---
title: Distinguishing Development and Release Builds with CMake and Macros
tags: [C++, CMake]
date: 2020-01-27 00:00:00
---

For example, suppose a function contains:

```cpp
#if DEBUG
        DEBUGRUN(TIME);
#else
        RUN(TIME);
#endif
```

I want to obtain debug output in `DEBUG` mode by calling `DEBUGRUN()`, but CMake does not automatically know whether it is building in `DEBUG` mode.  
To solve this, simply add the following definition in `CMakeLists.txt`:

```cmake
if (CMAKE_BUILD_TYPE STREQUAL Debug)
    ADD_DEFINITIONS(-DDEBUG)
endif ()
```

Here, `CMAKE_BUILD_TYPE` is defined via `cmake -DCMAKE_BUILD_TYPE=Debug .`, which in CLion is automatically configured under `Build -> CMake`.

When running the executable, `DEBUGRUN` will now be executed. To disable `DEBUGRUN`, simply change `Debug` to `Release`:

```bash
cmake -DCMAKE_BUILD_TYPE=Release .
```
