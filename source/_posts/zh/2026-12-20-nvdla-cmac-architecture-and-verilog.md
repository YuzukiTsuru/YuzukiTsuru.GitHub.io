---
title: NVDLA 卷积乘加阵列（CMAC）微架构解析与 Verilog RTL 实现
date: 2026-12-20 11:30:00
tags: [NVDLA, CMAC, Verilog, RTL, NPU, 硬件架构]
mathjax: true
---

在深度学习加速器体系结构中，卷积与矩阵乘法占据了绝大部分算术计算量。作为 NVDLA（NVIDIA Deep Learning Accelerator）卷积计算管线的核心算术引擎，卷积乘加阵列（Convolution Multiply-Accumulate Array, `CMAC`）承担着单周期大规模向量点积运算的任务。本文从 MAC 与 TOPS 的基本度量出发，结合结构图与时序图，系统分析 NVDLA `CMAC` 的物理切分、二维并行模型、单核微架构与 MAC 利用率评估方法，并给出一套完整、可综合的 Verilog RTL 实现与仿真测试激励。

## 1. MAC 概念界定与 TOPS 算力换算

MAC（Multiply-Accumulate，乘累加）是神经网络加速器的基本算术操作，对应一次乘法与一次累加的复合运算：

```c
acc = acc + a * b;
```

卷积（Conv）、全连接（FC）、通用矩阵乘法（GEMM）及注意力机制中的矩阵点积，在底层均可归约于大量的乘累加序列。在工程与文献语境中，"MACs" 存在两种不同含义，需加以区分：

- **硬件阵列规模（Hardware MACs）**：指芯片物理集成的并行乘加器数量，决定硬件在单个时钟周期内可同时执行的乘累加次数上限。
- **模型计算量（Model MACs）**：指执行一次完整前向推理所需的乘累加总次数（常以 GMACs 计），属于算法与模型本身的固有属性。由于 1 次 MAC 包含 1 次乘法与 1 次加法，通常记为 **2 OPs（或 2 FLOPs）**，即 $1\text{ GMAC} = 2\text{ GOPs}$。

设 `CMAC` 阵列的输入通道原子并行度为 $C_{\text{atom}}$（`ATOMIC_C`）、输出卷积核原子并行度为 $K_{\text{atom}}$（`ATOMIC_K`），则硬件总并行乘加单元数为 $N_{\text{MAC}} = C_{\text{atom}} \times K_{\text{atom}}$。在工作主频 $f$（单位 Hz，$f_{\text{GHz}} = f / 10^9$）下，理论峰值算力（TOPS，Tera Operations Per Second）满足：

$$\text{TOPS}_{\text{peak}} = \frac{2 \times N_{\text{MAC}} \times f}{10^{12}} = \frac{2 \times C_{\text{atom}} \times K_{\text{atom}} \times f_{\text{GHz}}}{1000}$$

据此可得一项基准换算关系：在 1 GHz 主频下，每 500 个 int8 MAC 单元对应 1 TOPS 峰值算力（512 MAC @ 1 GHz = 1.024 TOPS）。单帧推理耗时则由模型计算量、硬件峰值吞吐与实际 MAC 利用率 $\eta_{\text{MAC}}$ 共同决定，其关系如下图所示。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 276" width="920" height="276" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m0" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-m0-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="336" height="248" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="182" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">单个 MAC 单元数据通路（1 MAC = 2 OPs）</text>
  <rect x="34" y="62" width="66" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="67" y="83" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">特征 a</text>
  <rect x="34" y="130" width="66" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="67" y="151" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">权重 b</text>
  <circle cx="154" cy="113" r="22" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.4"/>
  <text x="154" y="119" text-anchor="middle" font-size="17" font-weight="700" fill="#10b981">×</text>
  <text x="154" y="150" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">MUL (1 OP)</text>
  <circle cx="242" cy="113" r="22" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1.4"/>
  <text x="242" y="120" text-anchor="middle" font-size="17" font-weight="700" fill="#d97706">+</text>
  <text x="242" y="150" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">ADD (1 OP)</text>
  <rect x="284" y="94" width="52" height="38" rx="5" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#d97706" stroke-width="1.2"/>
  <text x="310" y="117" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">acc</text>
  <path d="M 100 79 L 122 79 L 136 99" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m0)"/>
  <path d="M 100 147 L 122 147 L 136 127" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m0)"/>
  <line x1="176" y1="113" x2="218" y2="113" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m0)"/>
  <line x1="264" y1="113" x2="282" y2="113" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m0)"/>
  <path d="M 310 132 L 310 182 L 242 182 L 242 137" fill="none" stroke="#d97706" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-m0)"/>
  <text x="276" y="196" text-anchor="middle" font-size="9.5" fill="#d97706">累加反馈路径</text>
  <rect x="34" y="210" width="302" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="185" y="232" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">1 MAC / Cycle = 2 OPs / Cycle (INT8)</text>
  <rect x="374" y="14" width="532" height="248" rx="8" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1.3"/>
  <text x="640" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">硬件 MAC 规模、峰值 TOPS 与单帧推理耗时关系</text>
  <rect x="394" y="54" width="142" height="56" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="465" y="77" text-anchor="middle" font-size="11" font-weight="600" fill="#3b82f6">硬件 MAC 规模</text>
  <text x="465" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">N_MAC = C_atom × K_atom</text>
  <text x="556" y="88" text-anchor="middle" font-size="15" font-weight="700" fill="var(--endspace-text-secondary, #4b5563)">×</text>
  <rect x="576" y="54" width="124" height="56" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="638" y="77" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">2 × 主频 f</text>
  <text x="638" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">2 OPs / MAC</text>
  <line x1="700" y1="82" x2="736" y2="82" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-m0-g)"/>
  <rect x="740" y="54" width="148" height="56" rx="6" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.4"/>
  <text x="814" y="77" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">理论峰值 TOPS</text>
  <text x="814" y="96" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">1 GHz: 500 MAC = 1 TOPS</text>
  <rect x="394" y="134" width="494" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.2"/>
  <text x="641" y="155" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">有效算力 TOPS_eff = TOPS_peak × η_MAC</text>
  <text x="641" y="172" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">η_MAC 受通道对齐、DRAM 带宽瓶颈与控制调度开销共同约束</text>
  <rect x="394" y="198" width="494" height="46" rx="6" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="641" y="219" text-anchor="middle" font-size="11" font-weight="600" fill="#3b82f6">单帧推理耗时 t ≈ Model_MACs / (N_MAC × f × η_MAC)</text>
  <text x="641" y="236" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">例：4.3 GMACs 模型在 512 MAC @ 1 GHz（η_MAC = 50%）下耗时约 16.8 ms</text>
