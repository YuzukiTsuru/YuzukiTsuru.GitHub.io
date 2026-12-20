---
title: 一文读懂 NVDLA 的 MAC（CMAC）：原理、TOPS 换算、利用率评估与 Verilog 实现
date: 2026-12-20 11:30:00
tags: [NVDLA, CMAC, Verilog, RTL, NPU, 硬件架构]
mathjax: true
---

接触 NPU 和 AI 芯片时，几乎绕不开三个词：**MAC / MACs**、**TOPS** 和 **MAC 利用率**。在 NVDLA（NVIDIA Deep Learning Accelerator）的硬件架构里，负责干这件核心苦力活的模块叫做 **`CMAC`（Convolution MAC Array，卷积乘加阵列）**。

这篇文章尽量少堆学术黑话，从“MAC 到底是什么”讲起，一步步拆解它在 NVDLA 里的硬件分工、怎么换算成 TOPS、怎么评断利用率高不高，最后落到一份**可以直接拿去跑仿真的 Verilog RTL 代码**。

## 1. 大家常说的 MAC / MACs 到底是什么？

**MAC** 是 **Multiply-Accumulate（乘累加）** 的缩写。把它剥到最底层，其实只有一行再简单不过的运算：

```c
acc = acc + a * b;   // 两个数相乘，再加到累加器里
```

神经网络里 95% 以上的计算——无论是卷积（Conv）、全连接（FC）、矩阵乘法（GEMM），还是 Transformer 里的 Attention——拆到最底层，全都是“一堆输入特征和一堆权重两两相乘，再全部加起来”。因此，整个 AI 芯片行业都拿 **MAC** 当作最基本的度量单位。

不过平时聊天和看文档时，大家口中的 **“MACs”** 常会混指**两件完全不同的事**，先分清这两者就不糊涂了：

- **硬件语境（芯片规模）**：比如“这颗 NPU 有 **512 个 MACs**”，意思是芯片硅片上**物理画了 512 套乘法器 + 加法器电路**，每来一个时钟脉冲，它最多同时算 512 次 `a * b + acc`。
- **模型语境（工作总量）**：比如“这个检测模型是 **4.3 GMACs**（43 亿次乘加）”，意思是**跑完一帧图像总共要做这么多乘加运算**，这是模型本身的工作量，和芯片无关。通常与 FLOPs / OPs 混用，换算关系为 **1 MAC = 2 OPs（1 次乘法 + 1 次加法）**，所以 4.3 GMACs ≈ 8.6 GFLOPs。

把这几个概念连起来，就像一个工厂搬砖：模型 MACs 是总共要搬的砖块数，硬件 MAC 数是厂里的工人数，主频是每个工人每秒搬几次，TOPS 是全厂理论极限产能，而 MAC 利用率就是工人实际没摸鱼、没等货的比例。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 280" width="920" height="280" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m0" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-m0-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-m0-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="14" y="16" width="336" height="248" rx="10" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="182" y="38" text-anchor="middle" font-size="12.5" font-weight="600" fill="#3b82f6">1 个 MAC 硬件单元内部（1 次乘 + 1 次加 = 2 OPs）</text>
  <rect x="34" y="64" width="66" height="34" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="67" y="85" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">特征 a</text>
  <rect x="34" y="132" width="66" height="34" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="67" y="153" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">权重 b</text>
  <circle cx="154" cy="115" r="22" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.5"/>
  <text x="154" y="121" text-anchor="middle" font-size="18" font-weight="700" fill="#10b981">×</text>
  <text x="154" y="152" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1 OP (乘法)</text>
  <circle cx="242" cy="115" r="22" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1.5"/>
  <text x="242" y="122" text-anchor="middle" font-size="18" font-weight="700" fill="#d97706">+</text>
  <text x="242" y="152" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">1 OP (加法)</text>
  <rect x="284" y="96" width="52" height="38" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="#d97706" stroke-width="1.2"/>
  <text x="310" y="119" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">acc</text>
  <path d="M 100 81 L 122 81 L 136 101" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m0)"/>
  <path d="M 100 149 L 122 149 L 136 129" fill="none" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m0)"/>
  <line x1="176" y1="115" x2="218" y2="115" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m0)"/>
  <line x1="264" y1="115" x2="282" y2="115" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m0)"/>
  <path d="M 310 134 L 310 184 L 242 184 L 242 139" fill="none" stroke="#d97706" stroke-width="1.3" stroke-dasharray="4 2" marker-end="url(#arr-m0)"/>
  <text x="276" y="198" text-anchor="middle" font-size="9.5" fill="#d97706">累加反馈</text>
  <rect x="34" y="212" width="302" height="36" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="185" y="234" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">1 MAC / 周期  =  2 OPs / 周期（INT8）</text>
  <rect x="374" y="16" width="532" height="248" rx="10" fill="rgba(16,185,129,0.05)" stroke="#10b981" stroke-width="1.3"/>
  <text x="640" y="38" text-anchor="middle" font-size="12.5" font-weight="600" fill="#10b981">从 MAC 数量到 TOPS 与真实推理耗时的换算关系</text>
  <rect x="394" y="56" width="142" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="465" y="79" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">硬件 MAC 数量</text>
  <text x="465" y="99" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">N_MAC = C_atom × K_atom</text>
  <text x="556" y="90" text-anchor="middle" font-size="15" font-weight="700" fill="var(--endspace-text-secondary, #4b5563)">×</text>
  <rect x="576" y="56" width="124" height="58" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="638" y="79" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">2 × 主频 f</text>
  <text x="638" y="99" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">每周期 2 OPs</text>
  <line x1="700" y1="85" x2="736" y2="85" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-m0-g)"/>
  <rect x="740" y="56" width="148" height="58" rx="6" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.4"/>
  <text x="814" y="79" text-anchor="middle" font-size="12" font-weight="700" fill="#10b981">理论峰值 TOPS</text>
  <text x="814" y="99" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">1 GHz: 500 MAC = 1 TOPS</text>
  <rect x="394" y="138" width="494" height="46" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.2"/>
  <text x="641" y="159" text-anchor="middle" font-size="11.5" font-weight="600" fill="#d97706">实际有效算力 (Effective TOPS) = 理论峰值 TOPS × MAC 利用率 η</text>
  <text x="641" y="176" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">受通道未对齐、DRAM 带宽瓶颈、调度气泡等因素折损，通常为峰值的 35% ~ 70%</text>
  <rect x="394" y="202" width="494" height="46" rx="6" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.2"/>
  <text x="641" y="223" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">单帧推理耗时 ≈ 模型总 MACs ÷ (硬件 MAC 数 × 主频 × MAC 利用率)</text>
  <text x="641" y="240" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">例：4.3 GMACs 模型跑在 512 MAC @ 1 GHz（利用率 50%）≈ 4.3e9 ÷ (512 × 1e9 × 0.5) ≈ 16.8 ms</text>
