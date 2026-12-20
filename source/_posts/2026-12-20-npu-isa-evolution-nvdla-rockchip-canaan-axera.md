---
title: 端侧与边缘 NPU 架构与指令集（ISA）深度调研：NVDLA、Rockchip、嘉楠 K230、芯原 VIP9000、爱芯 AX8850 与华为 DaVinci 对比指南
date: 2026-12-20 12:30:00
tags: [NPU, ISA, NVDLA, Rockchip, K230, VIP9000, AX8850, DaVinci, 调研报告]
mathjax: true
---

随着端侧人工智能负载从以卷积神经网络（CNN）为主演进至 Vision Transformer、多模态模型（VLM）与端侧大语言模型（LLM），神经网络处理器（NPU）的硬件控制模型与指令集架构（ISA）正在发生结构性分化。早期固定功能数据流加速器在卷积算子上拥有极高的能效比，但在面对动态矩阵乘、全局归约（Softmax、RMSNorm）与低比特混合精度（W4A16、FP8）时暴露出严重的调度与带宽瓶颈。

本文以开源架构 **NVDLA** 为基准参照，结合 Linux 主线驱动、Mesa 开源栈、GitHub 编译器源码、HuggingFace 实测模型库及官方技术文档，对 **Rockchip RKNPU（RK3588 / RK3576）**、**嘉楠科技 Kendryte K230（KPU + RVV 1.0）**、**芯原 VeriSilicon（Vivante VIP8000 / VIP9000）**、**爱芯元智 AX650N / AX8850（AXNeutron）** 以及 **华为昇腾 DaVinci（Ascend AI Core）** 展开系统剖析，并结合 **Arm Ethos-U85** 作为超低功耗 MicroNPU 下界参照，最终给出面向**产品芯片选型**、**商业 IP 采购**与**自研 NPU 架构/ISA 立项**的决策矩阵。

## 1. 端侧 NPU 控制范式与 ISA 演进谱系

业内常将新一代 NPU 统称为"带 ISA 的 NPU"，但 NPU 的指令集与传统 CPU 标量 RISC 指令集存在本质区别。受限于极高的算术密度要求，NPU 的控制面实际上沿着四个明确的代际层级演进：

