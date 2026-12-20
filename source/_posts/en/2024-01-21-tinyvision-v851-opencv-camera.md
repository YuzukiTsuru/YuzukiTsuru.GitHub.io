---
title: 'Opening the Camera with OpenCV on TinyVision V851 Using AWOL Tina Linux'
tags: [Allwinner, Arm, Camera, OpenCV]
date: 2024-01-21 00:00:00
---

The AWOL version of Tina Linux is based on Tina 5.0 with OpenWrt upgraded to version 21.05, making it significantly newer than the commercial mass-production Tina Linux release and supporting a wider range of up-to-date packages. Unfortunately, MPP has not been ported to Tina 5.0; however, MPP has a steep learning curve and high barrier to entry, so unless you are building a commercial product, there is little need to spend time on it. Instead, this article explores using the open-source AWOL Tina Linux together with the OpenCV framework to open the camera, take snapshots, and capture video.

## Preparing the Development Environment

First, prepare a virtual or physical machine running Ubuntu 20.04, 18.04, 16.04, or 14.04. Other distributions have not been tested and may encounter unexpected issues.

Update the system and install the base packages:

```
sudo apt-get update
sudo apt-get upgrade -y
sudo apt-get install build-essential subversion git libncurses5-dev zlib1g-dev gawk flex bison quilt libssl-dev xsltproc libxml-parser-perl mercurial bzr ecj cvs unzip lsof python3 python2 python3-dev android-tools-mkbootimg python2 libpython3-dev
```

After installation, enable `i386` architecture support. Several firmware-packing tools in the SDK are 32-bit binaries, and omitting these packages will result in a `Segmentation fault`.

```
sudo dpkg --add-architecture i386
sudo apt-get update
sudo apt install gcc-multilib
sudo apt install libc6:i386 libstdc++6:i386 lib32z1
```

## Downloading the AWOL Tina Linux BSP

### Registering an AWOL Account

Downloading the SDK requires an AWOL forum account. Register at `https://bbs.aw-ol.com/`. Your account must reach level `LV2`; you can post four replies in this thread (`https://bbs.aw-ol.com/topic/4158/share/1`) to quickly reach `LV2`.

### Installing the `repo` Tool

The BSP is downloaded using `repo`. First, install `repo`—using a domestic mirror is recommended for faster access:

```bash
mkdir -p ~/.bin
PATH="${HOME}/.bin:${PATH}"
curl https://mirrors.bfsu.edu.cn/git/git-repo > ~/.bin/repo
chmod a+rx ~/.bin/repo
```

Note that setting `PATH` this way is temporary and will not persist after restarting the terminal. You will need to run the command below again in new sessions, or add it permanently to your shell configuration:

```bash
PATH="${HOME}/.bin:${PATH}"
```

If you run into issues while setting up `repo`, search online for the specific error. Because `repo` is developed by Google and checks Google's official servers for updates on every run, it commonly hangs in mainland China unless configured with a mirror. Append the following line to your `~/.bashrc`:

```bash
echo export REPO_URL='https://mirrors.bfsu.edu.cn/git/git-repo' >> ~/.bashrc
source ~/.bashrc
```

If you use `dash`, `ash`, `zsh`, or another shell, consult its documentation to set the `REPO_URL` environment variable accordingly.

Configure Git credential caching so you do not need to enter your username and password repeatedly:

```bash
git config --global credential.helper store
```

### Creating a Directory for the SDK

Use `mkdir` to create a working directory for the SDK, then `cd` into it:

```bash
mkdir tina-v853-open
cd tina-v853-open
```

### Initializing the `repo` Manifest

Initialize the repository with `repo init`. The repository URL for `tina-v853-open` is `https://sdk.aw-ol.com/git_repo/V853Tina_Open/manifest.git`:

```bash
repo init -u https://sdk.aw-ol.com/git_repo/V853Tina_Open/manifest.git -b master -m tina-v853-open.xml
```

### Syncing the SDK

```bash
repo sync
```

### Creating the Development Branch

```bash
repo start devboard-v853-tina-for-awol --all
```

## Adapting the TinyVision Board

Out of the box, the downloaded SDK only supports the `V853-Vision` development board (priced at 1,999 RMB). Here we add board support for TinyVision.

Download the board support package: https://github.com/YuzukiTsuru/YuzukiTsuru.GitHub.io/releases/download/2024-01-21-20240121/tina-bsp-tinyvision.tar.gz