</svg>
</div>

### 1.1 常用 MAC 与 TOPS 速算对照表

把公式写简洁一些：设硬件总 MAC 数为 $N_{\text{MAC}} = C_{\text{atom}} \times K_{\text{atom}}$，主频为 $f_{\text{GHz}}$（单位 GHz），那么：

$$\text{TOPS}_{\text{peak}} = \frac{2 \times N_{\text{MAC}} \times f_{\text{GHz}}}{1000}$$

记住一个最好用的心算基准：**在 1 GHz 主频下，每 500 个 int8 MAC 单元就是 1 TOPS**（按二进制规整档位，512 MAC @ 1 GHz = 1.024 TOPS）。不同 NVDLA 规模的算力如下表：

| 典型 NVDLA 配置      | 输入并行 $C_{\text{atom}}$ | 输出并行 $K_{\text{atom}}$ | 总 MAC 数 ($N_{\text{MAC}}$) | 500 MHz (TOPS) | 800 MHz (TOPS) | 1 GHz (TOPS) |
| :------------------- | :------------------------: | :------------------------: | :--------------------------: | :------------: | :------------: | :----------: |
| `nv_small`（轻量级） |             8              |             8              |              64              |     0.064      |     0.102      |    0.128     |
| 嵌入式常见中规模     |             16             |             16             |             256              |     0.256      |     0.410      |    0.512     |
| 1 TOPS 级配置        |             32             |             16             |             512              |     0.512      |     0.819      |    1.024     |
| `nv_full`（高性能）  |             64             |             16             |             1024             |     1.024      |     1.638      |    2.048     |

> 如果硬件切到 `INT16` 或 `FP16` 模式，通常一个 16-bit 乘法器要占用 2 个甚至 4 个 8-bit 乘法资源，同等主频下的峰值 TOPS 往往会折半。

## 2. NVDLA 里的 CMAC 干什么用？为什么分成 A 和 B 两半？

在 NVDLA 的卷积主干管线里，数据像流水线工厂一样依次流过六个站：

1. **`CDMA`**：搬运工，把特征图和权重从片外 DRAM 搬进片上 SRAM；
2. **`CBUF`**：片上中转仓库（SRAM），暂存正在算的特征与权重；
3. **`CSC`**：发料调度员，按照卷积步长和滑窗坐标，把特征和权重一片片发给下级；
4. **`CMAC`**：**纯算术车间**，拿到数据只管疯狂做乘法和单拍求和，自己**不存历史结果**；
5. **`CACC`**：记账累加器，把 `CMAC` 连续很多拍吐出来的“局部小计（Partial Sum）”按像素坐标累加起来，直到整个卷积窗口算完；
6. **`SDP`**：后处理车间，加上 Bias、做 ReLU 激活、把 32 位结果重新量化压缩回 `int8` 写回 DRAM。

读 NVDLA 开源代码（`vmod/nvdla/cmac/`）时，你一定会注意到一个细节：**CMAC 被一分为二，叫 `CMAC_A` 和 `CMAC_B`**，两半长得一模一样，各管一半输出通道（各负责 $K_{\text{atom}} / 2$ 个卷积核）。

