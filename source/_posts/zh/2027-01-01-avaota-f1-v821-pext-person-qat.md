---
title: 面向全志 V821 的轻量 QAT 人形检测网络架构与实现
date: 2027-01-01 17:30:00
mathjax: true
tags: [Allwinner, V821, RISC-V, Andes, P-Extension, QAT, RepVGG, Person-Detection, Avaota-F1]
---

### 摘要

在缺乏独立神经网络加速器（NPU）、仅依赖单核 RISC-V Packed-SIMD 扩展的低功耗边缘处理器上部署实时目标检测器，需要将网络拓扑、数值量化策略与底层微核访存特征联合设计。针对全志 V821B（单核 Andes A27L2，支持 RISC-V P 扩展 `p0p5`，64 MiB DDR2），本文提出面向 Packed-SIMD 指令吞吐优化的单类人形检测网络 `PExtPersonNet-320x192`。该网络舍弃算术强度偏低的深度可分离卷积，采用全网通道 16 对齐的标准卷积骨干，结合训练期三分支结构重参数化（RepConv）、全局有界激活（$\mathrm{ReLU6}$）以及与板端 C 推理引擎逐算子对齐的掩码直通估计量化感知训练（Masked-STE QAT），实现零重定量化多尺度拼接与零拷贝权重折叠。在完整 COCO 2017 `val2017`（5,000 张图像）上，纯 COCO 基线 `v1` 取得 $50.95\%$ INT8 $\mathrm{AP}_{50}$；经 7 个多源监控数据集与夜间红外困难负样本域适配的 `v2.1` 取得 $50.05\%$ INT8 $\mathrm{AP}_{50}$（相对 FP32 零量化掉点）。在 Avaota F1 实机 898 帧全量同口径评测中，`PExtPersonNet-320x192 v2.1` 以 $362.4\ \text{KiB}$ INT8 权重（完整 `.pnn` $399.3\ \text{KiB}$）运行，经初版 $2\times 2$ C 微核取得 $132.36\ \text{ms}$（$7.56\ \text{FPS}$，$1564\ \text{KiB}$ 驻留内存）；进一步引入手写零溢出 $4\times 4$ RV32 P-Ext 汇编微核、纯定点 `kmmac.u`+`sra.u`+`sclip32`+`insb` 输出尾段与 L1 动态分块后，在不改动任何模型权重且保持零精度损失的前提下将单帧延迟压至 **$78.41\ \text{ms}$（$12.75\ \text{FPS}$，$1820.2\ \text{MMAC/s}$，$1988\ \text{KiB}$ 驻留内存）**——较全志原厂闭源库 `pdet_320x192`（Release `2.0.0` / Model `4.2.0.0`，`160.28 ms`）快 $2.04\times$，在 $1280\times 720@15\ \text{FPS}$ 隔 8 帧 UVC 实时流中将纯 AI 线程单核 CPU 占用由原厂 $30.8\%$ 腰斩至 $16.2\%$（$-47.4\%$），并在未见过夜间监控目标召回率（原厂的 $3.4\times\text{–}3.9\times$）及 438 帧真实空景误报率（$0.0\%$ 对比原厂 $9.4\%$）上全面领先。

---

# 1. 引言

面向 IPC（网络摄像机）与电池低功耗视觉终端的边缘 SoC（如全志 V821B）往往受限于芯片面积与功耗预算，未集成独立 NPU，而是依托单核 32 位 RISC-V 处理器附带的 Packed-SIMD 扩展（Andes P-Extension `p0p5`）执行整型推理，并与图像信号处理器（ISP）、视频编码器（VE）共享仅 $64\ \text{MiB}$ 的片外 DDR2。在此类平台上直接部署通用轻量检测器（如 MobileNet-SSD、YOLOv5n）存在两类典型失配：

1. **算子吞吐与微架构失配**：深度可分离卷积（Depthwise Separable Convolution）虽降低了理论 MAC 计数，但其极低的算术强度在无多级大缓存的单核 MCU/SoC 上受限于访存带宽，实际推理延迟反而高于通道紧凑的标准 $3\times 3$ 卷积。
2. **多尺度融合与部署量化失配**：FPN/PANet 颈部频繁出现跨尺度特征拼接（Concat）与无界激活（如 $\mathrm{SiLU}$），在 8 位后训练量化（PTQ）下易受离群激活压缩有效动态范围，并在拼接节点引入额外的重定量化计算开销。

针对上述问题，本文围绕 V821B 的 `smaqa`（4 路 `int8 × int8 → int32` 饱和乘累加）指令管线，设计并端到端实测了 `PExtPersonNet-320x192`，主要工作如下：

- **硬件感知网络协同设计**：依据 Avaota F1 实测算子吞吐剖析，全网消除深度可分离卷积与残差跳连，强制所有隐藏通道满足 $C \equiv 0 \pmod{16}$，并将全局隐藏激活统一约束为 $\mathrm{ReLU6}\ [0,6]$，在仅 $362.4\ \text{KiB}$ 权重与 $480.0\ \text{KiB}$ 静态激活池下兼顾检测精度与指令并行度。
- **结构重参数化与硬件对齐 QAT**：提出基于区间梯度掩码的 $\mathrm{ReLU6}$ 伪量化方案，将训练期三分支 `RepConv` 折叠后的单卷积权重、零点偏置吸收及 1024 项查表尾段与板端 C 运行时逐位对齐，实现 INT8 QAT 相对 FP32 零掉点，且 P-Extension 与纯标量后端输出字节差异为 $0 / 20160$。
- **多源监控域适配与板端全量验证**：融合 COCO、CrowdHuman、WiderPerson、LLVIP、ExDark、VisDrone 与真实 IPC 难负样本构建 162,729 样本/轮的多域训练集，引入合成 850 nm 近红外退化模型，并在 Avaota F1 芯片上完成 898 帧真实监控与 40 帧 COCO `val2017` 全量同口径实测。

---

# 2. 硬件感知网络协同设计

### 2.1 Andes A27L2 P-Extension 算术强度约束

设特征图空间像素数为 $P = H_{\text{out}} W_{\text{out}}$，标准二维卷积与深度卷积的输入归约维度分别为 $K_{\text{std}} = k_h k_w C_{\text{in}}$ 与 $K_{\text{dw}} = k_h k_w$。在 $2\times 2$ 像素×输出通道分块、4 路循环展开的 `smaqa` 微核中，每条 `smaqa` 指令在单周期内完成 4 次 8 位有符号乘累加。忽略边界缓存失效，标准卷积与深度卷积的算术强度（每字节访存执行的 MAC 数）满足：

$$I_{\text{std}} = \frac{P \cdot C_{\text{out}} \cdot k_h k_w C_{\text{in}}}{P \cdot k_h k_w C_{\text{in}} + C_{\text{out}} \cdot k_h k_w C_{\text{in}} + P \cdot C_{\text{out}}} \approx \mathcal{O}\!\left(\min(P, C_{\text{out}})\right), \qquad I_{\text{dw}} = \frac{k_h k_w}{2 + \frac{k_h k_w}{P}} \le \frac{9}{2}$$

