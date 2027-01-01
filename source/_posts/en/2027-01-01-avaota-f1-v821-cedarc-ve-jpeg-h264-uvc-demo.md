---
title: 'Allwinner V821 (Avaota F1) CedarC Hardware Encoding Demo Walkthrough: JPEG Capture, H.264 Recording, and 1080p USB UVC Streaming'
date: 2027-01-01 10:30:00
tags: [Allwinner, V821, RISC-V, CedarC, VE, H264, JPEG, UVC, Buildroot, Demo]
---

# One Binary, Four Modes

Encoding a single 1920×1080 JPEG in software with OpenCV on the single-core Andes A27L2 takes 558 ms (< 2 fps), ruling out real-time video recording or USB webcam streaming. Allwinner's V821B (`sun300iw1p1`) integrates a dedicated CedarC Video Engine (`/dev/cedar_dev`) supporting hardware JPEG and H.264 encoding.

In `buildroot-external-yuzukihd`, we ported Tina SDK's `libcedarc` into our musl Buildroot image and expanded `camera-capture` into a single all-in-one encoding demo covering four modes:

- `camera-capture -o out.jpg`: OpenCV software JPEG baseline (1920×1080 q=90, 558.40 ms)
- `camera-capture --hw-jpeg -o out.jpg`: CedarC VE hardware JPEG (19.97 ms, **28× faster**)
- `camera-capture --h264 -n 30 -o out.h264`: CedarC VE 1080p H.264 High@L4.1 2 Mbps CBR (17.00 ms/frame, 15.8 fps)
- `camera-capture --uvc`: Boot-time USB UVC 1.1 responder daemon streaming 1080p MJPEG on demand (17.24–18.15 fps on the host PC)

This post walks through porting `libcedarc`, the V821-specific VE initialization pitfalls, the core code for all three hardware encoding modes, and the 20 MiB ION memory budget on 64 MiB DDR2.

---

# Porting `libcedarc` to Buildroot musl and the 20 MiB ION Budget

`package/libcedarc` wraps `libcedarc_mpp` (`sun300iw1`) from `tina-v821`, automatically matching `musl` or `glibc` prebuilt core libraries. Key flags in `libcedarc.mk`:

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

Three details matter for V821:

1. `USE_IOMMU=false` and `USE_ION_SIZE_POOL_HEAP=true`: V821 has no IOMMU, so VIN and VE share the contiguous `size_pool` ION heap.
2. `USE_VENC_H265=false`: keeps SPI NOR usage small while installing `libMemAdapter.so`, `libVE.so`, `libvencoder.so`, `libvenc_common.so`, `libvenc_base.so`, `libvenc_jpeg.so`, and `libvenc_h264.so` into `/usr/lib/`.
3. `/etc/cedarc.conf` must be installed to target so `libvencoder.so` can `dlopen` `/usr/lib/libvenc_jpeg.so` and `libvenc_h264.so`.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 265" width="920" height="265" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-demo-en-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-demo-en-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <text x="460" y="22" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">libcedarc Stack and 20 MiB ION size_pool Peak Usage</text>
  <rect x="20" y="38" width="174" height="72" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="107" y="62" text-anchor="middle" font-size="11" font-weight="700" fill="#3b82f6">camera-capture</text>
  <text x="107" y="81" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">--hw-jpeg / --h264 / --uvc</text>
  <text x="107" y="98" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">VencCreate / Queue / Dequeue</text>
  <line x1="194" y1="74" x2="232" y2="74" stroke="#3b82f6" stroke-width="1.6" marker-end="url(#arr-demo-en-b)"/>
  <rect x="236" y="38" width="212" height="72" rx="8" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="342" y="62" text-anchor="middle" font-size="11" font-weight="700" fill="#3b82f6">libvencoder.so + Plugins</text>
  <text x="342" y="81" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">dlopen: libvenc_jpeg / libvenc_h264</text>
  <text x="342" y="98" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">VeCoreScheduler (bOnlineMode=1)</text>
  <line x1="448" y1="74" x2="486" y2="74" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-demo-en-g)"/>
  <rect x="490" y="38" width="196" height="72" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="588" y="62" text-anchor="middle" font-size="11" font-weight="700" fill="#10b981">libVE + libMemAdapter</text>
  <text x="588" y="81" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">/dev/cedar_dev · /dev/ion</text>
  <text x="588" y="98" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">ION size_pool Alloc &amp; Cache Flush</text>
  <line x1="686" y1="74" x2="722" y2="74" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-demo-en-g)"/>
  <rect x="726" y="38" width="174" height="72" rx="8" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="813" y="62" text-anchor="middle" font-size="11" font-weight="700" fill="#f59e0b">V821 VE Silicon</text>
  <text x="813" y="81" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">MMIO 0x41c0e000 (VCU)</text>
  <text x="813" y="98" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">sunxi_ve.ko IRQ Driver</text>
  <line x1="20" y1="130" x2="900" y2="130" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1" stroke-dasharray="4 4"/>
  <text x="460" y="152" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">1080p H.264 Recording Peak ION Breakdown (20.0 MiB Pool @ 0x82000000)</text>
  <rect x="20" y="168" width="388" height="62" rx="5" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="214" y="193" text-anchor="middle" font-size="10.5" font-weight="700" fill="#3b82f6">VIN V4L2 3×1080p NV12 Capture Buffers</text>
  <text x="214" y="213" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">3 × 3,133,440 B = 9.0 MiB (driver enforces count >= 3)</text>
  <rect x="412" y="168" width="110" height="62" rx="5" fill="rgba(6,182,212,0.12)" stroke="#06b6d4" stroke-width="1.2"/>
  <text x="467" y="193" text-anchor="middle" font-size="10" font-weight="700" fill="#06b6d4">ISP Stats/3D</text>
  <text x="467" y="213" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">~2.5 MiB</text>
  <rect x="526" y="168" width="174" height="62" rx="5" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-width="1.3"/>
  <text x="613" y="193" text-anchor="middle" font-size="10.2" font-weight="700" fill="#ef4444">VE LBC 2.5× Ref Frame</text>
  <text x="613" y="213" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">4.0 MiB (LBC_MODE_2_5X)</text>
  <rect x="704" y="168" width="126" height="62" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.2"/>
  <text x="767" y="193" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">VE Input + VBV</text>
  <text x="767" y="213" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">3.0 + 1.0 MiB</text>
  <rect x="834" y="168" width="66" height="62" rx="5" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="var(--endspace-border-base, #e4e4e7)" stroke-width="1.2"/>
  <text x="867" y="193" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-secondary, #52525b)">Headroom</text>
  <text x="867" y="213" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">~0.5M</text>
  <text x="460" y="250" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Note: reserved-memory/size_pool and heap_size_pool@0 in DTS must both be 0x01400000 (20 MiB); SPI NOR rootfs leaves 16 MiB free Linux RAM</text>
</svg>
</div>

---

# Four V821-Specific CedarC VE Pitfalls

Copying generic `libcedarc` examples from older Allwinner chips onto V821 immediately hits four platform quirks:

1. **`baseConfig.bOnlineMode = 1` is mandatory**: `VencInit()` forces `bVcuOn = 1` on V821, and `OfflineThreadProcess` (`bOnlineMode == 0`) never calls `vcsStart(pVcS, 1)`, leaving `bIsExcuting = 0` so `VencDequeueOutputBuf()` always times out with `ret = 5` (`BITSTREAM_IS_EMPTY`). Setting `bOnlineMode = 1; bOnlineChannel = 0;` routes through `OnlineThreadProcess_new`, which starts the VCU scheduler and encodes memory-backed frames cleanly.
2. **Return `-1` from unhandled `EventHandler` calls**: Returning `0` for `VencEvent_UpdateIspToVeParam` makes `vencoder.c` overwrite its internal ISP2VE structure with zeroes.
3. **Wait for `InputBufferDone` before reusing the single ION input buffer**: On 64 MiB DDR2 we allocate one 3 MiB input buffer and synchronize reuse with an atomic flag updated inside `ve_input_done()`.
4. **Replicate edge rows when padding `1920×1080` to `1920×1088`**: `copy_nv12_to_ve_buf()` copies the final valid Y/UV row across the 8 padded rows so H.264 macroblock borders never show dark ringing.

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

---

# Demo 1: Hardware JPEG Capture (`--hw-jpeg`, 19.97 ms)