1. **寄存器直写状态机（无 ISA）**：以标准开源 NVDLA 为代表。三维张量（Data Cube）的滑窗、步长与通道循环被直接固化在硅片状态机中；Host CPU 通过配置总线（CSB）写入双影子寄存器组并置位使能位触发单层执行。
2. **二进制寄存器命令流（`regcmd` / Command Processor）**：以 Rockchip RK3588/RK3576 为代表。核心计算管线仍继承 NVDLA 的固定状态机，但在前端增设命令处理器（`PC`），由硬件直接从内存拉取预编译的 64 位寄存器命令包自动分发，取代 CPU 逐层写 MMIO 与频繁中断。
3. **专用张量阵列 + 虚拟机字节码 + 标准向量核**：以嘉楠 K230 为代表。硬件侧不强行将通用指令译码器塞入 KPU，而是由开源编译器 `nncase` 在图切分阶段将非标算子编译为栈式虚拟机字节码（`stackvm`），交由片上具备 RISC-V Vector 1.0（RVV 1.0）扩展的大核高速执行。
4. **片内多执行单元异构 + 混合精度宏指令**：以爱芯 AX650N/AX8850（AXNeutron）及华为 DaVinci 为代表。单 NPU 核心内部并行集成矩阵引擎（MAU / Cube）、向量引擎（VNP / Vector）与数据重排/搬运引擎（DMA / MTE），通过粗粒度张量宏指令（单条指令触发整块 Tile 矩阵乘或向量归约）与片上共享 SRAM（OCM / UB）实现 Transformer 算子的高比例片上闭环。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 264" width="920" height="264" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="20" width="204" height="214" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#64748b" stroke-width="1.4"/>
  <text x="116" y="42" text-anchor="middle" font-size="11.5" font-weight="600" fill="#475569">第一代：固定状态机</text>
  <text x="116" y="60" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">标准 NVDLA</text>
  <rect x="28" y="74" width="176" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="116" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">CSB 寄存器直写（无 ISA）</text>
  <rect x="28" y="120" width="176" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="116" y="139" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">CMAC + SDP + PDP</text>
  <text x="116" y="154" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">硬件固化 3D Cube 滑窗</text>
  <text x="116" y="190" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">非标算子回退 Host CPU</text>
  <text x="116" y="208" text-anchor="middle" font-size="9.5" fill="#64748b">控制开销最低 / 灵活性最弱</text>
  <rect x="244" y="20" width="204" height="214" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="346" y="42" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">第二代：寄存器命令流</text>
  <text x="346" y="60" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">Rockchip RKNPU</text>
  <rect x="258" y="74" width="176" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="346" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">PC 拉取 64b regcmd 流</text>
  <rect x="258" y="120" width="176" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="346" y="139" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">CNA + CORE + DPU (多核)</text>
  <text x="346" y="154" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">NVDLA 血缘，裁掉 RUBIK</text>
  <text x="346" y="190" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">主线 rocket / ggml-rocket</text>
  <text x="346" y="208" text-anchor="middle" font-size="9.5" fill="#3b82f6">免逐层 MMIO / 重排靠 CPU</text>
  <rect x="474" y="20" width="204" height="214" rx="8" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1.4"/>
  <text x="576" y="42" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">第三代：VM 字节码 + RVV</text>
  <text x="576" y="60" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">嘉楠 K230 (nncase v2)</text>
  <rect x="488" y="74" width="176" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1"/>
  <text x="576" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">KPU 指令 + stackvm 字节码</text>
  <rect x="488" y="120" width="176" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1"/>
  <text x="576" y="139" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">KPU + 玄铁 C908 (RVV 1.0)</text>
  <text x="576" y="154" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">.kmodel 零拷贝异构图切分</text>
  <text x="576" y="190" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">编译器与运行时全开源</text>
  <text x="576" y="208" text-anchor="middle" font-size="9.5" fill="#10b981">归约/非线性由 RVV 兜底</text>
  <rect x="704" y="20" width="202" height="214" rx="8" fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="805" y="42" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">第四代：多 EU 异构宏 ISA</text>
  <text x="805" y="60" text-anchor="middle" font-size="12.5" font-weight="700" fill="var(--endspace-text-primary, #1f2937)">爱芯 AX650N / AX8850</text>
  <rect x="718" y="74" width="174" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="805" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">AXNeutron 异构指令 + vNPU</text>
  <rect x="718" y="120" width="174" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="805" y="139" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">MAU + VNP + 重排 EU</text>
  <text x="805" y="154" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">原生 INT4/INT8/W8A16 混合</text>
  <text x="805" y="190" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Pulsar2 (.axmodel) / ax-llm</text>
  <text x="805" y="208" text-anchor="middle" font-size="9.5" fill="#8b5cf6">高比例片上闭环支持 LLM</text>
  <line x1="218" y1="127" x2="242" y2="127" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.5" marker-end="url(#arr-e1)"/>
  <line x1="448" y1="127" x2="472" y2="127" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.5" marker-end="url(#arr-e1)"/>
  <line x1="678" y1="127" x2="702" y2="127" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.5" marker-end="url(#arr-e1)"/>
  <text x="460" y="254" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">控制粒度与算子泛化能力递增：从固定 3D 卷积状态机 → 矩阵/向量双引擎协同</text>
</svg>
</div>

## 2. 基准参照：标准 NVDLA 的硬件边界与成本结构

作为 NVIDIA 开源的深度学习加速器参考设计，NVDLA（`nv_small` 至 `nv_full`）代表了第一代纯数据流 CNN 加速器的典型 PPA（性能、功耗、面积）极值：

- **能效与面积优势**：由于省去了取指（Fetch）、译码（Decode）、寄存器重命名与动态相关性检查等通用处理器控制逻辑，几乎全部硅片面积均投入到 `CMAC` 乘加阵列与 `CBUF` 片上缓存中；硬件 DMA 原生理解 $(W, H, C)$ 三维张量跨度、零填充与滑窗循环，软件编译器仅需完成图规划与寄存器参数填表，开发门槛极低。
- **在现代模型中的四大结构性瓶颈**：
  1. **缺少跨维度全局归约电路**：无法原生执行 `Softmax`（行最大值与指数求和）及 `LayerNorm`/`RMSNorm`（均值与方差统计）；
  2. **缺乏动态张量转置与重排能力**：即便标准 NVDLA 定义了 `RUBIK` 重排单元，多数商用裁剪版本为节省面积将其移除，导致 Transformer 中动态激活 $K, V$ 转 Weight Cube 必须回退 CPU；
  3. **缺少低比特与非对称混合精度支持**：原生仅覆盖 INT8 / INT16 / FP16，不支持 LLM 解码阶段迫切需要的 W4A16（4-bit 权重、16-bit 激活）硬件反量化直通，导致内存带宽受限；
  4. **单层提交粒度过细**：缺少硬件命令处理器时，CBUF 分块产生的数十个子任务依赖 CPU 逐次写寄存器与处理中断，造成显著的调度气泡。

后续各商用 NPU 的演进，本质上都是围绕上述四项瓶颈做出的不同工程取舍。

## 3. Rockchip RKNPU（RK3588 / RK3576）：NVDLA 商用衍生路线的极限与代价

得益于 Linux 主线 `accel/rocket` DRM 驱动（由 Tomeu Vizoso 发起）、Mesa `Teflon/rocket` 用户态栈以及社区详尽的硬件逆向文档（[`gregordinary/rockchip-npu-notes`](https://github.com/gregordinary/rockchip-npu-notes)），Rockchip RKNPU 是目前硬件细节公开程度最高的商用端侧 NPU。

### 3.1 硬件规格、模块血缘与 `regcmd` 命令流

RK3588 与 RK3576 的 NPU 标称峰值算力均为 **6 TOPS（INT8）**，但核心组织有所不同：RK3588 采用 **3 核架构**（单核 1024 INT8 MACs，约 1 GHz 下 2 TOPS/核），RK3576 则为优化后的 **2 核架构**。每颗核心配备 **384 KB 片上 `CBUF` SRAM**，内部遵循固定管线 **`CNA → CORE → DPU`**，寄存器空间与 NVDLA 一一对应：

| RKNPU 模块             | 寄存器基址          | 核心职责                                            | 对应 NVDLA 模块      |
| :--------------------- | :------------------ | :-------------------------------------------------- | :------------------- |
| **`PC`**               | `0x0xxx`            | 命令处理器：从内存拉取 64-bit `regcmd` 任务流并分发 | **Rockchip 新增**    |
| **`CNA`**              | `0x1xxx`            | 加载特征/权重至 384 KB `CBUF` 并向乘加阵列发射数据  | `CDMA` + `CSC`       |
| **`CORE`**             | `0x3xxx`            | INT8/FP16 乘加阵列（1024 MAC/核）与高位宽累加器     | `CMAC` + `CACC`      |
| **`DPU`**              | `0x4xxx`            | BS/BN/EW 后处理、LUT 查找表、重定量化与写回 DMA     | `SDP`                |
| **`DPU_RDMA`**         | `0x5xxx`            | DPU 辅助读 DMA（Bias / EW / Offline 模式）          | `SDP_RDMA`           |
| **`PPU` / `PPU_RDMA`** | `0x6xxx` / `0x7xxx` | 二维平面池化及其读 DMA                              | `PDP` / `PDP_RDMA`   |
| **`DDMA` / `SDMA`**    | `0x8xxx` / `0x9xxx` | 片外内存接口（QoS/仲裁）与片上 SRAM 接口            | `MCIF` / `SRAMIF`    |
| **`GLB`**              | `0xF008`            | 全局使能寄存器（`OPERATION_ENABLE`）                | Global Register File |

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 278" width="920" height="278" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e2-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="186" height="162" rx="8" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="107" y="38" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">用户态 / 开源软件栈</text>
  <rect x="28" y="50" width="158" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="107" y="71" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">rknpu2 / Mesa rocket</text>
  <rect x="28" y="92" width="158" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="107" y="113" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">ggml-rocket (LLM Prefill)</text>
  <rect x="28" y="134" width="158" height="34" rx="5" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1"/>
  <text x="107" y="155" text-anchor="middle" font-size="10" font-weight="600" fill="#3b82f6">构造 64b regcmd 任务流</text>
  <rect x="234" y="16" width="672" height="162" rx="8" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="248" y="36" font-size="11.5" font-weight="600" fill="#10b981">单核 RKNPU 硬件管线（RK3588 × 3 核 / RK3576 × 2 核，总计 6 TOPS INT8）</text>
  <rect x="248" y="52" width="112" height="110" rx="6" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1.4"/>
  <text x="304" y="80" text-anchor="middle" font-size="12" font-weight="700" fill="#d97706">PC (0x0xxx)</text>
  <text x="304" y="98" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">命令处理器</text>
  <text x="304" y="116" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">异步拉取 regcmd</text>
  <text x="304" y="132" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">自动分发寄存器</text>
  <text x="304" y="148" text-anchor="middle" font-size="9" font-weight="600" fill="#d97706">触发 GLB 0xF008</text>
  <rect x="388" y="52" width="112" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="444" y="76" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CNA (0x1xxx)</text>
  <text x="444" y="94" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">≈ CDMA + CSC</text>
  <text x="444" y="108" text-anchor="middle" font-size="9" fill="#10b981">CBUF (384 KB)</text>
  <rect x="524" y="52" width="110" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="579" y="76" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CORE (0x3xxx)</text>
  <text x="579" y="94" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">≈ CMAC + CACC</text>
  <text x="579" y="108" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">1024 MAC / 核</text>
  <rect x="658" y="52" width="110" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="713" y="76" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DPU (0x4xxx)</text>
  <text x="713" y="94" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">≈ SDP (BS/BN/EW)</text>
  <text x="713" y="108" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">LUT + Output CVT</text>
  <rect x="790" y="52" width="102" height="64" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.2"/>
  <text x="841" y="76" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PPU (0x6xxx)</text>
  <text x="841" y="94" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">≈ PDP</text>
  <text x="841" y="108" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">平面窗口池化</text>
  <rect x="388" y="128" width="504" height="34" rx="5" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.1" stroke-dasharray="4 2"/>
  <text x="640" y="149" text-anchor="middle" font-size="10" font-weight="600" fill="#ef4444">相对 NVDLA 裁减项：无 RUBIK（硬件重排）、无 CDP、无 BDMA → 打包/转置强制由 CPU 完成</text>
  <rect x="14" y="196" width="892" height="66" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="460" y="218" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DRAM 物理内存（regcmd 任务缓冲区 / Feature &amp; Weight 张量 / DDMA 0x8xxx）</text>
  <text x="460" y="238" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Linux accel/rocket 通过 drm_rocket_submit 提交 GEM Buffer → PC 自动重放双影子寄存器组，单次中断同步</text>
  <line x1="200" y1="107" x2="246" y2="107" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-e2-b)"/>
  <line x1="360" y1="84" x2="386" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e2)"/>
  <line x1="500" y1="84" x2="522" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e2)"/>
  <line x1="634" y1="84" x2="656" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e2)"/>
  <line x1="768" y1="84" x2="788" y2="84" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e2)"/>
  <line x1="304" y1="196" x2="304" y2="164" stroke="#d97706" stroke-width="1.4" marker-end="url(#arr-e2)"/>