前期在 Avaota F1 上的算子实测证实：当 $K_{\text{std}} \equiv 0 \pmod{16}$ 时，标准 $3\times 3$ / $1\times 1$ 卷积可持续达到 $1.24\text{–}1.27\ \text{GMAC/s}$（较纯 RV32IMAFDC 标量加速 $5.6\times\text{–}6.0\times$）；而 Depthwise $3\times 3$ 卷积即便基于 `kmabb`/`kmatt` 向量化也仅获 $2.87\times$ 加速，拖累 MobileNetV2 整网有效吞吐至 $676.5\ \text{MMAC/s}$。据此确立四条拓扑设计准则：

1. **全标准卷积骨干**：全网不使用 Depthwise 卷积，采用通道精简的标准 $3\times 3$ 与 $1\times 1$ 卷积。
2. **通道 16 对齐**：所有隐藏层通道取 $C \in \{16, 32, 48, 64\}$，确保归约维 $K = k_h k_w C_{\text{in}}$ 恒为 16 的整数倍，消除 GEMM 内循环标量尾段。
3. **无残差直筒推理图**：采用训练期多分支、推理期单卷积折叠的 RepVGG 范式 [1]，消除运行时残差激活缓存，将激活池压至 $480.0\ \text{KiB}$。
4. **全局有界 $\mathrm{ReLU6}$**：全部 24 层隐藏卷积共享固定量化网格 $(s_a, z_a) = (\frac{6}{255}, -128)$，支持零重定量化拼接与低损 8 位量化。

### 2.2 宏观拓扑与逐层计算量分布

`PExtPersonNet-320x192` 结合 RepVGG/YOLOv6 风格单路骨干 [1, 3]、YOLOv5 风格 SPPF + FPN/PANet 双向颈部 [2] 与 MobileNetV2 有界激活 [4]。融合部署图包含 27 层卷积（含 13 层折叠 `RepConv`）、3 层 $5\times 5$ MaxPool、2 层 $2\times$ 最近邻上采样与 5 层零拷贝 `Concat`，共计 37 个算子、38 个张量。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 940 330" width="940" height="330" style="width: 100%; max-width: 940px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-arch-zh-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-arch-zh-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
    <marker id="arr-arch-zh-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
    <marker id="arr-arch-zh-p" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#8b5cf6"/>
    </marker>
  </defs>
  <text x="470" y="22" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">图 1：PExtPersonNet-320×192 融合后推理拓扑（362.4 KiB 权重 · 142.73 MMACs · 480 KiB Arena）</text>
  <rect x="14" y="42" width="106" height="62" rx="7" fill="var(--endspace-bg-primary, #ffffff)" stroke="#64748b" stroke-width="1.3"/>
  <text x="67" y="65" text-anchor="middle" font-size="10.5" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Input</text>
  <text x="67" y="81" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #52525b)">320×192×3</text>
  <text x="67" y="96" text-anchor="middle" font-size="8.5" fill="#64748b">C_pad=4 · s=1/255</text>
  <line x1="120" y1="73" x2="146" y2="73" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-arch-zh-b)"/>
  <rect x="150" y="42" width="118" height="62" rx="7" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="209" y="63" text-anchor="middle" font-size="10.2" font-weight="700" fill="#3b82f6">Stem + Stage 1</text>
  <text x="209" y="79" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">3×3 s2 (16) → Rep s2 (32)</text>
  <text x="209" y="94" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">1×1 (32) → 80×48×32</text>
  <line x1="268" y1="73" x2="294" y2="73" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-arch-zh-b)"/>
  <rect x="298" y="42" width="132" height="62" rx="7" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="364" y="63" text-anchor="middle" font-size="10.2" font-weight="700" fill="#3b82f6">Stage 2 (P3)</text>
  <text x="364" y="79" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Rep s2 + 2×Rep (48)</text>
  <text x="364" y="94" text-anchor="middle" font-size="8.6" font-weight="600" fill="#3b82f6">40×24×48 (53.1M)</text>
  <line x1="430" y1="73" x2="456" y2="73" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-arch-zh-b)"/>
  <rect x="460" y="42" width="132" height="62" rx="7" fill="rgba(59,130,246,0.12)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="526" y="63" text-anchor="middle" font-size="10.2" font-weight="700" fill="#3b82f6">Stage 3 (P4)</text>
  <text x="526" y="79" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Rep s2 + 2×Rep (64)</text>
  <text x="526" y="94" text-anchor="middle" font-size="8.6" font-weight="600" fill="#3b82f6">20×12×64 (24.3M)</text>
  <line x1="592" y1="73" x2="618" y2="73" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-arch-zh-b)"/>
  <rect x="622" y="42" width="142" height="62" rx="7" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1.4"/>
  <text x="693" y="63" text-anchor="middle" font-size="10.2" font-weight="700" fill="#8b5cf6">Stage 4 + SPPF (P5)</text>
  <text x="693" y="79" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">2×Rep (64) + 3×MP5</text>
  <text x="693" y="94" text-anchor="middle" font-size="8.6" font-weight="600" fill="#8b5cf6">10×6×64 → p5_lat (48)</text>
  <line x1="693" y1="104" x2="693" y2="140" stroke="#8b5cf6" stroke-width="1.5" marker-end="url(#arr-arch-zh-p)"/>
  <rect x="622" y="144" width="142" height="58" rx="7" fill="rgba(245,158,11,0.10)" stroke="#f59e0b" stroke-width="1.3"/>
  <text x="693" y="165" text-anchor="middle" font-size="10" font-weight="700" fill="#d97706">P5 Lateral (48)</text>
  <text x="693" y="181" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">10×6×48 · Up2×→20×12</text>
  <text x="693" y="195" text-anchor="middle" font-size="8.3" fill="var(--endspace-text-secondary, #52525b)">零拷贝 Concat</text>
  <line x1="622" y1="173" x2="596" y2="173" stroke="#f59e0b" stroke-width="1.5" marker-end="url(#arr-arch-zh-o)"/>
  <line x1="526" y1="104" x2="526" y2="140" stroke="#3b82f6" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-arch-zh-b)"/>
  <rect x="460" y="144" width="132" height="58" rx="7" fill="rgba(245,158,11,0.12)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="526" y="165" text-anchor="middle" font-size="10" font-weight="700" fill="#d97706">FPN P4 (p4_td)</text>
  <text x="526" y="181" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">Cat(112)→1×1→Rep(48)</text>
  <text x="526" y="195" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-secondary, #52525b)">20×12×48 · Up2×→40×24</text>
  <line x1="460" y1="173" x2="434" y2="173" stroke="#f59e0b" stroke-width="1.5" marker-end="url(#arr-arch-zh-o)"/>
  <line x1="364" y1="104" x2="364" y2="140" stroke="#3b82f6" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-arch-zh-b)"/>
  <rect x="298" y="144" width="132" height="58" rx="7" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="364" y="165" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">FPN P3 (p3_out)</text>
  <text x="364" y="181" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-secondary, #52525b)">Cat(96)→1×1→Rep(32)</text>
  <text x="364" y="195" text-anchor="middle" font-size="8.4" fill="var(--endspace-text-secondary, #52525b)">40×24×32</text>
  <line x1="364" y1="202" x2="364" y2="236" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-arch-zh-g)"/>
  <path d="M 412 202 L 412 222 L 456 222 L 456 258" fill="none" stroke="#10b981" stroke-width="1.4" marker-end="url(#arr-arch-zh-g)"/>
  <line x1="526" y1="202" x2="526" y2="236" stroke="#f59e0b" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-arch-zh-o)"/>
  <rect x="298" y="240" width="132" height="54" rx="7" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#10b981" stroke-width="1.4"/>
  <text x="364" y="261" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">Head P3 (1×1→15)</text>
  <text x="364" y="277" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">40×24×3A · 小目标人像</text>
  <text x="364" y="290" text-anchor="middle" font-size="8.2" fill="#10b981">[7×16, 13×32, 22×54]</text>
  <rect x="460" y="240" width="132" height="54" rx="7" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="526" y="260" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">PAN P4 → Head P4</text>
  <text x="526" y="276" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">p3_dn+Cat(80)→Rep(48)</text>
  <text x="526" y="289" text-anchor="middle" font-size="8.2" fill="#10b981">20×12×15 [24×64..64×132]</text>
  <line x1="592" y1="267" x2="618" y2="267" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-arch-zh-g)"/>
  <line x1="693" y1="202" x2="693" y2="236" stroke="#f59e0b" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-arch-zh-o)"/>
  <rect x="622" y="240" width="142" height="54" rx="7" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="1.4"/>
  <text x="693" y="260" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">PAN P5 → Head P5</text>
  <text x="693" y="276" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">p4_dn+Cat(96)→Rep(48)</text>
  <text x="693" y="289" text-anchor="middle" font-size="8.2" fill="#10b981">10×6×15 [68×148..190×184]</text>
  <line x1="764" y1="267" x2="796" y2="267" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-arch-zh-g)"/>
  <rect x="800" y="144" width="126" height="150" rx="8" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.4"/>
  <text x="863" y="170" text-anchor="middle" font-size="10.5" font-weight="700" fill="#10b981">单类检测解码</text>
  <text x="863" y="191" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">3,780 个先验框</text>
  <text x="863" y="209" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">5 维：[tx,ty,tw,th,obj]</text>
  <text x="863" y="227" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">反量化 + Sigmoid</text>
  <text x="863" y="245" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">NMS (IoU 0.45)</text>
  <text x="863" y="271" text-anchor="middle" font-size="9.2" font-weight="700" fill="#3b82f6">0.25 ms 解码</text>
  <text x="470" y="318" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">全部 24 层隐藏卷积采用 ReLU6 [0, 6]（共享 scale=6/255, zp=-128），隐藏通道均为 16 的整数倍（16/32/48/64）</text>