</svg>
</div>

常见 NVDLA 阵列配置在不同主频下的理论峰值算力对照如下表所示：

| 典型 NVDLA 配置      | $C_{\text{atom}}$ | $K_{\text{atom}}$ | 总 MAC 数 ($N_{\text{MAC}}$) | 500 MHz (TOPS) | 800 MHz (TOPS) | 1 GHz (TOPS) |
| :------------------- | :---------------: | :---------------: | :--------------------------: | :------------: | :------------: | :----------: |
| `nv_small`（轻量级） |         8         |         8         |              64              |     0.064      |     0.102      |    0.128     |
| 嵌入式常见配置       |        16         |        16         |             256              |     0.256      |     0.410      |    0.512     |
| 1 TOPS 级配置        |        32         |        16         |             512              |     0.512      |     0.819      |    1.024     |
| `nv_full`（高性能）  |        64         |        16         |             1024             |     1.024      |     1.638      |    2.048     |

在支持多精度的实现中，切换至 `INT16` 或 `FP16` 模式时单周期有效 MAC 数通常减半，同等主频下的峰值 TOPS 亦随之折半。

## 2. CMAC 在 NVDLA 中的定位与对称物理切分

在 NVDLA 的卷积计算管线 `CDMA → CBUF → CSC → CMAC → CACC → SDP` 中，各功能模块职责边界清晰：`CDMA` 负责片外 DRAM 与片上共享缓存 `CBUF` 之间的数据搬运；`CSC`（Convolution Sequence Controller）依据卷积步长、填充与感受野窗口按拍发射特征切片与权重；**`CMAC` 作为纯算术执行单元**，仅负责单周期内的大规模向量内积运算，不包含大容量存储，也不维护跨像素或跨通道组的累加状态；多周期高位宽累加交由下游的 `CACC` 完成，最终由 `SDP` 执行偏置叠加、激活与重定量化。

在 NVDLA 开源 RTL（`vmod/nvdla/cmac/`）中，`CMAC` 在顶层被逻辑与物理地均分为两个完全对称的半阵列：**`CMAC_A`** 与 **`CMAC_B`**，各自承担 $K_{\text{atom}} / 2$ 个输出通道的计算任务。该切分主要面向芯片后端物理设计（Floorplan 与布局布线）：将高密度的乘加阵列镜像分布于 `CACC` 两侧，可有效缩短特征广播总线与部分和汇入总线的走线长度，缓解局部布线拥塞并改善全局时钟树平衡。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 336" width="920" height="336" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-m1-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-m1-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="42" width="124" height="248" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="76" y="128" text-anchor="middle" font-size="14" font-weight="600" fill="#3b82f6">CSC</text>
  <text x="76" y="148" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">滑窗序列控制器</text>
  <rect x="26" y="170" width="100" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="76" y="192" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">sc2mac_dat_*</text>
  <rect x="26" y="216" width="100" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="76" y="238" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">sc2mac_wt_*</text>
  <rect x="174" y="14" width="566" height="196" rx="10" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="188" y="34" font-size="12" font-weight="600" fill="#3b82f6">NV_NVDLA_cmac (CMAC_A：承担前 K_atom / 2 个输出卷积核)</text>
  <rect x="190" y="48" width="96" height="146" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.3"/>
  <text x="238" y="108" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE</text>
  <text x="238" y="126" text-anchor="middle" font-size="11.5" font-weight="600" fill="#6366f1">rt_in</text>
  <text x="238" y="144" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">输入重定时打拍</text>
  <rect x="312" y="48" width="280" height="146" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="67" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">并行 MAC Cell 阵列（K_atom / 2 路）</text>
  <rect x="326" y="78" width="252" height="28" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="96" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE_mac [0]  (C_atom 路点积)</text>
  <rect x="326" y="112" width="252" height="28" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="130" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE_mac [1]  (C_atom 路点积)</text>
  <text x="452" y="154" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="326" y="160" width="252" height="28" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="178" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE_mac [K/2 - 1]  (C_atom 路点积)</text>
  <rect x="618" y="48" width="106" height="146" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.3"/>
  <text x="671" y="108" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CMAC_CORE</text>
  <text x="671" y="126" text-anchor="middle" font-size="11.5" font-weight="600" fill="#6366f1">rt_out</text>
  <text x="671" y="144" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">输出重定时打拍</text>
  <rect x="174" y="226" width="566" height="64" rx="10" fill="rgba(245,158,11,0.06)" stroke="#d97706" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="188" y="248" font-size="12" font-weight="600" fill="#d97706">NV_NVDLA_cmac (CMAC_B：对称镜像，承担后 K_atom / 2 个输出卷积核)</text>
  <text x="457" y="272" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">内部结构与 CMAC_A 完全一致：rt_in → K_atom/2 × CMAC_CORE_mac → rt_out</text>
  <rect x="328" y="300" width="260" height="28" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="458" y="318" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">CMAC_reg (CSB 配置接口 / Ping-Pong 寄存器组)</text>
  <rect x="778" y="42" width="128" height="248" rx="8" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.4"/>
  <text x="842" y="136" text-anchor="middle" font-size="14" font-weight="600" fill="#10b981">CACC</text>
  <text x="842" y="156" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">卷积累加器</text>
  <text x="842" y="176" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">跨周期 32-bit 累加</text>
  <text x="842" y="192" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">mac2accu_pd[k]</text>
  <line x1="138" y1="120" x2="188" y2="120" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-m1-b)"/>
  <line x1="138" y1="258" x2="172" y2="258" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-m1-b)"/>
  <line x1="286" y1="120" x2="310" y2="120" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m1)"/>
  <line x1="592" y1="120" x2="616" y2="120" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m1)"/>
  <line x1="724" y1="120" x2="776" y2="120" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-m1-g)"/>
  <line x1="740" y1="258" x2="776" y2="258" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-m1-g)"/>
</svg>
</div>

## 3. 二维空间并行模型（`ATOMIC_C × ATOMIC_K`）