这并不是逻辑功能需要，而是为了**芯片后端画版图（Floorplan）好布线**。MAC 阵列面积大、线特别密，如果全堆在 `CACC` 同一侧，走线会堵成一团、时钟跑不快；把它拆成左右对称两半夹住 `CACC`，`CSC` 居中往左右发数据，两半算完就近送进 `CACC` 的左右两侧，线短了、主频也就上去了。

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
  <text x="76" y="148" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">发料调度员</text>
  <rect x="26" y="170" width="100" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="76" y="192" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">sc2mac_dat_*</text>
  <rect x="26" y="216" width="100" height="36" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="76" y="238" text-anchor="middle" font-size="10" fill="var(--endspace-text-primary, #1f2937)">sc2mac_wt_*</text>
  <rect x="174" y="14" width="566" height="196" rx="10" fill="rgba(59,130,246,0.05)" stroke="#3b82f6" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="188" y="34" font-size="12" font-weight="600" fill="#3b82f6">CMAC_A（左半阵列：负责前 K_atom / 2 个输出卷积核）</text>
  <rect x="190" y="48" width="96" height="146" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.3"/>
  <text x="238" y="112" text-anchor="middle" font-size="12" font-weight="600" fill="#6366f1">rt_in</text>
  <text x="238" y="132" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">输入打 1 拍</text>
  <text x="238" y="148" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">改善跨模块时序</text>
  <rect x="312" y="48" width="280" height="146" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="67" text-anchor="middle" font-size="11" font-weight="600" fill="#10b981">并行 MAC Cell 阵列（共 K_atom / 2 个）</text>
  <rect x="326" y="78" width="252" height="28" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="96" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MAC Cell [0]：做 C_atom 路乘加点积</text>
  <rect x="326" y="112" width="252" height="28" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="130" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MAC Cell [1]：做 C_atom 路乘加点积</text>
  <text x="452" y="154" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="326" y="160" width="252" height="28" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="452" y="178" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MAC Cell [K/2 - 1]：做 C_atom 路点积</text>
  <rect x="618" y="48" width="106" height="146" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.3"/>
  <text x="671" y="112" text-anchor="middle" font-size="12" font-weight="600" fill="#6366f1">rt_out</text>
  <text x="671" y="132" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">输出打 1 拍</text>
  <text x="671" y="148" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">整齐送往 CACC</text>
  <rect x="174" y="226" width="566" height="64" rx="10" fill="rgba(245,158,11,0.06)" stroke="#d97706" stroke-width="1.3" stroke-dasharray="5 3"/>
  <text x="188" y="248" font-size="12" font-weight="600" fill="#d97706">CMAC_B（右半阵列：对称镜像，负责后 K_atom / 2 个输出卷积核）</text>
  <text x="457" y="272" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">结构与 CMAC_A 完全相同：共享同一份特征广播，各自存不同的卷积核权重</text>
  <rect x="328" y="300" width="260" height="28" rx="6" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1.2"/>
  <text x="458" y="318" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">CMAC_reg（CSB 配置寄存器 + 双影子组）</text>
  <rect x="778" y="42" width="128" height="248" rx="8" fill="rgba(16,185,129,0.08)" stroke="#10b981" stroke-width="1.4"/>
  <text x="842" y="136" text-anchor="middle" font-size="14" font-weight="600" fill="#10b981">CACC</text>
  <text x="842" y="156" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-secondary, #4b5563)">跨周期累加器</text>
  <text x="842" y="176" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">把多拍局部小计</text>
  <text x="842" y="192" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">累加成 32-bit 结果</text>
  <line x1="138" y1="120" x2="188" y2="120" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-m1-b)"/>
  <line x1="138" y1="258" x2="172" y2="258" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#arr-m1-b)"/>
  <line x1="286" y1="120" x2="310" y2="120" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m1)"/>
  <line x1="592" y1="120" x2="616" y2="120" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.4" marker-end="url(#arr-m1)"/>
  <line x1="724" y1="120" x2="776" y2="120" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-m1-g)"/>
  <line x1="740" y1="258" x2="776" y2="258" stroke="#10b981" stroke-width="1.5" marker-end="url(#arr-m1-g)"/>
</svg>
</div>

## 3. 为什么一拍能算 256 次乘加？看懂二维并行阵列

很多人初看 NVDLA 文档里的 `ATOMIC_C` 和 `ATOMIC_K` 会发晕，其实用一张网格图就能一眼看懂。

假设我们用的是嵌入式常见配置：$C_{\text{atom}} = 16, K_{\text{atom}} = 16$（一共 $16 \times 16 = 256$ 个 MAC）。在每一个时钟周期里：

