---
title: 基于 NVDLA 架构的经典 CNN 与 Transformer 算子映射实现
date: 2026-12-20 12:00:00
tags: [NVDLA, NPU, 算子开发, Transformer, CNN, 嵌入式]
mathjax: true
---

不同于具备通用矢量指令集的 GPU 或 DSP，NVDLA（NVIDIA Deep Learning Accelerator）是一套以固定功能数据流为核心的深度学习加速器，不存在通用寄存器堆与任意控制流跳转指令。在 NVDLA 上实现一个神经网络算子，本质上是将算子的数学语义等价归约到硬件既有的三条数据通路与寄存器配置空间之中；对于超出固定功能硬件表达能力的归约类或动态形状操作，则通过离线等价变换、张量布局重排或 NPU–CPU 异构协同完成。本文结合典型 CNN 算子与 Transformer 核心算子，系统阐述 NVDLA 平台上的算子映射原理与工程实现方法。

## 1. NVDLA 硬件原语与算子映射范式

NVDLA 的硬件计算能力由三条相对独立又可片上串联的数据通路构成：

1. **卷积计算管线（`CDMA → CBUF → CSC → CMAC → CACC`）**：专精于高吞吐的 int8 向量内积与 32 位高精度累加，是所有密集乘加类算子（标准卷积、矩阵乘法、全连接、注意力点积）的唯一算力载体。
2. **单点数据处理器（`SDP`）**：内部依次串联 `BS`（偏置/缩放）、`BN`（批归一化/ReLU）、`LUT`（256 项分段线性查找表）、`EW`（双张量逐元素加/减/乘）与 `Output CVT`（重定量化截断）。`SDP` 既可在 **Fly Mode** 下直接承接 `CACC` 的 32 位片上流式输出实现零访存融合，也可在 **Offline Mode** 下由 `SDP_RDMA` 独立读取 DRAM 张量执行逐元素运算。
3. **平面数据处理器（`PDP`）**：依托行缓存（Line Buffer）执行二维空间窗口内的最大值、最小值与均值池化。

