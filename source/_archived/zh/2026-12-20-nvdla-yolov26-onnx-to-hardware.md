---
title: 基于 NVDLA 架构的 YOLOv26 端到端部署：从 ONNX 计算图到硬件执行
date: 2026-12-20 10:50:00
tags: [NVDLA, NPU, YOLOv26, ONNX, 量化, 嵌入式]
mathjax: true
---

本文以目标检测模型 YOLOv26 为对象，系统阐述深度学习模型从 ONNX 浮点计算图出发，历经图优化、算子融合、对称 INT8 量化、硬件原子内存重排与静态内存规划，最终在 NVDLA（NVIDIA Deep Learning Accelerator）固定功能数据流硬件上完成实时推理的完整编译与执行原理。结合 YOLOv26 引入的无 DFL（Distribution Focal Loss）回归头、原生端到端（NMS-Free）一对一预测分支以及 `C3k2`、`C2PSA` 混合结构，本文重点分析各模块在 NVDLA 硬件管线与 CPU 异构回退路径之间的划分依据、定点化数值映射关系及底层执行时序。

## 1. 从 ONNX 到硬件执行的端到端链路

将标准 ONNX 模型部署至嵌入式 NVDLA 硬件不能依赖运行期即时编译，而需拆分为**主机侧离线编译（Offline Compilation）**与**设备侧在线执行（Online Runtime）**两大阶段。离线阶段完成全部图变换、量化校准、张量重排与静态地址分配，输出可直接加载的扁平化二进制模型；在线阶段仅负责图像预处理、命令列表下发、异构算子调度与轻量级检测头解码。完整数据流如下图所示。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 900 410" width="900" height="410" style="width: 100%; max-width: 900px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-y1" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-y1-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="402" height="382" rx="8" fill="rgba(139,92,246,0.05)" stroke="#8b5cf6" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="215" y="36" text-anchor="middle" font-size="12.5" font-weight="600" fill="#8b5cf6">主机侧离线编译期 (Offline Compiler)</text>
  <rect x="34" y="50" width="362" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="74" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">1. YOLOv26 ONNX 浮点图解析与形状推导</text>
  <rect x="34" y="106" width="362" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="125" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">2. 图重写与硬件级融合</text>
  <text x="215" y="141" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Conv+BN 折叠 · Conv+SiLU(LUT) · Conv+Add(EW)</text>
  <rect x="34" y="166" width="362" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="185" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">3. PTQ 校准与对称 INT8 定点化</text>
  <text x="215" y="201" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Per-Channel 权重 · {bias, mul, shift} · 256 项 SiLU LUT</text>
  <rect x="34" y="226" width="362" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="245" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">4. 硬件原子布局重排</text>
  <text x="215" y="261" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Weight Cube (16×32) · 128 B Bias Block · LUT 表</text>
  <rect x="34" y="286" width="362" height="40" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="215" y="310" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">5. 活跃区间分析与静态 Tensor Arena 复用规划</text>
  <rect x="34" y="342" width="362" height="40" rx="6" fill="rgba(139,92,246,0.14)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="215" y="366" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">6. 扁平化模型二进制 (Header + Tensors + Ops + Blobs)</text>
  <line x1="215" y1="90" x2="215" y2="104" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="215" y1="150" x2="215" y2="164" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="215" y1="210" x2="215" y2="224" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="215" y1="270" x2="215" y2="284" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="215" y1="326" x2="215" y2="340" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <rect x="462" y="14" width="424" height="382" rx="8" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="674" y="36" text-anchor="middle" font-size="12.5" font-weight="600" fill="#3b82f6">设备侧在线执行期 (Embedded Runtime)</text>
  <rect x="482" y="50" width="384" height="44" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="674" y="69" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">输入 RGB 预处理与打包</text>
  <text x="674" y="85" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">Letterbox + INT8 量化 → [1][H][W][16] + D-Cache Clean</text>
  <rect x="482" y="110" width="384" height="40" rx="6" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="674" y="134" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">异构图执行器 (Graph Runner)</text>
  <rect x="482" y="172" width="184" height="62" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.3"/>
  <text x="574" y="194" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">NVDLA 硬件管线</text>
  <text x="574" y="210" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Conv / Conv+SiLU / Pool</text>
  <text x="574" y="224" text-anchor="middle" font-size="9.5" fill="#10b981">2D Tiling + CmdList + IRQ</text>
  <rect x="682" y="172" width="184" height="62" rx="6" fill="rgba(245,158,11,0.10)" stroke="#d97706" stroke-width="1.3"/>
  <text x="774" y="194" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CPU 同布局回退</text>
  <text x="774" y="210" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">C2PSA Attn / DWConv / Concat</text>
  <text x="774" y="224" text-anchor="middle" font-size="9.5" fill="#d97706">原地读写 NC16HW16</text>
  <rect x="482" y="254" width="384" height="38" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3"/>
  <text x="674" y="277" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">连续 Tensor Arena DRAM (64 B Cache Line 对齐)</text>
  <rect x="482" y="310" width="384" height="72" rx="6" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="674" y="334" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">YOLOv26 无 NMS / 去 DFL 端到端解码</text>
  <text x="674" y="352" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">D-Cache Invalidate → 反量化 → Logit 剪枝 + Top-K 筛选</text>
  <text x="674" y="369" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">直接输出最终检测框与类别</text>
  <line x1="674" y1="94" x2="674" y2="108" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="574" y1="150" x2="574" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="774" y1="150" x2="774" y2="170" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="574" y1="234" x2="574" y2="252" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="774" y1="234" x2="774" y2="252" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <line x1="674" y1="292" x2="674" y2="308" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y1)"/>
  <path d="M 396 362 L 438 362 L 438 130 L 480 130" fill="none" stroke="#3b82f6" stroke-width="1.8" marker-end="url(#arr-y1-b)"/>
  <text x="438" y="246" text-anchor="middle" font-size="10" font-weight="600" fill="#3b82f6" transform="rotate(-90 438 246)">静态加载 / 零拷贝映射</text>