- `CSC` 送来 **1 组输入特征向量**，长度是 $C_{\text{atom}} = 16$（对应特征图上某一个像素点的 16 个通道）；
- 这 1 份特征向量被**同时广播**给全部 $K_{\text{atom}} = 16$ 个 MAC Cell；
- 每个 MAC Cell 自己手里早就存好了**属于自己那个输出卷积核的 16 个权重**；
- 于是 16 个 Cell 同步把各自的 16 对数字相乘再相加，**1 个时钟周期直接吐出 16 个输出通道的局部和**！

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 312" width="920" height="312" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m2" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
    <marker id="arr-m2-b" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#3b82f6"/>
    </marker>
    <marker id="arr-m2-g" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#10b981"/>
    </marker>
  </defs>
  <rect x="218" y="14" width="464" height="50" rx="8" fill="rgba(59,130,246,0.10)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="450" y="34" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">同一份输入特征向量 X（长度 = ATOMIC_C = 16，广播给所有行）</text>
  <text x="450" y="54" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">[ x_0 ,  x_1 ,  x_2 ,  x_3 ,  ... ,  x_14 ,  x_15 ]  (16 × int8)</text>
  <line x1="270" y1="64" x2="270" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <line x1="360" y1="64" x2="360" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <line x1="540" y1="64" x2="540" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <line x1="630" y1="64" x2="630" y2="90" stroke="#3b82f6" stroke-width="1.3" marker-end="url(#arr-m2-b)"/>
  <rect x="16" y="94" width="174" height="44" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="103" y="114" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">MAC Cell [0]（核 0）</text>
  <text x="103" y="130" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">预存权重 W[0][0..15]</text>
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
  <text x="817" y="114" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">输出通道 0 部分和</text>
  <text x="817" y="130" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">P_0 (20-bit) → CACC</text>
  <rect x="16" y="150" width="174" height="44" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="103" y="170" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">MAC Cell [1]（核 1）</text>
  <text x="103" y="186" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">预存权重 W[1][0..15]</text>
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
  <text x="817" y="170" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">输出通道 1 部分和</text>
  <text x="817" y="186" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">P_1 (20-bit) → CACC</text>
  <text x="103" y="216" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-secondary, #4b5563)">⋮  (共 ATOMIC_K = 16 行)</text>
  <text x="450" y="216" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <text x="817" y="216" text-anchor="middle" font-size="13" font-weight="700" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="16" y="226" width="174" height="44" rx="6" fill="rgba(139,92,246,0.08)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="103" y="246" text-anchor="middle" font-size="11" font-weight="600" fill="#8b5cf6">MAC Cell [15]（核 15）</text>
  <text x="103" y="262" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">预存权重 W[15][0..15]</text>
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
  <text x="817" y="246" text-anchor="middle" font-size="11" font-weight="600" fill="#d97706">输出通道 15 部分和</text>
  <text x="817" y="262" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">P_15 (20-bit) → CACC</text>
  <text x="450" y="298" text-anchor="middle" font-size="11" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">横向 16 路乘法 × 纵向 16 个卷积核 = 单周期并行完成 256 次 MAC</text>
</svg>
</div>

## 4. 单个 MAC Cell 内部长什么样？

把上面网格里的**任意一行（一个 MAC Cell）**放大来看，它内部其实就做了三件非常巧妙的工程设计：