下图概括了经典 CNN 算子与 Transformer 核心算子向上述硬件原语及 CPU 协处理通路的映射关系。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 356" width="920" height="356" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-op1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-op1-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-op1-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-op1-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#d97706"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="268" height="156" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="148" y="34" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">经典 CNN 算子</text>
  <rect x="28" y="46" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="148" y="63" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Conv2D / Depthwise Conv / FC</text>
  <rect x="28" y="78" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1"/>
  <text x="148" y="95" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">BN / Bias / ReLU / SiLU / Residual Add</text>
  <rect x="28" y="110" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1"/>
  <text x="148" y="127" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MaxPool / AvgPool / Global AvgPool</text>
  <text x="148" y="158" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">高度契合 NVDLA 原生硬件数据流</text>
  <rect x="14" y="186" width="268" height="156" rx="8" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="148" y="206" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">Transformer 核心算子</text>
  <rect x="28" y="218" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1"/>
  <text x="148" y="235" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Q/K/V/O 投影、FFN、动态 QKᵀ / PV</text>
  <rect x="28" y="250" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1"/>
  <text x="148" y="267" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">GELU / SwiGLU / Causal Mask / 残差</text>
  <rect x="28" y="282" width="240" height="26" rx="4" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1"/>
  <text x="148" y="299" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">Softmax / LayerNorm / K,V 布局重排</text>
  <text x="148" y="330" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">需结合 1×1 Conv 归约与异构协同</text>
  <rect x="374" y="14" width="532" height="74" rx="8" fill="rgba(59,130,246,0.07)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="390" y="36" font-size="12" font-weight="600" fill="#3b82f6">1. 卷积管线 (CDMA → CBUF → CSC → CMAC → CACC)</text>
  <text x="390" y="56" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">• 标准 Conv2D / 1×1 Conv（等价映射 GEMM、QKV/FFN 投影、动态 QKᵀ 与 PV）</text>
  <text x="390" y="74" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• 通过二维空间折叠 (H, W) 与 CBUF 分块支持任意长度序列与大矩阵</text>
  <rect x="374" y="102" width="532" height="76" rx="8" fill="rgba(16,185,129,0.07)" stroke="#10b981" stroke-width="1.4"/>
  <text x="390" y="124" font-size="12" font-weight="600" fill="#10b981">2. 单点数据处理器 SDP (BS → BN → LUT → EW → Output CVT)</text>
  <text x="390" y="144" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">• Fly Mode 零访存融合：Bias、ReLU、SiLU/GELU(LUT)、缩放因子 1/√d_k、残差加</text>
  <text x="390" y="162" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• Offline Mode 独立执行：SwiGLU 逐元素相乘、Causal Mask 叠加、跨量化域转换</text>
  <rect x="374" y="192" width="532" height="62" rx="8" fill="rgba(245,158,11,0.07)" stroke="#d97706" stroke-width="1.4"/>
  <text x="390" y="214" font-size="12" font-weight="600" fill="#d97706">3. 平面数据处理器 PDP (Line Buffer + Max / Min / Avg)</text>
  <text x="390" y="234" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">• 空间窗口池化与级联全局平均池化（GAP）</text>
  <rect x="374" y="268" width="532" height="74" rx="8" fill="rgba(239,68,68,0.06)" stroke="#ef4444" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="390" y="290" font-size="12" font-weight="600" fill="#ef4444">4. CPU / 标量协处理器异构协同 (Fallback &amp; Repack)</text>
  <text x="390" y="310" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">• 跨通道/跨序列统计归约：Softmax (max/sum)、LayerNorm / RMSNorm (μ, σ²)</text>
  <text x="390" y="328" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• 动态张量布局转换：将动态激活 K, V 从 Feature Cube 重排为 Weight Cube</text>
  <line x1="268" y1="59" x2="372" y2="48" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-op1-b)"/>
  <line x1="268" y1="231" x2="372" y2="66" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-op1-b)"/>
  <line x1="268" y1="91" x2="372" y2="132" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-op1-g)"/>
  <line x1="268" y1="263" x2="372" y2="152" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-op1-g)"/>
  <line x1="268" y1="123" x2="372" y2="220" stroke="#d97706" stroke-width="1.4" marker-end="url(#arr-op1-o)"/>
  <line x1="268" y1="295" x2="372" y2="305" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op1)"/>
</svg>
</div>

## 2. 经典 CNN 算子的硬件映射实现

### 2.1 Conv + BN + Bias + SiLU + Residual Add 的单遍片上融合

在现代卷积网络（如 ResNet、YOLO 骨干网络）中，最核心的计算模式是"卷积 → 批归一化 → 非线性激活 → 残差相加"的组合块。在 NVDLA 上实现该组合块分为离线吸收与在线融合两步：

1. **离线 BN 吸收**：推理阶段 BatchNorm 的均值 $\mu$、方差 $\sigma^2$ 与仿射参数 $(\gamma, \beta)$ 均为常量，在模型编译期直接等价吸收至前级卷积权重 $W$ 与偏置 $b$：
   $$W'_k = \frac{\gamma_k}{\sqrt{\sigma_k^2 + \epsilon}} W_k, \qquad b'_k = \frac{\gamma_k (b_k - \mu_k)}{\sqrt{\sigma_k^2 + \epsilon}} + \beta_k$$
   随后对 $W'_k$ 执行逐输出通道对称量化（int8），偏置 $b'_k$ 量化为 int32。