`CMAC` 的数据复用采用**输入广播—权重驻留（Weight Stationary with Broadcast Input）**模式。以 $C_{\text{atom}} = 16, K_{\text{atom}} = 16$ 配置为例：在每个有效时钟周期，上游 `CSC` 发射 1 组长度为 16 的输入特征原子向量 $\mathbf{x}[t]$，该向量被广播至全部 16 个 MAC Cell；每个 Cell 内部预先驻留对应输出卷积核的 16 字节权重 $\mathbf{w}_k$。由此，16 个 Cell 同步完成各自通道的向量内积，单周期并行产出 16 路输出通道的部分和 $p_0, p_1, \dots, p_{15}$，总计完成 $16 \times 16 = 256$ 次乘累加。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 310" width="920" height="310" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m2-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-m2-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="218" y="14" width="464" height="50" rx="8" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="450" y="34" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">输入特征原子向量 X[t]（长度 C_atom = 16，广播至全部 MAC Cell）</text>
  <text x="450" y="54" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">[ x_0 ,  x_1 ,  x_2 ,  x_3 ,  ... ,  x_14 ,  x_15 ]  (16 × int8)</text>
  <line x1="270" y1="64" x2="270" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <line x1="360" y1="64" x2="360" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <line x1="540" y1="64" x2="540" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <line x1="630" y1="64" x2="630" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <rect x="16" y="94" width="174" height="44" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="103" y="114" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">MAC Cell [0] (Kernel 0)</text>
  <text x="103" y="130" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">驻留权重 W[0][0..15]</text>
  <rect x="218" y="94" width="464" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <rect x="228" y="102" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="270" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_0 · w[0,0]</text>
  <rect x="318" y="102" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="360" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_1 · w[0,1]</text>
  <text x="450" y="121" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">+  ···  +</text>
  <rect x="498" y="102" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="540" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_14·w[0,14]</text>
  <rect x="588" y="102" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="630" y="120" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_15·w[0,15]</text>
  <line x1="682" y1="116" x2="726" y2="116" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-m2-g)"/>
  <rect x="730" y="94" width="174" height="44" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="817" y="114" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">Partial Sum P_0</text>
  <text x="817" y="130" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">20-bit 有符号 → CACC</text>
  <rect x="16" y="150" width="174" height="44" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="103" y="170" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">MAC Cell [1] (Kernel 1)</text>
  <text x="103" y="186" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">驻留权重 W[1][0..15]</text>
  <rect x="218" y="150" width="464" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <rect x="228" y="158" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="270" y="176" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_0 · w[1,0]</text>
  <rect x="318" y="158" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="360" y="176" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_1 · w[1,1]</text>
  <text x="450" y="177" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">+  ···  +</text>
  <rect x="498" y="158" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="540" y="176" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_14·w[1,14]</text>
  <rect x="588" y="158" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="630" y="176" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_15·w[1,15]</text>
  <line x1="682" y1="172" x2="726" y2="172" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-m2-g)"/>
  <rect x="730" y="150" width="174" height="44" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="817" y="170" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">Partial Sum P_1</text>
  <text x="817" y="186" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">20-bit 有符号 → CACC</text>
  <text x="103" y="216" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮  (共 K_atom = 16 行)</text>
  <text x="450" y="216" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <text x="817" y="216" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="16" y="226" width="174" height="44" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="103" y="246" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">MAC Cell [15] (Kernel 15)</text>
  <text x="103" y="262" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">驻留权重 W[15][0..15]</text>
  <rect x="218" y="226" width="464" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.3"/>
  <rect x="228" y="234" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="270" y="252" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_0·w[15,0]</text>
  <rect x="318" y="234" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="360" y="252" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_1·w[15,1]</text>
  <text x="450" y="253" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">+  ···  +</text>
  <rect x="498" y="234" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="540" y="252" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_14·w[15,14]</text>
  <rect x="588" y="234" width="84" height="28" rx="4" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1"/>
  <text x="630" y="252" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">x_15·w[15,15]</text>
  <line x1="682" y1="248" x2="726" y2="248" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-m2-g)"/>
  <rect x="730" y="226" width="174" height="44" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.2"/>
  <text x="817" y="246" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">Partial Sum P_15</text>
  <text x="817" y="262" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">20-bit 有符号 → CACC</text>
  <text x="450" y="296" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">横向 C_atom = 16 路内积 × 纵向 K_atom = 16 个卷积核 = 单周期 256 MACs</text>
</svg>
</div>

## 4. 单个 MAC Cell 的数学模型与内部微架构

第 $k$ 个 MAC Cell（`NV_NVDLA_CMAC_CORE_mac`）在第 $t$ 个有效周期内完成的有符号向量内积可表示为：

$$p_k[t] = \sum_{c=0}^{C_{\text{atom}}-1} x[t, c] \cdot w_k[t, c]$$

在 `int8` 精度下，单路乘积 $x \cdot w \in [-16256, 16384]$，需要 16 位有符号整数（`signed [15:0]`）精确表示；$C_{\text{atom}}$ 路乘积求和不发生溢出的最小位宽为：

$$W_{\text{out}} = 16 + \left\lceil \log_2 C_{\text{atom}} \right\rceil$$

当 $C_{\text{atom}} = 16$ 时，输出部分和位宽为 20 位（`signed [19:0]`）；当 $C_{\text{atom}} = 64$ 时为 22 位（`signed [21:0]`）。

为了在高频时序约束下兼顾低功耗，每个 MAC Cell 在内部集成了三项关键机制（如下图所示）：

