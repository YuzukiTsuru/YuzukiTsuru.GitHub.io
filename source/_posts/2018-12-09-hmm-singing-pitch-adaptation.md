---
title: Pitch Adaptive Training for HMM-Based Singing Voice Synthesis
tags: ['Speech Synthesis']
mathjax: true
date: 2018-12-09 00:00:00
---

<h2>Pitch Adaptive Training for HMM-Based Singing Voice Synthesis</h2>

<h3>Preface</h3>

Statistical parametric approaches to singing voice synthesis based on Hidden Markov Models (HMMs) have gained popularity in recent years. In this framework, the spectrum, excitation, vibrato, and duration of singing voices are modeled simultaneously using context-dependent HMMs, and waveforms are generated directly from the HMMs. Because HMM-based singing voice synthesis systems are corpus-based, their performance depends heavily on the training data. Consequently, HMMs corresponding to contextual factors that rarely appear in the training data cannot be trained well. Since the generated $F0$ trajectory strongly affects the subjective quality of the synthesized singing voice, pitch must be covered accurately. This post discusses applying Speaker Adaptive Training (SAT) as Pitch Adaptive Training to model pitch data effectively.

<h3>Introduction</h3>

Statistical parametric speech synthesis based on HMMs has become increasingly popular over the past few years. In this approach, context-dependent HMMs are estimated from a speech database, and speech waveforms are generated directly from the HMMs. This framework makes it possible to model different voice characteristics, speaking styles, or emotions without recording large speech databases. For example, adaptation, interpolation, and eigenvoice techniques have been applied to modify voice characteristics. A singing voice synthesis system has also been proposed by applying the HMM-based approach.

Because HMM-based singing voice synthesis systems are corpus-based, the quality of the synthesized singing voice depends largely on the training data. Thus, HMMs corresponding to contextual factors that seldom appear in the training data are poorly trained. Although a database covering diverse contextual factors should be used in HMM-based singing synthesis, it is nearly impossible to cover all possible contextual factors because singing voices involve a wide variety of them, such as lyrics, vibrato, duration, and pitch. Pitch in particular should be covered properly because of its strong impact on the subjective quality of synthesized singing. One solution to this problem is using pitch-shifted pseudo data.

However, this introduces issues such as high computational cost. While data-level pitch normalization has been proposed, other problems remain, such as mismatches between the data and the training process. Pitch adaptive training for HMM-based singing voice synthesis overcomes these issues by modeling the difference between the $log F0$ sequence extracted from the waveform and the pitch of the musical notes during training.

<h3>HMM-Based Singing Voice Synthesis System</h3>

An HMM-based singing voice synthesis system is very similar to an HMM-based text-to-speech synthesis system, though distinct differences exist. The system consists of a training stage and a synthesis stage. In the training stage, spectrum (e.g., mel-cepstral coefficients), excitation, vibrato, and pitch are extracted from a singing voice database and modeled with context-dependent HMMs. Context-dependent models of state durations are also estimated. In the synthesis stage, an arbitrary musical score containing the lyrics to be synthesized is first converted into a context-dependent label sequence. Second, a song HMM is constructed by concatenating context-dependent HMMs according to the label sequence. Third, the state durations of the song HMM are determined from the state duration models. Fourth, a parameter generation algorithm generates spectrum, excitation, and vibrato parameter trajectories. Finally, the singing voice is synthesized directly from the generated spectrum, excitation, and vibrato parameters using a Mel Log Spectrum Approximation (MLSA) filter.

<h3>Pitch Adaptive Training for HMM-Based Singing Voice Synthesis</h3>

Because HMM-based speech synthesis systems are corpus-based, they depend heavily on the training data, and HMMs for contextual factors that rarely appear in the training data cannot be well trained. Algorithms for designing speech databases that balance contextual factors have been proposed to mitigate this problem. Databases containing diverse contextual factors should likewise be used in HMM-based singing voice synthesis systems. However, data sparsity is unavoidable because singing voices include many contextual factors beyond those used in reading speech synthesis, such as key, tempo, pitch, beat, and vibrato. Because the generated $F0$ trajectory heavily influences subjective quality, pitch must be covered accurately.