2. **在线 Fly Mode 单遍融合**：开启 `CACC → SDP` 片上直连，32 位卷积累加结果直接进入 `SDP`：
   - `BS` 子单元按输出通道加载并叠加 int32 偏置 $b'_k$；
   - `BN` 子单元执行定点缩放，若激活函数为 ReLU，直接开启硬件 ReLU 截断；
   - 若激活函数为 SiLU（$x \cdot \sigma(x)$）或 Swish 等光滑非线性函数，则启用 `LUT` 子单元（256 项分段线性查找表，支持线性表 `LO` 与指数表 `LE` 双表自动切换及硬件线性插值）；
   - `EW` 子单元通过 `SDP_RDMA` 异步读取跳连分支（Skip Connection）特征张量，对齐量化尺度后完成残差相加；
   - `Output CVT` 执行最终移位与饱和截断，将结果写回 `int8` 特征图。

整个五算子组合仅消耗**一次输入读取、一次跳连读取与一次输出写回**，彻底消除了中间高精度张量的 DRAM 往返。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 220" width="920" height="220" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-op2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-op2-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="42" width="114" height="66" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="71" y="70" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">CMAC + CACC</text>
  <text x="71" y="90" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">int32 卷积累加</text>
  <rect x="164" y="14" width="606" height="122" rx="8" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="178" y="34" font-size="11.5" font-weight="600" fill="#10b981">SDP 片上直连融合区 (Fly Mode：无片外 DRAM 中间写回)</text>
  <rect x="180" y="48" width="96" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="228" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">BS</text>
  <text x="228" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">+ Bias (BN吸收)</text>
  <rect x="298" y="48" width="96" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="346" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">BN</text>
  <text x="346" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Per-Ch 缩放</text>
  <rect x="416" y="48" width="96" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="464" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LUT</text>
  <text x="464" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">SiLU / GELU 表</text>
  <rect x="534" y="48" width="96" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="582" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">EW</text>
  <text x="582" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">+ Residual 跳连</text>
  <rect x="652" y="48" width="104" height="58" rx="6" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.2"/>
  <text x="704" y="72" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Output CVT</text>
  <text x="704" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">重定量化 → int8</text>
  <rect x="802" y="42" width="104" height="66" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3"/>
  <text x="854" y="70" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">DRAM</text>
  <text x="854" y="90" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">输出 Feature</text>
  <rect x="180" y="158" width="196" height="44" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="278" y="177" text-anchor="middle" font-size="10.5" font-weight="600" fill="#8b5cf6">SDP_RDMA (Bias Block)</text>
  <text x="278" y="193" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">读取通道偏置与缩放参数</text>
  <rect x="498" y="158" width="214" height="44" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#d97706" stroke-width="1.2"/>
  <text x="605" y="177" text-anchor="middle" font-size="10.5" font-weight="600" fill="#d97706">SDP_RDMA (Skip Tensor)</text>
  <text x="605" y="193" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">异步读取残差分支 int8 特征</text>
  <line x1="128" y1="75" x2="178" y2="75" stroke="#10b981" stroke-width="1.6" marker-end="url(#arr-op2-g)"/>
  <line x1="276" y1="77" x2="296" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op2)"/>
  <line x1="394" y1="77" x2="414" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op2)"/>
  <line x1="512" y1="77" x2="532" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op2)"/>
  <line x1="630" y1="77" x2="650" y2="77" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op2)"/>
  <line x1="756" y1="75" x2="800" y2="75" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op2)"/>
  <line x1="228" y1="158" x2="228" y2="108" stroke="#8b5cf6" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-op2)"/>
  <line x1="582" y1="158" x2="582" y2="108" stroke="#d97706" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-op2)"/>
</svg>
</div>

### 2.2 Depthwise Convolution 与全局平均池化（GAP）