</svg>
</div>

### 3.2 工具链生态、实测性能与工程风险

- **官方闭源栈 vs 主线开源栈**：官方提供 `RKNN-Toolkit2`（视觉模型 → `.rknn`）与 `RKLLM`（大模型 → `.rkllm`，支持 W8A8/混合量化）；开源社区则已打通完全不依赖闭源二进制的 **Linux `accel/rocket` + Mesa `Teflon` + [`gregordinary/ggml-rocket`](https://github.com/gregordinary/ggml-rocket)**，可直接将 `llama.cpp` 与 Whisper 的 Prefill 层卸载至 RK3588 NPU。
- **LLM 实测与瓶颈**：在 RK3588 / RK3576 上部署 Qwen2.5（0.5B–3B）时，受限于 LPDDR4/LPDDR5 带宽、固定管线缺失 `RUBIK` 硬件重排以及自回归解码（Decode）阶段低算术强度的 GEMV 特性，实测生成速度通常在 **4 ~ 10+ tokens/s** 区间；其中 Prefill 阶段可获得显著 NPU 加速，而动态重排与归一化仍高度依赖 Cortex-A76/A55 CPU。
- **芯片代际集成细节**：社区逆向文档指出，RK3576 与 RK3588 在底层寄存器语义上并非完全兼容（例如 RK3576 引入 `CNA_CBUF_CON0` 动态 Bank 计数器替代 NVDLA 隐式释放标记，且双核并发与宽位宽写回存在特定硬件约束），若自研开源驱动需针对具体 SoC 做严格隔离验证。

## 4. 嘉楠 Kendryte K230：专用 KPU + `stackvm` 字节码 + RVV 1.0 协同分析

嘉楠科技在 Kendryte K230 上走出了与 Rockchip 截然不同的路线：**硬件侧保持专用 KPU 与标准 RISC-V 向量核解耦，软件侧开源通用编译器主框架与系统 SDK**（[`kendryte/nncase`](https://github.com/kendryte/nncase)、[`kendryte/k230_sdk`](https://github.com/kendryte/k230_sdk)、[`kendryte/k230_docs`](https://github.com/kendryte/k230_docs)）。需要明确其开源边界：K230 的 **KPU 硬件 RTL（Verilog）、底层私有 ISA 以及 `nncase-kpu` 目标代码生成后端均为闭源**（以预编译插件及板端静态库 `libnncase.rt_modules.k230.a` 分发）；真正开源的是 `nncase v2` 的 C#/.NET 编译主框架（Neutral IR / TIR / 量化 / 图切分 / `stackvm` 字节码）、C++ `stackvm` 运行时以及小核 Linux + 大核 RT-Smart 系统栈。

### 4.1 硬件异构规格与双核双系统（AMP）机制

K230 采用非对称双核双系统（AMP）与专用 KPU 协同：

1. **第三代 KPU**：等效算力约 **6 TOPS**，原生支持 **INT8** 与 **INT16** 多精度运算，在 MobileNet、ResNet、YOLO 等典型视觉网络上的实测 MAC 利用率可达 **70% 以上**，通过 PLIC 中断与大核同步。
2. **双核玄铁 C908 RISC-V 处理器**：
   - `CPU0`（小核，800 MHz，无向量扩展）：运行 Linux（设备树位于 `src/little/linux/arch/riscv/boot/dts/kendryte/k230.dtsi`），负责网络、外设与系统管理；
   - `CPU1`（大核，最高 1.6 GHz）：运行 **RT-Smart** 实时系统，直接接管 MPP、KPU 与 `nncase` 运行时，完整实现 **RISC-V Vector（RVV）1.0 标准**（含 `Zvfh` 半精度浮点向量扩展），向量寄存器宽度 **`VLEN = 128-bit`**。
3. **存储与 MMZ 连续内存池**：搭配 LPDDR4 / LPDDR4X（精简版 K230D 搭配 LPDDR3/DDR3L），推理张量分配在 `k230_sdk/Kconfig.memory` 定义的连续物理内存池 **MMZ** 中，通过 `kd_mpi_sys_mmap` 映射并在 CPU/KPU 交接处显式维护 Cache 一致性。

### 4.2 `nncase v2` 编译栈与 `stackvm` 字节码机制

`nncase v2` 是端侧 NPU 领域极具参考价值的开源编译器设计。其编译管线将 ONNX / TFLite 依次降至 **Neutral IR** 与 **TIR（Tensor Intermediate Representation）**（在 TIR 层完成循环调度、Tiling 与片上 SRAM 生命周期规划），随后执行图切分（Partition）并打包为零拷贝 Flatbuffer 格式的 **`.kmodel`**（见下图）：

- **KPU 子图**：由 KPU Codegen 生成针对硬件缓冲与数据流的原生 KPU 配置指令；
- **非 KPU 子图（归约、动态形状、非线性与胶水算子）**：由 `stackvm` Codegen 编译为轻量级**栈式虚拟机字节码**（涵盖 `LDLOCAL`、`STLOCAL`、`LDC_I4`、`EXTCALL` 等控制与访存操作码，以及 `softmax`、`layer_norm`、`gather` 等张量原语）。板端运行时的 `stackvm` 解释器负责调度这些字节码，底层算子内核直接调用针对 C908 优化的 **RVV 1.0 向量指令**。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 276" width="920" height="276" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e3-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-e3-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="388" height="244" rx="8" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="208" y="38" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">主机侧开源编译器 (kendryte/nncase v2)</text>
  <rect x="30" y="54" width="110" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="85" y="75" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">ONNX / TFLite</text>
  <text x="85" y="91" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Neutral IR → TIR</text>
  <rect x="164" y="54" width="104" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="216" y="75" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">PTQ &amp; 调度</text>
  <text x="216" y="91" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">INT8/INT16 + 内存规划</text>
  <rect x="292" y="54" width="96" height="46" rx="5" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="340" y="75" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">Partition</text>
  <text x="340" y="91" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">异构图切分</text>
  <rect x="30" y="132" width="166" height="50" rx="5" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.2"/>
  <text x="113" y="153" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">KPU Codegen</text>
  <text x="113" y="170" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Tiling + SRAM 缓冲 + KPU 指令</text>
  <rect x="218" y="132" width="170" height="50" rx="5" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="303" y="153" text-anchor="middle" font-size="10.5" font-weight="600" fill="#8b5cf6">stackvm Codegen</text>
  <text x="303" y="170" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">字节码 (LD/ST/EXTCALL/张量原语)</text>
  <rect x="76" y="204" width="264" height="40" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#d97706" stroke-width="1.3"/>
  <text x="208" y="222" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">输出 .kmodel（零拷贝 Flatbuffer）</text>
  <text x="208" y="236" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">封装 KPU 子图模块 + stackvm 字节码模块</text>
  <rect x="444" y="16" width="462" height="244" rx="8" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="675" y="38" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">板端 K230 异构运行时 (Linux / RT-Smart)</text>
  <rect x="466" y="56" width="194" height="122" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="563" y="80" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">3 代 KPU (等效 6 TOPS)</text>
  <text x="563" y="102" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">密集 Conv / Pool / Act</text>
  <text x="563" y="122" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">INT8 / INT16 多精度</text>
  <text x="563" y="142" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">典型 CNN 利用率 &gt; 70%</text>
  <rect x="690" y="56" width="196" height="122" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="788" y="80" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">C908 大核 (1.6 GHz)</text>
  <text x="788" y="102" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">执行 stackvm 字节码解释器</text>
  <rect x="706" y="116" width="164" height="48" rx="5" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="788" y="136" text-anchor="middle" font-size="10" font-weight="600" fill="#8b5cf6">RVV 1.0 + Zvfh (VLEN=128b)</text>
  <text x="788" y="153" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">加速 Softmax / LayerNorm / Gather</text>
  <rect x="466" y="200" width="420" height="44" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.1"/>
  <text x="676" y="219" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LPDDR4 / LPDDR4X 共享内存（Zero-Copy 映射 .kmodel）</text>
  <text x="676" y="235" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">新算子仅需扩展 stackvm 与 RVV 内核，无需维护私有 VPU 编译器后端</text>
  <line x1="140" y1="77" x2="162" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-e3)"/>
  <line x1="268" y1="77" x2="290" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-e3)"/>
  <path d="M 320 100 L 320 116 L 113 116 L 113 130" fill="none" stroke="#10b981" stroke-width="1.3" marker-end="url(#arr-e3-g)"/>
  <path d="M 340 100 L 340 116 L 303 116 L 303 130" fill="none" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-e3-p)"/>
  <line x1="113" y1="182" x2="160" y2="202" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e3)"/>
  <line x1="303" y1="182" x2="256" y2="202" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e3)"/>
  <line x1="340" y1="224" x2="464" y2="224" stroke="#d97706" stroke-width="1.5" marker-end="url(#arr-e3)"/>
