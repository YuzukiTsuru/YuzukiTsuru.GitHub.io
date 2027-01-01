---
title: 全志 V821（Avaota F1）CedarC 硬件编码 Demo 详解：JPEG 拍照、H.264 录像与 1080p UVC 推流三合一实现
date: 2027-01-01 10:30:00
tags: [Allwinner, V821, RISC-V, CedarC, VE, H264, JPEG, UVC, Buildroot, Demo]
---

# 一个程序跑通四种模式

单核 Andes A27L2 上跑 OpenCV 软编一张 1920×1080 JPEG 要 558 ms，连 2 fps 都到不了，录像和 USB 摄像头都无从谈起。全志 V821B（`sun300iw1p1`）内置硬件视频编码引擎（CedarC VE，驱动节点 `/dev/cedar_dev`），支持硬件 JPEG 与 H.264 编码。

在 `buildroot-external-yuzukihd` 里，我把 Tina SDK 的 `libcedarc` 移植进了 musl Buildroot，并基于单文件 Demo `camera-capture.cpp` 统一实现了四种工作模式：

- `camera-capture -o out.jpg`：OpenCV 软编基准（1920×1080 q=90，558.40 ms）
- `camera-capture --hw-jpeg -o out.jpg`：CedarC VE 硬编 JPEG（19.97 ms，提速 28×）
- `camera-capture --h264 -n 30 -o out.h264`：CedarC VE 硬编 1080p H.264 High@L4.1 2 Mbps CBR（17.00 ms/帧，15.8 fps）
- `camera-capture --uvc`：开机常驻 USB UVC 1.1 守护进程，按需拉起 VIN + ISP603 + VE MJPEG 输出 1080p 实时摄像头（主机实测 17.24 ~ 18.15 fps）

下文从 Buildroot 移植 `libcedarc`、V821 VE 初始化的坑、三种硬编模式的核心代码，到 64 MiB 内存下的 ION 预算逐一拆解。

---

# Buildroot 移植 `libcedarc` 与 20 MiB ION 内存账

`package/libcedarc` 引入了 `tina-v821` 里的 `libcedarc_mpp`（`sun300iw1` 平台），同时保留了 `musl` 与 `glibc` 两套预编译底层算法库。`libcedarc.mk` 的关键编译开关如下：

```makefile
LIBCEDARC_MAKE_ENV = \
	$(TARGET_MAKE_ENV) \
	LICHEE_IC=v821 \
	KERNEL_VERSION=CONF_KERNEL_VERSION_5_4_ANSC \
	LIBCEDARCCFG_TOOLCHAIN_LIBC=$(LIBCEDARC_LIBC) \
	LIBCEDARCCFG_COMPILE_DYNAMIC_LIB=Y \
	LIBCEDARCCFG_COMPILE_STATIC_LIB=N \
	LIBCEDARCCFG_VENC=Y \
	USE_VENC_H264=true \
	USE_VENC_H265=false \
	USE_VENC_JPEG=true \
	USE_IOMMU=false \
	USE_ION_SIZE_POOL_HEAP=true
```

这里有三个决定能否在 V821 上跑起来的编译选项：

1. `USE_IOMMU=false` 与 `USE_ION_SIZE_POOL_HEAP=true`：V821 没有 IOMMU，VE 与 VIN 共用设备树里划出来的连续物理内存池 `size_pool`。
2. `USE_VENC_H265=false`：只开 H.264 与 JPEG 插件，省出 SPI NOR 空间，最终安装到 `/usr/lib/` 的动态库包括 `libMemAdapter.so`、`libVE.so`、`libvencoder.so`、`libvenc_common.so`、`libvenc_base.so`、`libvenc_jpeg.so` 和 `libvenc_h264.so`。
3. 必须同步安装 `/etc/cedarc.conf`：`libvencoder.so` 运行时通过 `dlopen` 加载 `/usr/lib/libvenc_jpeg.so` 与 `libvenc_h264.so`，插件搜索路径和日志级别由 `/etc/cedarc.conf` 控制。