Alternatively, you can obtain the files from https://github.com/YuzukiHD/TinyVision/tree/main/tina, though that repository does not include pre-downloaded package tarballs in the `dl` directory, so packages would need to be fetched during the build.

Place the archive in the root directory of the SDK.

![image-20240122151606422](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122151606422.png)

Extract the archive:

```bash
tar xvf tina-bsp-tinyvision.tar.gz
```

The Tina SDK now includes support for the TinyVision board.

![image-20240122151823777](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122151823777.png)

## Initializing the SDK Environment

Before every build session, initialize the SDK environment:

```
source build/envsetup.sh
```

Then press `1` to select TinyVision.

![image-20240122202904787](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122202904787.png)

## Adapting the ISP Library

The Tina SDK includes the `libAWIspApi` package for interfacing with the ISP from user space, but it lacks build configuration for the V85x series. Adding support is straightforward: the SDK already provides the prebuilt library, and only the build target configuration is missing.

Navigate to `openwrt/package/allwinner/vision/libAWIspApi/machinfo`, create a new directory named `v851se`, and create a `build.mk` file inside it with the following content:

```
ISP_DIR:=isp600
```

![image-20240122161729785](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122161729785.png)

The same procedure applies to `v851s` and `v853`. Afterward, run `m menuconfig` and select this package.

![image-20240122202641560](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122202641560.png)

## Enabling `camerademo` to Test the Camera

Run `m menuconfig` and enable the following options:

```
Allwinner  --->
	Vision  --->
		<*> camerademo........................................ camerademo test sensor  --->
			[*]   Enabel vin isp support
```

Build and flash the firmware, then run `camerademo`. You should see photos captured properly.

![image-20240122162014027](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122162014027.png)

## Adapting OpenCV

### Enabling the OpenCV Package

Run `m menuconfig` to enter package configuration and select:

```
OpenCV  --->
	<*> opencv....................................................... opencv libs
	[*]   Enabel sunxi vin isp support
```

### OpenCV Adaptation Details

**These changes are already included and pre-configured in `tina-bsp-tinyvision.tar.gz`. You can skip this section if you do not need the implementation details.**

#### Multi-Planar Video Capture Support in OpenCV

Without adapting OpenCV, opening the camera directly produces the following error:

```
[  702.464977] [VIN_ERR]video0 has already stream off
[  702.473357] [VIN_ERR]gc2053_mipi is not used, video0 cannot be close!
VIDEOIO ERROR: V4L2: Unable to capture video memory.VIDEOIO ERROR: V4L: can't open camera by index 0
/dev/video0 does not support memory mapping
Could not open video device.
```

This happens because OpenCV's V4L2 backend defaults to `V4L2_CAP_VIDEO_CAPTURE`, whereas the RAW sensor pipeline driven by `sunxi-vin` uses `V4L2_BUF_TYPE_VIDEO_CAPTURE_MPLANE`, causing OpenCV's default format configuration to fail.

`V4L2_CAP_VIDEO_CAPTURE_MPLANE` and `V4L2_BUF_TYPE_VIDEO_CAPTURE` represent distinct capture capabilities and buffer types in the Video4Linux2 (V4L2) framework:

1. `V4L2_CAP_VIDEO_CAPTURE_MPLANE`: Indicates that the device supports multi-planar video capture, where frame data can be split across multiple memory planes (each holding different color components or segments of the image). This improves flexibility and efficiency for video streams involving planar formats.
2. `V4L2_BUF_TYPE_VIDEO_CAPTURE`: Represents standard single-planar video capture, where all image data and color components reside in a single contiguous plane.

Therefore, the driver capability flags in `capability.capabilities` must be inspected first. If `V4L2_CAP_VIDEO_CAPTURE` is supported, `type` is set to `V4L2_BUF_TYPE_VIDEO_CAPTURE`.

If single-planar capture is not supported, `capability.capabilities` is checked for `V4L2_CAP_VIDEO_CAPTURE_MPLANE`, and if present, `type` is set to `V4L2_BUF_TYPE_VIDEO_CAPTURE_MPLANE`.

The patch modifies the format setup as follows:

```diff
-    form.type                = V4L2_BUF_TYPE_VIDEO_CAPTURE;
-    form.fmt.pix.pixelformat = palette;
-    form.fmt.pix.field       = V4L2_FIELD_ANY;
-    form.fmt.pix.width       = width;
-    form.fmt.pix.height      = height;
+    if (capability.capabilities & V4L2_CAP_VIDEO_CAPTURE) {
+		form.type                = V4L2_BUF_TYPE_VIDEO_CAPTURE;
+		form.fmt.pix.pixelformat = palette;
+		form.fmt.pix.field       = V4L2_FIELD_NONE;
+		form.fmt.pix.width       = width;
+		form.fmt.pix.height      = height;
+	} else if (capability.capabilities & V4L2_CAP_VIDEO_CAPTURE_MPLANE) {
+        form.type = V4L2_BUF_TYPE_VIDEO_CAPTURE_MPLANE;
+        form.fmt.pix_mp.width = width;
+        form.fmt.pix_mp.height = height;
+        form.fmt.pix_mp.pixelformat = palette;
+        form.fmt.pix_mp.field = V4L2_FIELD_NONE;
+	}
```

This snippet updates how the video capture format and parameters are configured.

In the original code, `form.type` was unconditionally assigned `V4L2_BUF_TYPE_VIDEO_CAPTURE`, followed by configuring `pixelformat`, `field`, `width`, and `height`.

With the modification, the code branches based on device capabilities: if `V4L2_CAP_VIDEO_CAPTURE` is set, it configures the single-planar `form.fmt.pix` fields (changing `field` from `V4L2_FIELD_ANY` to `V4L2_FIELD_NONE`). If `V4L2_CAP_VIDEO_CAPTURE_MPLANE` is set instead, it configures the multi-planar fields (`pix_mp.width`, `pix_mp.height`, `pix_mp.pixelformat`, and `pix_mp.field`).

This allows OpenCV to select the appropriate capture mode and populate the corresponding format structure for either type of V4L2 device.

#### ISP Support in OpenCV

By default, OpenCV does not drive RAW sensors with an external ISP service. To capture frames from a RAW sensor and pass them through the adapted `libAWIspApi` library, we add a helper method to detect RAW sensors:

```c++
#ifdef __USE_VIN_ISP__
bool CvCaptureCAM_V4L::RAWSensor()
{
    struct v4l2_control ctrl;
    struct v4l2_queryctrl qc_ctrl;

    memset(&ctrl, 0, sizeof(struct v4l2_control));
    memset(&qc_ctrl, 0, sizeof(struct v4l2_queryctrl));
    ctrl.id = V4L2_CID_SENSOR_TYPE;
    qc_ctrl.id = V4L2_CID_SENSOR_TYPE;

    if (-1 == ioctl (deviceHandle, VIDIOC_QUERYCTRL, &qc_ctrl)){
        fprintf(stderr, "V4L2: %s QUERY V4L2_CID_SENSOR_TYPE failed\n", deviceName.c_str());
        return false;
    }

    if (-1 == ioctl(deviceHandle, VIDIOC_G_CTRL, &ctrl)) {
        fprintf(stderr, "V4L2: %s G_CTRL V4L2_CID_SENSOR_TYPE failed\n", deviceName.c_str());
        return false;
    }

    return ctrl.value == V4L2_SENSOR_TYPE_RAW;
}
#endif
```

This function queries the V4L2 device via `ioctl` to determine whether the sensor outputs RAW data:

1. Initializes two V4L2 control structures, `ctrl` and `qc_ctrl`, to zero.
2. Sets `ctrl.id` and `qc_ctrl.id` to `V4L2_CID_SENSOR_TYPE`.
3. Calls `ioctl` with `VIDIOC_QUERYCTRL` to check support for the sensor type control, returning `false` on error.
4. Calls `ioctl` with `VIDIOC_G_CTRL` to read the current sensor type value into `ctrl`, returning `false` on error.
5. Compares `ctrl.value` against `V4L2_SENSOR_TYPE_RAW` and returns `true` if the sensor is a RAW sensor.

The function is guarded by `#ifdef __USE_VIN_ISP__` so it is compiled only when VIN ISP support is enabled.

Next, ISP start/stop control is integrated into `bool CvCaptureCAM_V4L::streaming(bool startStream)`:

```c++
#ifdef __USE_VIN_ISP__
	RawSensor = RAWSensor();

	if (startStream && RawSensor) {
		int VideoIndex = -1;

		sscanf(deviceName.c_str(), "/dev/video%d", &VideoIndex);

		IspPort = CreateAWIspApi();
		IspId = -1;
		IspId = IspPort->ispGetIspId(VideoIndex);
		if (IspId >= 0)
			IspPort->ispStart(IspId);
	} else if (RawSensor && IspId >= 0 && IspPort) {
		IspPort->ispStop(IspId);
		DestroyAWIspApi(IspPort);
		IspPort = NULL;
		IspId = -1;
	}
#endif
```

Under `#ifdef __USE_VIN_ISP__`, this block handles the ISP lifecycle alongside stream activation:

- First, it calls `RAWSensor()` and checks whether both `startStream` and `RawSensor` are true. If so, it parses the video device index from `deviceName`.
- It then instantiates an `AWIspApi` interface via `CreateAWIspApi()`, queries the ISP ID for the video node with `ispGetIspId(VideoIndex)`, and starts ISP processing via `ispStart(IspId)` if a valid ID (`>= 0`) is returned.
- Otherwise, if the stream is stopping and an active ISP instance exists (`RawSensor && IspId >= 0 && IspPort`), it calls `ispStop(IspId)`, destroys the instance via `DestroyAWIspApi(IspPort)`, and resets `IspPort` to `NULL` and `IspId` to `-1`.

For the remaining build script and global definition changes, refer to the patch file `openwrt/package/thirdparty/vision/opencv/patches/0004-support-sunxi-vin-camera.patch`.

## Capturing Camera Frames with OpenCV and Displaying on the Screen

### Quick Test

This demo is also included in `tina-bsp-tinyvision.tar.gz` for quick verification.

Run `m menuconfig` and select:

```
OpenCV  --->
	<*> opencv....................................................... opencv libs
	[*]   Enabel sunxi vin isp support
	<*> opencv_camera.............................opencv_camera and display image
```

### Source Code Walkthrough

The following C++ program captures frames from the camera using OpenCV and renders them directly to the framebuffer display:

```c++
#include <fcntl.h>
#include <fstream>
#include <iostream>
#include <linux/fb.h>
#include <signal.h>
#include <stdint.h>
#include <sys/ioctl.h>

#include <opencv2/opencv.hpp>

#define DISPLAY_X 240
#define DISPLAY_Y 240

static cv::VideoCapture cap;

struct framebuffer_info {
    uint32_t bits_per_pixel;
    uint32_t xres_virtual;
};

struct framebuffer_info get_framebuffer_info(const char* framebuffer_device_path)
{
    struct framebuffer_info info;
    struct fb_var_screeninfo screen_info;
    int fd = -1;
    fd = open(framebuffer_device_path, O_RDWR);
    if (fd >= 0) {
        if (!ioctl(fd, FBIOGET_VSCREENINFO, &screen_info)) {
            info.xres_virtual = screen_info.xres_virtual;
            info.bits_per_pixel = screen_info.bits_per_pixel;
        }
    }
    return info;
};

/* Signal handler */
static void terminate(int sig_no)
{
    printf("Got signal %d, exiting ...\n", sig_no);
    cap.release();
    exit(1);
}

static void install_sig_handler(void)
{
    signal(SIGBUS, terminate);
    signal(SIGFPE, terminate);
    signal(SIGHUP, terminate);
    signal(SIGILL, terminate);
    signal(SIGINT, terminate);
    signal(SIGIOT, terminate);
    signal(SIGPIPE, terminate);
    signal(SIGQUIT, terminate);
    signal(SIGSEGV, terminate);
    signal(SIGSYS, terminate);
    signal(SIGTERM, terminate);
    signal(SIGTRAP, terminate);
    signal(SIGUSR1, terminate);
    signal(SIGUSR2, terminate);
}

int main(int, char**)
{
    const int frame_width = 480;
    const int frame_height = 480;
    const int frame_rate = 30;

    install_sig_handler();

    framebuffer_info fb_info = get_framebuffer_info("/dev/fb0");

    cap.open(0);

    if (!cap.isOpened()) {
        std::cerr << "Could not open video device." << std::endl;
        return 1;
    }

    std::cout << "Successfully opened video device." << std::endl;
    cap.set(cv::CAP_PROP_FRAME_WIDTH, frame_width);
    cap.set(cv::CAP_PROP_FRAME_HEIGHT, frame_height);
    cap.set(cv::CAP_PROP_FPS, frame_rate);

    std::ofstream ofs("/dev/fb0");

    cv::Mat frame;
    cv::Mat trams_temp_fream;
    cv::Mat yuv_frame;

    while (true) {
        cap >> frame;
        if (frame.depth() != CV_8U) {
            std::cerr << "Not 8 bits per pixel and channel." << std::endl;
        } else if (frame.channels() != 3) {
            std::cerr << "Not 3 channels." << std::endl;
        } else {
            cv::transpose(frame, frame);
            cv::flip(frame, frame, 0);
            cv::resize(frame, frame, cv::Size(DISPLAY_X, DISPLAY_Y));
            int framebuffer_width = fb_info.xres_virtual;
            int framebuffer_depth = fb_info.bits_per_pixel;
            cv::Size2f frame_size = frame.size();
            cv::Mat framebuffer_compat;
            switch (framebuffer_depth) {
            case 16:
                cv::cvtColor(frame, framebuffer_compat, cv::COLOR_BGR2BGR565);
                for (int y = 0; y < frame_size.height; y++) {
                    ofs.seekp(y * framebuffer_width * 2);
                    ofs.write(reinterpret_cast<char*>(framebuffer_compat.ptr(y)), frame_size.width * 2);
                }
                break;
            case 32: {
                std::vector<cv::Mat> split_bgr;
                cv::split(frame, split_bgr);
                split_bgr.push_back(cv::Mat(frame_size, CV_8UC1, cv::Scalar(255)));
                cv::merge(split_bgr, framebuffer_compat);
                for (int y = 0; y < frame_size.height; y++) {
                    ofs.seekp(y * framebuffer_width * 4);
                    ofs.write(reinterpret_cast<char*>(framebuffer_compat.ptr(y)), frame_size.width * 4);
                }
            } break;
            default:
                std::cerr << "Unsupported depth of framebuffer." << std::endl;
            }
        }
    }
}
```