</svg>
</div>

从架构决策视角看，K230 方案的精妙之处在于**用工业标准的开源向量 ISA（RVV 1.0）替代私有 NPU 向量核**，极大降低了编译器研发与生态维护成本；其代价则是 KPU 与 C908 仍分属不同硬件域，高频异构切换仍会经过主存总线，更适合中等规模视觉模型与轻量级 Transformer，而非高吞吐大参数量 LLM。

### 4.3 自定义算子扩展路径与 RVV 1.0 混合实现

`nncase v2` 未向终端用户开放类似 TVM 的动态 `register_custom_op` 插件 API。在 K230 上新增不支持的算子时，工程上对应三条实际路径：

1. **子模型拆分 + 板端 C++ RVV 1.0 混合执行（最常用）**：将模型在自定义算子处切分为前后两段 `.kmodel`，在大核 C++ 运行时中映射 MMZ 中间张量，调用 `<riscv_vector.h>` 编写的 RVV 1.0 内核并完成 D-Cache 同步后送入下段模型：

```cpp
#include <riscv_vector.h>
#include <nncase/runtime/interpreter.h>
#include <nncase/runtime/runtime_tensor.h>
#include <nncase/runtime/util.h>

using namespace nncase::runtime;

void rvv_custom_op_kernel(const float *src, float *dst, size_t n) {
    size_t vl;
    for (size_t i = 0; i < n; i += vl) {
        vl = __riscv_vsetvl_e32m8(n - i);
        vfloat32m8_t vx = __riscv_vle32_v_f32m8(src + i, vl);
        vfloat32m8_t vy = __riscv_vfadd_vf_f32m8(__riscv_vfmul_vf_f32m8(vx, 2.0f, vl), 1.0f, vl);
        __riscv_vse32_v_f32m8(dst + i, vy, vl);
    }
}

void run_hybrid(interpreter &interp1, interpreter &interp2) {
    interp1.run().expect("part1 failed");
    auto mid = interp1.output_tensor(0).expect("get output failed");
    hrt::sync(mid, sync_op_t::sync_invalidate, true).expect("inv failed");
    auto mapped = host_runtime_tensor::map(mid, map_access::read_write).expect("map failed");
    float *ptr = reinterpret_cast<float *>(mapped.buffer().data());
    rvv_custom_op_kernel(ptr, ptr, mid.shape().prod());
    hrt::sync(mid, sync_op_t::sync_write_back, true).expect("wb failed");
    interp2.input_tensor(0, mid).expect("set input failed");
    interp2.run().expect("part2 failed");
}
```

2. **源码级扩展 `stackvm` 原生算子**：在 `kendryte/nncase` 源码树中依次完成 5 步扩展——`Nncase.IR` 定义 Op Schema、`Nncase.Importer` 添加 ONNX/TFLite 导入映射、`Nncase.Evaluator` 实现形状推导与求值、`Nncase.CodeGen/StackVM` 降级为字节码，以及在 `src/Native/src/runtime/stackvm/` 中编写 C++/RVV 1.0 内核。该路径可将新算子无缝内嵌于单个 `.kmodel`，但仍仅运行于 `stackvm`/RVV 侧，无法改动闭源的 `nncase-kpu` 后端。
3. **导出前等价拆解**：在 PyTorch/ONNX 导出阶段将自定义算子改写为 `nncase` 原生支持的基础算子组合，由编译器自动完成 KPU 与 `stackvm` 切分。

## 5. 爱芯元智 AX650N / AX8850：AXNeutron 混合精度多核异构与 `Pulsar2` 分析

爱芯元智（AXERA）在 **AX650N**（18 TOPS @ INT8、72 TOPS @ INT4，64-bit LPDDR4x-4266）与面向边缘计算卡的 **AX8850**（Lambert 架构，约 24 TOPS @ INT8，八核 Cortex-A55 + 8 GB LPDDR4x，支持 PCIe/M.2 加速卡 via `AXCL`）上采用了自研 **AXNeutron** 多线程多核异构 NPU。

### 5.1 硬件架构与 `Pulsar2` / `llm_build2` 工具链