在 64 MiB DDR2 的板子上跑 1080p 硬编录像，必须算清 ION `size_pool` 的每一兆开销：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 265" width="920" height="265" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-demo-zh-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-demo-zh-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <text x="460" y="22" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">libcedarc 调用分层与 20 MiB ION size_pool 并发占用拆解</text>
  <rect x="20" y="38" width="174" height="72" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="107" y="62" text-anchor="middle" font-size="11" font-weight="700" fill="#3b82f6">camera-capture</text>
  <text x="107" y="81" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">--hw-jpeg / --h264 / --uvc</text>
  <text x="107" y="98" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">VencCreate / Queue / Dequeue</text>
  <line x1="194" y1="74" x2="232" y2="74" stroke="#3b82f6" stroke-width="1.6" marker-end="url(#arr-demo-zh-b)"/>
  <rect x="236" y="38" width="212" height="72" rx="8" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="342" y="62" text-anchor="middle" font-size="11" font-weight="700" fill="#3b82f6">libvencoder.so + 插件</text>
  <text x="342" y="81" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">dlopen: libvenc_jpeg / libvenc_h264</text>
  <text x="342" y="98" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">VeCoreScheduler (bOnlineMode=1)</text>
  <line x1="448" y1="74" x2="486" y2="74" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-demo-zh-g)"/>
  <rect x="490" y="38" width="196" height="72" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="588" y="62" text-anchor="middle" font-size="11" font-weight="700" fill="#10b981">libVE + libMemAdapter</text>
  <text x="588" y="81" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">/dev/cedar_dev · /dev/ion</text>
  <text x="588" y="98" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">ION size_pool 分配与 Cache Flush</text>
  <line x1="686" y1="74" x2="722" y2="74" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-demo-zh-g)"/>
  <rect x="726" y="38" width="174" height="72" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="813" y="62" text-anchor="middle" font-size="11" font-weight="700" fill="#f59e0b">V821 VE 硬件核</text>
  <text x="813" y="81" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">MMIO 0x41c0e000 (VCU)</text>
  <text x="813" y="98" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">sunxi_ve.ko 中断驱动</text>
  <line x1="20" y1="130" x2="900" y2="130" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1" stroke-dasharray="4 4"/>
  <text x="460" y="152" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">1080p H.264 录像峰值 ION 占用（总池 20.0 MiB @ 0x82000000）</text>
  <rect x="20" y="168" width="388" height="62" rx="5" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="214" y="193" text-anchor="middle" font-size="10.5" font-weight="700" fill="#3b82f6">VIN V4L2 3×1080p NV12 采集缓冲</text>
  <text x="214" y="213" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">3 × 3,133,440 B = 9.0 MiB（驱动强制 count >= 3）</text>
  <rect x="412" y="168" width="110" height="62" rx="5" fill="rgba(6,182,212,0.12)" stroke="#06b6d4" stroke-width="1.2"/>
  <text x="467" y="193" text-anchor="middle" font-size="10" font-weight="700" fill="#06b6d4">ISP 统计/3D</text>
  <text x="467" y="213" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">~2.5 MiB</text>
  <rect x="526" y="168" width="174" height="62" rx="5" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="613" y="193" text-anchor="middle" font-size="10.2" font-weight="700" fill="#ef4444">VE LBC 2.5× 参考帧</text>
  <text x="613" y="213" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">4.0 MiB (LBC_MODE_2_5X)</text>
  <rect x="704" y="168" width="126" height="62" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.2"/>
  <text x="767" y="193" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">VE 输入 + VBV</text>
  <text x="767" y="213" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">3.0 + 1.0 MiB</text>
  <rect x="834" y="168" width="66" height="62" rx="5" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1.2"/>
  <text x="867" y="193" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-secondary, #52525b)">余量</text>
  <text x="867" y="213" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">~0.5M</text>
  <text x="460" y="250" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">注：DTS 中 reserved-memory/size_pool 与 heap_size_pool@0 必须同时设为 0x01400000（20 MiB），且 rootfs 放 SPI NOR 保证 Linux 仍有 16 MiB 可用 RAM</text>