1. **权重双仓库（Shadow / Active 乒乓缓存）**：如果算完一组数据再停下来装新权重，乘法器就会干等。NVDLA 给每个 Cell 配了两个权重寄存器：**影子仓库（Shadow）**在后台偷偷接收下一批权重，等当前这轮算完，来一个切换脉冲（`wt_latch`），一个时钟沿就把影子仓库倒进**工作仓库（Active）**，实现零等待无缝衔接。
2. **零值省电开关（掩码操作数隔离）**：图像边缘经常补零（Padding），ReLU 之后也有大量 0。`CSC` 会顺带发来有效掩码 `dat_mask` 和 `wt_mask`，只要某一路是 0，硬件就直接把那路乘法器的输入锁死、输出置零，省掉大量无效晶体管翻转功耗。
3. **乘法和加法树中间切流水线**：`int8 × int8` 的结果最大是 $(-128) \times (-128) = +16384$，需要 **16 位有符号数**；16 路加起来最大是 $16 \times 16384 = 262144$，需要 **20 位有符号数**（$16 + \log_2 16$）。如果把“乘法 + 16 路连加”全塞进 1 个时钟周期，延迟太大主频跑不上去，所以硬件会拆成 **Stage 1（并行乘法）→ Stage 2（16 变 4 加法树）→ Stage 3（4 变 1 末级求和）** 三级流水线。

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
  <text x="106" y="36" text-anchor="middle" font-size="11.5" font-weight="600" fill="#3b82f6">特征输入（所有 Cell 共享）</text>
  <rect x="28" y="48" width="156" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="106" y="69" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">dat_data[0..15] (8-bit)</text>
  <rect x="28" y="92" width="156" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#3b82f6" stroke-width="1.1"/>
  <text x="106" y="113" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">dat_mask[15:0] + pvld</text>
  <rect x="14" y="164" width="184" height="158" rx="8" fill="rgba(139,92,246,0.06)" stroke="#8b5cf6" stroke-width="1.3"/>
  <text x="106" y="184" text-anchor="middle" font-size="11.5" font-weight="600" fill="#8b5cf6">权重双仓库（乒乓预载）</text>
  <rect x="28" y="196" width="156" height="44" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="106" y="215" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">影子仓库 (Shadow)</text>
  <text x="106" y="231" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">后台悄悄预装下一批权重</text>
  <rect x="28" y="264" width="156" height="44" rx="5" fill="rgba(139,92,246,0.12)" stroke="#8b5cf6" stroke-width="1.2"/>
  <text x="106" y="283" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">工作仓库 (Active)</text>
  <text x="106" y="299" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">wt_latch 一拍切换生效</text>
  <line x1="106" y1="240" x2="106" y2="262" stroke="#8b5cf6" stroke-width="1.4" marker-end="url(#arr-m3-p)"/>
  <rect x="234" y="42" width="144" height="256" rx="8" fill="rgba(245,158,11,0.07)" stroke="#d97706" stroke-width="1.3"/>
  <text x="306" y="64" text-anchor="middle" font-size="11.5" font-weight="600" fill="#d97706">零值省电门控</text>
  <text x="306" y="80" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Operand Isolation</text>
  <rect x="248" y="96" width="116" height="48" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#d97706" stroke-width="1.1"/>
  <text x="306" y="117" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">en[c] = dat_mask[c]</text>
  <text x="306" y="133" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">&amp; wt_mask[c]</text>
  <rect x="248" y="162" width="116" height="118" rx="5" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="306" y="188" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">en[c] == 0 时：</text>
  <text x="306" y="210" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">直接屏蔽该路输入</text>
  <text x="306" y="228" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">乘积输出置零</text>
  <text x="306" y="252" text-anchor="middle" font-size="9.5" fill="#d97706">减少无效翻转功耗</text>
  <rect x="412" y="42" width="150" height="256" rx="8" fill="rgba(16,185,129,0.06)" stroke="#10b981" stroke-width="1.3"/>
  <text x="487" y="64" text-anchor="middle" font-size="11.5" font-weight="600" fill="#10b981">Stage 1: 16 路并行乘法</text>
  <rect x="426" y="80" width="122" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="487" y="101" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MUL[0]: 8b × 8b → 16b</text>
  <rect x="426" y="122" width="122" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="487" y="143" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MUL[1]: 8b × 8b → 16b</text>
  <text x="487" y="176" text-anchor="middle" font-size="12" font-weight="600" fill="var(--endspace-text-secondary, #4b5563)">⋮</text>
  <rect x="426" y="190" width="122" height="34" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#10b981" stroke-width="1.2"/>
  <text x="487" y="211" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">MUL[15]: 8b × 8b → 16b</text>
  <rect x="426" y="242" width="122" height="40" rx="5" fill="rgba(16,185,129,0.14)" stroke="#10b981" stroke-width="1.1"/>
  <text x="487" y="260" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">流水寄存器 (16b × 16)</text>
  <text x="487" y="274" text-anchor="middle" font-size="9" fill="var(--endspace-text-secondary, #4b5563)">切开乘法与加法延迟</text>
  <rect x="596" y="42" width="168" height="256" rx="8" fill="rgba(99,102,241,0.06)" stroke="#6366f1" stroke-width="1.3"/>
  <text x="680" y="64" text-anchor="middle" font-size="11.5" font-weight="600" fill="#6366f1">Stage 2~3: 二叉加法树</text>
  <rect x="612" y="84" width="136" height="50" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.2"/>
  <text x="680" y="105" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Stage 2: 16 路 → 4 路</text>
  <text x="680" y="122" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">每 4 个加一起 (18-bit)</text>
  <rect x="612" y="154" width="136" height="36" rx="5" fill="rgba(99,102,241,0.14)" stroke="#6366f1" stroke-width="1.1"/>
  <text x="680" y="176" text-anchor="middle" font-size="10" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">中间流水寄存器</text>
  <rect x="612" y="210" width="136" height="54" rx="5" fill="var(--endspace-bg-primary, #ffffff)" stroke="#6366f1" stroke-width="1.2"/>
  <text x="680" y="232" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">Stage 3: 4 路 → 1 路</text>
  <text x="680" y="249" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">汇总为 20-bit 有符号和</text>
  <rect x="798" y="120" width="108" height="100" rx="8" fill="rgba(16,185,129,0.1)" stroke="#10b981" stroke-width="1.4"/>
  <text x="852" y="154" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">局部小计</text>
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

## 5. 数据是怎么一拍一拍流过去的？

