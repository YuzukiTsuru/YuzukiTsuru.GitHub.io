---
title: 面向全志 V821 的轻量 QAT 人形检测网络架构与实现
date: 2027-01-01 17:30:00
tags: [Allwinner, V821, RISC-V, Andes, P-Extension, QAT, RepVGG, Person-Detection, Avaota-F1]
---

在无独立 NPU 的低功耗边缘 SoC 上部署目标检测模型，网络拓扑必须与处理器的指令吞吐特征和内存层次协同设计。本文针对全志 V821B（单核 Andes A27L2，支持 RISC-V P 扩展 `p0p5`，64 MiB DDR2）设计并实现了一款硬件感知单类人形检测网络 `PExtPersonNet-320x192`，通过结构重参数化（RepConv）、全局有界激活（ReLU6）以及与板端 C 运行时逐算子对齐的量化感知训练（QAT），在完整 COCO 2017 `val2017`（5,000 张图像）上取得 `50.95%` 的 INT8 `person AP50`。在 Avaota F1 实机评测中，该模型以 `362.4 KiB` INT8 权重（`.pnn` 总计 `399.3 KiB`）、`1564 KiB` 峰值内存与 `133.38 ms`（`7.50 FPS`）延迟，在体积、内存、速度与实景检出率四个维度全面优于全志原厂闭源人形检测库 `pdet_320x192`（`461.2 KiB`、`2240 KiB`、`152.00 ms`）。

---

# 1. 硬件约束分析与网络设计准则

前期针对 YOLOv5m、ResNet-18 与 MobileNetV2 在 Avaota F1 上的实机剖析（详见《全志 V821 RISC-V P 扩展 ONNX 算子实现与评测》）揭示了 Andes A27L2 P 扩展的算力分布规律：

1. **标准卷积优先于深度可分离卷积**：在 `2×2` 分块、4 路展开的 `smaqa`（4 路 `int8 × int8 → int32` 乘累加）微核上，标准 `3×3` / `1×1` 卷积可持续维持 `1.24–1.27 GMAC/s`（相对纯 RV32IMAFDC 标量加速 `5.6×–6.0×`）。与之相比，Depthwise `3×3` 卷积算术强度偏低，即便基于 `kmabb`/`kmatt` 向量化也仅实现 `2.87×` 加速，导致 MobileNetV2 整网有效吞吐降至 `676.5 MMAC/s`。因此，`PExtPersonNet` 全网不使用任何 Depthwise 卷积，全部采用通道精简的标准卷积。
2. **全网通道 16 对齐**：`smaqa` 内循环沿归约维 `K = kh × kw × Cin` 以 16 字节步进。将所有隐藏层通道数约束为 16 的整数倍（`16 / 32 / 48 / 64`），可彻底消除 GEMM 内循环的标量尾段。
3. **全局 `ReLU6 [0, 6]` 实现零拷贝拼接与低损量化**：SPPF 与 FPN/PANet 引入多处多分支 `Concat`。当全网隐藏层统一使用 `ReLU6` 时，所有隐藏激活共享精确一致的量化参数（`scale = 6/255`，`zp = -128`），使 `Concat` 退化为无重定量化开销的 `memcpy`，并避免常规 PTQ 校准中的离群激活压缩动态范围。
4. **64 MiB DDR2 共存预算**：在保留 20 MiB ION `size_pool` 供 VIN 与 CedarC VE 使用的前提下，系统可用内存约 15 MiB。模型将权重与静态激活池控制在 1 MiB 以内，支持 `--mode resident` 全权重常驻，消除存储 I/O 延迟。

---

# 2. `PExtPersonNet-320x192` 宏观架构与逐层规格