1. **多执行单元（EU）与片上 OCM 协同**：单核内将矩阵加速（`MAU`）、向量/神经处理（`VNP`，承担大维度 Softmax、LayerNorm、GeLU 与复杂数学运算）及数据重排解耦为并行执行单元，通过片上共享内存（OCM）交换中间张量，降低 LPDDR4x 访存压力。
2. **原生混合精度与 `vNPU` 虚拟化**：支持 **INT4 / INT8 / W4A16 / W8A16 / FP8（`fp8_e4m3`）** 混合精度，允许按层配置量化策略以保护 Transformer 敏感层；同时支持硬件级 **`vNPU`** 虚拟化切分（编译参数 `--npu_mode`），便于多模型并发部署。
3. **专属 LLM 编译管线（`llm_build2`）**：在 `Pulsar2 v8.0+` 中，官方提供专用于大模型的 `llm_build2` 工具，直接从 HuggingFace `.safetensors` 编译生成 `.axmodel`（支持 `--chip AX650/LAMBERT`、`-w s4/s8`、`--max_context`、`--kv_cache_len`），并将权重打包至连续物理内存池（CMM）以消除运行时碎片。官方在 GitHub（[`AXERA-TECH`](https://github.com/AXERA-TECH) 下的 `ax-llm`、`ax-samples`、`axdiffusion.cpp`）与 HuggingFace（[`AXERA-TECH`](https://huggingface.co/AXERA-TECH)）维护了丰富的 Qwen2.5/Qwen3、DeepSeek-R1-Distill、MiniCPM、SmolVLM 与 Whisper 预编译模型。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 278" width="920" height="278" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e4" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e4-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="322" height="246" rx="8" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="175" y="38" text-anchor="middle" font-size="12" font-weight="600" fill="#8b5cf6">Pulsar2 / llm_build2 离线编译器</text>
  <rect x="30" y="54" width="290" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="175" y="76" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">ONNX / HuggingFace (.safetensors)</text>
  <rect x="30" y="102" width="290" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="175" y="121" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">混合精度校准 (W4A16 / W8A16 / FP8)</text>
  <text x="175" y="137" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">--kv_cache_len / --max_context 静态规划</text>
  <rect x="30" y="158" width="290" height="40" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="175" y="177" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">OCM 分块 + CMM 权重打包 + --npu_mode</text>
  <text x="175" y="191" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">生成私有异构指令流</text>
  <rect x="30" y="210" width="290" height="36" rx="6" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="175" y="232" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">输出 .axmodel（axengine / AXCL / ax-llm）</text>
  <rect x="374" y="16" width="532" height="246" rx="8" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="640" y="38" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">AX650N / AX8850 AXNeutron 硬件架构（支持 vNPU 虚拟化）</text>
  <rect x="392" y="52" width="496" height="32" rx="5" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.1"/>
  <text x="640" y="72" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">硬件虚拟化调度层 (vNPU Partitioning)：多模型并发与 PCIe AXCL 卸载</text>
  <rect x="392" y="96" width="154" height="94" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="469" y="119" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">MAU (矩阵加速 EU)</text>
  <text x="469" y="139" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">混合精度 GEMM / Conv</text>
  <text x="469" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">AX650N: 18T INT8 / 72T INT4</text>
  <text x="469" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">AX8850: ~24T INT8</text>
  <rect x="563" y="96" width="154" height="94" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="640" y="119" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">VNP (向量/神经 EU)</text>
  <text x="640" y="139" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">非卷积 / Transformer 算子</text>
  <text x="640" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">大维度 Softmax / LayerNorm</text>
  <text x="640" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">GeLU / 逐元素融合</text>
  <rect x="734" y="96" width="154" height="94" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="811" y="119" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">DMA &amp; 重排 EU</text>
  <text x="811" y="139" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">张量布局重排 / 解压</text>
  <text x="811" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">64-bit LPDDR4x-4266</text>
  <text x="811" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">理论带宽 ~34.1 GB/s</text>
  <rect x="392" y="204" width="496" height="44" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.3"/>
  <text x="640" y="223" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">片上共享内存 (OCM) + CMM 连续权重池 + IVE 视觉子系统</text>
  <text x="640" y="239" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">通过 W4A16 压低权重读取量，逼近 LPDDR4x 带宽物理上限</text>
  <line x1="175" y1="90" x2="175" y2="100" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e4)"/>
  <line x1="175" y1="146" x2="175" y2="156" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e4)"/>
  <line x1="175" y1="198" x2="175" y2="208" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e4)"/>
  <line x1="320" y1="228" x2="372" y2="150" stroke="#8b5cf6" stroke-width="1.5" marker-end="url(#arr-e4-p)"/>
</svg>
</div>

### 5.2 端侧 LLM 实测吞吐与内存带宽天花板验证

公开实测数据显示，在 AX650N / AX8850 上通过 `ax-llm` 运行 Qwen2.5 系列模型时，解码速率分别为：**Qwen2.5-0.5B（W8A16）约 25 ~ 30+ tokens/s**、**Qwen2.5-1.5B（W4A16，内存占用 2.3~2.8 GB）约 12 ~ 17+ tokens/s**、**Qwen2.5-3B 约 10 tokens/s 量级**。

从 Roofline 模型可以定量验证其物理瓶颈：64-bit LPDDR4x-4266 的理论峰值带宽为 $64 / 8 \times 4.266 \approx 34.1\text{ GB/s}$，扣除协议与刷新开销后的有效带宽约 $22 \sim 24\text{ GB/s}$。自回归解码每生成 1 个 Token 均需完整读取一次模型权重（1.5B 模型在 W4A16 下权重约 0.9~1.0 GB，加上 KV-Cache 读写），带宽天花板约为 $24 / 1.1 \approx 21\text{ tokens/s}$。实测 12~17+ tokens/s 说明 **AXNeutron 的 W4A16 硬件反量化与 OCM 调度已将有效带宽利用率推至物理上限的 60%–80%**；这也印证了在端侧 LLM 选型中，**支持原生 W4A16 与高 LPDDR 带宽比单纯追求标称 INT8 TOPS 更具决定性**。

## 6. 芯原 VeriSilicon（VIP8000 / VIP9000）：GPU 血缘与可编程 Shader 异构 IP 分析

在第三方商业 NPU IP 授权市场中，芯原（VeriSilicon / Vivante）的 **VIP8000 / VIP9000** 系列是落地最广泛的商用架构之一，被 NXP（i.MX8M Plus）、Amlogic（A311D / S905D3）、平头哥（TH1520）等众多 SoC 厂商直接采购集成。其架构最大特色在于**从移动 GPU（Vivante GC 系列）演化而来，天然保留了可编程 Shader 核作为非标算子兜底引擎**。

### 6.1 硬件微架构：NN + TP + PPU/SH 三引擎协同

VIP8000 / VIP9000 的硬件内部由三类核心执行单元与片上 SRAM 互联网络构成（见下图）：