NVDLA 的 `CMAC` 是一条**没有反压（只有 `valid`，没有 `ready`）**的定长流水线——就像传送带一样，只要上游 `CSC` 往里送一拍特征，固定经过 **5 个时钟周期**（`rt_in` 1 拍 + `Stage 1` 乘法 1 拍 + `Stage 2~3` 加法树 2 拍 + `rt_out` 1 拍），下游 `CACC` 就能稳稳接到这一拍的结果，而且每一拍都能连续不断往前送新数据（吞吐率 = 1 拍 1 组）。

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
  <text x="96" y="70" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">sc2mac_wt (预装)</text>
  <rect x="184" y="54" width="82" height="24" rx="4" fill="rgba(139,92,246,0.18)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="225" y="70" text-anchor="middle" font-size="10" font-weight="600" fill="#8b5cf6">装入 W[0]</text>
  <rect x="274" y="54" width="82" height="24" rx="4" fill="rgba(139,92,246,0.18)" stroke="#8b5cf6" stroke-width="1"/>
  <text x="315" y="70" text-anchor="middle" font-size="10" font-weight="600" fill="#8b5cf6">装入 W[1..K]</text>
  <rect x="454" y="54" width="172" height="24" rx="4" fill="rgba(139,92,246,0.10)" stroke="#8b5cf6" stroke-width="1" stroke-dasharray="3 2"/>
  <text x="540" y="70" text-anchor="middle" font-size="9.5" fill="#8b5cf6">边算边预装下一批 W_next</text>
  <line x1="14" y1="84" x2="906" y2="84" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="106" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">sc2mac_dat / rt_in</text>
  <rect x="364" y="90" width="82" height="24" rx="4" fill="rgba(59,130,246,0.18)" stroke="#3b82f6" stroke-width="1"/>
  <text x="405" y="106" text-anchor="middle" font-size="10" font-weight="600" fill="#3b82f6">X[0] + 切换</text>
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
  <text x="630" y="178" text-anchor="middle" font-size="10" font-weight="600" fill="#6366f1">X[0] 树形求和（耗时 2 拍）</text>
  <rect x="634" y="192" width="172" height="20" rx="4" fill="rgba(99,102,241,0.10)" stroke="#6366f1" stroke-width="1"/>
  <text x="720" y="206" text-anchor="middle" font-size="9.5" fill="#6366f1">X[1] 流水重叠紧跟其后</text>
  <line x1="14" y1="218" x2="906" y2="218" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="0.6"/>
  <text x="96" y="244" text-anchor="middle" font-size="10.5" fill="var(--endspace-text-primary, #1f2937)">rt_out → CACC</text>
  <rect x="724" y="228" width="82" height="24" rx="4" fill="rgba(245,158,11,0.20)" stroke="#d97706" stroke-width="1.2"/>
  <text x="765" y="244" text-anchor="middle" font-size="10" font-weight="600" fill="#d97706">输出 P(X[0])</text>
  <rect x="814" y="228" width="82" height="24" rx="4" fill="rgba(245,158,11,0.14)" stroke="#d97706" stroke-width="1"/>
  <text x="855" y="244" text-anchor="middle" font-size="10" fill="#d97706">输出 P(X[1])</text>
</svg>
</div>

## 6. MAC 利用率怎么评断？为什么跑不到 100%？

很多人买了一颗标称 **1 TOPS** 的 NPU，一跑模型发现速度只有理论值的一半，就怀疑“是不是虚标”。其实评断 MAC 利用率高低，必须看**四项核心损耗**，并用 **Roofline 模型**分清瓶颈在算力还是在内存带宽。

总利用率公式非常直接：

$$\eta_{\text{MAC}} = \frac{\text{模型实际有效 MACs}}{N_{\text{MAC}} \times \text{主频 } f \times \text{实测耗时 } t} = \frac{\text{实际有效 TOPS}}{\text{理论峰值 TOPS}}$$

想查出为什么利用率低，可以拆成 4 个维度逐一排查：

1. **空间对齐利用率（$\eta_{\text{pad}}$）**：算子的输入通道 $C$ 和输出通道 $K$ 能不能填满 $C_{\text{atom}}, K_{\text{atom}}$。最典型的例子就是图像首层 RGB（$C = 3$）：塞进 $C_{\text{atom}} = 16$ 的阵列里，每拍只有 3 个乘法器在干活、13 个在空转，上限直接掉到 $3/16 = 18.75\%$。
2. **时间活跃率（$\eta_{\text{active}}$）**：在总耗时里，`CMAC` 有多少比例的周期真正收到了有效数据（`sc2mac_dat_pvld == 1`）。如果这个比例很低，说明 **DRAM 带宽跟不上**，算术车间天天在“等原料”。
3. **通道有效率（$\eta_{\text{mask}}$）**：哪怕 `dat_pvld == 1`，还要剔除边界 Padding 补零带来的无效乘加。
4. **系统调度开销（$\eta_{\text{pipe}}$）**：CPU 写寄存器、切 Command List、刷 Cache、等待中断以及后处理回退 CPU 期间，NPU 处于空闲等待。

