---
title: 全志 V821 CedarC 硬件编码实现：JPEG、H.264 与 UVC
date: 2027-01-01 10:30:00
tags: [Allwinner, V821, RISC-V, CedarC, VE, H264, JPEG, UVC, Buildroot, Demo]
---

# 1. 引言与系统模式概述

在单核 Andes A27L2 处理器上，采用 OpenCV 软件编码单帧 1920×1080 JPEG 耗时 558 ms（不足 2 fps），无法满足实时视频录制与 USB 摄像头推流需求。全志 V821B（`sun300iw1p1`）集成 CedarC 硬件视频编码引擎（Video Engine，设备节点 `/dev/cedar_dev`），支持硬件级 JPEG 与 H.264 编码。

本文在 `buildroot-external-yuzukihd` 工程中将 Tina SDK 的 `libcedarc` 移植至 musl Buildroot 环境，并通过单一用户态程序 `camera-capture.cpp` 实现四种工作模式：

- `camera-capture -o out.jpg`：OpenCV 软件编码基准（1920×1080 q=90，558.40 ms）
- `camera-capture --hw-jpeg -o out.jpg`：CedarC VE 硬件 JPEG 编码（19.97 ms，加速 28×）
- `camera-capture --h264 -n 30 -o out.h264`：CedarC VE 1080p H.264 High@L4.1 2 Mbps CBR 录像（17.00 ms/帧，15.8 fps）
- `camera-capture --uvc`：开机常驻 USB UVC 1.1 守护进程，按需调度 VIN + ISP603 + VE MJPEG 输出 1080p 实时视频流（主机实测 17.24–18.15 fps）

下文围绕 `libcedarc` 移植配置、V821 VE 初始化约束、三种硬件编码管线实现以及 64 MiB DDR2 下的 ION 内存预算展开说明。

---

# 2. `libcedarc` 移植配置与 20 MiB ION 内存预算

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

其中三项配置决定了 V821 平台上的可运行性与镜像体积：

1. `USE_IOMMU=false` 与 `USE_ION_SIZE_POOL_HEAP=true`：V821 未配备 IOMMU，VE 与 VIN 共用设备树保留的连续物理内存池 `size_pool`。
2. `USE_VENC_H265=false`：仅启用 H.264 与 JPEG 编码插件以控制 SPI NOR 占用，目标 `/usr/lib/` 目录安装 `libMemAdapter.so`、`libVE.so`、`libvencoder.so`、`libvenc_common.so`、`libvenc_base.so`、`libvenc_jpeg.so` 与 `libvenc_h264.so`。
3. 同步部署 `/etc/cedarc.conf`：`libvencoder.so` 在运行期经 `dlopen` 加载 `libvenc_jpeg.so` 与 `libvenc_h264.so`，其插件路径与日志配置依赖 `/etc/cedarc.conf`。

在 64 MiB DDR2 约束下执行 1080p 硬件编码录像时，20 MiB ION `size_pool` 的并发内存分配如下：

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

# 3. V821 CedarC VE 初始化关键约束

相较于全志早期平台（如 V853 / T113），V821 的 `libcedarc_mpp` 引入了 VCU 调度机制，直接沿用旧平台示例会导致编码超时或画面畸变。实测归纳出四项必要初始化约束：

1. **必须设置 `baseConfig.bOnlineMode = 1`**：V821 的 `VencInit()` 内部强制将 `bVcuOn` 置为 `1`，而 `bOnlineMode == 0` 对应的 `OfflineThreadProcess` 分支从未调用 `vcsStart(pVcS, 1)`，导致 `doOfflineEncode()` 因 `bIsExcuting == 0` 持续空转，`VencDequeueOutputBuf()` 始终超时返回 `5`（`BITSTREAM_IS_EMPTY`）。配置 `baseConfig.bOnlineMode = 1`、`baseConfig.bOnlineChannel = 0` 后，编码线程进入 `OnlineThreadProcess_new` 启动 VCU 核心调度器，离线内存输入帧即可正常编码。
2. **`EventHandler` 回调默认返回 `-1`**：`vencoder.c` 在编码前通过 `EventHandler(VencEvent_UpdateIspToVeParam)` 查询 ISP 联动参数。若回调未填充结构体却返回 `0`，编码器会以未初始化的零值覆盖内部配置。未接管该事件时须返回 `-1`：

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

3. **单输入缓冲复用的同步控制**：受限于 64 MiB 内存，程序仅向 VE 申请 1 份 1080p NV12 输入 ION 缓冲（3 MiB）。读取输出码流后须等待 `ve_input_done()` 将原子标志置 `true`，方可覆盖下一帧数据，防止硬件读取尚未完成引发帧撕裂。
4. **NV12 16 字节垂直边界填充**：`copy_nv12_to_ve_buf()` 将 `1920×1080` NV12 拷贝至 `1920×1088` VE 缓冲区时，末端的 8 行 Y 与 4 行 UV 采用末行像素复制填充，消除 H.264 底部宏块边界的振铃伪影：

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

# 4. 硬件 JPEG 静态拍照实现（`--hw-jpeg`，19.97 ms）