- **Depthwise Convolution**：在标准 NVDLA `CMAC` 架构中，不存在专用的 Depthwise 硬件直通电路。工程实现通常将分组数 $g = C$ 的深度卷积等价映射为**块对角稀疏标准卷积**：每 $C_{\text{atom}}$ 个通道构成一个独立权重块，块内仅对角线位置（第 $i$ 个输出核对应的第 $i$ 个输入通道）填充真实卷积核权重，其余位置置零并借助 `wt_mask` 进行操作数隔离门控。该方案无需修改硬件即可准确执行，但受限于单通道相关性，`CMAC` 空间利用率上限为 $1 / C_{\text{atom}}$。
- **全局平均池化（GAP）**：`PDP` 的硬件池化窗口尺寸存在上限（典型配置最大支持 $8 \times 8$）。当输入特征图空间尺寸 $H, W \le 8$ 时，直接配置一次 `PDP` 均值池化即可完成；若 $H, W$ 超出硬件窗口上限（如 $14 \times 14$ 或 $16 \times 16$），可采取级联两次 `PDP`（如 $4 \times 4$ 接 $4 \times 4$），或利用权重全为常数的空间卷积等价实现。

## 3. Transformer 核心算子的 NVDLA 映射原理

与 CNN 以静态卷积核和局部滑窗为主不同，Transformer 块（Encoder / Decoder Layer）的核心计算由四类算子构成：**线性投影（Q/K/V/O 与 FFN）**、**动态双激活矩阵乘（$QK^T$ 与 $P \cdot V$）**、**序列级归约（Softmax 与 LayerNorm / RMSNorm）** 以及 **GELU / SwiGLU 激活**。在 NVDLA 上部署 Transformer 的关键在于将尽可能多的计算归约到 `1×1` 卷积与 `SDP`，并最小化动态布局转换与归约算子的同步开销。

### 3.1 线性投影（Q/K/V/O 与 FFN）的 $1 \times 1$ 卷积映射

对于输入序列张量 $X \in \mathbb{R}^{B \times S \times D_{\text{in}}}$ 与权重矩阵 $W \in \mathbb{R}^{D_{\text{out}} \times D_{\text{in}}}$，线性投影 $Y = X W^T$ 与 $1 \times 1$ 卷积在数学上严格等价：

- 将序列维度 $M = B \cdot S$ 映射为特征图的空间网格 $(H, W)$（满足 $H \cdot W = M$；若 $M$ 超出硬件单维宽度上限，可将其二维折叠为 $(H, W)$ 网格，使 $1 \times 1$ 卷积遍历全部 $M$ 个 Token）；
- 将输入隐藏维度 $D_{\text{in}}$ 映射为输入通道 $C$，输出维度 $D_{\text{out}}$ 映射为卷积核数 $K$；
- 静态权重 $W$ 在编译期离线重排为 NVDLA 原生 Weight Cube 布局。

在多头注意力中，**Q、K、V 三路线性投影共享同一输入 $X$**，因此在编译期可将三组权重沿输出通道拼接为单组权重 $W_{\text{QKV}} \in \mathbb{R}^{3 D \times D}$（Packed QKV Projection），仅需一次 $1 \times 1$ 卷积调度，使输入激活 $X$ 在 `CBUF` 中单次加载、三次复用，有效减少 2/3 的输入特征带宽。

### 3.2 动态矩阵乘（$Q K^T$ 与 $P \cdot V$）的布局重排策略

缩放点积注意力（Scaled Dot-Product Attention）的核心公式为：

$$\text{Attention}(Q, K, V) = \text{Softmax}\left(\frac{Q K^T}{\sqrt{d_k}} + M_{\text{causal}}\right) V$$

对单个注意力头（$Q, K, V \in \mathbb{R}^{S \times d_k}$），$Q K^T$ 与 $P \cdot V$ 虽然同样属于矩阵乘法，但与静态线性投影存在本质差异：**右操作数 $K^T$ 与 $V$ 是运行时动态生成的激活张量**，它们在内存中的排布是 Feature Cube（`[ceil(C/16)][H][W][16]`），而 NVDLA `CDMA` 的权重 DMA 通道强制要求右操作数采用 Weight Cube 四级嵌套排布（`[ceil(K/16)][ceil(C/32)][16][32]`）。

因此，在 NVDLA 上执行动态矩阵乘的标准工程路径如下（见下图）：