</svg>
</div>

**表 1：`PExtPersonNet-320x192` 逐阶段参数量与计算量统计（按运行时 4 通道对齐 `Cin_pad` 计）**

| 模块阶段 | 构成层 | 输出尺寸 ($W\times H\times C$) | 融合后参数量 | 计算量 (MMACs) | 算力占比 |
| --- | --- | --- | ---: | ---: | ---: |
| Stem + Stage 1 | `stem`, `s1_a`(Rep), `s1_b`(1×1) | $80\times 48\times 32$ | 6,144 | 30.47 | $21.3\%$ |
| Stage 2 (P3) | `s2_a`(Rep s2), `s2_b`(Rep), `s2_c`(Rep) | $40\times 24\times 48$ | 55,440 | 53.09 | $37.2\%$ |
| Stage 3 (P4) | `s3_a`(Rep s2), `s3_b`(Rep), `s3_c`(Rep) | $20\times 12\times 64$ | 101,568 | 24.34 | $17.1\%$ |
| Stage 4 + SPPF (P5) | `s4_a`(Rep s2), `s4_b`(Rep), `sppf` | $10\times 6\times 64$ | 84,192 | 5.03 | $3.5\%$ |
| FPN Top-Down | `p5_lat`, `p4_td_1/2`, `p3_td_1/2` | $40\times 24\times 32$ | 41,680 | 18.25 | $12.8\%$ |
| PANet Bottom-Up | `p3_down`, `p4_bu_1/2`, `p4_down`, `p5_bu_1/2` | $10\times 6\times 48$ | 80,144 | 10.87 | $7.6\%$ |
| 3-Scale Heads | `head_p3`, `head_p4`, `head_p5` ($1\times 1\to 15$) | $40\times 24 / 20\times 12 / 10\times 6$ | 1,965 | 0.67 | $0.5\%$ |
| **总计** | **27 层卷积（含 13 层融合 RepConv）** | — | **371,133 ($362.4\ \text{KiB}$)** | **142.73** | **$100.0\%$** |

---

# 3. 结构重参数化与硬件对齐量化感知训练

### 3.1 `RepConv` 代数折叠

在 Stage 1 浮点训练期，骨干与颈部中的 13 层核心 $3\times 3$ 卷积参数化为三分支结构：

$$\mathbf{y} = \mathrm{ReLU6}\!\Big(\mathrm{BN}_3(\mathbf{W}_3 * \mathbf{x}) + \mathrm{BN}_1(\mathbf{W}_1 * \mathbf{x}) + \mathrm{BN}_{\text{id}}(\mathbf{x})\Big)$$

其中当 $C_{\text{in}} \neq C_{\text{out}}$ 或步幅 $s > 1$ 时省略恒等分支。进入 QAT 前，先对每个分支将批归一化参数 $(\mu_c, \sigma_c^2, \gamma_c, \beta_c)$ 吸收至卷积核：

$$\mathbf{W}'_c = \frac{\gamma_c}{\sqrt{\sigma_c^2 + \varepsilon}}\,\mathbf{W}_c, \qquad b'_c = \beta_c - \frac{\gamma_c \mu_c}{\sqrt{\sigma_c^2 + \varepsilon}}$$

再将 $1\times 1$ 卷积核与恒等单位脉冲核零填充至 $3\times 3$ 空间尺寸并线性相加，得到单一推理卷积核：

$$\mathbf{W}_{\text{eq}} = \mathbf{W}'_3 + \mathrm{pad}_{3\times 3}(\mathbf{W}'_1) + \mathbf{W}'_{\text{id}}, \qquad \mathbf{b}_{\text{eq}} = \mathbf{b}'_3 + \mathbf{b}'_1 + \mathbf{b}'_{\text{id}}$$

随机输入数值校验显示，折叠前后三尺度检测输出的最大绝对误差不超过 $1.57\times 10^{-5}$。