Using pitch-shifted pseudo data is one way to address this issue. Since pitch is represented by the $log F0$ parameter, pitch-shifted pseudo data can be prepared easily by shifting $log F0$ upward or downward in semitones. This technique increases the amount of $F0$ training data without recording large amounts of additional singing data. Spectrum and vibrato parameters are added by duplicating the original data under the assumption that they are unaffected by small pitch shifts. Adding pitch-shifted pseudo data triples the training data volume. As a result, when using a Minimum Description Length (MDL)-based criterion, the decision tree size grows. Context clustering must therefore be stopped once the decision tree reaches an appropriate size. In HMM-based singing voice synthesis systems, the MDL criterion is used to determine when to stop splitting nodes, with a heuristic weight controlling the tree size. When the decision tree size is tuned appropriately, synthesized voice quality improves.

Although pitch-shifted pseudo data improves synthesized voice quality, it introduces four additional issues:

<ul>
<li>Characteristics within specific pitch ranges cannot be modeled accurately because pitch contexts are mixed by the pitch-shifted pseudo data.</li>
<li>Synthesizing singing voices outside the pitch range of the training data depends on the amount of pitch shifting applied.</li>
<li>Pitch-shifted pseudo data increases the computational cost of HMM training.</li>
<li>The amount of pitch shifting and the heuristic weight controlling the number of parameters must be tuned manually.</li>
</ul>

Pitch normalization techniques are required to overcome these four problems.

Data-level pitch normalization is one solution, where the difference between the $log F0$ sequence extracted from the waveform and the musical note pitch is used as training data. However, two issues remain:

<ul>
<li>Note-level alignment is required when preparing the training data in order to compute the difference.</li>
<li>If note-level alignments are fixed during HMM training, parameters (spectrum, excitation, vibrato, or duration) cannot be estimated simultaneously. Conversely, if they are not fixed during HMM training, the difference cannot be estimated accurately because of mismatches between the data and the training process.</li>
</ul>

Model-level pitch normalization overcomes these issues by adapting Speaker Adaptive Training (SAT) into Pitch Adaptive Training. In the SAT algorithm, the difference between a training speaker's voice and the average voice is represented as a simple linear regression function applied to the mean vector of the state output distribution:

$$
\begin{aligned} \boldsymbol{\mu}_{i}^{(f)} &=\boldsymbol{W}_{i}^{(f)} \boldsymbol{\xi}_{i} \\ \boldsymbol{W}_{i}^{(f)} &=\left[\boldsymbol{\zeta}_{i}^{(f)}, \boldsymbol{\epsilon}_{i}^{(f)}\right] \\ \boldsymbol{\xi}_{i} &=\left[\boldsymbol{\mu}_{i}^{\top}, 1\right]^{\top} \end{aligned}
$$

where $\mu ^{\left( f\right) }_{i}$ and $\xi _{i}$ correspond to the mean vector for state $i$ of training speaker $f$, a transformation matrix representing the difference between training speaker $f$ and the average voice, and the augmented mean vector of the average voice. The SAT algorithm simultaneously estimates the HMM parameter set and the set of transformation matrices for each training speaker to maximize the likelihood.

In the Pitch Adaptive Training algorithm, however, the mean $\hat{\mu}_{i}$ of the static feature of $log F0$ in state $i$ is defined as

$$
\begin{aligned} \hat{\mu}_{i} &=\boldsymbol{W}_{i} \boldsymbol{\xi}_{i} \\ \boldsymbol{W}_{i} &=\left[1, b_{i}\right] \\ \boldsymbol{\xi}_{i} &=\left[\mu_{i}, 1\right]^{\top} \end{aligned}
$$

where $\mu_{i}$ is the mean of the difference between the $log F0$ extracted from the waveform and the note pitch, and $b_{i}$ is the $log F0$ of the note containing state $i$. Since the transformation matrix is fixed by the musical score, Pitch Adaptive Training only estimates the HMM parameter set. All issues of conventional methods are therefore resolved as follows:

<ul>
<li>Characteristics within specific pitch ranges can be modeled because all training data retain their true pitch contexts.</li>
<li>The difference between the $log F0$ extracted from the waveform and the note pitch is modeled, enabling synthesis of pitches not present in the training data.</li>
<li>The total amount of training data does not increase, and computational cost does not increase.</li>
<li>The MDL criterion can be used to automatically control the number of parameters.</li>
<li>Due to model-level pitch normalization, HMM training does not require note-level alignment.</li>
<li>There is no need to fix alignments during HMM training; all parameters can be estimated simultaneously without data-training mismatch.</li>
</ul>