</svg>
</div>

---

# V821 CedarC VE 初始化的四个关键细节

按全志老芯片（如 V853 / T113）的 `libcedarc` 示例代码直接搬到 V821 上，基本都会卡死或出花屏。实板逐个排完后，有四个 V821 必踩细节：

1. **必须设置 `baseConfig.bOnlineMode = 1`**：V821 的 VE 使用 VCU 硬件调度（`VencInit()` 内部强制 `bVcuOn = 1`），`libcedarc_mpp` 里的 `OfflineThreadProcess`（`bOnlineMode == 0` 时走的路径）从未调用 `vcsStart(pVcS, 1)`，导致 `doOfflineEncode()` 每次循环都因 `bIsExcuting == 0` 跳过编码，`VencDequeueOutputBuf()` 一直超时返回 `5`（`BITSTREAM_IS_EMPTY`）。把 `baseConfig.bOnlineMode = 1`、`baseConfig.bOnlineChannel = 0` 配上后，线程进入 `OnlineThreadProcess_new` 启动 VCU 核心调度器，离线内存送帧立刻正常编码。
2. **`EventHandler` 回调默认返回 `-1`**：`vencoder.c` 会在编帧前通过 `EventHandler(VencEvent_UpdateIspToVeParam)` 向应用查询 ISP 联动参数。如果回调什么都不做却返回 `0`，编码器会认为应用填好了结构体，把未初始化的全零参数盖到内部配置上。不接管该事件时必须返回 `-1`：

```cpp
static int ve_event_handler(VideoEncoder *pEncoder, void *pAppData,
			    VencEventType eEvent, unsigned int nData1,
			    unsigned int nData2, void *pEventData)
{
	return -1;
}

static int ve_input_done(VideoEncoder *pEncoder, void *pAppData,
			 VencCbInputBufferDoneInfo *pBufferDoneInfo)
{
	HwEncCbState *st = (HwEncCbState *)pAppData;
	if (st)
		st->input_done.store(true, std::memory_order_release);
	return 0;
}
```

3. **单输入缓冲复用必须等 `InputBufferDone`**：在 64 MiB 内存下我们只向 VE 申请了 1 份 1080p NV12 输入 ION 缓冲（3 MiB）。拿到码流后不能立刻往同一块 `inBuf` 拷下一帧，要等 `ve_input_done()` 把原子标志置 `true` 后再覆盖，避免 VE 还没读完数据就被撕裂。
4. **NV12 拷贝补齐 16 字节边界**：`copy_nv12_to_ve_buf()` 把 VIN 输出的 `1920×1080` NV12 拷进 `1920×1088` 的 VE ION 缓冲时，多出的 8 行 Y 和 4 行 UV 用末行像素复制填充，避免 H.264 宏块边界出现黑边振铃：

```cpp
for (unsigned int r = 0; r < height; r++) {
	unsigned char *row = dst_y + (size_t)r * dst_w_al;
	memcpy(row, src_y + (size_t)r * src_y_stride, width);
}
for (unsigned int r = height; r < dst_h_al; r++) {
	memcpy(dst_y + (size_t)r * dst_w_al,
	       dst_y + (size_t)(height - 1) * dst_w_al, dst_w_al);
}
```

---

# Demo 1：VE 硬编 JPEG 拍照（`--hw-jpeg`，19.97 ms）

拍照模式有个省内存的顺序：先让 VIN + ISP603 跑完 15 帧 3A 预热，把最后一帧 NV12 拷到普通堆内存（`raw_y` / `raw_uv`），立刻 `VIDIOC_STREAMOFF` 并释放 V4L2 与 ISP 占用的 11.5 MiB ION 空间，再去 `VencCreate(VENC_CODEC_JPEG)`。这样单张硬编拍照峰值 ION 需求不到 6.5 MiB。