1. **权重双缓冲（Shadow / Active Ping-Pong）**：`CSC` 通过独热码 `sc2mac_wt_sel[k]` 将下一组权重按核写入影子权重寄存器（Shadow Weight Register）；待当前特征条带（Stripe）计算完毕，切换脉冲 `wt_latch` 在单个时钟沿将影子权重原子锁存至工作权重寄存器（Active Weight Register），从而将权重加载延迟完全隐藏在计算周期内。
2. **逐通道掩码与操作数隔离（Operand Isolation）**：`CSC` 随特征与权重同步下发有效掩码 `dat_mask` 与 `wt_mask`。当 `dat_mask[c] & wt_mask[c] == 0`（如边界零填充或未对齐通道）时，电路屏蔽该路乘法器输入并将乘积置零，抑制无效逻辑翻转带来的动态功耗。
3. **压缩加法树与流水线切分**：面对 $C_{\text{atom}}$ 路 16 位乘积的并发求和，硬件采用树形归约（ASIC 中常配合 3:2 CSA 进位保留加法器与末级超前进位加法器）替代串行进位链，并在乘法阵列之后与加法树中段插入流水寄存器，以缩短单级组合逻辑关键路径。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 340" width="920" height="340" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-m3-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="184" height="122" rx="8" fill="rgba(59,130,246,0.06)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="106" y="36" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">特征输入广播 (Broadcast)</text>
  <rect x="28" y="48" width="156" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="106" y="69" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">dat_data[0..15] (8-bit)</text>
  <rect x="28" y="92" width="156" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="106" y="113" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">dat_mask[15:0] + pvld</text>
  <rect x="14" y="164" width="184" height="158" rx="8" fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="106" y="184" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">权重双缓冲 (Weight Ping-Pong)</text>
  <rect x="28" y="196" width="156" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="106" y="215" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Shadow Weight Regs</text>
  <text x="106" y="231" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">wt_sel[k] &amp; wt_pvld 预加载</text>
  <rect x="28" y="264" width="156" height="44" rx="5" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="106" y="283" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Active Weight Regs</text>
  <text x="106" y="299" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">wt_latch 脉冲同步锁存</text>
  <line x1="106" y1="240" x2="106" y2="262" stroke="#8b5cf6" stroke-width="1.4" marker-end="url(#arr-m3-p)"/>
  <rect x="234" y="42" width="144" height="256" rx="8" fill="rgba(245,158,11,0.07)" stroke="#d97706" stroke-width="1.3"/>
  <text x="306" y="64" text-anchor="middle" font-size="11.5" font-weight="600" fill="#d97706">操作数隔离门控</text>
  <text x="306" y="80" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Operand Isolation</text>
  <rect x="248" y="96" width="116" height="48" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.1"/>
  <text x="306" y="117" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">en[c] = dat_mask[c]</text>
  <text x="306" y="133" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">&amp; wt_mask[c]</text>
  <rect x="248" y="162" width="116" height="118" rx="5" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="306" y="188" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">en[c] == 0 时：</text>
  <text x="306" y="210" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">屏蔽该路输入翻转</text>
  <text x="306" y="228" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">乘积输出置零</text>
  <text x="306" y="252" text-anchor="middle" font-size="9.5" fill="#d97706">降低稀疏/填充功耗</text>
  <rect x="412" y="42" width="150" height="256" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.3"/>
  <text x="487" y="64" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">Stage 1: 并行乘法阵列</text>
  <rect x="426" y="80" width="122" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="487" y="101" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MUL[0]: 8b × 8b → 16b</text>
  <rect x="426" y="122" width="122" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="487" y="143" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MUL[1]: 8b × 8b → 16b</text>
  <text x="487" y="176" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="426" y="190" width="122" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="487" y="211" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MUL[15]: 8b × 8b → 16b</text>
  <rect x="426" y="242" width="122" height="40" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.1"/>
  <text x="487" y="260" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Pipeline Reg (16b × 16)</text>
  <text x="487" y="274" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">隔离乘法与加法关键路径</text>
  <rect x="596" y="42" width="168" height="256" rx="8" fill="rgba(99,102,241,0.06)" stroke="#6366f1" stroke-width="1.3"/>
  <text x="680" y="64" text-anchor="middle" font-size="11.5" font-weight="600" fill="#6366f1">Stage 2~3: 加法压缩树</text>
  <rect x="612" y="84" width="136" height="50" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.2"/>
  <text x="680" y="105" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Stage 2: 16 路 → 4 路</text>
  <text x="680" y="122" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">分组归约（18-bit 有符号）</text>
  <rect x="612" y="154" width="136" height="36" rx="5" fill="rgba(99,102,241,0.14)" stroke="#6366f1" stroke-width="1.1"/>
  <text x="680" y="176" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Mid Pipeline Reg</text>
  <rect x="612" y="210" width="136" height="54" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.2"/>
  <text x="680" y="232" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Stage 3: 4 路 → 1 路</text>
  <text x="680" y="249" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">末级求和（20-bit 有符号）</text>
  <rect x="798" y="120" width="108" height="100" rx="8" fill="rgba(16,185,129,0.1)" stroke="#10b981" stroke-width="1.4"/>
  <text x="852" y="154" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">Partial Sum</text>
  <text x="852" y="174" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">out_data[k]</text>
  <text x="852" y="194" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">送往 rt_out → CACC</text>
  <line x1="198" y1="90" x2="232" y2="90" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="198" y1="286" x2="232" y2="220" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="378" y1="170" x2="410" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="562" y1="170" x2="594" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="764" y1="170" x2="796" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m3)"/>
  <line x1="680" y1="134" x2="680" y2="152" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m3)"/>
  <line x1="680" y1="190" x2="680" y2="208" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m3)"/>
</svg>
</div>

## 5. 流水线时序与跨周期对齐

`CMAC` 与上游 `CSC` 及下游 `CACC` 之间采用**无反压（Valid-Only，无 Ready 握手）**的静态定长流水线接口。因为数据发射节拍由 `CSC` 预先静态编排，`CACC` 具备确定的缓冲吸收能力，省去跨宏模块的 `ready` 组合反压环路有利于高频时序收敛。