<div style="margin: 1.5rem 0; overflow-x: auto;">
<svg viewBox="0 0 920 300" width="920" height="300" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
  <defs>
    <marker id="arr-m5" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--endspace-text-secondary, #4b5563)"/>
    </marker>
  </defs>
  <rect x="14" y="14" width="430" height="272" rx="10" fill="rgba(59,130,246,0.04)" stroke="#3b82f6" stroke-width="1.3"/>
  <text x="229" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#3b82f6">损耗一：空间对齐（为什么首层 RGB 利用率极低？）</text>
  <text x="32" y="66" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">情况 A：首层 RGB 卷积（C = 3，硬件 C_atom = 16）</text>
  <rect x="32" y="76" width="22" height="30" rx="3" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.1"/>
  <text x="43" y="95" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">R</text>
  <rect x="56" y="76" width="22" height="30" rx="3" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.1"/>
  <text x="67" y="95" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">G</text>
  <rect x="80" y="76" width="22" height="30" rx="3" fill="rgba(16,185,129,0.28)" stroke="#10b981" stroke-width="1.1"/>
  <text x="91" y="95" text-anchor="middle" font-size="9.5" font-weight="600" fill="#10b981">B</text>
  <rect x="104" y="76" width="320" height="30" rx="3" fill="var(--endspace-bg-secondary, #f8fafc)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1" stroke-dasharray="3 2"/>
  <text x="264" y="95" text-anchor="middle" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">13 个乘法器全部补 0 空转（利用率 = 3 / 16 = 18.75%）</text>
  <text x="32" y="138" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">情况 B：中层标准卷积（C = 64，正好 4 组 × 16 满载）</text>
  <rect x="32" y="148" width="392" height="30" rx="3" fill="rgba(16,185,129,0.22)" stroke="#10b981" stroke-width="1.2"/>
  <text x="228" y="167" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">16 个通道全部满载有效计算（空间利用率 = 100%）</text>
  <rect x="32" y="198" width="392" height="72" rx="6" fill="var(--endspace-bg-primary, #ffffff)" stroke="var(--endspace-border-base, #cbd5e1)" stroke-width="1"/>
  <text x="44" y="218" font-size="10.5" font-weight="600" fill="var(--endspace-text-primary, #1f2937)">经验参考区间（判断 NPU 跑得健不健康）：</text>
  <text x="44" y="236" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• 标准 3×3 / 1×1 卷积（通道对齐）：60% ~ 85%</text>
  <text x="44" y="252" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• Depthwise 卷积 / 单样本 FC：5% ~ 20%（受带宽和映射拖累）</text>
  <text x="44" y="266" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">• YOLO 等视觉整网端到端：35% ~ 65% 即属较优</text>
  <rect x="464" y="14" width="442" height="272" rx="10" fill="rgba(16,185,129,0.04)" stroke="#10b981" stroke-width="1.3"/>
  <text x="685" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="#10b981">损耗二：Roofline 模型（判断卡在带宽还是算力）</text>
  <line x1="516" y1="242" x2="884" y2="242" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m5)"/>
  <line x1="516" y1="242" x2="516" y2="62" stroke="var(--endspace-text-secondary, #4b5563)" stroke-width="1.3" marker-end="url(#arr-m5)"/>
  <text x="876" y="260" text-anchor="end" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">算术强度 I (OPS / Byte)</text>
  <text x="524" y="72" font-size="10" fill="var(--endspace-text-secondary, #4b5563)">实际算力 (TOPS)</text>
  <path d="M 516 242 L 664 102 L 872 102" fill="none" stroke="#10b981" stroke-width="2.4"/>
  <line x1="664" y1="102" x2="664" y2="242" stroke="#d97706" stroke-width="1.2" stroke-dasharray="4 3"/>
  <circle cx="664" cy="102" r="4.5" fill="#d97706"/>
  <text x="664" y="90" text-anchor="middle" font-size="10" font-weight="600" fill="#d97706">拐点 (Ridge Point = 峰值算力 / DRAM 带宽)</text>
  <text x="584" y="138" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ef4444">带宽受限区</text>
  <text x="584" y="154" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">Memory-Bound</text>
  <text x="774" y="124" text-anchor="middle" font-size="10.5" font-weight="600" fill="#10b981">算力受限区 (Compute-Bound)</text>
  <text x="774" y="140" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">靠近屋顶，MAC 接近满载</text>
  <circle cx="576" cy="186" r="5" fill="#ef4444"/>
  <text x="586" y="198" font-size="9.5" font-weight="600" fill="#ef4444">Depthwise / FC</text>
  <circle cx="758" cy="156" r="5" fill="#3b82f6"/>
  <text x="768" y="160" font-size="9.5" font-weight="600" fill="#3b82f6">3×3 标准卷积</text>
  <text x="685" y="276" text-anchor="middle" font-size="9.5" fill="var(--endspace-text-secondary, #4b5563)">在 RTL 仿真里只需统计 active_cycles / total_cycles 即可精准定位停顿比例</text>
</svg>
</div>

## 7. 动手写一份可仿真的 NVDLA 风格 Verilog RTL

看懂了上面的三张结构图和时序图，再看 Verilog 代码就会非常轻松。下面以嵌入式最典型的 `ATOMIC_C = 16`、单个半阵列 `MAC_CELL_NUM = 8` 为例，给出可以直接用 `iverilog` 或 `Verilator` 跑通的三份代码。

### 7.1 单核 MAC Cell（`cmac_cell.v`）

严格对应第 4 节的内部结构图：权重双仓库 + 零值掩码门控 + 三级流水线（Stage 1 乘法 → Stage 2 16 变 4 → Stage 3 4 变 1）。

```verilog
`timescale 1ns / 1ps