1. **NN（Neural Network Engine）**：专用密集神经网络引擎，针对 $1 \times 1$、$N \times 1$、$1 \times N$ 与 Depthwise 卷积及矩阵乘法高度优化，支持 INT8 / INT16 / FP16 / BF16，并内置**硬件稀疏加速（Zero-Skipping 与权重压缩）**以提升有效 TOPS/W。
2. **TP（Tensor Processing / Tensor Fabric）**：高吞吐张量数据通路与变换织网，负责在片上 SRAM 与计算引擎之间高效调度多维张量，缓解外部 DDR 访存压力。
3. **PPU / SH（Parallel Processing Unit / Programmable Shader Core）**：继承自 Vivante GPU 的 **128-bit 可编程向量处理单元**，配备**增强视觉指令集（EVIS）**，原生兼容 **OpenCL** 与 **OpenVX** 编程模型。凡是 `NN` 固定引擎无法表达的自定义层、复杂后处理、传统 CV 算子或 Transformer 归约操作，均可直接编译为 PPU/SH Shader 在 NPU 内部执行，无需频繁退回主 CPU。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 274" width="920" height="274" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e6" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e6-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="276" height="242" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="152" y="38" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">芯原软件栈与开源生态</text>
  <rect x="28" y="54" width="248" height="42" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="152" y="73" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Acuity SDK（离线量化编译）</text>
  <text x="152" y="88" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">ONNX / TF → NBG (Network Binary Graph)</text>
  <rect x="28" y="108" width="248" height="44" rx="5" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.2"/>
  <text x="152" y="128" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">VeriSilicon/TIM-VX（GitHub 开源）</text>
  <text x="152" y="144" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">对接 TFLite / NNAPI / TVM / MLIR</text>
  <rect x="28" y="164" width="248" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.1"/>
  <text x="152" y="186" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">Vivante OpenVX / OpenCL 驱动栈</text>
  <rect x="28" y="210" width="248" height="34" rx="5" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1" stroke-dasharray="4 2"/>
  <text x="152" y="231" text-anchor="middle" font-size="9.5" font-weight="600" fill="#d97706">社区开源探索：etnaviv / Mesa (同源命令流)</text>
  <rect x="328" y="16" width="578" height="242" rx="8" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="617" y="38" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">Vivante VIP8000 / VIP9000 NPU IP 硬件微架构</text>
  <rect x="346" y="54" width="542" height="34" rx="5" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.1"/>
  <text x="617" y="75" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">Command Front-End (FE)：解析 Vivante 命令缓冲区并分发至三类异构引擎</text>
  <rect x="346" y="102" width="172" height="92" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="432" y="124" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">NN 引擎 (Neural Net)</text>
  <text x="432" y="143" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Conv / DWConv / GEMM</text>
  <text x="432" y="160" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">INT8/INT16/FP16/BF16</text>
  <text x="432" y="176" text-anchor="middle" font-size="9" fill="#3b82f6">硬件零值跳过 &amp; 权重压缩</text>
  <rect x="531" y="102" width="166" height="92" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <text x="614" y="124" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">TP (Tensor Fabric)</text>
  <text x="614" y="143" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">高吞吐张量搬运织网</text>
  <text x="614" y="160" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">张量切片 / 布局变换</text>
  <text x="614" y="176" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">片上数据复用调度</text>
  <rect x="710" y="102" width="178" height="92" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="799" y="124" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">PPU / SH (Shader 核)</text>
  <text x="799" y="143" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">128-bit 可编程向量引擎</text>
  <text x="799" y="160" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">EVIS 视觉指令集</text>
  <text x="799" y="176" text-anchor="middle" font-size="9" fill="#8b5cf6">OpenCL / OpenVX 自定义算子</text>
  <rect x="346" y="206" width="542" height="38" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="617" y="229" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">VIP-SRAM（片上共享缓存）+ AXI 系统总线（零拷贝 NBG 执行）</text>
  <line x1="152" y1="96" x2="152" y2="106" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e6)"/>
  <line x1="152" y1="152" x2="152" y2="162" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e6)"/>
  <line x1="276" y1="130" x2="344" y2="71" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-e6-b)"/>
</svg>
</div>

### 6.2 工具链生态与决策特征

- **软件栈**：离线使用闭源 **Acuity SDK** 完成量化与编译（输出 NBG 二进制图）；运行时接口层 **[`VeriSilicon/TIM-VX`](https://github.com/VeriSilicon/TIM-VX)** 在 GitHub 开源，统一承接 TFLite、Android NNAPI、PyTorch、TVM 与 MLIR。由于 Vivante GPU 与 NPU 共享底层寄存器与命令流血缘，开源社区的 `etnaviv`（Linux/Mesa）也为部分 VIP 核心提供了开源驱动探索基础。
- **核心取舍**：相比 NVDLA 这种纯固定状态机，VIP9000 通过内置 **PPU/SH 可编程 Shader** 较好地解决了"长尾自定义算子无需回退主 CPU"的痛点，非常适合需要**快速采购成熟 NPU IP 集成进自研 SoC** 的芯片厂商；其短板在于传统 GPU 风格的 OpenCL/OpenVX 编程栈较重，在超大参数量 LLM 的 W4A16 极致带宽压榨上不如专为大模型设计的混合精度 NPU。

## 7. 华为昇腾 DaVinci（Ascend AI Core）：三引擎异步宏 ISA 与 Ascend C 分析

华为昇腾（Ascend 310 / 310B / 910 系列）所采用的 **DaVinci 架构（AI Core）**，是当前工业界**可编程宏指令 ISA + 显式多级存储 + 异步多队列流水线**的最高工程实现范本（新一代架构中进一步支持将 AI Core 解耦为独立的 `AIC` 矩阵核与 `AIV` 向量核）。

### 7.1 三大计算单元、显式多级存储与三路 MTE 搬运引擎

DaVinci AI Core 的硬件结构高度规整，明确划分为计算、存储与搬运三个正交平面（见下图）：

1. **三大并发计算单元**：
   - **Cube 单元（矩阵引擎）**：脉动阵列核心，典型规模为 $16 \times 16 \times 16$，单周期完成 4096 次 FP16 MAC 或 8192 次 INT8 MAC，专攻密集 GEMM 与卷积；
   - **Vector 单元（向量引擎）**：典型宽度达 **2048-bit**，支持 FP32 / FP16 / INT32 / INT8，覆盖全部逐元素激活、池化、Softmax/LayerNorm 归约以及 NMS/ROI 等复杂算子；
   - **Scalar 单元（标量控制核）**：类嵌入式 RISC 控制器，负责指令发射、循环控制、分支判断与内存地址计算，并向 Cube、Vector 与 MTE 队列派发异步宏指令。
2. **显式软件管理的片上存储层级**：
   - **L1 Buffer**（约 1 MB）：片上通用大容量暂存区，支持 `Img2Col` 等片上数据转换；
   - **L0A / L0B / L0C**（各约 64 KB）：Cube 专用贴近存储，分别供给左矩阵、右矩阵并承接高精度累加输出；
   - **Unified Buffer（UB，约 256 KB）**：Vector 与 Scalar 专用的高速暂存区。
3. **三路专用数据搬运引擎（MTE1 / MTE2 / MTE3）**：
   - **MTE1**：负责 `L1 Buffer → L0A / L0B` 的片内搬运；
   - **MTE2**：负责 `Global Memory (HBM/DDR/L2) → L1 / UB` 的输入搬运，支持搬运途中的 **On-the-fly 格式转换、填充与转置**；
   - **MTE3**：负责 `UB / L0C → Global Memory` 的结果写回。

硬件内部为 Cube、Vector 与各路 MTE 维护**独立的异步指令队列**，并通过硬件事件同步原语（Event Synchronization）确保依赖正确性，从而将全局访存延迟完全隐藏在矩阵与向量计算周期之内。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 310" width="920" height="310" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e7" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-e7-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-e7-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="892" height="224" rx="10" fill="rgba(59,130,246,0.03)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="460" y="34" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">华为昇腾 DaVinci AI Core（三计算单元 + 显式多级片上存储 + 三路 MTE 异步队列）</text>
  <rect x="28" y="46" width="864" height="34" rx="5" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1.2"/>
  <text x="460" y="67" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">Scalar 标量控制核（取指 / 循环 / 地址计算）→ 向 Cube / Vector / MTE 三异步队列派发宏指令（Event 同步）</text>
  <rect x="28" y="94" width="128" height="128" rx="6" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.2"/>
  <text x="92" y="116" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">MTE2 (输入搬运)</text>
  <text x="92" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">GM → L1 / UB</text>
  <text x="92" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">On-the-fly 格式转换</text>
  <text x="92" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">Padding / Transpose</text>
  <text x="92" y="196" text-anchor="middle" font-size="9" font-weight="600" fill="#10b981">Ascend C: CopyIn</text>
  <rect x="184" y="94" width="120" height="58" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="244" y="117" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">L1 Buffer</text>
  <text x="244" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">~1 MB (Img2Col)</text>
  <rect x="330" y="94" width="104" height="58" rx="5" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="382" y="115" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">MTE1 → L0A/B</text>
  <text x="382" y="134" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">各 64 KB 矩阵缓存</text>
  <rect x="460" y="94" width="144" height="58" rx="6" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="532" y="116" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">Cube (16×16×16)</text>
  <text x="532" y="134" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">4096 FP16 / 8192 INT8</text>
  <rect x="630" y="94" width="102" height="58" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="681" y="117" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">L0C Buffer</text>
  <text x="681" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">高精度累加输出</text>
  <rect x="184" y="166" width="250" height="56" rx="5" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="309" y="189" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">Unified Buffer (UB, ~256 KB)</text>
  <text x="309" y="207" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Vector &amp; Scalar 专用高速暂存（TQue 乒乓缓冲）</text>
  <rect x="460" y="166" width="272" height="56" rx="6" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="596" y="189" text-anchor="middle" font-size="11.5" font-weight="700" fill="#8b5cf6">Vector Unit (2048-bit 宽向量 ISA)</text>
  <text x="596" y="207" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">激活 / Softmax / RMSNorm / RoPE / 自定义算子</text>
  <rect x="764" y="94" width="128" height="128" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="828" y="116" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">MTE3 (输出写回)</text>
  <text x="828" y="136" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">UB / L0C → GM</text>
  <text x="828" y="156" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">异步写回全局内存</text>
  <text x="828" y="172" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">与下一拍计算重叠</text>
  <text x="828" y="196" text-anchor="middle" font-size="9" font-weight="600" fill="#d97706">Ascend C: CopyOut</text>
  <rect x="14" y="252" width="892" height="44" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="460" y="279" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Global Memory (HBM / LPDDR / L2 Cache) — CANN / Ascend C 运行时调度</text>
  <line x1="156" y1="123" x2="182" y2="123" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-e7-g)"/>
  <line x1="156" y1="194" x2="182" y2="194" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-e7-g)"/>
  <line x1="304" y1="123" x2="328" y2="123" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-e7-b)"/>
  <line x1="434" y1="123" x2="458" y2="123" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-e7-b)"/>
  <line x1="604" y1="123" x2="628" y2="123" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-e7-b)"/>
  <line x1="732" y1="123" x2="762" y2="123" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e7)"/>
  <line x1="434" y1="194" x2="458" y2="194" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e7)"/>
  <line x1="732" y1="194" x2="762" y2="194" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-e7)"/>
  <line x1="92" y1="252" x2="92" y2="224" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-e7-g)"/>
  <line x1="828" y1="222" x2="828" y2="250" stroke="#d97706" stroke-width="1.4" marker-end="url(#arr-e7)"/>