下图展示了总延迟为 5 个时钟周期（`rt_in` 1 拍 + `Stage 1` 乘法 1 拍 + `Stage 2~3` 加法树 2 拍 + `rt_out` 1 拍）的逐周期流水线对齐关系：在 `Cycle 0~1` 预加载的权重于 `Cycle 2` 随特征首拍同步切换生效，此后每拍连续吞吐一组向量，`CACC` 只需将控制标记（如 `stripe_end`、`channel_end`）做等周期打拍即可与输出部分和精确对齐。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 278" width="920" height="278" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="14" width="892" height="250" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <rect x="14" y="14" width="892" height="32" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)"/>
  <line x1="14" y1="46" x2="906" y2="46" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="96" y="34" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">流水级 / 信号</text>
  <line x1="180" y1="14" x2="180" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="225" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 0</text>
  <line x1="270" y1="46" x2="270" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="315" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 1</text>
  <line x1="360" y1="46" x2="360" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="405" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 2</text>
  <line x1="450" y1="46" x2="450" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="495" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 3</text>
  <line x1="540" y1="46" x2="540" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="585" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 4</text>
  <line x1="630" y1="46" x2="630" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="675" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 5</text>
  <line x1="720" y1="46" x2="720" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="765" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 6</text>
  <line x1="810" y1="46" x2="810" y2="264" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.7" stroke-dasharray="3 3"/>
  <text x="858" y="34" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">Cycle 7</text>
  <text x="96" y="70" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">sc2mac_wt (预载)</text>
  <rect x="184" y="54" width="82" height="24" rx="4" fill="rgba(139,92,246,0.18)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="225" y="70" text-anchor="middle" font-size="10" font-weight="600" fill="#8b5cf6">Load W[0]</text>
  <rect x="274" y="54" width="82" height="24" rx="4" fill="rgba(139,92,246,0.18)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="315" y="70" text-anchor="middle" font-size="10" font-weight="600" fill="#8b5cf6">Load W[1..K]</text>
  <rect x="454" y="54" width="172" height="24" rx="4" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1" stroke-dasharray="3 2"/>
  <text x="540" y="70" text-anchor="middle" font-size="9.5" fill="#8b5cf6">预载下一组权重 W_next</text>
  <line x1="14" y1="84" x2="906" y2="84" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="106" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">sc2mac_dat / rt_in</text>
  <rect x="364" y="90" width="82" height="24" rx="4" fill="rgba(59,130,246,0.18)" stroke="#3b82f6" stroke-width="1"/>
  <text x="405" y="106" text-anchor="middle" font-size="10" font-weight="600" fill="#3b82f6">X[0] + Latch</text>
  <rect x="454" y="90" width="82" height="24" rx="4" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1"/>
  <text x="495" y="106" text-anchor="middle" font-size="10" fill="#3b82f6">X[1]</text>
  <rect x="544" y="90" width="82" height="24" rx="4" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1"/>
  <text x="585" y="106" text-anchor="middle" font-size="10" fill="#3b82f6">X[2]</text>
  <line x1="14" y1="120" x2="906" y2="120" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="142" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Stage 1: 并行乘法</text>
  <rect x="454" y="126" width="82" height="24" rx="4" fill="rgba(16,185,129,0.18)" stroke="#10b981" stroke-width="1"/>
  <text x="495" y="142" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">X[0] · W</text>
  <rect x="544" y="126" width="82" height="24" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="585" y="142" text-anchor="middle" font-size="10" fill="#10b981">X[1] · W</text>
  <rect x="634" y="126" width="82" height="24" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="675" y="142" text-anchor="middle" font-size="10" fill="#10b981">X[2] · W</text>
  <line x1="14" y1="156" x2="906" y2="156" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="178" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Stage 2~3: 加法树</text>
  <rect x="544" y="162" width="172" height="24" rx="4" fill="rgba(99,102,241,0.16)" stroke="#6366f1" stroke-width="1"/>
  <text x="630" y="178" text-anchor="middle" font-size="10" font-weight="600" fill="#6366f1">Tree Sum (X[0]) — 2 Cycles</text>
  <rect x="634" y="192" width="172" height="20" rx="4" fill="rgba(99,102,241,0.10)" stroke="#6366f1" stroke-width="1"/>
  <text x="720" y="206" text-anchor="middle" font-size="9.5" fill="#6366f1">Tree Sum (X[1]) 流水重叠</text>
  <line x1="14" y1="218" x2="906" y2="218" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="244" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">rt_out → CACC</text>
  <rect x="724" y="228" width="82" height="24" rx="4" fill="rgba(245,158,11,0.20)" stroke="#d97706" stroke-width="1.2"/>
  <text x="765" y="244" text-anchor="middle" font-size="10" font-weight="600" fill="#d97706">P_sum(X[0])</text>
  <rect x="814" y="228" width="82" height="24" rx="4" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1"/>
  <text x="855" y="244" text-anchor="middle" font-size="10" fill="#d97706">P_sum(X[1])</text>
</svg>
</div>

## 6. MAC 利用率的评估方法与瓶颈拆解

理论峰值 TOPS 仅代表硬件 100% 满载时的上限。对于给定算子或整网，端到端 MAC 利用率定义为实际有效乘加次数与硬件在实测耗时 $t$ 内理论最大乘加次数之比：

$$\eta_{\text{MAC}} = \frac{\text{MACs}_{\text{eff}}}{N_{\text{MAC}} \times f \times t} = \frac{\text{TOPS}_{\text{eff}}}{\text{TOPS}_{\text{peak}}}$$

为精确定位性能瓶颈，工程上通常将总利用率拆解为四项正交因子：

$$\eta_{\text{MAC}} = \eta_{\text{pad}} \times \eta_{\text{active}} \times \eta_{\text{mask}} \times \eta_{\text{pipe}}$$

1. **空间映射利用率（$\eta_{\text{pad}}$）**：反映输入/输出通道数与硬件原子粒度 $C_{\text{atom}}, K_{\text{atom}}$ 的对齐度：
   $$\eta_{\text{pad}} = \frac{C}{\lceil C / C_{\text{atom}} \rceil \cdot C_{\text{atom}}} \times \frac{K}{\lceil K / K_{\text{atom}} \rceil \cdot K_{\text{atom}}}$$
   例如图像首层 RGB 输入（$C = 3$）在 $C_{\text{atom}} = 16$ 阵列上的通道利用率仅为 $3/16 = 18.75\%$；Depthwise 卷积每个核仅依赖单输入通道，空间利用率亦受限于 $1 / C_{\text{atom}}$。
2. **时间活跃率（$\eta_{\text{active}}$）**：在算子总执行周期中，`sc2mac_dat_pvld == 1` 的周期占比。在 RTL 仿真或硬件性能计数器（PMU）中可直接统计 `active_cycles / total_cycles`，该比值偏低表明 `CMAC` 处于等待 DRAM 数据或权重重加载的停顿状态。
3. **通道掩码有效率（$\eta_{\text{mask}}$）**：有效周期内 `dat_mask & wt_mask` 为 1 的通道比例，用于扣除边界零填充带来的无效计算。
4. **调度与流水开销（$\eta_{\text{pipe}}$）**：涵盖寄存器/命令列表配置、中断同步、D-Cache 维护及 CPU 回退算子引入的 NPU 空闲时间。