### 3.2 掩码直通估计（Masked-STE）与精确硬件对齐 QAT

为使 PyTorch 训练期伪量化算子与板端 `.pnn` 推理代码（`ops_pext.c`）逐项等价 [5]，设计三类伪量化约束：

**1）逐输出通道对称权重量化**：对第 $c$ 个输出通道的融合权重 $\mathbf{W}_c$，计算对称缩放因子与伪量化权重：

$$s_w^{(c)} = \frac{\max\!\left(\|\mathbf{W}_c\|_\infty,\ 10^{-6}\right)}{127}, \qquad q_w(c) = \mathrm{clip}\!\left(\left\lfloor \frac{\mathbf{W}_c}{s_w^{(c)}} \right\rceil,\ -127,\ 127\right), \qquad \hat{\mathbf{W}}_c = s_w^{(c)} \cdot q_w(c)$$

**2）全局有界 $\mathrm{ReLU6}$ 掩码直通估计**：所有 24 层隐藏激活固定量化网格 $s_a = \frac{6}{255}, z_a = -128$，前向量化与反向梯度定义为：

$$\hat{x} = s_a \cdot \left\lfloor \frac{\mathrm{clip}(x, 0, 6)}{s_a} \right\rceil, \qquad \frac{\partial \mathcal{L}}{\partial x} = \frac{\partial \mathcal{L}}{\partial \hat{x}} \cdot \mathbb{I}(0 \le x \le 6)$$

消融实验表明，若反向传播遗漏区间指示函数 $\mathbb{I}(0 \le x \le 6)$，全部 24 层 $\mathrm{ReLU6}$ 梯度将退化为线性恒等映射，在 BN 已折叠的无归一化图中导致 QAT 首轮即由 $50.32\%$ 崩塌至 $0.01\%$。补齐区间掩码并配合线性 warmup、梯度裁剪（$\|\nabla\|_2 \le 2.0$）与 QAT EMA（$\tau = 0.995$）后，微调稳定收敛并反超 PTQ 与 FP32 基线。

**3）零点偏置吸收与零拷贝多尺度拼接**：将输入张量表示为 $x = s_x (q_x - z_x)$，任意像素 $p$ 在通道 $c$ 上的实数卷积输出可改写为纯整数 `smaqa` 内积加离线预计算偏置：

$$y_{p,c} = s_x s_w^{(c)} \left(\sum_{k=0}^{K-1} q_x(p, k)\, q_w(c, k)\right) + \tilde{b}_c, \qquad \tilde{b}_c = b_c - s_x z_x s_w^{(c)} \sum_{k=0}^{K-1} q_w(c, k)$$

输出端通过 1024 项定点查表（`fcvt.w.s rne` + `uclip32`）一步完成 $\mathrm{ReLU6}$ 与重定量化。由于所有待拼接特征张量 $A, B$ 严格满足 $s_A = s_B = \frac{6}{255}$ 与 $z_A = z_B = -128$，SPPF 与 FPN/PANet 中全部 5 处 `Concat` 满足：

$$q_{\text{cat}} = \big[\, q_A \;\big\|\; q_B \,\big]$$

无需任何乘加缩放即可直接按行 `memcpy`。三个无界检测头张量采用非对称逐张量观测量化，并固定安全边界 $[\min(x_{\min}, -8.0),\ \max(x_{\max}, 8.0)]$ 以防止背景锚点极端负 logit 饱和。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 250" width="920" height="250" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-qat-zh-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-qat-zh-o" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b"/>
    </marker>
    <marker id="arr-qat-zh-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="18" width="246" height="214" rx="9" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#3b82f6" stroke-width="1.4"/>
  <text x="137" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#3b82f6">Stage 1：FP32 RepConv 训练</text>
  <rect x="28" y="54" width="68" height="72" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6"/>
  <text x="62" y="84" text-anchor="middle" font-size="9.2" font-weight="600" fill="#3b82f6">3×3 Conv</text>
  <text x="62" y="100" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">+ BN</text>
  <rect x="103" y="54" width="68" height="72" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6"/>
  <text x="137" y="84" text-anchor="middle" font-size="9.2" font-weight="600" fill="#8b5cf6">1×1 Conv</text>
  <text x="137" y="100" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">+ BN</text>
  <rect x="178" y="54" width="68" height="72" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981"/>
  <text x="212" y="84" text-anchor="middle" font-size="9.2" font-weight="600" fill="#10b981">Identity</text>
  <text x="212" y="100" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">BN</text>
  <rect x="28" y="140" width="218" height="36" rx="5" fill="rgba(59,130,246,0.10)" stroke="#3b82f6"/>
  <text x="137" y="162" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">分支求和 → ReLU6 [0, 6]</text>
  <text x="137" y="196" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">7 数据集 162,729 样本/轮</text>
  <text x="137" y="213" text-anchor="middle" font-size="9.2" font-weight="700" fill="#3b82f6">v2.1 FP32 AP50 = 50.05%</text>
  <line x1="260" y1="125" x2="300" y2="125" stroke="#f59e0b" stroke-width="1.7" marker-end="url(#arr-qat-zh-o)"/>
  <text x="280" y="114" text-anchor="middle" font-size="8.5" font-weight="700" fill="#d97706">代数折叠</text>
  <rect x="304" y="18" width="286" height="214" rx="9" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="447" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#d97706">Stage 2：Masked-STE QAT</text>
  <rect x="320" y="54" width="254" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#f59e0b"/>
  <text x="447" y="73" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">单 3×3 Conv（W_eq = W3' + pad(W1') + Wid'）</text>
  <text x="447" y="89" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">融合最大误差 1.57e-05 · 逐通道对称 INT8</text>
  <rect x="320" y="108" width="254" height="58" rx="5" fill="rgba(245,158,11,0.10)" stroke="#f59e0b"/>
  <text x="447" y="127" text-anchor="middle" font-size="9.5" font-weight="700" fill="#d97706">有界 ReLU6 区间掩码直通估计</text>
  <text x="447" y="143" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-primary, #18181b)">前向：round(clamp(x,0,6) / (6/255)) × (6/255)</text>
  <text x="447" y="158" text-anchor="middle" font-size="8.5" fill="#d97706">反向：grad * I(0 &lt;= x &lt;= 6)</text>
  <text x="447" y="191" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Zero-shot PTQ: 49.70% → 5 Ep QAT</text>
  <text x="447" y="213" text-anchor="middle" font-size="9.5" font-weight="700" fill="#10b981">v2.1 QAT AP50 = 50.05%（0.00% 掉点）</text>
  <line x1="590" y1="125" x2="628" y2="125" stroke="#10b981" stroke-width="1.7" marker-end="url(#arr-qat-zh-g)"/>
  <text x="609" y="114" text-anchor="middle" font-size="8.5" font-weight="700" fill="#10b981">直出</text>
  <rect x="632" y="18" width="274" height="214" rx="9" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#10b981" stroke-width="1.5"/>
  <text x="769" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#10b981">V821 .pnn 运行时（ops_pext.c）</text>
  <rect x="648" y="54" width="242" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981"/>
  <text x="769" y="73" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">NHWC 权重打包 + zp_in 吸收进 Bias</text>
  <text x="769" y="89" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">2×2 分块 4× 展开 smaqa · 零尾循环</text>
  <rect x="648" y="108" width="242" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981"/>
  <text x="769" y="127" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">统一 ReLU6 1024 项 LUT 尾段</text>
  <text x="769" y="143" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">fcvt.w.s rne + uclip32(10) · 零拷贝 Concat</text>
  <rect x="648" y="162" width="242" height="56" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981"/>
  <text x="769" y="182" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">Avaota F1 实测：132.36 ms (7.56 FPS)</text>
  <text x="769" y="198" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-primary, #18181b)">399.3 KiB .pnn · VmRSS 1564 KiB</text>
  <text x="769" y="212" text-anchor="middle" font-size="8.4" fill="#10b981">4.98× P-Ext 加速 · 0 / 20160 字节差异</text>