Still capture warms up ISP 3A for 15 frames, copies the final NV12 frame into host heap (`raw_y` / `raw_uv`), tears down VIN and ISP to release ~11.5 MiB of ION memory, and then creates the JPEG encoder. Setting `jpeg_mode = 1` skips the 0×0 thumbnail hang in `JpegEncThumbFrame`, passing `nInputHeight = 1080` (not `1088`) avoids an unintended vertical scaler pulling bottom padding into the image, and `vbv_size = 3 * 1024 * 1024` eliminates `BitStreamFreeBufferSize is too small` warnings:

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
```

Measured output on Avaota F1:

```text
# camera-capture --hw-jpeg -n 15 -o /mnt/tf/camera/capture_hw.jpg
VE HW JPEG saved /mnt/tf/camera/capture_hw.jpg (1920x1080, quality=90, 316470 bytes, 19.97 ms)
```

![Avaota F1 CedarC VE hardware JPEG sample (19.97 ms)](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/capture_hw.jpg)

---

# Demo 2: Hardware 1080p H.264 Recording (`--h264`, 15.8 fps)

Recording holds VIN, ISP603, and VE H.264 active simultaneously inside the 20 MiB ION pool. Enabling `rec_lbc_mode = LBC_MODE_2_5X` shrinks reference-frame memory to ~4.0 MiB, while `VENC_IndexParamForceConfWin` sets `bottom_offset = 8` in the SPS so players crop the 16-aligned `1920×1088` coded frame to `1920×1080`:

```cpp
prodMode.eProductMode = PRODUCT_STATIC_IPC;
prodMode.nDstWidth = width;
prodMode.nDstHeight = height;
prodMode.nBitrate = bitrate;
prodMode.nFrameRate = fps;
VencSetParameter(pEnc, VENC_IndexParamProductCase, &prodMode);

if (w_al != width || h_al != height) {
	confWin.en_force_conf = 1;
	confWin.bottom_offset = h_al - height;
	VencSetParameter(pEnc, VENC_IndexParamForceConfWin, &confWin);
}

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

Measured 30-frame 1080p capture (32 Annex-B NAL units: 1 SPS + 1 PPS + 1 IDR 42.3 KiB + 29 P-frames):

```text
# camera-capture --h264 -w 10 -n 30 -o /mnt/tf/camera/capture.h264
VE HW H.264 saved /mnt/tf/camera/capture.h264 (1920x1080, 30 frames, 497615 bytes, avg VE 17.00 ms/frame, wall 1.90 s / 15.8 fps)
```

Remuxing into MP4 on the host with zero re-encoding:

```sh
ffmpeg -r 15 -i capture.h264 -c:v copy capture.mp4
```

---

# Demo 3: On-Demand USB UVC 1.1 Webcam Daemon (`--uvc`, 17.2–18.1 fps)