配置 JPEG 编码器时的三处要点：

- `jpeg_mode = 1`：跳过 EXIF 缩略图编码分支，否则未配置缩略图宽高时 `JpegEncThumbFrame()` 会在 `thumbWBbuffer_height = 0` 处卡死。
- `nInputWidth = 1920`、`nInputHeight = 1080`（不传 16 对齐后的 `1088`）：之前把输入高度设成 `1088`、输出设成 `1080`，触发了 VE 内部 `0.99×` 垂直缩放器，把底部 8 行填充卷进了画面底边。
- `vbv_size = 3 * 1024 * 1024`：1080p q=90 的编码缓冲留足 3 MiB，消除 `BitStreamFreeBufferSize is too small` 警告。

```cpp
unsigned int vbv_size = 3 * 1024 * 1024;
int jpeg_mode = 1;
int jpeg_fps = 15;

pEnc = VencCreate(VENC_CODEC_JPEG);
VencSetParameter(pEnc, VENC_IndexParamSetVbvSize, &vbv_size);
VencSetParameter(pEnc, VENC_IndexParamJpegEncMode, &jpeg_mode);
VencSetParameter(pEnc, VENC_IndexParamJpegQuality, &quality);
VencSetParameter(pEnc, VENC_IndexParamFramerate, &jpeg_fps);

baseConfig.memops = memops;
baseConfig.bOnlineMode = 1;
baseConfig.bOnlineChannel = 0;
baseConfig.nInputWidth = width;
baseConfig.nInputHeight = height;
baseConfig.nStride = ALIGN16(width);
baseConfig.nDstWidth = width;
baseConfig.nDstHeight = height;
baseConfig.eInputFormat = is_nv21 ? VENC_PIXEL_YVU420SP : VENC_PIXEL_YUV420SP;
baseConfig.eOutputFormat = VENC_OUTPUT_SAME_AS_INPUT;
baseConfig.nBsFrmBufNum = 8;

VencInit(pEnc, &baseConfig);
VencAllocateInputBuf(pEnc, &bufParam, &inBuf);
VencSetCallbacks(pEnc, &cb, &cb_state);
VencStart(pEnc);

copy_nv12_to_ve_buf(inBuf.pAddrVirY, inBuf.pAddrVirC, w_al, h_al,
		    raw_y, width, raw_uv, width, width, height);
inBuf.bEnableCorp = 0;
inBuf.bNeedFlushCache = 1;
VencQueueInputBuf(pEnc, &inBuf);
```

注意 `VencOutputBuffer` 的码流可能跨过环形 VBV 缓冲尾部被拆成 `pData0` / `pData1` / `pData2` 三段，写出文件时要按顺序把三段拼全，最后调 `VencQueueOutputBuf()` 归还给 VE。

板端实测命令与输出：

```text
# camera-capture --hw-jpeg -n 15 -o /mnt/tf/camera/capture_hw.jpg
capture format: 1920x1080 NV12, 1 plane(s), stride 2880, size 3133440
VE HW JPEG saved /mnt/tf/camera/capture_hw.jpg (1920x1080, quality=90, 316470 bytes, 19.97 ms)
```

实拍 1920×1080 硬编 JPEG 样张（19.97 ms，无底边缩放伪影）：

![Avaota F1 CedarC VE 硬编 JPEG 样张（19.97 ms）](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/capture_hw.jpg)

---

# Demo 2：VE 硬编 1080p H.264 录像（`--h264`，15.8 fps）

和单张拍照不同，录像期间 VIN + ISP603 必须与 VE H.264 同时驻留在 20 MiB ION 里。如果关闭 LBC（帧存有损压缩），1080p 重建参考帧会直接要 6+ MiB，触发 `LbcDataBuf palloc failed`。开启 `rec_lbc_mode = LBC_MODE_2_5X` 后，参考帧压到约 4.0 MiB，刚好塞进 20 MiB 池子。