</svg>
</div>

---

# 4. 单类检测建模与多源监控域适配

### 4.1 竖向锚框回归与复合检测损失

在 $320\times 192$ 横屏输入下，三个检测尺度 $l \in \{3, 4, 5\}$（步幅 $s_l \in \{8, 16, 32\}$，网格 $40\times 24,\ 20\times 12,\ 10\times 6$）为每个网格单元分配 3 组竖向人像先验锚框 $(p_w, p_h)$，裁去多类别分类分支，仅输出 5 维向量 $(t_x, t_y, t_w, t_h, t_o)$（每尺度 15 通道，全图 3,780 个候选框）。边界框解码方程如下：

$$b_x = \big(2\sigma(t_x) - 0.5 + g_x\big)\cdot s_l, \qquad b_y = \big(2\sigma(t_y) - 0.5 + g_y\big)\cdot s_l$$

$$b_w = \big(2\sigma(t_w)\big)^2 p_w, \qquad b_h = \big(2\sigma(t_h)\big)^2 p_h, \qquad p_{\text{obj}} = \sigma(t_o)$$

训练目标函数采用 CIoU 边界框回归损失与 IoU 质量加权的二元交叉熵目标置信度损失联合优化：

$$\mathcal{L} = \lambda_{\text{box}} \frac{1}{N_{\text{pos}}} \sum_{i \in \mathcal{P}} \Big(1 - \mathrm{CIoU}(\hat{\mathbf{b}}_i, \mathbf{b}_i)\Big) + \sum_{l \in \{3,4,5\}} \lambda_l\, \mathcal{L}_{\text{BCE}}\!\left(\sigma(t_o^{(l)}),\ y_{\text{iou}}^{(l)}\right)$$

其中尺度权重 $(\lambda_3, \lambda_4, \lambda_5) = (4.0, 1.0, 0.4)$ 用以平衡高分辨率层（小目标）与低分辨率层的正负样本比例。

### 4.2 多源监控数据构建与合成 850 nm 近红外退化

仅使用 COCO 2017 训练的基线模型 `v1` 在白天街景上表现良好，但在真实监控场景下面临低照度/夜间红外域偏移与室内静态杂物误报。为此本文整合 7 类多源数据构建每轮 $162,729$ 样本的域适配训练集（`v2` 与难负样本加固版 `v2.1`）：

**表 2：多源监控域适配训练数据集构成（`v2.1`，每轮 162,729 样本）**

| 数据源 | 采样规模 / 轮 | 目标域覆盖与作用 |
| --- | ---: | --- |
| COCO 2017（含人 + 定向室内/街景难负样本） | `86,503` | 通用人体姿态、尺度与室内家具背景抑制 |
| CrowdHuman（可见体框 `vbox`）[6] | `15,000` | 密集遮挡与半身人体 |
| WiderPerson（行人/骑行/部分可见）[7] | `9,000` | 远距小目标与多视角监控行人 |
| LLVIP `visible/train`（步长 2，保留 `test` 未见）[8] | `6,012` | 真实夜间低照度道路监控行人 |
| ExDark（低光正样本 $\times 2$ + 低光难负样本）[9] | `10,018` | 极暗室内外光照与暗景非人干扰 |
| VisDrone（过滤高位俯拍行人）[10] | `2,484` | 高架斜视角与大俯角人体轮廓 |
| 真实 IPC 正样本（$\times 6$）+ 空景困难负样本（$\times 5$） | `19,962 + 13,750` | 办公遮挡、红外走廊、椅背衣物与夜间红外桌面（`v2.1` 仅取新空视频前 $65\%$，后 $35\%$ 严格留作未见验证） |

针对单通道 850 nm 夜间红外相机成像特性，在在线增强中引入倾角旋转（$\pm 16^\circ$，概率 $30\%$）、模拟桌面下半身遮挡（$12\%$）、宽幅尺度抖动（$0.45\text{–}1.55\times$）及合成近红外退化模型：

$$I_{\text{IR}}(u, v) = \mathrm{clip}\!\Big(V(u, v) \cdot \big(\mathbf{w}_{\text{lum}}^\top \mathbf{I}_{\text{RGB}}(u, v)\big)^\gamma + \eta(u, v),\; 0,\; 255\Big)$$

其中 $\mathbf{w}_{\text{lum}} = [0.299, 0.587, 0.114]^\top$，$V(u, v) = 1 - \alpha r^2(u, v)$ 模拟补光灯中心亮、四角暗的径向暗角，$\gamma \in [0.75, 1.35]$ 模拟红外增益曲线，$\eta \sim \mathcal{N}(0, \sigma_n^2)$ 为读出噪声。`v2.1` 将该退化在纯负样本上的触发概率由 $25\%$ 提升至 $40\%$，使数万张 COCO/ExDark 室内家具负样本在夜间红外灰度域下形成泛化抑制能力。

---

# 5. 实验与板端评测

### 5.1 训练设置与 COCO 2017 `val2017` 消融实验

全部训练在单卡 NVIDIA GeForce GTX 1660（6 GiB VRAM）上完成（Batch Size 128，AdamW 优化器，余弦退火学习率，模型 EMA）。`v1` 训练 50 轮 FP32 与 12 轮 QAT；`v2` 在 7 数据集上微调 20 轮 FP32 与 8 轮 QAT；`v2.1` 从 `v2` 权重出发执行 6 轮 FP32 微调（$\text{lr}=4\times 10^{-4}$）与 5 轮 QAT（$\text{lr}=8\times 10^{-5}$）。所有 COCO 指标均经 `pycocotools` 在完整 5,000 张 `val2017` 上评测。

**表 3：COCO 2017 `val2017`（5,000 张图像）量化消融与域适配演进**