</svg>
</div>

## 2. YOLOv26 计算图结构与 NVDLA 硬件映射边界

相较于前代检测网络，YOLOv26 在主干特征提取、特征金字塔融合与检测头设计上针对边缘端部署进行了多项结构调整，这些调整直接影响了其在 NVDLA 上的算子覆盖率与执行效率。

在骨干与颈部网络中，YOLOv26 由常规 `Conv-BN-SiLU` 模块、`C3k2`（含通道切分、多路 Bottleneck 残差卷积与通道拼接）、`SPPF`（串行 $5 \times 5$ 最大池化与拼接）、$2\times$ 最近邻上采样（`Resize`）以及 `C2PSA`（Cross Stage Partial with Position-Sensitive Spatial Attention）构成。在检测头部分，YOLOv26 引入了两项关键简化：其一，**彻底移除了 DFL（Distribution Focal Loss）**，回归分支直接输出连续边界框偏移量，消除了传统结构中依赖 `Reshape → Softmax → 离散期望积分` 的碎片化后处理子图，显著降低了 INT8 量化敏感度；其二，提供**原生端到端（NMS-Free）的一对一预测头**，使推理期仅需阈值过滤与 Top-K 筛选即可输出无冗余重叠的检测框。

结合 NVDLA 固定功能数据流管线（卷积管线 `CDMA/CBUF/CSC/CMAC/CACC`、单点处理器 `SDP` 与平面池化单元 `PDP`）的硬件能力，YOLOv26 全部算子按如下边界划分至 NPU 与 CPU 执行：

| YOLOv26 结构模块  | ONNX 原始算子组合                       | NVDLA 硬件映射目标          | 归属与说明                             |
| ----------------- | --------------------------------------- | --------------------------- | -------------------------------------- |
| 基础卷积块        | `Conv + BatchNorm + Sigmoid + Mul`      | `Conv + SDP(BS + LUT)`      | NPU 单遍融合（Fly Mode）               |
| `C3k2` 残差分支   | `Conv + BN + Add`                       | `Conv + SDP(BS + EW)`       | NPU 经 ERDMA 片上融合残差加            |
| `C2PSA` 线性投影  | `1×1 Conv`（Q/K/V/Proj）                | `Conv (1×1)`                | NPU 满载等效 GEMM 计算                 |
| `SPPF` 池化层     | `MaxPool (5×5, s=1, p=2)`               | `PDP`（`pad_value = -128`） | NPU 独立池化通路                       |
| `C2PSA` 自注意力  | `MatMul(QK^T) + Softmax + MatMul(V)`    | CPU 原地定点实现            | 动态相关性与指数归一化超出 NVDLA 能力  |
| 轻量头 / 位置编码 | `Conv (groups = C)`（Depthwise Conv）   | CPU 原地定点实现            | 稠密阵列强行补零浪费 $(C-1)$ 倍算力    |
| 张量重组算子      | `Concat`、`Slice`、`Resize(2x nearest)` | CPU 原地内存搬移            | 均在 `[C/16][H][W][16]` 布局上直接操作 |