module cmac_cell #(
    parameter ATOMIC_C  = 16,
    parameter DATA_W    = 8,
    parameter PROD_W    = 16,
    parameter OUT_W     = 20  // 16 + log2(16)，保证全满不溢出
) (
    input  wire                             clk,
    input  wire                             rst_n,

    // 权重预装接口（来自 rt_in）
    input  wire                             wt_pvld,
    input  wire                             wt_sel,       // 选中本 Cell 更新影子权重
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
    // 1. 权重双仓库（Shadow 后台预装 / Active 前台计算）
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
    // 2. Stage 1：零值掩码门控 + 16 路并行有符号乘法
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
    // 3. Stage 2：二叉加法树第一级（16 路 -> 4 路，扩展至 18-bit）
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
                    // 显式符号位扩展，防止中间进位被截断
                    st2_sum[g] <= {{2{st1_prod[4*g+0][PROD_W-1]}}, st1_prod[4*g+0]}
                                + {{2{st1_prod[4*g+1][PROD_W-1]}}, st1_prod[4*g+1]}
                                + {{2{st1_prod[4*g+2][PROD_W-1]}}, st1_prod[4*g+2]}
                                + {{2{st1_prod[4*g+3][PROD_W-1]}}, st1_prod[4*g+3]};
                end
            end
        end
    end

    // ---------------------------------------------------------
    // 4. Stage 3：末级求和（4 路 -> 1 路，输出 20-bit 有符号小计）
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

把 `rt_in`（输入打拍）、8 个并行 `cmac_cell` 和 `rt_out`（输出打拍）拼成一个完整的 `CMAC_A`（实例化两份就是完整的 `CMAC_A + CMAC_B`）。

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

    // 来自 CSC 的特征广播总线
    input  wire                                 sc2mac_dat_pvld,
    input  wire [ATOMIC_C-1:0]                  sc2mac_dat_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]           sc2mac_dat_data,

    // 来自 CSC 的权重预装总线
    input  wire                                 sc2mac_wt_pvld,
    input  wire [MAC_CELL_NUM-1:0]              sc2mac_wt_sel,
    input  wire [ATOMIC_C-1:0]                  sc2mac_wt_mask,
    input  wire [ATOMIC_C*DATA_W-1:0]           sc2mac_wt_data,
    input  wire                                 sc2mac_wt_latch,

    // 送往 CACC 的局部小计总线
    output reg                                  mac2accu_pvld,
    output reg  [MAC_CELL_NUM-1:0]              mac2accu_mask,
    output reg  [MAC_CELL_NUM*OUT_W-1:0]        mac2accu_pd
);

    // 1. 输入打拍 (rt_in)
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

    // 2. 并行实例化 8 个 MAC Cell（特征广播，权重按 sel 分别加载）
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

    // 3. 输出打拍 (rt_out)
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

把上面三段代码保存后，执行 `iverilog -o sim cmac_cell.v cmac_core.v tb_cmac_core.v && vvp sim` 就能直接跑通仿真。这里特意喂了最容易溢出的边界值 `-128 × -128 = +16384`，验证 16 路全满求和是否精准等于 `+262144`：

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

        // 1. 预装 8 个核的权重：核 k 的 16 个通道全设为 (-128 + k)
        for (k = 0; k < MAC_CELL_NUM; k = k + 1) begin
            @(negedge clk);
            sc2mac_wt_pvld = 1'b1;
            sc2mac_wt_sel  = (8'b1 << k);
            sc2mac_wt_mask = {ATOMIC_C{1'b1}};
            for (c = 0; c < ATOMIC_C; c = c + 1)
                sc2mac_wt_data[c*8 +: 8] = (-128 + k);
        end

        // 2. 发切换脉冲：Shadow 权重切入 Active
        @(negedge clk);
        sc2mac_wt_pvld  = 1'b0;
        sc2mac_wt_sel   = 0;
        sc2mac_wt_latch = 1'b1;

        // 3. 喂入边界特征：16 个通道全为 -128
        @(negedge clk);
        sc2mac_wt_latch = 1'b0;
        sc2mac_dat_pvld = 1'b1;
        sc2mac_dat_mask = {ATOMIC_C{1'b1}};
        for (c = 0; c < ATOMIC_C; c = c + 1)
            sc2mac_dat_data[c*8 +: 8] = -8'sd128;

        @(negedge clk);
        sc2mac_dat_pvld = 1'b0;

        // 4. 等待 5 拍流水线延迟并自动核对结果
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

## 8. 总结：从 NVDLA CMAC 往外延伸

如果你打算继续往下学真正的量产 NPU 设计，可以在这份代码的基础上重点看三个进阶方向：

- **多精度复用**：真正支持 `INT8` / `INT16` / `FP16` 的 `CMAC` 不会画三套乘法器，而是用 4 个 8-bit 小乘法器拼成一个 16-bit 乘法器，切回 `INT8` 时拆开翻倍算。
- **精细时钟门控（ICG）**：算子空闲时直接关掉整个 `CMAC` 阵列的时钟树（NVDLA 里叫 `slcg`），把静态以外的空转功耗压到极低。
- **向脉动阵列（Systolic Array）演进**：NVDLA 的 `CMAC` 是把输入特征“广播”给所有核，中小规模（64~1024 MACs）非常好用；但做到 TPU 那种 $128 \times 128$ 超大规模时，广播线扇出太大跑不动高频，就需要把广播改成“邻居之间一拍拍接力传递”，也就是脉动阵列。