| 模型与实验配置 | $\mathrm{AP}_{50}$ | $\mathrm{AP}_{50:95}$ | 相对同版 PTQ / FP32 变化 |
| --- | ---: | ---: | --- |
| `v1`（纯 COCO）FP32 RepConv | $50.52\%$ | $26.18\%$ | — |
| `v1` 折叠后 Zero-shot INT8 PTQ | $50.32\%$ | $25.34\%$ | $-0.20\%$ vs. FP32 |
| `v1` QAT（无 $\mathrm{ReLU6}$ 区间梯度掩码） | $0.01\%$ | $0.00\%$ | 首轮梯度失真崩塌 |
| **`v1` Masked-STE QAT（Ep 09）** | **$50.95\%$** | **$25.55\%$** | **$+0.63\%$ vs. PTQ（$+0.43\%$ vs. FP32）** |
| `v2`（7 数据集）FP32 → Masked-STE QAT | $49.95\% \to 49.95\%$ | $24.47\% \to 23.62\%$ | **$0.00\%$ 量化掉点** |
| `v2.1`（+ 夜间红外难负样本）FP32 → Zero-shot PTQ | $50.05\% \to 49.70\%$ | $24.59\% \to 23.53\%$ | $-0.35\%$ vs. FP32 |
| **`v2.1` Masked-STE QAT（Ep 05，最终部署版）** | **$50.05\%$** | **$23.76\%$** | **$0.00\%$ 掉点（$+0.35\%$ vs. PTQ）** |

### 5.2 Avaota F1 板端硬件效率与算子加速剖析

在 Avaota F1（V821B，Andes A27L2，musl Buildroot）上对比 P-Extension 与纯 RV32IMAFDC 标量后端，并在同一批 620 张监控图像上与全志原厂闭源库 `pdet_320x192`（Release `2.0.0`，Model `4.2.0.0`）进行连续推理耗时与内存对比：

**表 4：Avaota F1 单帧算子级耗时剖析（`PExtPersonNet-320x192 v2.1`，`--mode resident`）**

| 算子类别 | 纯标量 RV32IMAFDC (ms) | P-Ext v1 ($2\times 2$ C+LUT, ms) | **P-Ext v2 ($4\times 4$ ASM+纯定点, ms)** | 相对标量加速 |
| --- | ---: | ---: | ---: | ---: |
| Conv $3\times 3$ GEMM (`smaqa`) | $588.08$ | $99.01$ | **$63.20$** | **$9.31\times$** |
| Conv $1\times 1$ (`smaqa`) | $51.97$ | $11.41$ | **$7.27$** | **$7.15\times$** |
| 分块 `im2col` / 32-bit 重叠 `pack4` | $18.56$ | $18.81$ | **$5.84$** | **$3.18\times$** |
| MaxPool $5\times 5$ (`smax8`) | $0.76$ | $0.19$ | **$0.19$** | **$3.91\times$** |
| Concat / Upsample / Weight I/O / Decode | $1.41$ | $1.48$ | **$1.38$** | — |
| **整网推理总计（0.143 GMACs）** | **$662.80$** | **$132.98$ (1073 MMAC/s)** | **$78.41$ (1820.2 MMAC/s)** | **$8.45\times$** |

> **零精度损失微核重构说明**：P-Ext v2 在模型加载阶段一次性完成权重 4 通道交错预重排（仅增约 $424\ \text{KiB}$ 内存，整进程 `VmRSS` $1988\ \text{KiB}$ 仍比原厂 $2240\ \text{KiB}$ 低 $11.2\%$），同时将全部 27 层 Conv（24 层 $\mathrm{ReLU6}$ + 3 层线性检测头）的浮点和 1024 字节 LUT 查表替换为单周期整数指令链 `kmmac.u` $\to$ `sra.u` $\to$ `sclip32` $\to$ `insb`，配合 16 个累加器零栈溢出 `4×4` 汇编主循环（`51` 条指令执行 `32` 条 `smaqa`）与 16 KiB L1 动态分块，在标准图 `0000004.png` 上 12/12 检出置信度保留至小数点后三位完全一致，278 帧现场监控实测均值稳定在 $78.29\ \text{ms}$。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 300" width="920" height="300" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="460" y="24" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">图 2：Avaota F1（V821B / 320×192）实测硬件效率与单核 CPU 对比</text>
  <rect x="130" y="38" width="14" height="10" rx="2" fill="#94a3b8"/>
  <text x="150" y="47" font-size="10" fill="var(--endspace-text-secondary, #52525b)">全志原厂 pdet_320x192</text>
  <rect x="335" y="38" width="14" height="10" rx="2" fill="#f59e0b"/>
  <text x="355" y="47" font-size="10" fill="#d97706">v2.1（初版 2×2 C 内核）</text>
  <rect x="545" y="38" width="14" height="10" rx="2" fill="#10b981"/>
  <text x="565" y="47" font-size="10" fill="#059669" font-weight="700">v2.1（4×4 ASM + 纯定点优化版）</text>
  <text x="18" y="88" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">单帧纯推理延迟</text>
  <text x="18" y="103" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">越低越优</text>
  <rect x="160" y="70" width="481" height="14" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="648" y="81" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">160.28 ms (6.24 FPS)</text>
  <rect x="160" y="88" width="397" height="14" rx="3" fill="#f59e0b" opacity="0.88"/>
  <text x="564" y="99" font-size="9.8" fill="#d97706">132.36 ms (7.56 FPS, -17.4%)</text>
  <rect x="160" y="106" width="235" height="14" rx="3" fill="#10b981"/>
  <text x="402" y="117" font-size="10.2" font-weight="700" fill="#059669">78.41 ms (12.75 FPS, 快 2.04× / 省 51.1%)</text>
  <text x="18" y="164" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">1/8 UVC 纯AI CPU</text>
  <text x="18" y="179" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">720p@15fps · Δnice</text>
  <rect x="160" y="146" width="462" height="14" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="629" y="157" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">30.8%（单次纯 CPU 156.0 ms）</text>
  <rect x="160" y="164" width="393" height="14" rx="3" fill="#f59e0b" opacity="0.88"/>
  <text x="560" y="175" font-size="9.8" fill="#d97706">26.2%（单次纯 CPU 133.5 ms）</text>
  <rect x="160" y="182" width="243" height="14" rx="3" fill="#10b981"/>
  <text x="410" y="193" font-size="10.2" font-weight="700" fill="#059669">16.2%（单次纯 CPU 81.5 ms，相对原厂 -47.4%）</text>
  <text x="18" y="240" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">驻留内存 VmRSS</text>
  <text x="18" y="255" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">独立进程 · 越低越优</text>
  <rect x="160" y="222" width="448" height="14" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="615" y="233" font-size="9.8" fill="var(--endspace-text-secondary, #52525b)">2240 KiB (2.19 MiB)</text>
  <rect x="160" y="240" width="313" height="14" rx="3" fill="#f59e0b" opacity="0.88"/>
  <text x="480" y="251" font-size="9.8" fill="#d97706">1564 KiB (1.53 MiB, -30.2%)</text>
  <rect x="160" y="258" width="398" height="14" rx="3" fill="#10b981"/>
  <text x="565" y="269" font-size="10.2" font-weight="700" fill="#059669">1988 KiB (含 4-ch 权重重排缓冲，仍较原厂 -11.2%)</text>
  <text x="160" y="290" font-size="9" fill="var(--endspace-text-secondary, #52525b)">UVC 实测均基于同一份 camera_capture_pext 代码（仅切换链接的检测静态库），严格统计 154 帧 / 20 次推理窗口内 /proc/stat Δnice。</text>
