---
title: 'Programming with LibTorch (Part 1): Installation and Hello World'
tags: [C++]
date: 2019-10-01 00:00:00
---

First, download LibTorch from https://pytorch.org/get-started/locally/.

Next, open your project and configure it to build with `CMake`.

For example:

```cmake
cmake_minimum_required(VERSION 3.15)
project(TorchFly)

set(CMAKE_CXX_STANDARD 14)
set(Torch_DIR ~/SDK/libtorch/share/cmake/Torch)

find_package(Torch REQUIRED)

add_executable(TorchFly src/main.cpp)
target_link_libraries(TorchFly ${TORCH_LIBRARIES})
```

Here, `set(Torch_DIR ~/SDK/libtorch/share/cmake/Torch)` specifies the path to LibTorch (either an absolute or relative path works), and `add_executable(TorchFly src/main.cpp)` defines the executable target.

Next, create the C++ source file:

```c++
#include <torch/torch.h>
#include <iostream>

int main() {
    torch::Tensor tensor = torch::eye(4);
    std::cout << tensor << std::endl;
}
```

Running the program produces the following output:

```
 1  0  0  0
 0  1  0  0
 0  0  1  0
 0  0  0  1
[ Variable[CPUFloatType]{4,4} ]
```

If you encounter the following error:

```c
dyld: Library not loaded: @rpath/libmklml.dylib
Referenced from: ~/libtorch/lib/libtorch.dylib
Reason: image not found
```

Download the release matching your system from https://github.com/intel/mkl-dnn/releases, extract it, and copy the `.dylib` files from its `lib` directory into `libtorch/lib/`.