另外 H.264 编码器按 16×16 宏块工作（`1920×1088`），需要通过 `VENC_IndexParamForceConfWin` 在 SPS 的 `frame_cropping_flag` 中写入 `bottom_offset = 8`，播放器解码时才会自动裁成标准的 `1920×1080`：

```cpp
prodMode.eProductMode = PRODUCT_STATIC_IPC;
prodMode.nDstWidth = width;
prodMode.nDstHeight = height;
prodMode.nBitrate = bitrate;
prodMode.nFrameRate = fps;
VencSetParameter(pEnc, VENC_IndexParamProductCase, &prodMode);

if (w_al != width || h_al != height) {
	confWin.en_force_conf = 1;
	confWin.bottom_offset = h_al - height; /* 1088 - 1080 = 8 */
	VencSetParameter(pEnc, VENC_IndexParamForceConfWin, &confWin);
}

h264Param.sProfileLevel.nProfile = VENC_H264ProfileHigh;
h264Param.sProfileLevel.nLevel = VENC_H264Level41;
h264Param.bEntropyCodingCABAC = 1;
h264Param.nFramerate = fps;
h264Param.nSrcFramerate = fps;
h264Param.nBitrate = bitrate;
h264Param.nMaxKeyInterval = fps * 2;
h264Param.sQPRange = { .nMinqp = 15, .nMaxqp = 45,
		       .nMinPqp = 15, .nMaxPqp = 45, .nQpInit = 28 };
h264Param.sRcParam.eRcMode = AW_CBR;

VencSetParameter(pEnc, VENC_IndexParamSetVbvSize, &vbv_size);
VencSetParameter(pEnc, VENC_IndexParamSetFrameLenThreshold, &frame_len_thresh);
VencSetParameter(pEnc, VENC_IndexParamH264Param, &h264Param);

baseConfig.bOnlineMode = 1;
baseConfig.bOnlineChannel = 0;
baseConfig.nInputWidth = w_al;
baseConfig.nInputHeight = h_al;
baseConfig.nStride = w_al;
baseConfig.nDstWidth = w_al;
baseConfig.nDstHeight = h_al;
baseConfig.rec_lbc_mode = LBC_MODE_2_5X;
baseConfig.nBsFrmBufNum = 16;

VencInit(pEnc, &baseConfig);
VencGetParameter(pEnc, VENC_IndexParamH264SPSPPS, &sps_pps);
fwrite(sps_pps.pBuffer, 1, sps_pps.nLength, fp);
```

随后进入逐帧主循环：VIN `DQBUF` -> `copy_nv12_to_ve_buf()` -> 立刻 `requeue_buffer()` 归还给 VIN 采集下一帧 -> `VencQueueInputBuf()` -> `VencDequeueOutputBuf()` -> 写出 Annex-B 码流 -> `VencQueueOutputBuf()` -> 等待 `input_done` 回调。

板端录 30 帧 1080p @ 2 Mbps 实测输出：

```text
# camera-capture --h264 -w 10 -n 30 -o /mnt/tf/camera/capture.h264
VE HW H.264 frame 10/30 (size=17854+0, key=0)
VE HW H.264 frame 20/30 (size=12348+0, key=0)
VE HW H.264 frame 30/30 (size=9805+0, key=0)
VE HW H.264 saved /mnt/tf/camera/capture.h264 (1920x1080, 30 frames, 497615 bytes, avg VE 17.00 ms/frame, wall 1.90 s / 15.8 fps)
```

拉回主机解析 NAL 结构：32 个完整 Annex-B NAL 单元（1 个 SPS + 1 个 PPS + 1 个 42.3 KiB IDR 关键帧 + 29 个 P 帧），可用 `ffmpeg` 零重编直接封装成 MP4：

```sh
ffmpeg -r 15 -i capture.h264 -c:v copy capture.mp4
```

---

# Demo 3：USB UVC 1.1 摄像头守护进程（`--uvc`，17.2 ~ 18.1 fps）