`S80adbd` configures an IAD composite gadget (`18d1:d002`) pairing `uvc.usb0` (`ep3-iso`, 1024-byte High-Speed ISOC packets, 1080p & 720p MJPEG) with `ffs.adb` (`ep1/ep2-bulk`). Because Linux `f_uvc` calls `usb_function_activate()` only after userspace opens `/dev/video1`, `camera-capture --uvc` runs at boot as an event-driven daemon that holds **zero** VIN, ISP, or VE resources while idle—allowing `--h264` and `--hw-jpeg` to run freely whenever no host webcam app is open.

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 220" width="920" height="220" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-uvc-en-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-uvc-en-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-uvc-en-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
  </defs>
  <rect x="16" y="42" width="198" height="114" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="115" y="67" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">IDLE Responder</text>
  <text x="115" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Opens /dev/video1 (g_uvc) only</text>
  <text x="115" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">poll(POLLPRI) answers PROBE</text>
  <text x="115" y="126" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">0 VIN · 0 ISP · 0 VE held</text>
  <text x="115" y="144" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">--h264 / --hw-jpeg free to run</text>
  <line x1="214" y1="82" x2="294" y2="82" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-uvc-en-g)"/>
  <text x="254" y="72" text-anchor="middle" font-size="9.2" font-weight="600" fill="#10b981">STREAMON</text>
  <rect x="298" y="42" width="276" height="114" rx="8" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.4"/>
  <text x="436" y="67" text-anchor="middle" font-size="11.5" font-weight="700" fill="#10b981">STREAMING Live MJPEG</text>
  <text x="436" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">Starts VIN + ISP + VE for COMMIT size</text>
  <text x="436" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">POLLOUT: DQBUF -> VE MJPEG (~20 ms)</text>
  <text x="436" y="124" text-anchor="middle" font-size="9.5" fill="#f59e0b">Non-blocking poll(POLLPRI, 0) before QBUF</text>
  <text x="436" y="142" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">1080p q=75 -> ep3-iso 17.2–18.1 fps</text>
  <line x1="574" y1="99" x2="646" y2="99" stroke="#f59e0b" stroke-width="1.6" marker-end="url(#arr-uvc-en-o)"/>
  <text x="610" y="89" text-anchor="middle" font-size="9.2" font-weight="600" fill="#f59e0b">STREAMOFF</text>
  <rect x="650" y="42" width="254" height="114" rx="8" fill="rgba(245,158,11,0.10)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="777" y="67" text-anchor="middle" font-size="11.5" font-weight="700" fill="#f59e0b">CLEAN TEARDOWN</text>
  <text x="777" y="88" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">UVC STREAMOFF + munmap + REQBUFS(0)</text>
  <text x="777" y="106" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">VencPause/Destroy + CdcMemClose</text>
  <text x="777" y="124" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #52525b)">ispStop + VIN STREAMOFF + close(/dev/video0)</text>
  <text x="777" y="142" text-anchor="middle" font-size="9.3" font-weight="600" fill="#3b82f6">Returns to IDLE for next session</text>
  <path d="M 777 156 L 777 192 L 115 192 L 115 160" fill="none" stroke="#3b82f6" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#arr-uvc-en-b)"/>
  <text x="446" y="185" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">Daemon stays alive across repeated open/close cycles with zero kernel Oops</text>
</svg>
</div>

Running a zero-timeout `poll(POLLPRI, 0)` immediately before `VIDIOC_QBUF` prevents queueing a frame onto a disabled ISOC endpoint when the host sends `STREAMOFF` during the ~20 ms VE encode step:

```cpp
size_t len = uvc_pipeline_encode_frame(
	&pipe, (uint8_t *)uvc_bufs[b.index].start,
	uvc_bufs[b.index].length,
	(int64_t)(frame_cnt * (1000000LL / fps)));

struct pollfd pri_pfd = { uvc_fd, POLLPRI, 0 };
if (poll(&pri_pfd, 1, 0) > 0 && (pri_pfd.revents & POLLPRI))
	continue;

b.bytesused = (uint32_t)len;
ioctl(uvc_fd, VIDIOC_QBUF, &b);
```

Live 1080p MJPEG frame captured from `/dev/video2` on the host PC (18.15 fps with native `sunxi_udc` inner DMA):

![Avaota F1 USB UVC 1080p MJPEG live frame](/images/post/2027-01-01-avaota-f1-v821-gc2083-isp-opencv-adb/uvc_frame.jpg)

---

# CLI Cheat Sheet and Measured Summary

| Mode | Command | Engine | Latency / FPS | Output Size |
|---|---|---|---|---|
| OpenCV SW JPEG | `camera-capture -o out.jpg` | CPU OpenCV 4 | 558.40 ms/frame | 327–389 KiB |
| VE HW JPEG | `camera-capture --hw-jpeg -o out.jpg` | CedarC VE | **19.97 ms/frame (28× faster)** | 308–316 KiB |
| VE HW H.264 | `camera-capture --h264 -w 10 -n 30 -o out.h264` | CedarC VE (LBC 2.5×) | **17.00 ms/frame · 15.8 fps** | 486 KiB (30 frames) |
| USB UVC Webcam | `camera-capture --uvc` (boot daemon) | CedarC VE + `f_uvc` DMA | **17.24–18.15 fps** | ~96–100 KiB/frame |

Full package definitions and source live under `buildroot-external-yuzukihd/package/libcedarc` and `buildroot-external-yuzukihd/package/camera-capture`, built directly into the standalone SPI NOR image via `yuzukihd_avaota-f1_defconfig`.