1. **Feature-to-Weight 动态重排（Repack）**：在 QKV 投影输出后，由 CPU（配合 SIMD 指令）或轻量 DMA 引擎将每个 Head 的 $K$（尺寸 $[S, d_k]$）转置并重排为 Weight Cube，将 $V$（尺寸 $[S, d_k]$）重排为对应 $P \cdot V$ 的 Weight Cube。该重排的访存复杂度为 $O(S \cdot d_k)$，而后续点积的计算复杂度为 $O(S^2 \cdot d_k)$；当序列长度 $S \ge 64$ 时，重排耗时远低于 `CMAC` 带来的硬件加速收益。
2. **缩放因子 $1/\sqrt{d_k}$ 与 Causal Mask 的零额外开销融合**：在执行 $Q K^T$ 的 $1 \times 1$ 卷积时，常数因子 $1/\sqrt{d_k}$ 直接吸收进 `SDP` 的输出定点缩放系数中；对于自回归解码任务所需的上三角因果掩码 $M_{\text{causal}}$，可直接配置 `SDP EW` 读取预先存放于 DRAM 的静态掩码张量并在片上完成加法融合。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 304" width="920" height="304" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-op3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-op3-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-op3-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <rect x="14" y="102" width="118" height="72" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="73" y="130" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">Packed QKV</text>
  <text x="73" y="148" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">1×1 Conv (CMAC)</text>
  <text x="73" y="164" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">[S, D] → [S, 3D]</text>
  <rect x="166" y="18" width="118" height="54" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="225" y="42" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Q [S, d_k]</text>
  <text x="225" y="59" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Feature Cube</text>
  <rect x="166" y="110" width="118" height="54" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="225" y="134" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">K [S, d_k]</text>
  <text x="225" y="151" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Feature Cube</text>
  <rect x="166" y="218" width="118" height="54" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="225" y="242" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">V [S, d_k]</text>
  <text x="225" y="259" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Feature Cube</text>
  <rect x="316" y="106" width="126" height="62" rx="6" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.2" stroke-dasharray="4 2"/>
  <text x="379" y="130" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">CPU / DMA Repack</text>
  <text x="379" y="146" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Feature → Weight Cube</text>
  <text x="379" y="160" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">转置为 Kᵀ 权重布局</text>
  <rect x="316" y="214" width="126" height="62" rx="6" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.2" stroke-dasharray="4 2"/>
  <text x="379" y="238" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">CPU / DMA Repack</text>
  <text x="379" y="254" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Feature → Weight Cube</text>
  <text x="379" y="268" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">重排为 V 权重布局</text>
  <rect x="476" y="26" width="152" height="106" rx="8" fill="rgba(59,130,246,0.08)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="552" y="48" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">QKᵀ (1×1 Conv)</text>
  <text x="552" y="68" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Feature: Q (H=S, C=d_k)</text>
  <text x="552" y="84" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Weight: Kᵀ (K=S, C=d_k)</text>
  <rect x="488" y="94" width="128" height="28" rx="4" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1"/>
  <text x="552" y="112" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">SDP: ×1/√d_k + Mask</text>
  <rect x="656" y="46" width="102" height="66" rx="6" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-width="1.3" stroke-dasharray="4 2"/>
  <text x="707" y="72" text-anchor="middle" font-size="11" font-weight="600" fill="#ef4444">Softmax</text>
  <text x="707" y="90" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">行级 max/sum</text>
  <text x="707" y="104" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">产出 P [S, S]</text>
  <rect x="782" y="156" width="124" height="106" rx="8" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.4"/>
  <text x="844" y="180" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">P · V (1×1 Conv)</text>
  <text x="844" y="200" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Feature: P (H=S, C=S)</text>
  <text x="844" y="216" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-primary, #1f2937)">Weight: V (K=d_k, C=S)</text>
  <text x="844" y="238" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">输出 Head [S, d_k]</text>
  <text x="844" y="253" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">→ 拼接送 OutProj</text>
  <path d="M 132 124 L 148 124 L 148 45 L 164 45" fill="none" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-op3-b)"/>
  <line x1="132" y1="138" x2="164" y2="138" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-op3-p)"/>
  <path d="M 132 152 L 148 152 L 148 245 L 164 245" fill="none" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-op3-p)"/>
  <line x1="284" y1="45" x2="474" y2="45" stroke="#3b82f6" stroke-width="1.4" marker-end="url(#arr-op3-b)"/>
  <line x1="284" y1="137" x2="314" y2="137" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-op3-p)"/>
  <line x1="284" y1="245" x2="314" y2="245" stroke="#8b5cf6" stroke-width="1.3" marker-end="url(#arr-op3-p)"/>
  <path d="M 442 137 L 458 137 L 458 84 L 474 84" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-op3)"/>
  <line x1="628" y1="79" x2="654" y2="79" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op3)"/>
  <path d="M 758 79 L 844 79 L 844 154" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op3)"/>
  <line x1="442" y1="245" x2="780" y2="245" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-op3)"/>