静态拍照模式采用分时复用策略以压低 ION 峰值：先执行 15 帧 VIN + ISP603 3A 收敛并将末帧 NV12 拷贝至用户态堆内存（`raw_y` / `raw_uv`），随即调用 `VIDIOC_STREAMOFF` 释放 V4L2 与 ISP 占用的 11.5 MiB ION 空间，再初始化 `VencCreate(VENC_CODEC_JPEG)`。该顺序使单帧硬件拍照的峰值 ION 需求控制在 6.5 MiB 以内。

JPEG 编码器配置包含三项要点：

- 设置 `jpeg_mode = 1` 以绕过 EXIF 缩略图编码分支，避免未配置缩略图尺寸时 `JpegEncThumbFrame()` 在 `thumbWBbuffer_height = 0` 处阻塞；
- `nInputWidth = 1920`、`nInputHeight = 1080`（不传入 16 对齐后的 `1088`），防止触发 VE 内部 `0.99×` 垂直缩放并将底部 8 行填充引入输出画面；
- 设置 `vbv_size = 3 * 1024 * 1024`，确保 1080p q=90 输出码流不触发 `BitStreamFreeBufferSize is too small` 告警。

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

# 5. 硬件 1080p H.264 录像实现（`--h264`，15.8 fps）

连续录像期间，VIN、ISP603 与 VE H.264 须同时驻留于 20 MiB ION `size_pool` 中。若关闭帧存有损压缩（LBC），1080p 重建参考帧需占用超过 6 MiB，将引发 `LbcDataBuf palloc failed`。启用 `rec_lbc_mode = LBC_MODE_2_5X` 后，参考帧占用降至约 4.0 MiB，满足 20 MiB 池容量上限。

同时，H.264 硬件按 16×16 宏块（`1920×1088`）编码，须经 `VENC_IndexParamForceConfWin` 在 SPS 的 `frame_cropping_flag` 中设置 `bottom_offset = 8`，使标准解码器自动裁切为 `1920×1080`：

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

# 6. USB UVC 1.1 视频推流实现（`--uvc`，17.2–18.1 fps）

依托约 20 ms/帧的 VE 硬件 JPEG 能力，Avaota F1 可与 ADB 复用同一 Type-C 接口构建免驱 USB 摄像头。`S80adbd` 通过 ConfigFS 配置 IAD 复合设备（`0xef/0x02/0x01`，`18d1:d002`），将 `sunxi_udc` 的 `ep3-iso`（1024 B FIFO）绑定至 `uvc.usb0`（1080p / 720p MJPEG @ 15 fps，`streaming_maxpacket=1024`，`streaming_interval=1`），将 `ep1/ep2-bulk` 绑定至 `ffs.adb`。

## 6.1 按需拉流状态机设计

Linux `f_uvc` 要求用户态预先打开 UVC V4L2 输出设备（`/dev/video1`）以触发 `usb_function_activate()` 枚举。若守护进程常驻占用 `/dev/video0` 与 VE，将阻碍命令行独立调用 `--h264` 或 `--hw-jpeg`。为此，`--uvc` 采用事件驱动的按需拉流状态机：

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

## 6.2 协议协商与停流竞态防护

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

UVC 模式同样将 VE JPEG 的 `vbv_size` 配置为 `3 * 1024 * 1024`（早期 1.5 MiB 配置会导致 `BitStreamFreeBufferSize is too small` 告警与丢帧）。结合修复后的原生 `sunxi_udc` 内部 DMA（`0x441005c0 = 1`），主机通过 V4L2 从 `/dev/video2` 连续采集的实测结果如下：

```text
COLD_BOOT_UVC_NATIVE_DMA: 15/15 valid JPEGs in 0.826s (18.15 fps)
```

主机侧实际抓取的 1080p MJPEG UVC 直播帧：

![Avaota F1 USB UVC 1080p MJPEG 实采帧](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/uvc_frame.jpg)

---

# 7. 性能汇总与复现方式

同一台冷启动的 Avaota F1 上，四种模式的命令行用法与实测指标汇总如下：

| 模式 | 命令 | 编码引擎 | 耗时 / 帧率 | 产物大小 |
|---|---|---|---|---|
| OpenCV 软编 JPEG | `camera-capture -o out.jpg` | CPU OpenCV 4 | 558.40 ms/帧 | 327 ~ 389 KiB |
| VE 硬编 JPEG | `camera-capture --hw-jpeg -o out.jpg` | CedarC VE | **19.97 ms/帧（28× 提速）** | 308 ~ 316 KiB |
| VE 硬编 H.264 | `camera-capture --h264 -w 10 -n 30 -o out.h264` | CedarC VE (LBC 2.5×) | **17.00 ms/帧 · 15.8 fps** | 30 帧 486 KiB |
| USB UVC 摄像头 | `camera-capture --uvc`（开机自启） | CedarC VE + `f_uvc` DMA | **17.24 ~ 18.15 fps** | 平均 96 ~ 100 KiB/帧 |

源码位于 `buildroot-external-yuzukihd/package/libcedarc` 与 `buildroot-external-yuzukihd/package/camera-capture`，编译 `yuzukihd_avaota-f1_defconfig` 后即可直接随 SPI NOR 镜像使用。