Part 1: Querying framebuffer device information:

```c++
// Include headers
#include <fcntl.h>
#include <fstream>
#include <iostream>
#include <linux/fb.h>
#include <signal.h>
#include <stdint.h>
#include <sys/ioctl.h>

#include <opencv2/opencv.hpp>

// Define display width and height
#define DISPLAY_X 240
#define DISPLAY_Y 240

static cv::VideoCapture cap; // Video capture object

// Framebuffer info struct
struct framebuffer_info {
    uint32_t bits_per_pixel; // Bits per pixel
    uint32_t xres_virtual; // Virtual screen width
};

// Retrieve framebuffer parameters
struct framebuffer_info get_framebuffer_info(const char* framebuffer_device_path)
{
    struct framebuffer_info info;
    struct fb_var_screeninfo screen_info;
    int fd = -1;

    // Open framebuffer device node
    fd = open(framebuffer_device_path, O_RDWR);
    if (fd >= 0) {
        // Query screen info via ioctl
        if (!ioctl(fd, FBIOGET_VSCREENINFO, &screen_info)) {
            info.xres_virtual = screen_info.xres_virtual; // Virtual screen width
            info.bits_per_pixel = screen_info.bits_per_pixel; // Bits per pixel
        }
    }
    return info;
}
```

This section defines constants, globals, and the framebuffer query helper:

- `#define DISPLAY_X 240`: Display width (`240`).
- `#define DISPLAY_Y 240`: Display height (`240`).
- `static cv::VideoCapture cap;`: Static OpenCV capture object for reading video frames.
- `struct framebuffer_info`: Holds the queried framebuffer geometry:
  - `uint32_t bits_per_pixel`: Color depth in bits per pixel.
  - `uint32_t xres_virtual`: Virtual horizontal resolution.
- `struct framebuffer_info get_framebuffer_info(const char* framebuffer_device_path)`:
  - Opens `framebuffer_device_path` with `open(framebuffer_device_path, O_RDWR)`.
  - Calls `ioctl(fd, FBIOGET_VSCREENINFO, &screen_info)` to populate `screen_info`.
  - Copies `screen_info.xres_virtual` and `screen_info.bits_per_pixel` into `info` and returns it.

Part 2: Registering signal handlers so that pressing `Ctrl-C` properly releases the camera and prevents the device from remaining busy on subsequent runs:

```c++
/* Signal handler */
static void terminate(int sig_no)
{
    printf("Got signal %d, exiting ...\n", sig_no);
    cap.release();
    exit(1);
}

static void install_sig_handler(void)
{
    signal(SIGBUS, terminate); // Bus error (invalid memory access)
    signal(SIGFPE, terminate); // Floating-point exception
    signal(SIGHUP, terminate); // Hangup detected on controlling terminal
    signal(SIGILL, terminate); // Illegal instruction
    signal(SIGINT, terminate); // Interrupt from keyboard
    signal(SIGIOT, terminate); // IOT trap
    signal(SIGPIPE, terminate); // Broken pipe
    signal(SIGQUIT, terminate); // Quit from keyboard
    signal(SIGSEGV, terminate); // Invalid memory reference
    signal(SIGSYS, terminate); // Bad system call
    signal(SIGTERM, terminate); // Termination signal
    signal(SIGTRAP, terminate); // Trace/breakpoint trap
    signal(SIGUSR1, terminate); // User-defined signal 1
    signal(SIGUSR2, terminate); // User-defined signal 2
}
```

When any of the registered signals is delivered, `terminate` prints the signal number, calls `cap.release()` to release the video capture device, and exits via `exit(1)`. `install_sig_handler` binds all listed signals to `terminate`.

Part 3: Main loop:

```c++
int main(int, char**)
{
    const int frame_width = 480;
    const int frame_height = 480;
    const int frame_rate = 30;

    install_sig_handler(); // Install signal handlers

    framebuffer_info fb_info = get_framebuffer_info("/dev/fb0"); // Query framebuffer info

    cap.open(0); // Open camera device

    if (!cap.isOpened()) {
        std::cerr << "Could not open video device." << std::endl;
        return 1;
    }

    std::cout << "Successfully opened video device." << std::endl;
    cap.set(cv::CAP_PROP_FRAME_WIDTH, frame_width);
    cap.set(cv::CAP_PROP_FRAME_HEIGHT, frame_height);
    cap.set(cv::CAP_PROP_FPS, frame_rate);

    std::ofstream ofs("/dev/fb0"); // Open framebuffer for writing

    cv::Mat frame;
    cv::Mat trams_temp_fream;
    cv::Mat yuv_frame;

    while (true) {
        cap >> frame; // Capture one frame
        if (frame.depth() != CV_8U) { // Check for 8-bit depth per channel
            std::cerr << "Not 8 bits per pixel and channel." << std::endl;
        } else if (frame.channels() != 3) { // Check for 3 channels
            std::cerr << "Not 3 channels." << std::endl;
        } else {
            cv::transpose(frame, frame); // Transpose image
            cv::flip(frame, frame, 0); // Flip image
            cv::resize(frame, frame, cv::Size(DISPLAY_X, DISPLAY_Y)); // Resize to display dimensions
            int framebuffer_width = fb_info.xres_virtual;
            int framebuffer_depth = fb_info.bits_per_pixel;
            cv::Size2f frame_size = frame.size();
            cv::Mat framebuffer_compat;
            switch (framebuffer_depth) {
            case 16:
                cv::cvtColor(frame, framebuffer_compat, cv::COLOR_BGR2BGR565);
                for (int y = 0; y < frame_size.height; y++) {
                    ofs.seekp(y * framebuffer_width * 2);
                    ofs.write(reinterpret_cast<char*>(framebuffer_compat.ptr(y)), frame_size.width * 2);
                }
                break;
            case 32: {
                std::vector<cv::Mat> split_bgr;
                cv::split(frame, split_bgr);
                split_bgr.push_back(cv::Mat(frame_size, CV_8UC1, cv::Scalar(255)));
                cv::merge(split_bgr, framebuffer_compat);
                for (int y = 0; y < frame_size.height; y++) {
                    ofs.seekp(y * framebuffer_width * 4);
                    ofs.write(reinterpret_cast<char*>(framebuffer_compat.ptr(y)), frame_size.width * 4);
                }
            } break;
            default:
                std::cerr << "Unsupported depth of framebuffer." << std::endl;
            }
        }
    }

    return 0;
}
```

The main function captures frames from the camera and writes them to `/dev/fb0`:

- Defines `frame_width`, `frame_height`, and `frame_rate`.
- Calls `install_sig_handler()` and `get_framebuffer_info("/dev/fb0")`.
- Opens camera `0` with `cap.open(0)` and configures resolution and frame rate via `cap.set()`.
- Opens `/dev/fb0` with `std::ofstream`.
- In an infinite loop, reads each frame, transposes, flips, and resizes it to `DISPLAY_X x DISPLAY_Y`, converts it to 16-bit BGR565 or 32-bit BGRA depending on `framebuffer_depth`, and writes each scanline to `/dev/fb0`.