在板端黑盒评测中，可结合 **Roofline 模型**计算算子的算术强度 $I = \frac{2 \times \text{MACs}_{\text{eff}}}{\text{Bytes}_{\text{DRAM}}}$，并与芯片拐点（Ridge Point $= \frac{\text{TOPS}_{\text{peak}}}{\text{BW}_{\text{DRAM}}}$）对比：若 $I$ 位于拐点左侧，则属于带宽受限（Memory-Bound），优化重点在于算子融合（Fly Mode）与 CBUF 分块复用；若位于右侧而利用率仍低，则需排查通道对齐与调度气泡。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 296" width="920" height="296" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m5" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="430" height="268" rx="8" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="229" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">空间映射利用率对比（C_atom = 16）</text>
  <text x="32" y="64" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">首层 RGB 卷积（C = 3，未对齐）</text>
  <rect x="32" y="74" width="22" height="30" rx="3" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.1"/>
  <text x="43" y="93" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">R</text>
  <rect x="56" y="74" width="22" height="30" rx="3" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.1"/>
  <text x="67" y="93" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">G</text>
  <rect x="80" y="74" width="22" height="30" rx="3" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.1"/>
  <text x="91" y="93" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">B</text>
  <rect x="104" y="74" width="320" height="30" rx="3" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1" stroke-dasharray="3 2"/>
  <text x="264" y="93" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">13 路补零空转（η_pad = 3 / 16 = 18.75%）</text>
  <text x="32" y="134" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">中层标准卷积（C = 64，整除对齐）</text>
  <rect x="32" y="144" width="392" height="30" rx="3" fill="rgba(16,185,129,0.22)" stroke="#10b981" stroke-width="1.2"/>
  <text x="228" y="163" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">16 通道满载计算（η_pad = 100%）</text>
  <rect x="32" y="194" width="392" height="72" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="44" y="214" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">典型算子实测利用率参考：</text>
  <text x="44" y="232" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• 标准 3×3 / 1×1 密集卷积（通道对齐）：60% ~ 85%</text>
  <text x="44" y="248" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• Depthwise 卷积 / 单样本 FC（M=1）：5% ~ 20%</text>
  <text x="44" y="262" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• YOLO 类目标检测整网端到端：35% ~ 65%</text>
  <rect x="464" y="14" width="442" height="268" rx="8" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="685" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">Roofline 瓶颈分析（带宽受限 vs 算力受限）</text>
  <line x1="516" y1="238" x2="884" y2="238" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m5)"/>
  <line x1="516" y1="238" x2="516" y2="60" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m5)"/>
  <text x="876" y="256" text-anchor="end" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">算术强度 I (OPS / Byte)</text>
  <text x="524" y="70" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">有效算力 (TOPS)</text>
  <path d="M 516 238 L 664 100 L 872 100" fill="none" stroke="#10b981" stroke-width="2.4"/>
  <line x1="664" y1="100" x2="664" y2="238" stroke="#d97706" stroke-width="1.2" stroke-dasharray="4 3"/>
  <circle cx="664" cy="100" r="4.5" fill="#d97706"/>
  <text x="664" y="88" text-anchor="middle" font-size="10" font-weight="600" fill="#d97706">Ridge Point = TOPS_peak / BW_DRAM</text>
  <text x="584" y="136" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">Memory-Bound</text>
  <text x="584" y="152" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">DRAM 带宽受限区</text>
  <text x="774" y="122" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">Compute-Bound</text>
  <text x="774" y="138" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">算力受限区（接近满载）</text>
  <circle cx="576" cy="184" r="5" fill="#ef4444"/>
  <text x="586" y="196" font-size="9.5" font-weight="600" fill="#ef4444">Depthwise / FC</text>
  <circle cx="758" cy="154" r="5" fill="#3b82f6"/>
  <text x="768" y="158" font-size="9.5" font-weight="600" fill="#3b82f6">3×3 标准卷积</text>
  <text x="685" y="272" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">RTL 仿真中统计 active_cycles / total_cycles 可直接区分带宽停顿与映射损耗</text>
</svg>
</div>

## 7. 可综合 Verilog RTL 实现

下文以典型的嵌入式 int8 配置（`ATOMIC_C = 16`，单个半阵列 `MAC_CELL_NUM = 8`）为例，给出遵循 NVDLA `CMAC` 架构语义的可综合 Verilog-2001 实现，可直接通过 Verilator 或 Icarus Verilog 编译仿真。

### 7.1 单核 MAC Cell（`cmac_cell.v`）

`cmac_cell` 实现单个输出通道的 16 路有符号 `int8` 并行点积，包含权重双缓冲、操作数隔离门控以及三级平衡流水线（Stage 1 乘法 + Stage 2 首层 4 路归约 + Stage 3 末级求和）。

```verilog
`timescale 1ns / 1ps