</svg>
</div>

**表 4B：Avaota F1 实况 UVC（1280×720@15 FPS，隔 8 帧推理 1 次）同框 CPU 实测对照**

| 实测指标（精确 154 帧 / 20 次推理窗口） | 全志原厂 `pdet_320x192` | `v2.1`（初版 C 内核） | **`v2.1`（4×4 ASM 优化版）** | 相对原厂优化 |
| --- | ---: | ---: | ---: | --- |
| 纯 AI 推理线程 CPU（`/proc/stat` `Δnice`） | $30.8\%$ (`312` ticks) | $26.2\%$ (`267` ticks) | **$16.2\%$ (`163` ticks)** | **$-47.4\%$（省 $14.6\%$ CPU）** |
| 单次推理纯 CPU 耗时 / 并发壁钟 | $156.0$ / $197.1\ \text{ms}$ | $133.5$ / $176.5\ \text{ms}$ | **$81.5$ / $110.5\ \text{ms}$** | **快 $74.5\ \text{ms}$** |
| UVC+ISP+VE+AI 整进程 CPU（`ΔPID`） | $59.4\%$ (`602` ticks) | $56.2\%$ (`572` ticks) | **$45.1\%$ (`455` ticks)** | **整进程省 $14.3\%$ CPU** |
| UVC 进程峰值内存（`VmHWM`） / 可执行体积 | $8228\ \text{KiB}$ / $988\ \text{KiB}$ | — / $547\ \text{KiB}$ | **$7656\ \text{KiB}$ / $552\ \text{KiB}$** | **内存 $-572\ \text{KiB}$，体积 $-44.1\%$** |

此外，我们将 `v2.1` 封装为与 `aw_person_detection_v821.h` 完全兼容的单文件替换库 `libaw_person_det_v821.{a,so}`（支持 `musl` 与 `glibc`，内置弱符号 `aw_image.h` 工具，替换原厂 5 个静态库无需修改业务代码），并在其上可选叠加 P-Ext `pbsada` 帧差运动门控。关于面向超低 CPU 量产需求的 $37.7\ \text{ms}$ 极速架构 `v2.1f` 与微核/蒸馏细节，详见续篇《V821 单核 38ms 人形检测：微内核、蒸馏与门控》。

### 5.3 898 帧真实监控全量纯板端定量评测

以下所有检出框与误报率均由四个模型在 **Avaota F1 芯片上独立推理输出**（统一置信度阈值 $\tau_{\text{conf}} = 0.45$，匹配阈值 $\text{IoU} \ge 0.40$）。

**表 5：620 帧分层监控基准集纯板端实测对比（$\tau_{\text{conf}} = 0.45$）**

| 测试子集（样本数） | 全志原厂 `pdet` | `v1` (纯 COCO) | `v2` (7 数据集) | **`v2.1` (最终版)** |
| --- | --- | --- | --- | --- |
| **未见过夜间 RGB**（LLVIP `test`, 100） | BoxRec $19.9\%$ / ImgRec $35.0\%$ (Prec $96.4\%$) | $45.6\%$ / $68.0\%$ ($91.9\%$) | $66.9\%$ / $87.0\%$ ($95.8\%$) | **$68.0\%$ / $88.0\%$ ($94.4\%$)，原厂 $3.4\times$** |
| **未见过夜间红外**（LLVIP IR, 100） | BoxRec $13.2\%$ / ImgRec $24.0\%$ (Prec $100.0\%$) | $27.6\%$ / $47.0\%$ ($96.2\%$) | $49.6\%$ / $72.0\%$ ($95.7\%$) | **$51.1\%$ / $74.0\%$ ($95.2\%$)，原厂 $3.9\times$** |
| **11 路真实 IPC 正样本**（173） | BoxRec $19.4\%$ / ImgRec $42.2\%$ (Prec $100.0\%$) | $39.3\%$ / $78.0\%$ ($95.1\%$) | $55.4\%$ / $86.7\%$ ($98.2\%$) | **$55.2\%$ / $86.7\%$ ($97.3\%$)，原厂 $2.8\times$** |
| **纯空 IPC 误报集**（247，$\downarrow$） | $6/247$（$2.4\%$，椅背外套 $40.0\%$） | $28/247$（$11.3\%$） | $0/247$（$0.0\%$） | **$0/247$（$0.0\%$）** |

**表 6：278 帧现场监控实录视频纯板端实测对比（$\tau_{\text{conf}} = 0.45$；板端均值 `v2.1` $132.56\ \text{ms}$ vs. 原厂 $160.49\ \text{ms}$）**

| 实录场景类别（抽帧数） | 全志原厂 `pdet` | `v1` | `v2` | **`v2.1`** | `v2.1` 严格未见帧 |
| --- | --- | --- | --- | --- | --- |
| 空景 1：客厅沙发与玩偶（45，$\downarrow$） | $0/45$ ($0.0\%$) | $15/45$ ($33.3\%$) | $0/45$ ($0.0\%$) | **$0/45$ ($0.0\%$)** | 后 $35\%$：$0/16$ ($0.0\%$) |
| 空景 2：餐椅红衣与镜面（45，$\downarrow$） | $0/45$（$@0.40$ 误报 $4.4\%$） | $0/45$ ($0.0\%$) | $0/45$ ($0.0\%$) | **$0/45$ ($0.0\%$)** | 后 $35\%$：$0/16$ ($0.0\%$) |
| 空景 3：夜间红外办公叠箱（56，$\downarrow$） | $29/56$ ($51.8\%$) | $0/56$ ($0.0\%$) | $0/56$ ($0.0\%$) | **$0/56$ ($0.0\%$)** | 后 $35\%$：$0/20$ ($0.0\%$) |
| 空景 4：夜间红外杂乱工位（45，$\downarrow$） | $6/45$ ($13.3\%$) | $3/45$ ($6.7\%$) | $38/45$ ($84.4\%$) | **$0/45$ ($0.0\%$)** | 后 $35\%$：$0/16$ ($0.0\%$) |
| 正样本 1：户外林荫远距行人（44，$\uparrow$） | $0/44$ ($0.0\%$) | $1/44$ ($2.3\%$) | $9/44$ ($20.5\%$) | **$14/44$ ($31.8\%$)** | $100\%$ 未见（零背景误报） |
| 正样本 2：大角度俯拍人员（43，$\uparrow$） | $17/43$ ($39.5\%$) | $29/43$ ($67.4\%$) | $37/43$ ($86.0\%$) | **$34/43$ ($79.1\%$)** | $100\%$ 未见（$@0.40$ 达 $88.4\%$） |

