---
title: 'FFXIV Power Optimization and GPU Temperature Curve'
tags: [Windows, Game]
date: 2025-09-23 00:00:00
---

| Scenario              | FPS | 3D GPU Usage | Core Clock | Memory Clock | GPU Temp | Power  |
| --------------------- | --- | ------------ | ---------- | ------------ | -------- | ------ |
| Unlocked, 4K          | 69  | 100          | 1695MHz    | 9751MHz      | 80       | 532.9W |
| 60 FPS Cap, 4K        | 59  | 84           | 1785MHz    | 9751MHz      | 79       | 532.6W |
| 30 FPS Cap, 4K        | 30  | 45           | 1905MHz    | 9751MHz      | 75       | 445.1W |
| Unlocked, 2K          | 120 | 90           | 1830MHz    | 9751MHz      | 79       | 538.8W |
| 60 FPS Cap, 2K        | 59  | 45           | 1905MHz    | 9751MHz      | 74       | 437.4W |
| 30 FPS Cap, 2K        | 30  | 39           | 1155MHz    | 5001MHz      | 62       | 259.4W |
| Unlocked, 1080P       | 120 | 68           | 1905MHz    | 9751MHz      | 75       | 508.8W |
| 60 FPS Cap, 1080P     | 59  | 44           | 1695MHz    | 9501MHz      | 66       | 347.4W |
| 30 FPS Cap, 1080P     | 30  | 36           | 780MHz     | 5001MHz      | 60       | 247.1W |
| Unlocked, 720P        | 120 | 51           | 1920MHz    | 9751MHz      | 69       | 437.7W |
| 60 FPS Cap, 720P      | 59  | 43           | 1215MHz    | 5001MHz      | 66       | 270.6W |
| 30 FPS Cap, 720P      | 30  | 30           | 630MHz     | 5001MHz      | 55       | 241.9W |
| 20% Power Limit, 720P | 30  | 24           | 210MHz     | 5001MHz      | 52       | 238.1W |

1. **Frame Rate (FPS)**: Higher frame rates generally place greater load on the GPU, increasing power consumption. At a given resolution, capping the frame rate lower (e.g., 30 or 60 FPS) helps save power.
2. **3D GPU Usage**: High utilization indicates the GPU is processing more workload, which typically correlates with higher power draw. Choosing settings that reduce utilization lowers power consumption.
3. **Power**: The direct efficiency metric—our goal is to minimize power draw while maintaining playable smoothness.
4. **Temperature**: High temperatures can trigger thermal throttling to prevent overheating, indirectly affecting both power consumption and performance.

Using these metrics, we can evaluate how different configurations perform and find a balance between maintaining a smooth gameplay experience and controlling power draw.

### Power Analysis Across Resolutions and Frame Rates:

- **Unlocked, 4K**: 69 FPS, 100% GPU usage, 532.9W power draw. Delivers high visual quality and smoothness at the cost of very high power consumption. Suitable for players prioritizing maximum fidelity and performance regardless of power draw.
- **60 FPS Cap, 4K**: 59 FPS, 84% GPU usage, 532.6W power draw. Almost identical in power draw to unlocked 4K, though GPU utilization drops somewhat.
- **30 FPS Cap, 4K**: 30 FPS, 45% GPU usage, 445.1W power draw. Capping the frame rate noticeably reduces both power draw and GPU utilization, fitting players who prioritize high resolution over high frame rates.
- **Unlocked, 2K**: 120 FPS, 90% GPU usage, 538.8W power draw. Even at a lower resolution, GPU utilization remains high to hit 120 FPS, resulting in power consumption on par with 4K.
- **60 FPS Cap, 2K**: 59 FPS, 45% GPU usage, 437.4W power draw. Noticeably lower power draw and reduced GPU usage compared to 4K at 60 FPS.
- **30 FPS Cap, 2K**: 30 FPS, 39% GPU usage, 259.4W power draw. Offers very low power consumption for players with modest performance requirements.

- **Unlocked, 1080P**: 120 FPS, 68% GPU usage, 508.8W power draw. Slightly more moderate than 4K and 2K at unlocked frame rates, though still relatively high.
- **60 FPS Cap, 1080P**: 59 FPS, 44% GPU usage, 347.4W power draw. Substantially lower power draw than higher resolutions capped at 60 FPS.
- **30 FPS Cap, 1080P**: 30 FPS, 36% GPU usage, 247.1W power draw. Reduces power draw further, suitable for power-conscious setups.

- **Unlocked, 720P**: 120 FPS, 51% GPU usage, 437.7W power draw. Achieves high frame rates, but power consumption remains close to 1080P levels.
- **60 FPS Cap, 720P**: 59 FPS, 43% GPU usage, 270.6W power draw. Further reduces power compared to 1080P, fitting users who do not need high resolution.
- **30 FPS Cap, 720P**: 30 FPS, 30% GPU usage, 241.9W power draw. Lowest resolution and near-minimum power draw, suited for maximizing power savings.
- **20% Power Limit, 720P**: 30 FPS, 24% GPU usage, 238.1W power draw. Reaches the lowest power draw tested, appropriate for strict power-constrained scenarios where visual experience is secondary.

### Summary:

- If low power draw is the primary goal and visual fidelity is less critical, **30 FPS Cap, 720P** or **20% Power Limit, 720P** yield the lowest consumption at **241.9W** and **238.1W**, respectively.
- For a balanced trade-off between moderate power consumption and a good gameplay experience, **60 FPS Cap, 1080P** (**347.4W**) and **30 FPS Cap, 2K** (**259.4W**) both provide playable frame rates without excessive power draw.
- If performance and visual fidelity take priority over power consumption, **Unlocked, 4K** (**532.9W**) or **Unlocked, 2K** (**538.8W**) deliver the highest frame rates and overall performance.