`PExtPersonNet-320x192` 采用 **RepVGG 风格单路骨干 + SPPF + FPN/PANet 双向颈部 + 三尺度竖向先验检测头** 拓扑。训练期骨干与颈部包含 13 个三分支 `RepConv` 模块，部署前经线性代数折叠合并为单一 `3×3` 卷积，最终运行时仅含 27 层标准卷积、3 层 `5×5` MaxPool、2 层 2× 最近邻上采样与 5 层零拷贝 `Concat`（合计 37 个算子、38 个张量）。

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
  <text x="470" y="22" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">PExtPersonNet-320×192 融合后推理拓扑（362.4 KiB 权重 · 142.73 MMACs · 480 KiB Arena）</text>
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
  <text x="863" y="271" text-anchor="middle" font-size="9.2" font-weight="700" fill="#3b82f6">0.24 ms 解码</text>
  <text x="470" y="318" text-anchor="middle" font-size="9.2" fill="var(--endspace-text-secondary, #52525b)">注：全部 24 层隐藏卷积均以 ReLU6 [0, 6] 激活（共享 scale=6/255, zp=-128），隐藏通道均为 16 的整数倍（16/32/48/64）</text>
</svg>
</div>

全网 27 层卷积的通道与算力统计如下（按运行时实际 4 通道对齐 `Cin_pad` 计算）：

| 模块阶段 | 构成层 | 输出尺寸 (`W×H×C`) | 融合后参数量 | 计算量 (MMACs) | 算力占比 |
| --- | --- | --- | ---: | ---: | ---: |
| Stem + Stage 1 | `stem`, `s1_a`(Rep), `s1_b`(1×1) | `80×48×32` | 6,144 | 30.47 | 21.3% |
| Stage 2 (P3) | `s2_a`(Rep s2), `s2_b`(Rep), `s2_c`(Rep) | `40×24×48` | 55,440 | 53.09 | 37.2% |
| Stage 3 (P4) | `s3_a`(Rep s2), `s3_b`(Rep), `s3_c`(Rep) | `20×12×64` | 101,568 | 24.34 | 17.1% |
| Stage 4 + SPPF (P5) | `s4_a`(Rep s2), `s4_b`(Rep), `sppf` | `10×6×64` | 84,192 | 5.03 | 3.5% |
| FPN Top-Down | `p5_lat`, `p4_td_1/2`, `p3_td_1/2` | `40×24×32` | 41,680 | 18.25 | 12.8% |
| PANet Bottom-Up | `p3_down`, `p4_bu_1/2`, `p4_down`, `p5_bu_1/2` | `10×6×48` | 80,144 | 10.87 | 7.6% |
| 3-Scale Heads | `head_p3`, `head_p4`, `head_p5` (`1×1→15`) | `40×24 / 20×12 / 10×6` | 1,965 | 0.67 | 0.5% |
| **总计** | **27 层卷积（含 13 层融合 RepConv）** | — | **371,133 (`362.4 KiB`)** | **142.73** | **100.0%** |

---

# 3. 结构重参数化与精确对齐硬件的 QAT 机制

### 3.1 RepConv 三分支训练与等价单卷积折叠

