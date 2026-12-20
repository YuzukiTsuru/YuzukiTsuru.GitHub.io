---
title: HMM Decision Tree Clustering
tags: ['Speech Synthesis']
mathjax: true
date: 2019-03-09 00:00:00
---

Clustering methods for training HMM-based speech recognition models generally fall into two categories: data-driven clustering methods and decision-tree-based clustering methods, which are now widely used. Decision-tree clustering offers two main benefits: first, it achieves clustering performance comparable to data-driven methods; second, and more importantly, it provides reliable parameter estimates for speech units that do not appear in the training set but may occur in natural speech (known as unseen speech units).

<h2>Problem:</h2>

Because of contextual dependencies, a phoneme's realization varies depending on its surrounding phonemes. When speaking, a speaker often transitions to the next sound before the previous sound is fully articulated—a phenomenon known as coarticulation—so context-dependent HMMs are needed.<br/>

Although continuous Gaussian distributions can describe observation probabilities and speech variability reasonably well, coarticulation in continuous speech severely degrades single-model performance. Articulatory positions are influenced by preceding and following phones, causing the acoustic features of the same phone to differ across contexts. This increases intra-class variance and reduces speech recognition accuracy. Consequently, distinct phone models must be built for different contexts.<br/>

If a monophone model sequence is:<br/>
`sil g ow s t r ey t sil` <br/>
then the corresponding triphone model sequence is:<br/>
`sil sil-g+ow g-ow+s ow-s+t s-t+r t-r+ey r-ey+t ey-t+sil sil` <br/>
Introducing triphone models dramatically increases the number of models, leading to severe data sparsity for each model, unreliable parameter estimates, and degraded recognition performance. State tying is typically used to share parameters across models, and decision-tree-based state tying is one standard approach to addressing triphone data sparsity by traversing a binary decision tree.<br/>
Initially, all triphone models sharing the base phone `aw` reside at the root node. Based on phonetic classification questions, models are partitioned into left and right child nodes repeatedly until leaf nodes are reached. Models ending up in the same leaf node are grouped into one class, and their state parameters are tied.<br/>

<h2>Basic Steps:</h2>

(1) Cloning HMM states<br/>
Using the monophone training transcriptions and accounting for word-internal context, initial coarse triphone models are created by directly copying parameters from the corresponding monophone models. After initializing the triphone HMMs, embedded training—using the same algorithm as monophone training—is run until convergence.<br/>

(2) Parameter tying<br/>
To achieve good recognition accuracy, model complexity (such as the level and number of parameters) must be balanced against the limited training speech data. Re-estimating all model parameters directly from limited training data is infeasible, so decision-tree clustering is used to tie triphone states.<br/>
The data to be clustered consists of sets of triphone HMMs, and the decision questions are acoustic-phonetic questions about context. Each node represents a set of states and has an associated likelihood of generating the observed data. Based on the answer to a question, the states at a node are split into left and right child nodes. The child nodes yield new likelihoods whose sum exceeds that of the parent node. The splitting rule selects the question that maximizes the likelihood gain between the parent and child nodes, while a predefined threshold serves as the stopping criterion.<br/>
At the root node of the decision tree, all possible contexts are placed together. To find the best split, every question in the question set is evaluated to compute the resulting likelihood increase. If the maximum likelihood increase exceeds a predefined threshold and the number of training frames associated with the child nodes exceeds a minimum occupancy threshold, the question yielding the largest likelihood gain is chosen as the split point, producing two child nodes. This process is repeated recursively for each node.<br/>

<h2>Discussion:</h2>

Data-driven clustering algorithms such as KNN cannot handle triphones absent from the training data, whereas decision-tree-based clustering solves this problem.

During decision-tree clustering, splitting any phone set into two classes necessarily increases the log likelihood, because the number of parameters doubles for the same amount of data. Therefore, questions are selected to maximize the log-likelihood increase after splitting. The procedure is as follows:

1. Initially, all states belong to a single class at the root node of the tree.

2. Find the question that maximizes the log-likelihood increase when splitting the current set into two classes, and assign that question to the current tree node.

3. Repeat this process top-down until the log-likelihood increase from splitting falls below a given threshold.

4. Finally, consider merging pairs of leaf nodes with different parent nodes into one class; compute whether the resulting decrease in log likelihood is smaller than a given threshold. If it is smaller, merge them; otherwise, keep them separate.

The log-likelihood formula is given below, where $s$ denotes an HMM state, $F$ denotes the frames in the training data, and $\gamma$ denotes the state occupation counts:

$$
L(S)=\sum_{s \in S} \sum_{f \in F} \log \operatorname{Pr}\left(o_{f} ; \text {Distribution}\right) * \gamma_{s}\left(o_{f}\right)
$$

$$
L(S)=-\frac{1}{2}\left(\log \left[(2 \pi)^{n}\left|\sum S\right|\right]+n\right) \sum_{s \in S} \sum_{f \in F} \gamma_{s}\left(o_{f}\right)
$$

$$
\Delta L_{q}=L\left(S_{y}(q)\right)+L\left(S_{n}(q)\right)-L(S)
$$

In practice, training triphones from monophones combines state tying and decision-tree clustering through the following core steps:

1. Create a monophone set using flat-start initialization, where each state's output probability density function is a single Gaussian whose mean and variance equal the global mean and variance of the training data.

2. Run 3–4 iterations of the EM algorithm to re-estimate the Gaussian parameters.

3. For every `x-q+y` phone appearing in the training data, copy the state parameters of monophone `q` to initialize the context-dependent triphone `x-q+y`.

4. Run EM iterations again on these triphones to re-estimate the Gaussian parameters while computing the state occupation counts $\gamma$ for state $j$.

5. Cluster these triphones using the decision-tree clustering algorithm described above.

6. Finally, increase the number of Gaussian mixture components for each tied class and re-estimate the Gaussian parameters with EM until the desired number of components or node count threshold is reached.

This completes the process of generating triphones from monophones.

References:

https://blog.csdn.net/xiaoding133/article/details/8491393<br/>
https://blog.csdn.net/quheDiegooo/article/details/61202901 <br/>