有了 20 ms 一帧的 VE 硬编 JPEG，就可以直接把 Avaota F1 做成免驱 USB 摄像头，并且和 ADB 共享同一根 Type-C 线。`S80adbd` 通过 ConfigFS 暴露 IAD 复合设备（`0xef/0x02/0x01`，`18d1:d002`），把 `sunxi_udc` 的 `ep3-iso`（1024 B FIFO）配给 `uvc.usb0`（1080p / 720p MJPEG @ 15 fps，`streaming_maxpacket=1024`、`streaming_interval=1`），`ep1/ep2-bulk` 配给 `ffs.adb`。

## 空闲零占用与设备互不冲突的状态机

Linux `f_uvc` 要求用户态先打开 UVC V4L2 输出设备（`/dev/video1`），内核才会调用 `usb_function_activate()` 触发枚举。但如果我们开机就把 `/dev/video0` 和 VE 占死，命令行就没法单独运行 `--h264` 或 `--hw-jpeg`。因此 `--uvc` 设计成事件驱动的按需拉流状态机：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 220" width="920" height="220" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-uvc-zh-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-uvc-zh-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-uvc-zh-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
  </defs>
  <rect x="16" y="42" width="198" height="114" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="115" y="67" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">IDLE 空闲监听</text>
  <text x="115" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">仅打开 /dev/video1 (g_uvc)</text>
  <text x="115" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">poll(POLLPRI) 响应 PROBE</text>
  <text x="115" y="126" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">0 VIN · 0 ISP · 0 VE 占用</text>
  <text x="115" y="144" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">--h264 / --hw-jpeg 随时可用</text>
  <line x1="214" y1="82" x2="294" y2="82" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-uvc-zh-g)"/>
  <text x="254" y="72" text-anchor="middle" font-size="9.2" font-weight="600" fill="#10b981">STREAMON</text>
  <rect x="298" y="42" width="276" height="114" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="436" y="67" text-anchor="middle" font-size="11.5" font-weight="700" fill="#10b981">STREAMING 实时硬编推流</text>
  <text x="436" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">按 COMMIT 分辨率启动 VIN + ISP + VE</text>
  <text x="436" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">POLLOUT: DQBUF -> VE MJPEG (~20 ms)</text>
  <text x="436" y="124" text-anchor="middle" font-size="9.5" fill="#f59e0b">QBUF 前非阻塞 poll(POLLPRI, 0) 防竞态</text>
  <text x="436" y="142" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">1080p q=75 -> ep3-iso 17.2 ~ 18.1 fps</text>
  <line x1="574" y1="99" x2="646" y2="99" stroke="#f59e0b" stroke-width="1.6" marker-end="url(#arr-uvc-zh-o)"/>
  <text x="610" y="89" text-anchor="middle" font-size="9.2" font-weight="600" fill="#f59e0b">STREAMOFF</text>
  <rect x="650" y="42" width="254" height="114" rx="8" fill="rgba(245,158,11,0.10)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="777" y="67" text-anchor="middle" font-size="11.5" font-weight="700" fill="#f59e0b">CLEAN TEARDOWN</text>
  <text x="777" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">UVC STREAMOFF + munmap + REQBUFS(0)</text>
  <text x="777" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">VencPause/Destroy + CdcMemClose</text>
  <text x="777" y="124" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">ispStop + VIN STREAMOFF + close(/dev/video0)</text>
  <text x="777" y="142" text-anchor="middle" font-size="9.3" font-weight="600" fill="#3b82f6">退回 IDLE 等待下次打开</text>
  <path d="M 777 156 L 777 192 L 115 192 L 115 160" fill="none" stroke="#3b82f6" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#arr-uvc-zh-b)"/>
  <text x="446" y="185" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">全程不退出守护进程，主机可反复开关摄像头，零 Oops</text>
</svg>
</div>

## 事件协商与无 Oops 推流循环