</svg>
</div>

### 7.2 Ascend C 三级流水编程模型

与 NVDLA 只能配置固定寄存器不同，华为通过 **Ascend C**（C/C++ 扩展）向开发者直接开放了 DaVinci 的显式存储与异步队列编程能力。开发者按 **`CopyIn (MTE2) → Compute (Cube/Vector) → CopyOut (MTE3)`** 三阶段组织算子，并借助 `TQue` 队列与 `LocalTensor` 实现自动双缓冲（Double Buffering）：

```cpp
// Ascend C 矢量算子三级流水线结构示意（映射到 MTE2 / Vector / MTE3 异步队列）
class KernelCustomOp {
public:
    __aicore__ inline void Process() {
        for (int32_t i = 0; i < tileNum; i++) {
            CopyIn(i);    // 驱动 MTE2 将第 i 块数据从 GM 搬入 UB (inQueueX)
            Compute(i);   // 驱动 Vector 单元在 UB 内执行向量计算并入队 outQueueY
            CopyOut(i);   // 驱动 MTE3 将结果从 UB 异步写回 GM
        }
    }
private:
    __aicore__ inline void CopyIn(int32_t idx) {
        LocalTensor<half> xLocal = inQueueX.AllocTensor<half>();
        DataCopy(xLocal, xGm[idx * tileLen], tileLen);   // MTE2 异步搬运
        inQueueX.EnQue(xLocal);
    }
    __aicore__ inline void Compute(int32_t idx) {
        LocalTensor<half> xLocal = inQueueX.DeQue<half>();
        LocalTensor<half> yLocal = outQueueY.AllocTensor<half>();
        // 调用 2048-bit Vector ISA 原语（如 Mul / Exp / ReduceSum）
        VecComputeKernel(yLocal, xLocal, tileLen);
        outQueueY.EnQue<half>(yLocal);
        inQueueX.FreeTensor(xLocal);
    }
    __aicore__ inline void CopyOut(int32_t idx) {
        LocalTensor<half> yLocal = outQueueY.DeQue<half>();
        DataCopy(yGm[idx * tileLen], yLocal, tileLen);   // MTE3 异步写回
        outQueueY.FreeTensor(yLocal);
    }
};
```

这套设计代表了当前 NPU 架构可编程性的工程上限，但其背后需要数百人年级别的 CANN 编译器、图优化引擎与算子库持续投入，并非中小芯片团队可直接复刻的路线。

## 8. 超低功耗下界锚点（Arm Ethos-U85）与 Transformer 执行对比

在 DaVinci 的另一端，**Arm Ethos-U85** 代表了超低功耗 MicroNPU 的极致 PPA 下界：规模可配（128–2048 MACs），紧密绑定 **TOSA** 标准算子集与开源 `Vela` 编译器，刻意不引入独立的重型 Vector ISA 队列，而是依靠精简命令流、硬件权重压缩与紧耦合 Host CPU 协同，在极小硅片面积下支持轻量视觉与微型 Transformer。