为在仅 362 KiB 参数规模下保持多尺度特征表达能力，Stage 1–4 骨干与 FPN/PANet 颈部中的 13 层核心 `3×3` 卷积在 FP32 训练期采用三分支 `RepConv`（`3×3 Conv+BN` + `1×1 Conv+BN` + 恒等 `BN`）。Stage 1 完成后，`fuse_for_qat()` 将各分支的 BatchNorm 参数折叠至对应卷积核，零填充 `1×1` 核与单位脉冲核至 `3×3` 空间尺寸并线性求和，得到单个带偏置的纯 `3×3 Conv`。数值检验显示，融合前后三尺度输出的最大绝对误差仅 **`1.62 × 10⁻⁵`**。推理期既享有残差多分支的训练收益，又完全省去了残差分支内存驻留与 `ew_add` 算子开销，使全网静态激活池控制在 `480.0 KiB`。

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
  <text x="137" y="196" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">50 Epochs · COCO 70,484 图</text>
  <text x="137" y="213" text-anchor="middle" font-size="9.2" font-weight="700" fill="#3b82f6">FP32 AP50 = 50.52%</text>
  <line x1="260" y1="125" x2="300" y2="125" stroke="#f59e0b" stroke-width="1.7" marker-end="url(#arr-qat-zh-o)"/>
  <text x="280" y="114" text-anchor="middle" font-size="8.5" font-weight="700" fill="#d97706">代数折叠</text>
  <rect x="304" y="18" width="286" height="214" rx="9" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#f59e0b" stroke-width="1.4"/>
  <text x="447" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#d97706">Stage 2：精确对齐 QAT 微调</text>
  <rect x="320" y="54" width="254" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#f59e0b"/>
  <text x="447" y="73" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">单 3×3 Conv（W_f = W3 + pad(W1) + Wid）</text>
  <text x="447" y="89" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">融合最大误差 1.62e-05 · 逐通道对称 INT8 [-127, 127]</text>
  <rect x="320" y="108" width="254" height="58" rx="5" fill="rgba(245,158,11,0.10)" stroke="#f59e0b"/>
  <text x="447" y="127" text-anchor="middle" font-size="9.5" font-weight="700" fill="#d97706">Masked STE ReLU6 伪量化</text>
  <text x="447" y="143" text-anchor="middle" font-size="8.6" fill="var(--endspace-text-primary, #18181b)">前向：round(clamp(x,0,6) / (6/255)) × (6/255)</text>
  <text x="447" y="158" text-anchor="middle" font-size="8.5" fill="#d97706">反向：grad * ((x &gt;= 0) &amp; (x &lt;= 6)) 区间掩码</text>
  <text x="447" y="191" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">Zero-shot PTQ: 50.32% → 12 Ep QAT + EMA</text>
  <text x="447" y="213" text-anchor="middle" font-size="9.5" font-weight="700" fill="#10b981">QAT INT8 AP50 = 50.95% (+0.63%)</text>
  <line x1="590" y1="125" x2="628" y2="125" stroke="#10b981" stroke-width="1.7" marker-end="url(#arr-qat-zh-g)"/>
  <text x="609" y="114" text-anchor="middle" font-size="8.5" font-weight="700" fill="#10b981">直出</text>
  <rect x="632" y="18" width="274" height="214" rx="9" fill="var(--endspace-bg-secondary, #f4f4f5)" stroke="#10b981" stroke-width="1.5"/>
  <text x="769" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#10b981">V821 .pnn 运行时（ops_pext.c）</text>
  <rect x="648" y="54" width="242" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981"/>
  <text x="769" y="73" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">NHWC 权重打包 + zp_in 吸收进 Bias</text>
  <text x="769" y="89" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">2×2 分块 4× 展开 smaqa · 零尾循环</text>
  <rect x="648" y="108" width="242" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981"/>
  <text x="769" y="127" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--endspace-text-primary, #18181b)">统一 ReLU6 1024 项 LUT 尾段</text>
  <text x="769" y="143" text-anchor="middle" font-size="8.5" fill="var(--endspace-text-secondary, #52525b)">fcvt.w.s rne + uclip32(10) · 零重定量化拼接</text>
  <rect x="648" y="162" width="242" height="56" rx="5" fill="rgba(16,185,129,0.12)" stroke="#10b981"/>
  <text x="769" y="182" text-anchor="middle" font-size="10" font-weight="700" fill="#10b981">Avaota F1 实测：133.38 ms (7.50 FPS)</text>
  <text x="769" y="198" text-anchor="middle" font-size="8.8" fill="var(--endspace-text-primary, #18181b)">399.3 KiB .pnn · VmHWM 1564 KiB</text>
  <text x="769" y="212" text-anchor="middle" font-size="8.4" fill="#10b981">4.97× P-Ext 加速 · 0 / 20160 字节差异</text>
</svg>
</div>

### 3.2 带区间梯度掩码的精确对齐 QAT

融合后的网络不再包含 BatchNorm 层，常规 QAT 容易因激活范围漂移或反向梯度失真而发散。本实现的伪量化模块与 `.pnn` 推理算子逐项对齐：

- **权重伪量化（`STEQuantWeightPerChannel`）**：按输出通道对称量化至 `[-127, 127]`，缩放因子 `s_w[oc] = max(|W[oc]|, 1e-6) / 127`。
- **有界激活伪量化（`STEQuantActReLU6`）**：前向执行 `round(clamp(x, 0, 6) / (6/255)) × (6/255)`，反向必须对输入施加 `(x >= 0) & (x <= 6)` 区间掩码。消融实验证实，缺失该掩码时反向传播会将 24 层 ReLU6 退化为线性恒等函数，QAT 首轮即由 `50.32%` 崩塌至 `0.01%`；补齐区间掩码并结合 1 轮线性 warmup（峰值学习率 `8 × 10⁻⁵`）、梯度裁剪（`max_norm = 2.0`）与 QAT EMA（`decay = 0.995`）后，首轮 `AP50` 即升至 `50.57%`，第 9 轮收敛至 `50.95%`。
- **无界检测头伪量化（`STEQuantActAsym`）**：在验证集 10 个批次上校准观测极值 `[obs_min, obs_max]`，并与 `.pnn` 导出器保持一致下限/上限约束 `lo = min(obs_min, -8.0)`、`hi = max(obs_max, 8.0)`，避免背景锚框的极端负 `obj_logit` 饱和。