其中最关键的架构约束在于**统一内存布局**：无论是 NPU 硬件单元还是 CPU 回退算子，全部读写同一份 `[ceil(C/16)][H][W][16]` 原子通道特征图（`NC16HW16`），彻底消除异构切换边界上的 `NCHW ↔ NC16HW16` 格式转置开销。

## 3. 图优化与硬件级算子融合

### 3.1 BatchNorm 参数折叠

推理阶段 `BatchNormalization` 的均值 $\mu_k$、方差 $\sigma_k^2$、缩放系数 $\gamma_k$ 与偏移量 $\beta_k$ 均为常量。编译器首先将其沿输出通道 $k$ 严格折叠进前驱卷积核 $W_k$ 与偏置 $b_k$ 中：

$$W'_k = \frac{\gamma_k}{\sqrt{\sigma_k^2 + \epsilon}} \cdot W_k, \qquad b'_k = \beta_k + \frac{\gamma_k (b_k - \mu_k)}{\sqrt{\sigma_k^2 + \epsilon}}$$

折叠后 `BatchNormalization` 节点从计算图中彻底消除，不仅免除了额外的乘加运算，也防止未折叠 BN 在低位宽量化下产生剧烈的数值动态范围波动。

### 3.2 `Conv + SiLU` 与 `Conv + Residual Add` 模式融合

YOLOv26 广泛采用 SiLU 激活函数 $\text{SiLU}(x) = x \cdot \sigma(x)$，在 ONNX 图中表现为 `Conv → Sigmoid → Mul` 三个相连节点。若按原始拓扑逐算子执行，卷积输出须先写回 DRAM，再由后级读出计算激活，造成双倍片外带宽消耗。编译器通过子图模式匹配将其重写为单条复合算子，在硬件上利用 `CACC → SDP` 直连通道（Fly Mode）在 `SDP LUT` 级一次性完成激活与重定量化。

类似地，对于 `C3k2` 内部 Bottleneck 末尾的 `Conv → Add` 残差连接，若两路输入张量的量化缩放因子满足融合条件，则直接将残差分支张量绑定为该卷积算子的 `SDP EW` 旁路输入（经 `ERDMA` 读取），在片上叠加并饱和写回 `int8`，将原需两次遍历内存的操作压缩为单遍执行。

### 3.3 端到端输出边界裁剪

针对三个特征金字塔尺度（P3/P4/P5，对应下采样步长 8、16、32），编译器将一对一检测头的最终回归卷积（4 通道边界框参数）与分类卷积（$N_{\text{cls}}$ 通道类别 logits）作为计算图终点输出。由于 YOLOv26 已移除 DFL，此处不存在 `Softmax` 积分与跨维度 `Transpose`/`Concat` 算子，卷积输出可直接保留在 `NC16HW16` 布局中交由轻量级解码函数消费。

## 4. 面向 NVDLA 定点管线的对称 INT8 量化

NVDLA 整型卷积管线采用**对称量化**（零点 $z = 0$），避免非零点引入的激活-权重交叉补偿项。对于任意浮点张量 $x$，量化与反量化关系定义为：

$$x_q = \text{clip}\!\left(\text{round}\!\left(\frac{x}{s_x}\right),\ -128,\ 127\right), \qquad \hat{x} = x_q \cdot s_x$$

### 4.1 校准与逐通道/逐张量尺度标定

离线编译阶段采用代表性校准数据集（通常 100–500 张目标场景图像）在浮点 ONNX 模型上执行前向统计：