将上述六类代表性架构置于同一段 Transformer 典型序列（`QKᵀ → Softmax → PV → RMSNorm`）下对比，其控制流与片外访存开销差异一目了然：

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 264" width="920" height="264" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-e5" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="892" height="72" rx="6" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="26" y="34" font-size="11" font-weight="600" fill="#3b82f6">A. NVDLA / Rockchip RKNPU（固定管线 + 无硬件重排/归约）</text>
  <rect x="26" y="42" width="124" height="32" rx="4" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1"/>
  <text x="88" y="62" text-anchor="middle" font-size="9.5" font-weight="600" fill="#3b82f6">NPU: QKᵀ (regcmd)</text>
  <rect x="172" y="42" width="146" height="32" rx="4" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-width="1"/>
  <text x="245" y="62" text-anchor="middle" font-size="9.5" font-weight="600" fill="#ef4444">CPU: 解包+Softmax+重排</text>
  <rect x="340" y="42" width="124" height="32" rx="4" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1"/>
  <text x="402" y="62" text-anchor="middle" font-size="9.5" font-weight="600" fill="#3b82f6">NPU: PV (regcmd)</text>
  <rect x="486" y="42" width="136" height="32" rx="4" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-width="1"/>
  <text x="554" y="62" text-anchor="middle" font-size="9.5" font-weight="600" fill="#ef4444">CPU: RMSNorm+Clean</text>
  <text x="764" y="62" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">频繁 DRAM 往返与 D-Cache 同步</text>
  <line x1="150" y1="58" x2="170" y2="58" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <line x1="318" y1="58" x2="338" y2="58" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <line x1="464" y1="58" x2="484" y2="58" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <rect x="14" y="96" width="892" height="72" rx="6" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.2"/>
  <text x="26" y="116" font-size="11" font-weight="600" fill="#10b981">B. 嘉楠 K230（KPU + stackvm + RVV 1.0）与 芯原 VIP9000（NN + PPU/SH Shader）</text>
  <rect x="26" y="124" width="124" height="32" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="88" y="144" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">KPU/NN: QKᵀ</text>
  <rect x="172" y="124" width="154" height="32" rx="4" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="249" y="144" text-anchor="middle" font-size="9.5" font-weight="600" fill="#8b5cf6">RVV / Shader: Softmax</text>
  <rect x="348" y="124" width="124" height="32" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="410" y="144" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">KPU/NN: PV</text>
  <rect x="494" y="124" width="154" height="32" rx="4" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="571" y="144" text-anchor="middle" font-size="9.5" font-weight="600" fill="#8b5cf6">RVV / Shader: Norm</text>
  <text x="776" y="144" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">向量/Shader 接管归约，免主核标量瓶颈</text>
  <line x1="150" y1="140" x2="170" y2="140" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <line x1="326" y1="140" x2="346" y2="140" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <line x1="472" y1="140" x2="492" y2="140" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-e5)"/>
  <rect x="14" y="178" width="892" height="72" rx="6" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="26" y="198" font-size="11" font-weight="600" fill="#8b5cf6">C. 爱芯 AXNeutron / 华为 DaVinci（核内多 EU + 共享 OCM/UB 片上闭环）</text>
  <rect x="26" y="206" width="600" height="32" rx="5" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="326" y="226" text-anchor="middle" font-size="10" font-weight="600" fill="#8b5cf6">片上 SRAM 闭环：MAU/Cube (QKᵀ) → VNP/Vec (Softmax) → MAU/Cube (PV) → VNP/Vec (RMSNorm)</text>
  <text x="764" y="226" text-anchor="middle" font-size="9.5" fill="#10b981">最小化 CPU 干预与片外带宽占用</text>
</svg>
</div>

## 9. 综合决策矩阵：芯片选型、商业 IP 采购与自研架构建议

### 9.1 七大架构全景对照表

| 维度                | 标准 NVDLA      | Rockchip RK3588/3576 | 嘉楠 K230                  | 芯原 VIP8000/9000         | 爱芯 AX650N/AX8850      | 华为 DaVinci                | Arm Ethos-U85       |
| :------------------ | :-------------- | :------------------- | :------------------------- | :------------------------ | :---------------------- | :-------------------------- | :------------------ |
| **控制与 ISA 形态** | CSB 寄存器直写  | `PC` + 64b `regcmd`  | KPU + `stackvm` + RVV      | FE 命令流 + OpenCL/EVIS   | 私有异构指令 + `vNPU`   | Cube/Vec/MTE 三队列 ISA     | 精简命令流（TOSA）  |
| **算力与规模**      | 64–1024 MAC     | 6 TOPS (INT8)        | 等效 6 TOPS                | 可裁剪商业 IP             | 18–24T INT8 / 72T INT4  | 边缘至数据中心可扩展        | 128–2048 MAC        |
| **原生量化精度**    | INT8/INT16/FP16 | INT8 / FP16          | INT8 / INT16               | INT8/16/FP16/BF16+稀疏    | **INT4/INT8/W4A16/FP8** | INT8 / FP16 / BF16          | INT8 / INT16        |
| **片上缓冲结构**    | CBUF            | 384 KB CBUF/核       | 片上 SRAM                  | VIP-SRAM + TP 织网        | OCM + CMM 权重池        | L1(1M)+UB(256K)+L0          | 受限 SRAM + 压缩    |
| **非标/归约算子**   | 回退 Host CPU   | 回退 Host CPU        | **C908 RVV 1.0**           | **128b PPU/SH Shader**    | **核内 VNP + 重排 EU**  | **2048b Vector + Ascend C** | 轻量化融合/回退 CPU |
| **开源与生态**      | RTL/驱动全开源  | `rocket`/Mesa/`ggml` | `nncase`主框架开源/KPU闭源 | `TIM-VX` 开源 / `etnaviv` | `Pulsar2`闭源 / HF 开放 | CANN 闭源 / Ascend C        | `Vela` 开源         |

### 9.2 面向产品落地的芯片选型与商业 IP 采购建议

1. **端侧 LLM / VLM / 多模态产品优先**：首选 **爱芯 AX650N / AX8850**（或算力更高档位的 **华为昇腾 310B / 310P**）。AX8850 凭借原生 W4A16、64-bit LPDDR4x 高带宽、`vNPU` 多模型隔离与 HuggingFace 现成的 `ax-llm` 生态，在 1.5B–7B 端侧模型上综合性价比突出；若项目需要强自定义算子开发能力（如复杂工业/科学计算算子融合）且具备一定研发人力，**昇腾 + Ascend C** 提供最完整的显式片上编程控制力。
2. **Linux 主线化、开源自主可控与通用视觉 SoC 优先**：首选 **Rockchip RK3588**（主线 `accel/rocket` + Mesa `Teflon` + `ggml-rocket` 已完全开源可控）；若偏重编译主框架/虚拟机二次开发与 RISC-V RVV 1.0 低功耗 AIoT，则可选 **嘉楠 K230**（注意其 KPU 底层后端闭源，自定义算子主要在 `stackvm`/RVV 侧扩展）。
3. **自研 SoC 采购商业 NPU IP 优先**：若团队计划快速流片而不自研 NPU，**芯原 VIP9000**（面向带视觉/多算子的中高端 SoC，内置 PPU/SH OpenCL Shader 兜底长尾算子）与 **Arm Ethos-U85**（面向极低功耗 MCU/微边缘 SoC）是目前最成熟的两类商业授权 IP。

### 9.3 面向自研 NPU 芯片/IP 的架构与 ISA 路线建议

若决策目标是**自研 NPU 硬件与工具链**，应以**编译器团队可持续投入规模**作为首要约束：

- **中小团队（编译器投入 < 10 人年，聚焦 CNN + 轻量 ViT）**：推荐 **"NVDLA 衍生管线 + `PC` 命令流 + 局部硬化扩展"**（在 Rockchip 路线基础上务必保留硬件转置/重排 DMA、`SDP` 流式归约旁路与 W4A16 硬件反量化），以最小控制面积获得极高能效。
- **中型团队（编译器投入 10–30 人年，兼顾算子长尾灵活性）**：推荐 **嘉楠 K230 路线（专用张量阵列 + 标准 RISC-V RVV 向量核 + `stackvm`/MLIR 图切分）** 或 **芯原轻量 Shader 路线**。借助 LLVM 成熟的 RVV 后端接管全部归约与动态索引算子，避免陷入私有 VPU 编译器的长期维护泥潭。
- **大型团队（编译器投入 > 50 人年，面向高算力大模型多代演进）**：建议采用 **华为 DaVinci / 爱芯 AXNeutron 路线（Cube/MAU + 可编程 Vector/VNP + MTE 异步多队列宏 ISA + 显式共享 SRAM）**，配套类似 Ascend C 的显式流水编程模型，为未来 3–5 年的算法架构演进预留充分的硬件可编程空间。