汇总两套真实监控评测集中的全部 **438 帧纯空景画面**（$247 + 191$），全志原厂在 $\tau_{\text{conf}}=0.45$ 下出现 $41/438$（$9.4\%$）误报，`v1` 为 $46/438$（$10.5\%$），而 **`v2.1` 取得 $0/438$（$0.0\%$）零误报**（放宽至 $\tau_{\text{conf}}=0.40$ 亦仅 $1/438 = 0.23\%$）。此外，在 40 张 COCO 2017 `val2017` 抽样公开图（28 张多人复杂场景 + 12 张室内/宠物空景）的纯板端对比中，`v2.1` 以 $132.44\ \text{ms}$ 取得 $51.7\%$ 目标召回（对比原厂 $161.98\ \text{ms}$ 与 $41.4\%$）。

### 5.4 公开数据集纯板端定性对比

为保证评测可复现性与隐私合规，本文所有可视化对比均基于公开学术数据集（LLVIP `visible/test` 与 COCO 2017 `val2017`），且检测框全部取自 Avaota F1 板端实跑结果（**青色**为真值 GT，**玫红色**为全志原厂 `pdet` 板端输出，**亮橙色**为 `PExtPersonNet v2.1` 板端输出，$\tau_{\text{conf}}=0.45$）。

![图 3：Avaota F1 板端在公开夜间监控数据集 LLVIP visible/test（RGB 与红外灰度）上的三色对比](/images/post/2027-01-01-avaota-f1-v821-pext-person-qat/board_llvip_night_compare.png)

如图 3 所示，在未见过夜间低照度道路监控（RGB 与红外灰度）中，全志原厂在 12 个典型切片里有 10 帧完全漏检（`AW=0`），而 `v2.1` 亮橙色框准确检出绝大部分骑行与步行目标。

![图 4：Avaota F1 板端在公开数据集 COCO 2017 val2017 多人复杂场景与室内空景上的三色对比](/images/post/2027-01-01-avaota-f1-v821-pext-person-qat/board_coco_val2017_compare.png)

如图 4 所示，在公开 COCO `val2017` 多人遮挡、远距雪景与低光场景中，`v2.1` 的召回显著高于原厂（如 `000000142971` 检出 $4/4$ vs. $1/4$，`000000534605` 检出 $3/3$ vs. $1/3$）；在第 10 格未见过的空卧室图 `000000000632` 中，原厂将门后悬挂的黑色外套误报为人（`AW 0.45`），而经过难负样本加固的 `v2.1` 保持零误报。

---

# 6. 局限性与讨论

1. **输入分辨率下限**：受 $320\times 192$ 输入与最小步幅 $s_3 = 8$（$40\times 24$ 特征图）约束，像素高度小于 $14\ \text{px}$ 的超远距行人或仅露头顶的重度遮挡工位人员仍存在漏检风险。若部署端允许将延迟放宽至 $\sim 210\ \text{ms}$，将输入提升至 $384\times 224$ 或增加 P2 辅助特征层可进一步改善小目标召回。
2. **静态单帧与时序滤波**：本文评测全部基于单帧独立推理。实际 IPC 工程部署中，在单帧低误报模型之上叠加多帧跟踪确认（如连续 $2/3$ 帧命中）可进一步降低偶发瞬态误报。
3. **跨摄像头红外泛化**：`v2` 到 `v2.1` 的对比表明，针对特定夜间红外杂乱桌面引入负样本并提升合成红外退化比例可彻底消除误报且不损伤召回，但对于差异极大的鱼眼畸变或高对比度强逆光场景，仍需持续扩充对应域的难负样本。

---

# 7. 结论

本文围绕全志 V821B 单核 Andes A27L2 的 Packed-SIMD 硬件约束，提出了软硬协同设计的单类人形检测网络 `PExtPersonNet-320x192`。通过消除深度可分离卷积、约束 16 通道对齐、折叠 `RepConv` 三分支、引入带区间梯度掩码的 $\mathrm{ReLU6}$ 精确对齐 QAT 以及多源监控域适配，模型在 $362.4\ \text{KiB}$ INT8 权重规模下维持 $50.05\%$ COCO `val2017` $\mathrm{AP}_{50}$（量化零掉点）；进一步结合零溢出 $4\times 4$ RV32 P-Ext 汇编微核与纯定点重排，在 Avaota F1 上将单帧推理延迟压缩至 **$78.41\ \text{ms}$（$12.75\ \text{FPS}$，$1820.2\ \text{MMAC/s}$，$1988\ \text{KiB}$ 驻留内存）**，在 720p@15 FPS 隔 8 帧 UVC 实测中仅占 **$16.2\%$ 单核 AI CPU**（较原厂 $30.8\%$ 降低 $47.4\%$），并在 898 帧真实监控与公开数据集全量对比中全面超越原厂闭源检测库。

---

# 参考文献

- [1] X. Ding, X. Zhang, N. Ma, J. Han, G. Ding, and J. Sun. *RepVGG: Making VGG-style ConvNets Great Again*. In Proc. IEEE/CVF CVPR, 2021.
- [2] G. Jocher et al. *YOLOv5*. Ultralytics, 2020.
- [3] C. Li et al. *YOLOv6: A Single-Stage Object Detection Framework for Industrial Applications*. arXiv:2209.02976, 2022.
- [4] M. Sandler, A. Howard, M. Zhu, A. Zhmoginov, and L.-C. Chen. *MobileNetV2: Inverted Residuals and Linear Bottlenecks*. In Proc. IEEE/CVF CVPR, 2018.
- [5] B. Jacob et al. *Quantization and Training of Neural Networks for Efficient Integer-Arithmetic-Only Inference*. In Proc. IEEE/CVF CVPR, 2018.
- [6] S. Shao et al. *CrowdHuman: A Benchmark for Detecting Human in a Crowd*. arXiv:1805.00123, 2018.
- [7] S. Zhang, Y. Xie, J. Wan, H. Xia, S. Z. Li, and G. Guo. *WiderPerson: A Diverse Dataset for Dense Pedestrian Detection in the Wild*. IEEE Trans. Multimedia (TMM), 2020.
- [8] X. Jia, C. Zhu, M. Li, W. Tang, and W. Zhou. *LLVIP: A Visible-Infrared Paired Dataset for Low-Light Vision*. In Proc. IEEE/CVF ICCV Workshops, 2021.
- [9] Y. P. Loh and C. S. Chan. *Getting to Know Low-Light Images with the Exclusively Dark Dataset*. Computer Vision and Image Understanding (CVIU), 2019.
- [10] P. Zhu et al. *Detection and Tracking Meet Drones Challenge*. IEEE Trans. Pattern Analysis and Machine Intelligence (TPAMI), 2021.