---

# 4. 单类检测头、训练配置与运行时优化

针对 `320×192` 横屏输入下人形目标多为竖直矩形的统计特性，网络采用单类 5 维预测 `[tx, ty, tw, th, obj_logit]`（每尺度 15 通道，全图 3,780 个候选框），三尺度先验锚框分别为 P3（`[7×16, 13×32, 22×54]`）、P4（`[24×64, 40×96, 64×132]`）与 P5（`[68×148, 112×172, 190×184]`）。

训练集基于完整 COCO 2017 构建，包含全部 64,115 张含人图像与 10% 随机采样的无人类背景难负样本（共 70,484 张），以抑制空景误报；评测集采用完整 5,000 张 `val2017` 并经 `pycocotools` 计算标准 `person` 指标。在单卡 GTX 1660（6 GiB）上以 Batch Size 128 完成两阶段训练：Stage 1 执行 50 轮 FP32 RepConv 训练（前 42 轮启用 50% Mosaic，后 8 轮关闭 Mosaic 精调定位）；Stage 2 执行 RepConv 折叠与 12 轮 QAT 微调，并直接导出融合 Opset-12 ONNX 与 `.pnn`。

C 端运行时同步扩展了 `PNN_TASK_PERSON_DET = 2`（支持非正方形 `320×192` 信箱缩放与单类 5 属性解码），并在 `im2col_tile_nhwc()` 中针对 `stride == 1` 的非边界像素增加按行连续 `kw × Cin_pad` 整块拷贝快速路径，减少小核卷积的循环寻址开销。

---

# 5. 实验结果与 Avaota F1 实机对比

### 5.1 COCO 2017 `val2017` 精度消融

| 阶段 | `val2017 person AP50` | `val2017 person AP50:95` | 相对 PTQ 增益 |
| --- | ---: | ---: | ---: |
| Stage 1 FP32 RepConv（Ep 50 最佳） | `50.52%` | `26.18%` | `+0.20%` AP50 |
| RepConv+BN 融合 → Zero-shot INT8 PTQ | `50.32%` | `25.34%` | 基准 |
| **Stage 2 Exact-Match QAT（Ep 09 最佳）** | **`50.95%`** | **`25.55%`** | **`+0.63%` AP50（超过 FP32 `+0.43%`）** |