`run_uvc_gadget()` 订阅 `UVC_EVENT_CONNECT`、`UVC_EVENT_DISCONNECT`、`UVC_EVENT_SETUP`、`UVC_EVENT_DATA`、`UVC_EVENT_STREAMON` 和 `UVC_EVENT_STREAMOFF` 六类 V4L2 事件。主机枚举并打开摄像头时，会通过 `SETUP` / `DATA` 协商 `uvc_streaming_control`（`bFrameIndex = 1` 对应 1920×1080，`2` 对应 1280×720），确认后发送 `SET_INTERFACE(alt=1)` 触发 `UVC_EVENT_STREAMON`。

推流主循环的核心逻辑在 `POLLOUT` 分支里：

```cpp
if (streaming && (pfd.revents & POLLOUT)) {
	struct v4l2_buffer b;
	memset(&b, 0, sizeof(b));
	b.type = V4L2_BUF_TYPE_VIDEO_OUTPUT;
	b.memory = V4L2_MEMORY_MMAP;
	if (ioctl(uvc_fd, VIDIOC_DQBUF, &b) < 0)
		continue;

	size_t len = uvc_pipeline_encode_frame(
		&pipe, (uint8_t *)uvc_bufs[b.index].start,
		uvc_bufs[b.index].length,
		(int64_t)(frame_cnt * (1000000LL / fps)));
	if (len == 0) {
		stop_uvc_stream();
		continue;
	}

	/* 编码耗时 ~20 ms，期间主机可能已发 STREAMOFF 关闭了 ISOC 端点，
	 * 入队前做一次零超时 POLLPRI 检查，避免 Linux 5.4 f_uvc 踩空指针 Oops */
	struct pollfd pri_pfd = { uvc_fd, POLLPRI, 0 };
	if (poll(&pri_pfd, 1, 0) > 0 && (pri_pfd.revents & POLLPRI))
		continue;

	b.bytesused = (uint32_t)len;
	if (ioctl(uvc_fd, VIDIOC_QBUF, &b) < 0) {
		stop_uvc_stream();
		continue;
	}
	frame_cnt++;
}
```

另外，UVC 模式下的 VE JPEG 同样把 `vbv_size` 设到了 `3 * 1024 * 1024`（早期只给 1.5 MiB 时会出现 `BitStreamFreeBufferSize is too small` 告警导致丢帧）。配合我们修复后的原生 `sunxi_udc` 内部 DMA（`0x441005c0 = 1`），主机通过 V4L2 从 `/dev/video2` 连续取流的实测结果：

```text
COLD_BOOT_UVC_NATIVE_DMA: 15/15 valid JPEGs in 0.826s (18.15 fps)
```

主机侧实际抓取的 1080p MJPEG UVC 直播帧：

![Avaota F1 USB UVC 1080p MJPEG 实采帧](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/uvc_frame.jpg)

---

# 命令行速查与性能汇总

同一台冷启动的 Avaota F1 上，四种模式的命令行用法与实测指标汇总如下：

| 模式 | 命令 | 编码引擎 | 耗时 / 帧率 | 产物大小 |
|---|---|---|---|---|
| OpenCV 软编 JPEG | `camera-capture -o out.jpg` | CPU OpenCV 4 | 558.40 ms/帧 | 327 ~ 389 KiB |
| VE 硬编 JPEG | `camera-capture --hw-jpeg -o out.jpg` | CedarC VE | **19.97 ms/帧（28× 提速）** | 308 ~ 316 KiB |
| VE 硬编 H.264 | `camera-capture --h264 -w 10 -n 30 -o out.h264` | CedarC VE (LBC 2.5×) | **17.00 ms/帧 · 15.8 fps** | 30 帧 486 KiB |
| USB UVC 摄像头 | `camera-capture --uvc`（开机自启） | CedarC VE + `f_uvc` DMA | **17.24 ~ 18.15 fps** | 平均 96 ~ 100 KiB/帧 |

源码位于 `buildroot-external-yuzukihd/package/libcedarc` 与 `buildroot-external-yuzukihd/package/camera-capture`，编译 `yuzukihd_avaota-f1_defconfig` 后即可直接随 SPI NOR 镜像使用。