module cmac_cell #(
    parameter ATOMIC_C  = 16,
    parameter DATA_W    = 8,
    parameter PROD_W    = 16,
    parameter OUT_W     = 20  // 16 + log2(16)
) (
    input  wire                             clk,
    input  wire                             rst_n,

    // 权重预加载接口（来自 rt_in）
    input  wire                             wt_pvld,
    input  wire                             wt_sel,       // 本 Cell 被选中更新 Shadow 权重
    input  wire [ATOMIC_C-1:0]              wt_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]       wt_data,
    input  wire                             wt_latch,     // Shadow -> Active 切换脉冲

    // 特征广播接口（来自 rt_in）
    input  wire                             dat_pvld,
    input  wire [ATOMIC_C-1:0]              dat_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]       dat_data,

    // 部分和输出（送往 rt_out）
    output reg                              out_pvld,
    output reg  signed [OUT_W-1:0]          out_data
);

    // ---------------------------------------------------------
    // 1. 权重双缓冲寄存器（Shadow / Active Ping-Pong）
    // ---------------------------------------------------------
    reg [ATOMIC_C-1:0]        wt_shadow_mask;
    reg [ATOMIC_C*DATA_W-1:0] wt_shadow_data;

    reg [ATOMIC_C-1:0]        wt_active_mask;
    reg [ATOMIC_C*DATA_W-1:0] wt_active_data;

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            wt_shadow_mask <= {ATOMIC_C{1'b0}};
            wt_shadow_data <= {(ATOMIC_C*DATA_W){1'b0}};
        end else if (wt_pvld && wt_sel) begin
            wt_shadow_mask <= wt_mask;
            wt_shadow_data <= wt_data;
        end
    end

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            wt_active_mask <= {ATOMIC_C{1'b0}};
            wt_active_data <= {(ATOMIC_C*DATA_W){1'b0}};
        end else if (wt_latch) begin
            wt_active_mask <= wt_shadow_mask;
            wt_active_data <= wt_shadow_data;
        end
    end

    // ---------------------------------------------------------
    // 2. Stage 1：操作数隔离门控与 16 路并行有符号乘法
    // ---------------------------------------------------------
    reg                         st1_pvld;
    reg signed [PROD_W-1:0]     st1_prod [0:ATOMIC_C-1];

    genvar c;
    generate
        for (c = 0; c < ATOMIC_C; c = c + 1) begin : gen_mul
            wire ch_en = dat_pvld & dat_mask[c] & wt_active_mask[c];

            wire signed [DATA_W-1:0] op_dat = ch_en
                ? $signed(dat_data[c*DATA_W +: DATA_W]) : {DATA_W{1'b0}};
            wire signed [DATA_W-1:0] op_wt  = ch_en
                ? $signed(wt_active_data[c*DATA_W +: DATA_W]) : {DATA_W{1'b0}};

            always @(posedge clk or negedge rst_n) begin
                if (!rst_n) begin
                    st1_prod[c] <= {PROD_W{1'b0}};
                end else if (dat_pvld) begin
                    st1_prod[c] <= ch_en ? (op_dat * op_wt) : {PROD_W{1'b0}};
                end
            end
        end
    endgenerate

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) st1_pvld <= 1'b0;
        else        st1_pvld <= dat_pvld;
    end

    // ---------------------------------------------------------
    // 3. Stage 2：加法压缩树第一级（16 路 -> 4 路，18-bit 有符号）
    // ---------------------------------------------------------
    reg                     st2_pvld;
    reg signed [PROD_W+1:0] st2_sum [0:3];

    integer g;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            st2_pvld <= 1'b0;
            for (g = 0; g < 4; g = g + 1)
                st2_sum[g] <= {(PROD_W+2){1'b0}};
        end else begin
            st2_pvld <= st1_pvld;
            if (st1_pvld) begin
                for (g = 0; g < 4; g = g + 1) begin
                    st2_sum[g] <= {{2{st1_prod[4*g+0][PROD_W-1]}}, st1_prod[4*g+0]}
                                + {{2{st1_prod[4*g+1][PROD_W-1]}}, st1_prod[4*g+1]}
                                + {{2{st1_prod[4*g+2][PROD_W-1]}}, st1_prod[4*g+2]}
                                + {{2{st1_prod[4*g+3][PROD_W-1]}}, st1_prod[4*g+3]};
                end
            end
        end
    end

    // ---------------------------------------------------------
    // 4. Stage 3：末级归约求和（4 路 -> 1 路，20-bit 有符号）
    // ---------------------------------------------------------
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            out_pvld <= 1'b0;
            out_data <= {OUT_W{1'b0}};
        end else begin
            out_pvld <= st2_pvld;
            if (st2_pvld) begin
                out_data <= {{2{st2_sum[0][PROD_W+1]}}, st2_sum[0]}
                          + {{2{st2_sum[1][PROD_W+1]}}, st2_sum[1]}
                          + {{2{st2_sum[2][PROD_W+1]}}, st2_sum[2]}
                          + {{2{st2_sum[3][PROD_W+1]}}, st2_sum[3]};
            end
        end
    end

endmodule
```

### 7.2 CMAC Core 半阵列顶层（`cmac_core.v`）

`cmac_core` 封装 `rt_in` 输入重定时级、`MAC_CELL_NUM` 个并行 `cmac_cell` 实例以及 `rt_out` 输出重定时级，接口命名与 NVDLA 开源规范一致。

```verilog
`timescale 1ns / 1ps

module cmac_core #(
    parameter ATOMIC_C     = 16,
    parameter MAC_CELL_NUM = 8,   // 半阵列核数 (K_atom / 2)
    parameter DATA_W       = 8,
    parameter OUT_W        = 20
) (
    input  wire                                 clk,
    input  wire                                 rst_n,

    // 来自 CSC 的特征总线
    input  wire                                 sc2mac_dat_pvld,
    input  wire [ATOMIC_C-1:0]                  sc2mac_dat_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]           sc2mac_dat_data,

    // 来自 CSC 的权重总线
    input  wire                                 sc2mac_wt_pvld,
    input  wire [MAC_CELL_NUM-1:0]              sc2mac_wt_sel,
    input  wire [ATOMIC_C-1:0]                  sc2mac_wt_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]           sc2mac_wt_data,
    input  wire                                 sc2mac_wt_latch,

    // 送往 CACC 的部分和总线
    output reg                                  mac2accu_pvld,
    output reg  [MAC_CELL_NUM-1:0]              mac2accu_mask,
    output reg  [MAC_CELL_NUM*OUT_W-1:0]        mac2accu_pd
);

    // 1. 输入 Retiming 流水级 (rt_in)
    reg                         in_dat_pvld;
    reg [ATOMIC_C-1:0]          in_dat_mask;
    reg [ATOMIC_C*DATA_W-1:0]   in_dat_data;

    reg                         in_wt_pvld;
    reg [MAC_CELL_NUM-1:0]      in_wt_sel;
    reg [ATOMIC_C-1:0]          in_wt_mask;
    reg [ATOMIC_C*DATA_W-1:0]   in_wt_data;
    reg                         in_wt_latch;

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            in_dat_pvld <= 1'b0;
            in_dat_mask <= {ATOMIC_C{1'b0}};
            in_dat_data <= {(ATOMIC_C*DATA_W){1'b0}};
            in_wt_pvld  <= 1'b0;
            in_wt_sel   <= {MAC_CELL_NUM{1'b0}};
            in_wt_mask  <= {ATOMIC_C{1'b0}};
            in_wt_data  <= {(ATOMIC_C*DATA_W){1'b0}};
            in_wt_latch <= 1'b0;
        end else begin
            in_dat_pvld <= sc2mac_dat_pvld;
            if (sc2mac_dat_pvld) begin
                in_dat_mask <= sc2mac_dat_mask;
                in_dat_data <= sc2mac_dat_data;
            end
            in_wt_pvld  <= sc2mac_wt_pvld;
            in_wt_sel   <= sc2mac_wt_sel;
            if (sc2mac_wt_pvld) begin
                in_wt_mask <= sc2mac_wt_mask;
                in_wt_data <= sc2mac_wt_data;
            end
            in_wt_latch <= sc2mac_wt_latch;
        end
    end

    // 2. 并行实例化 MAC_CELL_NUM 个 MAC Cell
    wire [MAC_CELL_NUM-1:0]         cell_pvld;
    wire [MAC_CELL_NUM*OUT_W-1:0]   cell_pd;

    genvar k;
    generate
        for (k = 0; k < MAC_CELL_NUM; k = k + 1) begin : gen_cell
            wire signed [OUT_W-1:0] cell_out;

            cmac_cell #(
                .ATOMIC_C (ATOMIC_C),
                .DATA_W   (DATA_W),
                .OUT_W    (OUT_W)
            ) u_cell (
                .clk      (clk),
                .rst_n    (rst_n),
                .wt_pvld  (in_wt_pvld),
                .wt_sel   (in_wt_sel[k]),
                .wt_mask  (in_wt_mask),
                .wt_data  (in_wt_data),
                .wt_latch (in_wt_latch),
                .dat_pvld (in_dat_pvld),
                .dat_mask (in_dat_mask),
                .dat_data (in_dat_data),
                .out_pvld (cell_pvld[k]),
                .out_data (cell_out)
            );

            assign cell_pd[k*OUT_W +: OUT_W] = cell_out;
        end
    endgenerate

    // 3. 输出 Retiming 流水级 (rt_out)
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            mac2accu_pvld <= 1'b0;
            mac2accu_mask <= {MAC_CELL_NUM{1'b0}};
            mac2accu_pd   <= {(MAC_CELL_NUM*OUT_W){1'b0}};
        end else begin
            mac2accu_pvld <= |cell_pvld;
            mac2accu_mask <= cell_pvld;
            if (|cell_pvld)
                mac2accu_pd <= cell_pd;
        end
    end

endmodule
```

### 7.3 自检测试激励（`tb_cmac_core.v`）

以下测试激励通过边界值（$-128 \times -128 = +16384$，16 路全满求和 $+262144$）检验符号位扩展与 5 拍流水线对齐，可使用 `iverilog -o sim cmac_cell.v cmac_core.v tb_cmac_core.v && vvp sim` 直接运行验证：

```verilog
`timescale 1ns / 1ps

module tb_cmac_core;
    localparam ATOMIC_C     = 16;
    localparam MAC_CELL_NUM = 8;
    localparam DATA_W       = 8;
    localparam OUT_W        = 20;

    reg                           clk = 1'b0;
    reg                           rst_n = 1'b0;
    reg                           sc2mac_dat_pvld = 1'b0;
    reg  [ATOMIC_C-1:0]           sc2mac_dat_mask = 0;
    reg  [ATOMIC_C*DATA_W-1:0]    sc2mac_dat_data = 0;
    reg                           sc2mac_wt_pvld  = 1'b0;
    reg  [MAC_CELL_NUM-1:0]       sc2mac_wt_sel   = 0;
    reg  [ATOMIC_C-1:0]           sc2mac_wt_mask  = 0;
    reg  [ATOMIC_C*DATA_W-1:0]    sc2mac_wt_data  = 0;
    reg                           sc2mac_wt_latch = 1'b0;

    wire                          mac2accu_pvld;
    wire [MAC_CELL_NUM-1:0]       mac2accu_mask;
    wire [MAC_CELL_NUM*OUT_W-1:0] mac2accu_pd;

    always #5 clk = ~clk;

    cmac_core #(
        .ATOMIC_C(ATOMIC_C), .MAC_CELL_NUM(MAC_CELL_NUM),
        .DATA_W(DATA_W), .OUT_W(OUT_W)
    ) dut (
        .clk(clk), .rst_n(rst_n),
        .sc2mac_dat_pvld(sc2mac_dat_pvld), .sc2mac_dat_mask(sc2mac_dat_mask),
        .sc2mac_dat_data(sc2mac_dat_data),
        .sc2mac_wt_pvld(sc2mac_wt_pvld), .sc2mac_wt_sel(sc2mac_wt_sel),
        .sc2mac_wt_mask(sc2mac_wt_mask), .sc2mac_wt_data(sc2mac_wt_data),
        .sc2mac_wt_latch(sc2mac_wt_latch),
        .mac2accu_pvld(mac2accu_pvld), .mac2accu_mask(mac2accu_mask),
        .mac2accu_pd(mac2accu_pd)
    );

    integer k, c;
    reg signed [OUT_W-1:0] got_val;

    initial begin
        #20 rst_n = 1'b1;

        // 1. 预加载 8 个卷积核权重：核 k 的 16 个通道全设为 (-128 + k)
        for (k = 0; k < MAC_CELL_NUM; k = k + 1) begin
            @(negedge clk);
            sc2mac_wt_pvld = 1'b1;
            sc2mac_wt_sel  = (8'b1 << k);
            sc2mac_wt_mask = {ATOMIC_C{1'b1}};
            for (c = 0; c < ATOMIC_C; c = c + 1)
                sc2mac_wt_data[c*8 +: 8] = (-128 + k);
        end

        // 2. 触发 Shadow -> Active 权重切换脉冲
        @(negedge clk);
        sc2mac_wt_pvld  = 1'b0;
        sc2mac_wt_sel   = 0;
        sc2mac_wt_latch = 1'b1;

        // 3. 注入边界特征：16 个通道全为 -128
        @(negedge clk);
        sc2mac_wt_latch = 1'b0;
        sc2mac_dat_pvld = 1'b1;
        sc2mac_dat_mask = {ATOMIC_C{1'b1}};
        for (c = 0; c < ATOMIC_C; c = c + 1)
            sc2mac_dat_data[c*8 +: 8] = -8'sd128;

        @(negedge clk);
        sc2mac_dat_pvld = 1'b0;

        // 4. 等待 5 拍固定流水线延迟并校验结果
        wait (mac2accu_pvld == 1'b1);
        #1;
        for (k = 0; k < MAC_CELL_NUM; k = k + 1) begin
            got_val = $signed(mac2accu_pd[k*OUT_W +: OUT_W]);
            if (got_val !== (16 * 128 * (128 - k))) begin
                $display("FAIL cell[%0d]: got=%0d exp=%0d",
                         k, got_val, 16 * 128 * (128 - k));
                $finish;
            end
        end
        $display("PASS: all %0d MAC cells matched golden dot-products.", MAC_CELL_NUM);
        $finish;
    end
endmodule
```

## 8. 硬件综合与架构演进考量

在面向 ASIC 综合与更大规模张量加速器的工程演进中，仍有三项设计要点值得关注：

1. **多精度乘法器复用**：支持 `INT8` / `INT16` / `FP16` 的 `CMAC` 通常以 8 位子乘法器为基本构件，在 `INT16` 模式下通过移位组合 4 组 $8 \times 8$ 部分积完成一次 $16 \times 16$ 乘法，而在 `INT8` 模式下将其拆分为两路独立的 $8 \times 8$ 乘法，以极小的面积开销实现 `INT8` 吞吐翻倍。
2. **二级时钟门控（SLCG / ICG）**：在 NVDLA 原始 RTL 中，算子空闲时的时钟关断被显式封装为 `NV_NVDLA_CMAC_CORE_slcg`，调用标准单元库中的集成时钟门控单元（如 `CKLNQD`）直接关断阵列时钟树，从而最大限度降低空闲翻转功耗。
3. **向脉动阵列（Systolic Array）演进**：NVDLA 的输入广播架构在中小规模（64~1024 MACs）下控制简明、小核卷积利用率高；当阵列规模进一步扩大至 $64 \times 64$ 以上时，全局输入广播的高扇出布线会成为物理瓶颈，此时架构通常演进为二维脉动阵列，通过相邻处理单元间的逐拍传递消除全局长线广播。