### 5.2 Avaota F1 与全志原厂 `pdet_320x192` 同平台实测对比

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 260" width="920" height="260" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <text x="460" y="24" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-primary, #18181b)">Avaota F1（V821B / 320×192）全志原厂 pdet 与自研 QAT PExtPersonNet 核心指标对比</text>
  <rect x="285" y="38" width="14" height="10" rx="2" fill="#94a3b8"/>
  <text x="305" y="47" font-size="10.2" fill="var(--endspace-text-secondary, #52525b)">全志原厂 pdet_320x192（闭源库）</text>
  <rect x="525" y="38" width="14" height="10" rx="2" fill="#10b981"/>
  <text x="545" y="47" font-size="10.2" fill="#10b981" font-weight="600">PExtPersonNet-320x192（QAT + 手写 P-Ext）</text>
  <text x="18" y="88" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">INT8 权重体积</text>
  <text x="18" y="103" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">越低越优</text>
  <rect x="160" y="72" width="461" height="15" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="628" y="84" font-size="10" fill="var(--endspace-text-secondary, #52525b)">461.2 KiB</text>
  <rect x="160" y="92" width="362" height="15" rx="3" fill="#10b981"/>
  <text x="529" y="104" font-size="10.2" font-weight="700" fill="#10b981">362.4 KiB（-21.4%，含头/表总计 399.3 KiB）</text>
  <text x="18" y="150" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">峰值内存 VmHWM</text>
  <text x="18" y="165" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">越低越优</text>
  <rect x="160" y="134" width="448" height="15" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="615" y="146" font-size="10" fill="var(--endspace-text-secondary, #52525b)">2240 KiB (2.19 MiB)</text>
  <rect x="160" y="154" width="313" height="15" rx="3" fill="#10b981"/>
  <text x="480" y="166" font-size="10.2" font-weight="700" fill="#10b981">1564 KiB (1.53 MiB，-30.2%)</text>
  <text x="18" y="212" font-size="11" font-weight="700" fill="var(--endspace-text-primary, #18181b)">单帧推理延迟</text>
  <text x="18" y="227" font-size="8.8" fill="var(--endspace-text-secondary, #52525b)">越低越优</text>
  <rect x="160" y="196" width="456" height="15" rx="3" fill="#94a3b8" opacity="0.78"/>
  <text x="623" y="208" font-size="10" fill="var(--endspace-text-secondary, #52525b)">152.00 ms (6.58 FPS)</text>
  <rect x="160" y="216" width="400" height="15" rx="3" fill="#10b981"/>
  <text x="567" y="228" font-size="10.2" font-weight="700" fill="#10b981">133.38 ms (7.50 FPS，-12.3% / 4.97× over scalar)</text>
  <text x="160" y="250" font-size="9" fill="var(--endspace-text-secondary, #52525b)">实测平台：Avaota F1 (V821B, Andes A27L2, musl Buildroot)，P-Ext 与纯标量输出 0 / 20160 字节差异。</text>
</svg>
</div>

在全志自带 12 人基准图 `0000004.png`、街景图 `bus.jpg`、半身特写 `zidane.jpg`、非人类干扰图 `dog.jpg` 以及 GC2083 实拍桌面图 `post_uvc_hw.jpg` 上的同机定性与定量对比如下：

| 测试样本 | 全志原厂 `pdet_320x192` | `PExtPersonNet-320x192`（QAT，`conf=0.50`） |
| --- | --- | --- |
| `0000004.png`（12 人前排合照） | `11 / 12`（`0.436–0.817`，漏检 1 人） | **`12 / 12` 全员检出**（`0.557–0.874`） |
| `bus.jpg`（3 名路人） | `3 / 3`（置信度 `0.441–0.477`，右框顶漂移至 `y1=197`） | **`3 / 3`**（`0.715 / 0.619 / 0.593`，右框紧贴 `y1=415..890`） |
| `zidane.jpg`（2 人特写） | `2 / 2`（`0.643 / 0.639`） | **`2 / 2`**（`0.706 / 0.531`，无重框） |
| `dog.jpg` / GC2083 `post_uvc_hw.jpg` | `0` 误检 / `0` 误检 | **`0` 误检 / `0` 误检** |

Avaota F1 板端直接推理并绘制的检测结果如下（左为全志自带 12 人合照 `0000004.png` 全员检出，右为 `bus.jpg` 三名行人精确定位）：

![Avaota F1 板端 PExtPersonNet-320x192 在 0000004.png 上的 12/12 检出结果](/images/post/2027-01-01-avaota-f1-v821-pext-person-qat/det_pext_0000004.png)

![Avaota F1 板端 PExtPersonNet-320x192 在 bus.jpg 上的 3/3 检出结果](/images/post/2027-01-01-avaota-f1-v821-pext-person-qat/det_pext_bus.png)

---

# 6. 结论

实验表明，在缺乏独立 NPU、仅依赖单核 RISC-V Packed-SIMD 扩展的边缘处理器上，依据 `smaqa` 硬件吞吐特性消除深度可分离卷积、约束 16 通道对齐、结合 RepConv 结构重参数化与全局有界 `ReLU6` 精确对齐 QAT，可在 `362.4 KiB` INT8 权重规模下实现 `50.95%` 的 COCO `val2017` 人形 `AP50`，并在 Avaota F1 上以 `133.38 ms`（`7.50 FPS`）与 `1.53 MiB` 峰值内存运行，全面超越原厂闭源检测方案。