</svg>
</div>

### 3.3 归约类算子：Softmax 与 LayerNorm / RMSNorm

Softmax 与 LayerNorm / RMSNorm 的共同特点是包含**跨维度全局统计归约**（行最大值、指数和、均值与方差），而 NVDLA 硬件管线仅支持局部窗口或逐元素操作，无法在单次硬件扫描中完成动态行级归约。工程上通常采用定点查表与 CPU–NPU 协同的方式实现：

- **Softmax**：采用数值稳定形式 $\text{Softmax}(z_i) = \exp(z_i - z_{\max}) / \sum_j \exp(z_j - z_{\max})$。由于量化后的差值 $\Delta_i = z_i - z_{\max} \in [-255, 0]$ 仅有 256 个离散整数取值，可直接预构建 256 项 `uint16` 定点指数表 `exp_lut[256]`。CPU 按行扫描求最大值、查表累加分母并完成定点倒数缩放，输出量化后的 `uint8` / `int8` 注意力概率矩阵 $P$。当序列长度 $S$ 很大时，也可借助 `SDP LUT` 批量完成指数映射，再由 CPU 执行行求和。
- **LayerNorm / RMSNorm**：以 RMSNorm（$\hat{x}_i = \frac{x_i}{\sqrt{\frac{1}{D}\sum x_j^2 + \epsilon}} \cdot \gamma_i$）为例，CPU 沿隐藏维度 $D$ 执行一次整数平方累加，利用定点牛顿迭代或查表计算倒数平方根 $s = \text{rsqrt}(\cdot)$ 并完成归一化；仿射缩放参数 $\gamma_i$ 既可在 CPU 端合并计算，也可下沉至后级线性投影的权重吸收或 `SDP BS` 通道缩放中，避免额外的精度损失。

### 3.4 FFN 中的 GELU 与 SwiGLU 激活

- **GELU**：标准 Transformer 的 FFN（$\text{Linear}_2(\text{GELU}(\text{Linear}_1(X)))$）在 NVDLA 上具有极高执行效率。$\text{Linear}_1$ 映射为 $1 \times 1$ 卷积后，直接在 **Fly Mode** 下经由 `SDP LUT`（256 项分段线性表）完成 GELU 映射并重定量化，全程无需 CPU 介入。
- **SwiGLU**：现代大语言模型广泛采用的门控前馈网络 $\text{SwiGLU}(X) = (\text{SiLU}(X W_{\text{gate}}) \odot (X W_{\text{up}})) W_{\text{down}}$ 同样可完全驻留在 NVDLA 硬件上执行：先以两次 $1 \times 1$ 卷积分别计算 $A = \text{SiLU}(X W_{\text{gate}})$（Fly Mode 融合 `SDP LUT`）与 $B = X W_{\text{up}}$，再配置 `SDP EW` 的乘法模式（`ALU_OP = MUL`）在片上或离线模式下计算 $A \odot B$，最后送入 $W_{\text{down}}$ 对应的 $1 \times 1$ 卷积。