If a frame does not have 8-bit unsigned depth or 3 channels, or if the framebuffer bit depth is unsupported, an error message is printed to `std::cerr`.

## Using OpenCV with Python 3

### Enabling the OpenCV-Python3 Package

Run `m menuconfig` and select:

```
OpenCV  --->
	<*> opencv....................................................... opencv libs
	[*]   Enabel sunxi vin isp support
	[*]   Enabel opencv python3 binding support
```

![image-20240122202827423](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122202827423.png)

Then build the firmware. Note that compiling Python 3 and its OpenCV bindings takes considerable time.

Write a Python script performing the same capture-and-display loop:

```python
import cv2
import numpy as np

DISPLAY_X = 240
DISPLAY_Y = 240

frame_width = 480
frame_height = 480
frame_rate = 30

cap = cv2.VideoCapture(0) # Open camera

if not cap.isOpened():
    print("Could not open video device.")
    exit(1)

print("Successfully opened video device.")
cap.set(cv2.CAP_PROP_FRAME_WIDTH, frame_width)
cap.set(cv2.CAP_PROP_FRAME_HEIGHT, frame_height)
cap.set(cv2.CAP_PROP_FPS, frame_rate)

ofs = open("/dev/fb0", "wb") # Open framebuffer

while True:
    ret, frame = cap.read() # Read one frame
    if frame.dtype != np.uint8 or frame.ndim != 3:
        print("Not 8 bits per pixel and channel.")
    elif frame.shape[2] != 3:
        print("Not 3 channels.")
    else:
        frame = cv2.transpose(frame) # Transpose image
        frame = cv2.flip(frame, 0) # Flip image
        frame = cv2.resize(frame, (DISPLAY_X, DISPLAY_Y)) # Resize image
        framebuffer_width = DISPLAY_X
		_ = open("/sys/class/graphics/fb0/bits_per_pixel", "r")
		framebuffer_depth = int(_.read()[:2])
		_.close()
        frame_size = frame.shape
        framebuffer_compat = np.zeros(frame_size, dtype=np.uint8)
        if framebuffer_depth == 16:
            framebuffer_compat = cv2.cvtColor(frame, cv2.COLOR_BGR2BGR565)
            for y in range(frame_size[0]):
                ofs.seek(y * framebuffer_width * 2)
                ofs.write(framebuffer_compat[y].tobytes())
        elif framebuffer_depth == 32:
            split_bgr = cv2.split(frame)
            split_bgr.append(np.full((frame_size[0], frame_size[1]), 255, dtype=np.uint8))
            framebuffer_compat = cv2.merge(split_bgr)
            for y in range(frame_size[0]):
                ofs.seek(y * framebuffer_width * 4)
                ofs.write(framebuffer_compat[y].tobytes())
        else:
            print("Unsupported depth of framebuffer.")

cap.release()
ofs.close()

```

## Building the Firmware

Initialize the SDK environment:

```
source build/envsetup.sh
```

Compile the SDK and generate the firmware image:

```
mp -j32
```

If an error occurs during parallel compilation, re-run with single-threaded verbose output:

```
mp -j1 V=s
```

This avoids dependency race conditions and prints full build logs to aid troubleshooting.

## Flashing Firmware via Card

### Updating U-Boot to Support TF Card Flashing

By default, U-Boot is configured to flash via `SDC2` (the SD-NAND on TinyVision). Flashing via `SDC0` (the TF card slot) is also supported, but requires a U-Boot modification; otherwise, U-Boot attempts to initialize the non-existent SD-NAND and fails to flash the system.

![image-20240122155351715](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122155351715.png)

Open `brandy/brandy-2.0/u-boot-2018/drivers/sunxi_flash/mmc/sdmmc.c`.

Go to line 188 and change `return sdmmc_init_for_sprite(0, 2);` to `return sdmmc_init_for_sprite(0, 0);`.

![image-20240122155513106](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122155513106.png)

Rebuild the firmware after making this change. Insert a blank TF card—a non-blank card may prevent the SoC from entering flashing mode.

![image-20240122160030117](../images/post/2024-01-21-tinyvision-v851-opencv-camera/image-20240122160030117.png)

When `try card 0` appears in the log, the firmware begins writing to the TF card.