1. **权重采用 Per-Channel（逐输出通道）对称量化**：由于不同卷积核的数值幅值差异可达数个量级，对每个输出通道 $k$ 独立标定尺度 $s_{w,k} = \max(|W'_k|) / 127$，并将 $W'_k$ 量化为 `int8` 权重 $w_{q,k}$；
2. **激活采用 Per-Tensor（逐张量）对称量化**：通过直方图百分位截断或 KL 散度最小化确定各层输入/输出张量的有效动态范围阈值 $T$，令激活尺度 $s_x = T / 127$。

### 4.2 浮点重定量化因子向 SDP 参数的定点分解

代入对称量化表达式，第 $k$ 个输出通道的卷积累加与重定量化满足：

$$y_{q,k} = \text{clip}\!\left(\text{round}\!\left(\frac{s_x \cdot s_{w,k}}{s_y} \cdot \left(\sum_{r,s,c} x_q w_{q,k} + b_{q,k}\right)\right),\ -128,\ 127\right)$$

其中 32 位整型偏置项为 $b_{q,k} = \text{round}\!\big(b'_k / (s_x \cdot s_{w,k})\big)$，浮点重定量化系数为 $M_k = \frac{s_x \cdot s_{w,k}}{s_y}$。为匹配 NVDLA `SDP BS` 级“逐通道 32 位整数乘子 + 全层共享右移位 `bias_rshift`”的硬件公式：

$$y_{\text{bs}} = \text{round_shift}\Big((\text{acc}_k + b_{q,k}) \cdot m_k,\ r\Big)$$

编译器需为整层选定统一的右移位数 $r$，使最大通道系数对应的整数乘子 $m_k = \text{round}(M_k \cdot 2^r)$ 充分利用定点有效位宽而不致在 $(\text{acc}_k + b_{q,k}) \cdot m_k$ 乘法中间结果中溢出。随后将每个输出通道的 $\{b_{q,k}, m_k\}$ 打包为 `SDP BRDMA` 参数对。

### 4.3 SiLU 激活的 256 项定点查找表构造

当卷积融合 `SiLU` 激活或运行独立 `LUT` 算子时，NVDLA `SDP LUT` 硬件按索引 $\text{idx} = \text{clip}(x_q + 127, 0, 255)$ 查表并执行：

$$y_q = \text{clip}\!\left(\text{round_shift}\Big(x_q \cdot \text{LUT}\big[\text{clip}(x_q + 127, 0, 255)\big],\ s_{\text{lut}}\Big),\ -128,\ 127\right)$$

将 $\text{SiLU}(x) = x \cdot \sigma(x)$ 代入输入尺度 $s_x$ 与输出尺度 $s_y$，可得 256 项 `int16` 斜率表的精确离线构造公式：

$$\text{LUT}[i] = \text{round}\!\left(\frac{s_x}{s_y} \cdot \sigma\big((i - 127) \cdot s_x\big) \cdot 2^{s_{\text{lut}}}\right), \quad i \in [0, 255]$$

右移位 $s_{\text{lut}}$ 选取满足 $\max_i |\text{LUT}[i]| \le 32767$ 的最大整数，以最大化 Q 格式定点表示精度。在门控模式下（卷积结果先经 BS 缩放再进入 Q15 Sigmoid 门控表），则由 `SDP_LUT_TABLE_CFG` 对中间值按 $((x \cdot m) \gg s) + 128$ 索引 Q15 查表并与 $x$ 相乘，最终由输出转换器统一缩放截断至 `int8`。

## 5. 硬件布局重排、静态 Arena 规划与模型封装

### 5.1 离线数据重排

在量化参数确定后，编译器按 NVDLA 原子访存粒度对全部静态权重和参数块执行一次性离线重排：

- **卷积权重（Weight Cube）**：由 `[K][R][S][C]` 重排为四级嵌套布局——外层 16 输出通道分组、次层 32 输入通道分块、块内按 $(r, s)$ 扫描并紧排组内核与块内通道，总长度向上对齐至 32 字节边界；
- **偏置与乘子块（Bias Block）**：每 16 个输出通道的 `{int32 bias, int32 mul}` 对打包为 128 字节连续块；
- **查找表（LUT Block）**：每个融合或独立 SiLU 算子存储定长 256 项 `int16` 数组（512 字节）。

### 5.2 生命周期分析与静态 Tensor Arena 复用

YOLOv26 包含数十个中间特征张量，若为每个张量单独分配内存，嵌入式片上或板载 DRAM 将迅速耗尽。由于推理图拓扑与各张量尺寸在编译期完全静态已知，编译器在拓扑排序后执行**活跃区间分析（Liveness Analysis）**：记录每个张量 $t_i$ 的产生算子编号 `birth[i]` 与最后一次作为输入的消费算子编号 `death[i]`，并通过区间内存分配算法（如按体积降序的首次适应复用）将全部活跃区间互不重叠的张量映射到同一块连续的 **Tensor Arena** 缓冲中，且每个张量偏移均按处理器缓存行（如 64 字节）对齐。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 880 284" width="880" height="284" style="width: 100%; max-width: 880px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <rect x="14" y="12" width="852" height="148" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="28" y="33" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">张量生命周期活跃区间 (按拓扑算子序号 op 0 .. 12)</text>
  <g stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1" stroke-dasharray="3 3">
    <line x1="140" y1="42" x2="140" y2="144"/>
    <line x1="255" y1="42" x2="255" y2="144"/>
    <line x1="370" y1="42" x2="370" y2="144"/>
    <line x1="485" y1="42" x2="485" y2="144"/>
    <line x1="600" y1="42" x2="600" y2="144"/>
    <line x1="715" y1="42" x2="715" y2="144"/>
    <line x1="830" y1="42" x2="830" y2="144"/>
  </g>
  <g font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace" text-anchor="middle">
    <text x="140" y="155">op 0</text>
    <text x="255" y="155">op 2</text>
    <text x="370" y="155">op 4</text>
    <text x="485" y="155">op 6</text>
    <text x="600" y="155">op 8</text>
    <text x="715" y="155">op 10</text>
    <text x="830" y="155">op 12</text>
  </g>
<text x="28" y="61" font-size="10.5" font-weight="600" fill="#3b82f6">Slot A (复用)</text>
<rect x="140" y="46" width="60" height="22" rx="4" fill="rgba(59,130,246,0.18)" stroke="#3b82f6" stroke-width="1.2"/>
<text x="170" y="61" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T0 (In)</text>
<rect x="255" y="46" width="172" height="22" rx="4" fill="rgba(59,130,246,0.28)" stroke="#3b82f6" stroke-width="1.2"/>
<text x="341" y="61" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T3 (C3k2_b · 复用 Slot A)</text>
<text x="28" y="95" font-size="10.5" font-weight="600" fill="#10b981">Slot B (复用)</text>
<rect x="140" y="80" width="115" height="22" rx="4" fill="rgba(16,185,129,0.18)" stroke="#10b981" stroke-width="1.2"/>
<text x="197" y="95" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T1 (Conv0)</text>
<rect x="370" y="80" width="460" height="22" rx="4" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.2"/>
<text x="600" y="95" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T4 (FPN Skip 分支 · 复用 Slot B)</text>
<text x="28" y="129" font-size="10.5" font-weight="600" fill="#d97706">Slot C (独立)</text>
<rect x="198" y="114" width="172" height="22" rx="4" fill="rgba(245,158,11,0.20)" stroke="#d97706" stroke-width="1.2"/>
<text x="284" y="129" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">T2 (C3k2_a · 与 T1/T3 重叠)</text>
  <rect x="14" y="176" width="852" height="96" rx="8" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="28" y="198" font-size="12" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">静态 Tensor Arena 物理内存映射 (64 B Cache Line 对齐)</text>
  <rect x="28" y="210" width="268" height="48" rx="5" fill="rgba(59,130,246,0.14)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="162" y="231" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Slot A: T0 → 释放后复用给 T3</text>
  <text x="162" y="248" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">offset 0x00000</text>
  <rect x="306" y="210" width="268" height="48" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.3"/>
  <text x="440" y="231" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Slot B: T1 → 释放后复用给 T4</text>
  <text x="440" y="248" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">offset 0x18000</text>
  <rect x="584" y="210" width="268" height="48" rx="5" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1.3"/>
  <text x="718" y="231" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Slot C: T2 (并行活跃张量)</text>
  <text x="718" y="248" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)" font-family="'JetBrains Mono', monospace">offset 0x30000</text>
</svg>
</div>

需要特别注意的是，对于启用 `Conv + SiLU` 融合的算子对，中间张量从未写入 DRAM，因此可直接从 Arena 分配列表中剔除，进一步压低峰值内存需求。

### 5.3 扁平化模型二进制封装

编译器将上述全部元数据与静态数据打包为单一小端序二进制块，支持直接静态链接进固件只读段或零拷贝加载至物理内存：

```
+---------------------------------------------------------------+
| Header (64 bytes): magic, ops, tensors, input_w/h, arena_size |
+---------------------------------------------------------------+
| Tensor Table: offset(in Arena), width, height, channels, scale|
+---------------------------------------------------------------+
| Op Table: kind, in[4], out, kernel, stride, pad, shift,       |
|           w_off, b_off, ext_off (LUT / EW 扩展参数偏移)         |
+---------------------------------------------------------------+
| Output Head IDs: P3 / P4 / P5 输出张量索引表                    |
+---------------------------------------------------------------+
| Packed Blobs (64B 对齐): Weight Cubes + Bias Blocks + LUTs    |
+---------------------------------------------------------------+
```

## 6. NVDLA 硬件端实时推理执行全过程

### 6.1 图像预处理与输入特征打包

收到一帧原始 RGB 图像后，预处理模块先按长宽比执行 Letterbox 缩放与常数边界填充（如灰色 114），再将每个像素的 3 通道 `uint8` 值（`0..255`）按输入张量尺度线性量化至 `int8`（例如对称映射至 `0..127`），直接写入 Arena 起始输入张量的 `[1][H][W][16]` 原子布局前 3 通道，并将其余 13 个填充通道清零。写入完成后，必须对整块输入张量调用 **D-Cache Clean**，确保数据从 CPU 缓存刷入物理 DRAM 以供 `CDMA` 读取：

```c
void preprocess_rgb_to_nvdla(int8_t *dst, const uint8_t *rgb,
                             uint32_t width, uint32_t height)
{
    const uint32_t pixels = width * height;
    for (uint32_t p = 0; p < pixels; p++) {
        int8_t *lane = dst + (size_t)p * 16u;
        for (uint32_t c = 0; c < 3u; c++) {
            uint32_t q = ((uint32_t)rgb[p * 3u + c] + 1u) >> 1;
            lane[c] = (int8_t)(q > 127u ? 127u : q);
        }
        memset(lane + 3u, 0, 16u - 3u);
    }
    dma_cache_clean(dst, (size_t)pixels * 16u);
}
```

### 6.2 异构图执行器调度与硬件提交流程

图执行器顺序遍历模型中的 `Op Table`，对每个算子按以下机制完成调度：

1. **动态前瞻融合**：遇到标准卷积算子时，检查紧随其后的算子是否为由其输出唯一消费的 LUT 激活（`SiLU`）；若是，则合并为单次带 LUT 参数的卷积调用并直接将结果写至激活算子的目标张量，随后跳过下一条算子；
2. **CBUF 容量核算与二维分块提交**：对卷积算子调用 `nvdla_conv_tiled()`。驱动首先计算输入行占用的 CBUF 条目数 `line_entries`、数据 Bank 数与权重 Bank 数；若超出片上 32 Bank 容量（256 KiB），则外层按 16 对齐切分输出通道，内层贪心切分输出行条带（Stripe）并保持原始 `src_surface`/`dst_surface` 实现零拷贝跨通道组访存，将全部分片的寄存器写流及 259 条 LUT 加载写流编码进同一块 64 位 **Command List**（附带地址/数据 XOR 校验词）；
3. **Cache 维护与中断同步**：启动硬件前，对输入张量、权重、偏置、命令列表以及**输出目标张量区间**均执行 D-Cache Clean（防止脏缓存行在 NPU 写出期间被驱逐回写覆盖结果）；随后解除 `CMD_LIST_DONE | CMD_LIST_ERR` 中断屏蔽并写 `GLB_CMD_LIST_START` 启动硬件；调用线程睡眠于信号量直至中断服务程序（ISR）唤醒，最后对输出区间执行 D-Cache Invalidate；
4. **池化与 CPU 同布局回退**：`SPPF` 中的 $5 \times 5$ 最大池化下发至 `PDP`（强制配置 `pad_value = -128`）；遇到 `C2PSA` 自注意力、`DWConv`、`Concat`/`Slice`/`Resize2x` 或超出硬件单行/单宽约束返回 `-ENOTSUP` 的算子时，自动路由至 CPU 定点实现，直接在 Arena 的 `NC16HW16` 布局上原地计算。

硬件与 CPU 协同执行单帧推理的时序如下图所示。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 900 404" width="900" height="404" style="width: 100%; max-width: 900px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-y3" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-y3-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="20" y="14" width="126" height="34" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2"/>
  <text x="83" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">应用程序</text>
  <rect x="196" y="14" width="144" height="34" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="268" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">异构图执行器</text>
  <rect x="386" y="14" width="146" height="34" rx="6" fill="rgba(16,185,129,0.10)" stroke="#10b981" stroke-width="1.2"/>
  <text x="459" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">NVDLA 驱动</text>
  <rect x="578" y="14" width="136" height="34" rx="6" fill="rgba(16,185,129,0.16)" stroke="#10b981" stroke-width="1.3"/>
  <text x="646" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">NVDLA 硬件</text>
  <rect x="754" y="14" width="128" height="34" rx="6" fill="rgba(245,158,11,0.12)" stroke="#d97706" stroke-width="1.2"/>
  <text x="818" y="35" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">CPU 回退内核</text>
  <g stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.3" stroke-dasharray="4 4">
    <line x1="83" y1="48" x2="83" y2="390"/>
    <line x1="268" y1="48" x2="268" y2="390"/>
    <line x1="459" y1="48" x2="459" y2="390"/>
    <line x1="646" y1="48" x2="646" y2="390"/>
    <line x1="818" y1="48" x2="818" y2="390"/>
  </g>
  <line x1="83" y1="76" x2="266" y2="76" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-y3)"/>
  <text x="175" y="69" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">preprocess_rgb + D-Cache Clean</text>
  <rect x="180" y="94" width="704" height="238" rx="6" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.1" stroke-dasharray="6 3"/>
  <rect x="180" y="94" width="186" height="20" rx="4" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1"/>
  <text x="273" y="108" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">loop 遍历 Op Table (0 .. N-1)</text>
  <rect x="192" y="122" width="516" height="134" rx="5" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1"/>
  <text x="202" y="137" font-size="10" font-weight="600" fill="#10b981">[NPU 路径] Conv / Conv+SiLU / Conv+EW / MaxPool</text>
  <line x1="268" y1="154" x2="457" y2="154" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-y3)"/>
  <text x="362" y="148" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">下发算子描述符</text>
  <rect x="448" y="162" width="22" height="24" rx="3" fill="rgba(16,185,129,0.22)" stroke="#10b981" stroke-width="1"/>
  <text x="478" y="178" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">2D Tiling + 64-bit CmdList + Clean + irq_arm</text>
  <line x1="459" y1="198" x2="644" y2="198" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-y3-g)"/>
  <text x="552" y="192" text-anchor="middle" font-size="10" font-weight="600" fill="#10b981">写 GLB_CMD_LIST_START</text>
  <line x1="646" y1="222" x2="461" y2="222" stroke="#10b981" stroke-width="1.5" stroke-dasharray="4 2" marker-end="url(#arr-y3-g)"/>
  <text x="552" y="216" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">CMD_LIST_DONE 中断唤醒</text>
  <line x1="459" y1="244" x2="270" y2="244" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-y3)"/>
  <text x="362" y="238" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Invalidate 输出区 · 返回 0</text>
  <rect x="192" y="264" width="680" height="58" rx="5" fill="rgba(245,158,11,0.06)" stroke="#d97706" stroke-width="1"/>
  <text x="202" y="279" font-size="10" font-weight="600" fill="#d97706">[CPU 回退路径] C2PSA Attn / DWConv / Concat / Resize2x</text>
  <line x1="268" y1="296" x2="816" y2="296" stroke="#d97706" stroke-width="1.3" marker-end="url(#arr-y3)"/>
  <text x="542" y="290" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">在同一 NC16HW16 Tensor Arena 上原地定点计算</text>
  <line x1="818" y1="312" x2="270" y2="312" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.2" stroke-dasharray="4 2" marker-end="url(#arr-y3)"/>
  <line x1="268" y1="352" x2="85" y2="352" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" stroke-dasharray="4 2" marker-end="url(#arr-y3)"/>
  <text x="175" y="346" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">整网推理完成</text>
  <rect x="20" y="362" width="320" height="28" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.2"/>
  <text x="180" y="380" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Invalidate 输出头 → 反量化 → 无 NMS Top-K 解码</text>
</svg>
</div>

### 6.3 YOLOv26 无 NMS 端到端检测头解码

推理结束后，应用程序对 P3、P4、P5 三个尺度的输出头张量执行 D-Cache Invalidate，并按各自记录的量化因子 `scale` 将 `int8` 元素反量化为浮点值：

$$v = q \cdot s_{\text{out}}$$

得益于 YOLOv26 的两项架构改进，边缘端后处理极为简洁：由于移除了 DFL，回归通道直接给出相对于网格中心 $(g_x + 0.5, g_y + 0.5)$ 与当前步长 `stride` 的连续边界框偏移，无需执行 16-bin `Softmax` 与加权求积分；同时，一对一预测头在训练期已通过一对一标签分配抑制了同一目标的重复激活，推理期只需对类别置信度执行 Sigmoid（或直接在 logit 域按反函数阈值 $\text{logit}_{\min} = \ln\frac{p_{\min}}{1 - p_{\min}}$ 提前剪枝，跳过大量低置信度网格的 `expf` 计算），再选取置信度最高的 Top-K 个候选框并映射回原图坐标系，即可直接输出最终检测结果，省去了传统 YOLO 中耗时且分支密集的逐类 NMS 排序与 IoU 抑制循环。

## 7. 逐层数值对齐与部署验证方法

在嵌入式 NPU 上首次点亮整网模型时，单个算子的舍入规则偏差、填充通道未清零或 Cache 漏刷都可能经几十层传播演变为最终检测结果完全失效。工程实践中应建立三级递进验证体系：

1. **单算子逐字节（Bit-Exact）回归**：针对 `1×1`（含 `C2PSA` 投影）、`3×3`、非对称 padding、非 16 对齐通道、融合 SiLU LUT、融合残差加及触发行条带切分的大尺寸用例，将硬件输出与 64 位中间精度的 CPU 定点参考实现逐字节比对，要求全部有效通道 0 误差；
2. **整网逐算子指纹（Per-Op Checksum）比对**：利用图执行器的 `force_cpu` 开关先在纯 CPU 定点模式下跑通一帧标准测试图，经 `after_op` 钩子记录每个输出张量（跳过末通道组 padding lane）的校验和作为黄金基准（Golden Checksums）；随后切换至 NVDLA 硬件加速模式复跑同一帧图像，一旦某层指纹偏离即精确锁定首个出错算子编号；
3. **端到端精度与性能评估**：确认硬件执行与定点参考 100% 逐字节一致后，再在验证集上统计量化模型与原始浮点 ONNX 模型的 mAP 差异（检验 PTQ 校准集与每层量化尺度是否合理），并借助微秒级硬件时间戳分别度量网络 NPU 算子占比、CPU 回退耗时及端到端单帧延迟。

## 8. 结语

YOLOv26 在 NVDLA 架构上的完整落地，本质上是将现代神经网络的计算图语义逐步收敛为固定功能数据流硬件可直接消化的静态契约：在编译期通过 BN 折叠、`Conv + SiLU`/`Conv + Add` 融合、对称逐通道 INT8 量化、256 项定点 LUT 构造、原子布局重排与静态 Tensor Arena 复用，将模型转化为零动态分配的紧凑二进制；在运行期通过 CBUF 二维零拷贝分块、64 位命令列表批量提交、严格的 Cache 一致性维护以及共享 `NC16HW16` 布局的 NPU/CPU 异构协同，再结合 YOLOv26 原生去 DFL 与无 NMS 检测头的轻量后处理，最终在资源受限的嵌入式平台上实现高精度、低延迟的端到端目标检测推理。