<h2>Experimental Evaluation</h2>

Subjective experiments were conducted to evaluate the performance of Pitch Adaptive Training for HMM-based singing voice synthesis.

<h4>Experimental Conditions</h4>

Seventy Japanese children's songs sung by a female singer (71.8 minutes in total) were used, sampled at 48 kHz and windowed at a 5 ms frame shift. The feature vector consisted of spectrum, excitation, and vibrato parameters. The spectrum parameter vector comprised 49 STRAIGHT mel-cepstral coefficients including the zeroth coefficient, along with their $Δ$ and $Δ-Δ$ coefficients. The excitation parameter vector consisted of $log F0$ and its $Δ$ and $Δ-Δ$ coefficients. The vibrato parameter vector consisted of amplitude (cents) and frequency (Hz), together with their $Δ$ and $Δ-Δ$ coefficients.

A seven-state (including initial and final null states), left-to-right, no-skip Hidden Semi-Markov Model (HSMM) structure was used. The spectrum stream was modeled with a single multivariate Gaussian distribution, while the excitation and vibrato streams were modeled with multi-space probability distribution HSMMs (MSD-HSMMs). State durations for each model were modeled with five-dimensional multivariate Gaussian distributions. Decision-tree-based context clustering was applied separately to the spectrum, excitation, vibrato, and state duration distributions, with the MDL criterion controlling decision tree size. A speech parameter generation algorithm incorporating context-dependent global variance (GV) without silence was used to generate spectrum parameters.

The baseline method, the conventional method using pitch shifting, and the proposed method using Pitch Adaptive Training were evaluated. For a fair comparison, the heuristic weights controlling the number of parameters in both the conventional and proposed methods were manually tuned to match the baseline method, because the MDL criterion cannot be applied directly in the conventional method. In the conventional method, the range of the pitch-shifted pseudo data was $±$ semitones.

<h3>References</h3>

[0] Keiichiro Oura, Ayami Mase, Yoshihiko Nankaku, and Keiichi Tokuda, "PITCH ADAPTIVE TRAINING FOR HMM-BASED SINGING VOICE SYNTHESIS"<br/>
[1] T. Yoshimura, K. Tokuda, T. Masuko, T. Kobayashi, and T. Kitamura, “Simultaneous modeling of spectrum, pitch and duration in HMM-based speech synthesis,” in Proc. of Eurospeech, 1999, pp. 2347–2350.<br/>
[2] K. Oura, A. Mase, T. Yamada, S. Muto, Y. Nankaku, and K. Tokuda, “Recent development of the HMM-based singing voice synthesis system ―Sinsy,” in Proc. the 7th ISCA Tutorial and Research Workshop on Speech Synthesis, 2010, pp. 211–216.<br/>
[3] A. Mase, K. Oura, Y. Nankaku, and K. Tokuda, “HMM-based singing voice synthesis system using pitch-shifted pseudo training data,” in Proc. of Interspeech, 2010, pp. 845–848.
[4] K. Saino, M. Tachibana, and H. Kenmochi, “An HMM-based singing style modeling system for singing voice synthesizers,” in Proc. the 7th ISCA Tutorial and Research Workshop on Speech Synthesis, 2010, pp. 252–257.<br/>
[5] Yao Qian, Hui Liang, and Flank K. Soong, “Generating natural F0 trajectory with additive trees,” in Proc. of Interspeech, 2008, pp. 2126–2129.<br/>
[6] Heiga Zen and Norbert Braunschweiler, “Context-dependent additive log F0 model for HMM-based speech synthesis,” in Proc. of Interspeech, 2009, pp. 2091–2094.<br/>
[7] A. Kuramatsu, K. Takeda, Y. Sagisaka, S. Katagiri, H. Kawabara, and K. Shikano, “ATR Japanese speech database as a tool of speech recognition and synthesis,” in Speech Communication, 1990, vol. 9, pp. 357–363.<br/>
[8] J. Yamagishi and T. Kobayashi, “Average-voice-based speech synthesis using HSMM-based speaker adaptation and adaptive training,” IEICE Trans. Inf. &amp; Syst., vol. E-90D, no. 2, pp. 533–543, 2007.<br/>
[9] K. Saino, H. Zen, Y. Nankaku, A. Lee, and K. Tokuda, “An HMM-based singing voice synthesis system,” in Proc. of ICSLP, 2006, pp. 1141–1144.