## 4. 单个 Transformer Block 的异构执行编排

将上述算子串联，即可得到一个完整 Transformer Block 在 NVDLA 与 CPU 之间的异构执行图谱。如下图所示，高计算密度的投影、注意力点积与 FFN 均在 NVDLA 上完成，且激活与残差连接全部通过 `SDP` 融合；CPU 仅承担低算力占比的 LayerNorm、动态 $K/V$ 重排与 Softmax。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 236" width="920" height="236" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-op4" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="892" height="96" rx="8" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="26" y="36" font-size="11.5" font-weight="600" fill="#3b82f6">NVDLA 硬件执行泳道 (CMAC + SDP Fly Mode)</text>
  <rect x="14" y="124" width="892" height="96" rx="8" fill="rgba(239,68,68,0.04)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="26" y="144" font-size="11.5" font-weight="600" fill="#ef4444">CPU 协处理泳道 (归约统计 + 动态布局重排 + D-Cache 同步)</text>
  <rect x="26" y="156" width="84" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="68" y="176" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LayerNorm 1</text>
  <text x="68" y="192" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">μ, σ² + Clean</text>
  <rect x="122" y="48" width="96" height="48" rx="5" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="170" y="69" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">Packed QKV</text>
  <text x="170" y="85" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">1×1 Conv</text>
  <rect x="230" y="156" width="88" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="274" y="176" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Repack K, V</text>
  <text x="274" y="192" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">→ Weight Cube</text>
  <rect x="330" y="48" width="96" height="48" rx="5" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="378" y="69" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3b82f6">QKᵀ + Mask</text>
  <text x="378" y="85" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">CMAC + SDP</text>
  <rect x="438" y="156" width="84" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="480" y="176" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Softmax</text>
  <text x="480" y="192" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">exp_lut 定点</text>
  <rect x="534" y="48" width="114" height="48" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.2"/>
  <text x="591" y="69" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">PV → OutProj</text>
  <text x="591" y="85" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">+ Res1 (SDP EW)</text>
  <rect x="660" y="156" width="84" height="46" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#ef4444" stroke-width="1.2"/>
  <text x="702" y="176" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">LayerNorm 2</text>
  <text x="702" y="192" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">μ, σ² + Clean</text>
  <rect x="756" y="48" width="136" height="48" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.2"/>
  <text x="824" y="69" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">FFN1(GELU) → FFN2</text>
  <text x="824" y="85" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">LUT + Res2 (SDP EW)</text>
  <path d="M 110 179 L 116 179 L 116 72 L 120 72" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 218 72 L 224 72 L 224 179 L 228 179" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 318 179 L 324 179 L 324 72 L 328 72" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 426 72 L 432 72 L 432 179 L 436 179" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 522 179 L 528 179 L 528 72 L 532 72" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 648 72 L 654 72 L 654 179 L 658 179" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
  <path d="M 744 179 L 750 179 L 750 72 L 754 72" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" marker-end="url(#arr-op4)"/>
</svg>
</div>

在驱动层编排上述融合算子时，可通过统一的算子描述符将卷积参数、查找表配置与残差支路合并下发。以下 C 语言代码片段展示了 FFN 两层融合（`Linear1 + GELU(LUT)` 与 `Linear2 + Residual Add`）的核心描述符配置逻辑：

```c
struct nvdla_ffn_desc {
    uint32_t seq_len;       /* 序列长度 S，映射到空间网格 (H, W) */
    uint32_t d_model;       /* 隐藏维度 D，映射到通道数 C */
    uint32_t d_ff;          /* FFN 中间维度，映射到输出核数 K */
    uint64_t x_addr;        /* LayerNorm2 输出地址 (Feature Cube) */
    uint64_t res_addr;      /* 残差跳连输入地址 (Feature Cube) */
    uint64_t w1_addr;       /* FFN1 权重地址 (Weight Cube) */
    uint64_t w2_addr;       /* FFN2 权重地址 (Weight Cube) */
    uint64_t mid_addr;      /* FFN1 中间激活地址 (Tensor Arena) */
    uint64_t out_addr;      /* Block 最终输出地址 */
};

int nvdla_submit_ffn_block(struct nvdla_ctx *ctx, const struct nvdla_ffn_desc *d)
{
    struct nvdla_conv_op op1 = {0}, op2 = {0};

    /* 1. FFN1: [S, D] x [D, d_ff] -> 1x1 Conv + SDP Fly Mode (GELU LUT) */
    nvdla_fold_m_to_hw(d->seq_len, &op1.in_h, &op1.in_w);
    op1.in_c       = d->d_model;
    op1.out_c      = d->d_ff;
    op1.kernel_h   = 1;
    op1.kernel_w   = 1;
    op1.src_addr   = d->x_addr;
    op1.wt_addr    = d->w1_addr;
    op1.dst_addr   = d->mid_addr;
    op1.sdp_fly    = true;
    op1.sdp_lut_en = true;                 /* 启用 256 项 GELU 查找表 */
    op1.sdp_ew_en  = false;

    /* 2. FFN2: [S, d_ff] x [d_ff, D] + Residual -> 1x1 Conv + SDP EW ADD */
    op2.in_h       = op1.in_h;
    op2.in_w       = op1.in_w;
    op2.in_c       = d->d_ff;
    op2.out_c      = d->d_model;
    op2.kernel_h   = 1;
    op2.kernel_w   = 1;
    op2.src_addr   = d->mid_addr;
    op2.wt_addr    = d->w2_addr;
    op2.dst_addr   = d->out_addr;
    op2.sdp_fly    = true;
    op2.sdp_lut_en = false;
    op2.sdp_ew_en  = true;                 /* 启用 EW 残差加法融合 */
    op2.sdp_ew_op  = NVDLA_SDP_EW_ADD;
    op2.ew_addr    = d->res_addr;

    /* 编码为同一份 Command List 批量提交，减少 CPU 中断切换 */
    return nvdla_submit_cmd_chain(ctx, &op1, &op2);
}
```

## 5. 算子实现中的工程权衡与性能约束

在实际芯片上部署上述 CNN 与 Transformer 算子时，有三项硬件约束直接决定端到端性能与精度：

1. **维度对齐与原子粒度约束**：Transformer 的每头维度 $d_k$（通常为 32 或 64）与隐藏维度 $D$ 天然是 $C_{\text{atom}}$ 的整数倍，在线性投影与 FFN 阶段可取得极高的 `CMAC` 空间利用率；但在视觉 Transformer（ViT）的 Patch Embedding 首层或序列长度 $S$（如 $S = 197$ 包含 `[CLS]` Token）无法整除硬件对齐粒度时，适当补齐至 16/32 的整数倍可显著简化分块逻辑并避免尾块低效。
2. **异构同步与 Cache 一致性开销**：Transformer Block 中 `LayerNorm`、`Repack` 与 `Softmax` 均需在 CPU 与 NVDLA 之间来回切换所有权。由于 NVDLA DMA 直接访问物理 DRAM 而绕过处理器 D-Cache，每次 CPU–NPU 交接均需执行精确地址范围的 `Clean` 或 `Invalidate`。将相邻的纯 NPU 算子（如 `PV → OutProj + Res1` 或 `FFN1(GELU) → FFN2 + Res2`）打包为单份命令列表（Command List）连续提交，是压低系统调度延迟的关键手段。
3. **激活离群值与量化敏感度**：与 CNN 相比，Transformer 的 `LayerNorm` 输出及 `FFN` 中间激活往往存在显著的通道离群值（Outliers）。在纯 `int8` 配置的 NVDLA 上，对权重采用逐输出通道量化（Per-Channel Quantization），并在离线校准阶段结合平滑量化（SmoothQuant）将激活的动态范围迁移至权重侧，可在不改变底层硬件映射结构的前提下有效抑制精度退化。
