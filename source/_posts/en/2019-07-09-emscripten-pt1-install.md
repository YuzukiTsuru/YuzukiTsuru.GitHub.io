---
title: Emscripten (1) Installation & Running Your First Program
tags: [C++, CMake, Toolchain]
date: 2019-07-09 00:00:00
---

Emscripten is a toolchain for compiling asm.js and WebAssembly built on LLVM, allowing you to run C and C++ on the web at near-native speed without plugins.

<h3>Installing Emscripten</h3>

<h4>LINUX MACOS WSL WINDOWS</h4>

<ol>
<li>Install the prerequisites first: conda, git</li>
<li>Run the following commands:</li>
</ol>

```bash
conda create -n emcc python=3.6
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
git pull
conda activate emcc
./emsdk install latest
./emsdk activate latest
source ./emsdk_env.sh
```

<strong>Note: Access to Google's CDN is required; if unavailable in your region, configure an appropriate network proxy or workaround.</strong>
<strong>Note: Ensure the active Python environment is Python 3 or higher; otherwise, the following error will occur:</strong>

```python
C:\Users\gloom&gt;emcc
  File "D:\Emscripten\emscripten\1.35.0\\emcc", line 134
    ''' % (open(shared.path_from_root('site', 'build', 'text', 'docs', 'tools_reference', 'emcc.txt')).read())
      ^
SyntaxError: invalid syntax
```

<h3>Running Your First Program</h3>

Create a new C++ file and enter the following code:

```cpp
int main() {
  printf("Hello, World!\n");
  return 0;
}
```

Save the file as <code>test.cpp</code>.
Run the following commands in the terminal:

```bash
emcc test.cpp
node a.out.js
```

The following will be printed to the screen:

```
Hello, World!
```
