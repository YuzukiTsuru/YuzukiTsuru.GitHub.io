---
title: Emscripten (2) Building with CMake
tags: [C++, CMake, Toolchain]
date: 2019-07-09 00:00:00
---

CMake is a cross-platform build configuration tool that uses simple statements to describe the build and installation process across platforms. It can generate various Makefiles or project files and test C++ features supported by the compiler, similar to automake on UNIX, except CMake's configuration file is named `CMakeLists.txt`. CMake does not build the final software directly; instead, it generates standard build files (such as Unix Makefiles or Windows Visual C++ projects/workspaces), which are then used with standard build tools. This allows developers familiar with a particular IDE to build their software using standard workflows, and this ability to leverage each platform's native build system distinguishes CMake from similar tools such as SCons.

<h3>Downloading and Installing CMake</h3>

Search online and install CMake for your platform.

After installation completes, run <code>cmake</code>:

```bash
C:\Users\gloom&gt;cmake
Usage

  cmake [options] &lt;path-to-source&gt;
  cmake [options] &lt;path-to-existing-build&gt;
  cmake [options] -S &lt;path-to-source&gt; -B &lt;path-to-build&gt;

Specify a source directory to (re-)generate a build system for it in the
current working directory.  Specify an existing build directory to
re-generate its build system.

Run 'cmake --help' for more information.
```

Output like the above confirms the installation is working.

<h3>Building with a Python 3 Script</h3>

Write a standard `CMakeLists.txt` (details omitted here).

Download the script below and modify it as needed:

```python
# Work With Python3
import os
import stat
from shutil import rmtree
from subprocess import check_call


def resolve_path(rel_path):
    return os.path.abspath(os.path.join(os.path.dirname(__file__), rel_path))


def rmtree_silent(root):
    def remove_readonly_handler(fn, root, excinfo):
        if fn is os.rmdir:
            if os.path.isdir(root):            # if exists
                os.chmod(root, stat.S_IWRITE)  # make writable
                os.rmdir(root)
        elif fn is os.remove:
            if os.path.isfile(root):           # if exists
                os.chmod(root, stat.S_IWRITE)  # make writable
                os.remove(root)

    rmtree(root, onerror=remove_readonly_handler)


def makedirs_silent(root):
    try:
        os.makedirs(root)
    except OSError:                            # mute if exists
        pass


if __name__ == "__main__":
    build_dir = resolve_path("build")
    rmtree_silent(build_dir)
    makedirs_silent(build_dir)
    os.chdir(build_dir)

    check_call([
        "cmake",
        os.path.expandvars(
            "-DCMAKE_TOOLCHAIN_FILE=<path-to-Emscripten.cmake, e.g., D:\\Emscripten\\emscripten\\1.35.0\\cmake\\Modules\\Platform\\Emscripten.cmake>"),
        "-DCMAKE_BUILD_TYPE=<Debug or Release>",
        "-DCMAKE_MAKE_PROGRAM=<make program, e.g., mingw32-make>",
        "-G",
        "Unix Makefiles",
        ".."
    ])

    check_call(["make"])
```

Run the script to complete the build. The output will look like this:

```
-- Configuring done
-- Generating done
Scanning dependencies of target Test
[ 94%] Building CXX object CMakeFiles/Test.dir/src/Test.cpp.o
[100%] Linking CXX executable Test.js
[100%] Built target Test
```

Navigate to the `build` directory and run:

```
node Test.js
```

Once it outputs <code>Hello World</code>, you are done.
