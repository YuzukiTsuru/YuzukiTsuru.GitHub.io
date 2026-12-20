---
title: Introduction and Installation of HTS
tags: ['Speech Synthesis']
date: 2019-04-05 00:00:00
---

<h3>HTS - HMM-based speech synthesis system</h3>

What is HTS?

As stated on the official HTS website:

<blockquote>
  Introduction
  Over the last ten years, the quality of speech synthesis has drastically improved with the rise of general corpus-based speech synthesis. Especially, state-of-the-art unit selection speech synthesis can generate natural-sounding high quality speech. However, for constructing human-like talking machines, speech synthesis systems are required to have an ability to generate speech with arbitrary speaker's voice characteristics, various speaking styles including native and non-native speaking styles in different languages, varying emphasis and focus, and/or emotional expressions; it is still difficult to have such flexibility with unit-selection synthesizers, since they need a large-scale speech corpus for each voice.
  
  In recent years, a kind of statistical parametric speech synthesis based on hidden Markov models (HMMs) has been developed. The system has the following features:
  
  Original speaker's voice characteristics can easily be reproduced because all speech features including spectral, excitation, and duration parameters are modeled in a unified framework of HMM, and then generated from the trained HMMs themselves.
  Using a very small amount of adaptation speech data, voice characteristics can easily be modified by transforming HMM parameters by a speaker adaptation technique used in speech recognition systems. From these features, the HMM-based speech synthesis approach is expected to be useful for constructing speech synthesizers which can give us the flexibility we have in human voices.
  
  In this tutorial, the system architecture is outlined, and then basic techniques used in the system, including algorithms for speech parameter generation from HMM, are described with simple examples. Relation to the unit selection approach, trajectory modeling, recent improvements, and evaluation methodologies are are summarized. Techniques developed for increasing the flexibility and improving the speech quality are also reviewed.
</blockquote>

Simply put, HTS is a corpus-based parametric speech synthesis system built on Hidden Markov Models (HMM).

<h3>Hidden Markov Model (HMM)</h3>

A Hidden Markov Model (HMM) is a statistical model used to describe a Markov process with hidden, unknown parameters. The core challenge is determining the hidden parameters of the process from observable parameters, and then using these parameters for further analysis such as pattern recognition.

An HMM is a statistical model for describing hidden unknown parameters. Consider a classic example: a friend in Tokyo chooses one daily activity from {walking in the park, shopping, cleaning the room} based on the weather {rainy, sunny}. Every day I can only see her post on Twitter: "I walked in the park the day before yesterday, went shopping yesterday, and cleaned the room today." Based on her tweets, I can infer the weather in Tokyo over those three days. In this example, the observable states are the activities, and the hidden states are the weather conditions.

Any HMM can be described by the following five-tuple:

| obs     | Observation sequence                                                 |
| ------- | -------------------------------------------------------------------- |
| states  | Hidden states                                                        |
| start_p | Initial probability (hidden states)                                  |
| trans_p | Transition probability (hidden states)                               |
| emit_p  | Emission probability (probability of a hidden state emitting an obs) |

Let us illustrate this with a simple example:

Suppose I have three different dice. The first is a standard six-sided die (called D6), where each face (1, 2, 3, 4, 5, 6) appears with probability 1/6. The second is a four-sided tetrahedral die (called D4), where each face (1, 2, 3, 4) appears with probability 1/4. The third is an eight-sided die (called D8), where each face (1, 2, 3, 4, 5, 6, 7, 8) appears with probability 1/8.

Suppose we start rolling dice: first, we pick one of the three dice at random, each with probability 1/3. Then we roll it and obtain a number from 1, 2, 3, 4, 5, 6, 7, 8. Repeating this process yields a sequence of numbers, each in {1, 2, 3, 4, 5, 6, 7, 8}. For example, after 10 rolls we might obtain: `1 6 3 5 2 7 3 5 2 4`.

This sequence of numbers is called the observable state chain. In an HMM, however, we have not only this observable state chain, but also a hidden state chain. In this example, the hidden state chain is the sequence of dice you used, such as: `D6 D8 D8 D6 D4 D8 D6 D6 D4 D8`.

In general, the Markov chain referred to in an HMM is the hidden state chain, because transition probabilities exist between hidden states (the dice). In our example, the transition probability from D6 to D4, D6, or D8 is 1/3 each, and similarly for D4 and D8. This uniform setting makes the example easy to explain at first, though transition probabilities can be defined arbitrarily. For instance, we could specify that D6 can never be followed by D4, while D6 is followed by D6 with probability 0.9 and by D8 with probability 0.1. That defines a different HMM.

Likewise, although there are no transition probabilities between observable states, there is a probability linking hidden states and observable states called the emission probability. In our example, a six-sided die (D6) produces 1 with emission probability 1/6, and 2, 3, 4, 5, 6 each with probability 1/6. We can customize emission probabilities as well: suppose I have a loaded six-sided die from a casino where rolling a 1 is much more likely, with probability 1/2, while 2, 3, 4, 5, and 6 each have probability 1/10.

In fact, for an HMM, if all transition probabilities between hidden states and all emission probabilities from hidden states to observable states are known in advance, simulation is straightforward. In practice, however, part of this information is often missing: sometimes you know the types of dice and their properties, but not the sequence of dice rolled; other times you only observe many roll outcomes and know nothing else. Applying algorithms to estimate this missing information thus becomes a central problem.

<h3>Modules of HTS</h3>

<ul>
<li>Hidden semi-Markov model (HSMM):<br/>
Provides training, adaptation, and synthesis capabilities for HTS.</li>
<li>Multi-space probability distribution for F0:<br/>
Models zero and non-zero F0 values for each frame.</li>
<li>Tree-based clustering based on the MDL criterion:<br/>
Where MDL stands for Minimum Description Length (since HTK uses the ML criterion).</li>
<li>Global variance (GV):<br/>
Enables HTS to mitigate muffled speech and overly smoothed transitions.</li>
</ul>

<h3>Downloading and Installing HTS</h3>

Software environment requirements:

<ul>
<li>HTK &amp; HDecode <br/>
http://htk.eng.cam.ac.uk/</li>
<li>HTS patch for HTK <br/>
http://hts.sp.nitech.ac.jp/?Download</li>
<li>HTS Engine API  <br/>
http://hts-engine.sourceforge.net/</li>
<li>SPTK <br/>
http://sp-tk.sourceforge.net/</li>
<li>HTS training demo (Japanese or English) <br/>
http://hts.sp.nitech.ac.jp/?Download</li>
</ul>

Download, compile, and install these components.

<h3>HTS Directory Structure</h3>

<h4>HTS Directories</h4>

<ul>
<li>/configs<br/>
Configuration files used during training.</li>
<li>/edfiles<br/>
Edit files used by HHEd for HMM model manipulation.</li>
<li>/gen<br/>
Synthesized audio (check your results here).</li>
<li>/models<br/>
HTK models during training.</li>
<li>/proto<br/>
Prototype HMMs, used only at the start of training.</li>
<li>/stats<br/>
Training statistics files, such as occurrence counts and mean occupancy counts.</li>
<li>/tree<br/>
Decision tree clustering in HTK format.</li>
<li>/voices<br/>
Models in HTS format.</li>
<li>/scripts<br/>
Training scripts: Config.pm and Training.pl.</li>
<li>/data<br/>
Training data; see "Data Directory" below for its structure.</li>
</ul>

<h4>Data Directory</h4>

<ul>
<li>Waveforms and acoustic features<br/>
/data/raw : Headerless wav files (raw format)<br/>
/data/mgc (or /mcp): Mel-cepstral spectral features<br/>
/data/lf0 : Log fundamental frequency<br/>
/data/gv : Global variance for MGC and LF0<br/>
/data/cmp : Combined features (MGC+LF0)<br/></li>
<li>Other files<br/>
/data/scp : Training/synthesis file lists<br/>
/data/win : Parameters used in feature extraction<br/>
/data/scripts : Scripts used in data preparation<br/></li>
<li>Label files<br/>
See "Label Directory" below for its structure.</li>
</ul>

<h4>Label Directory</h4>

<ul>
<li>/data/labels/mono<br/>
Monophone label files (labels must include timing information because HRest requires it).<br/></li>
<li>/data/labels/full<br/>
Context-dependent label files (timing information may be omitted).<br/></li>
<li>/data/labels/gen<br/>
Context-dependent label files used for synthesis.</li>
<li>/data/questions<br/>
Question sets used for decision tree clustering.</li>
<li>/data/lists<br/>
Distinct labels.</li>
</ul>

References:<br/>
https://www.cnblogs.com/skyme/p/4651331.html<br/>
H. Zen et al., Recent development of the HMM-based speech
synthesis system (HTS) <br/>
T. Yoshimura, K. Tokuda, T. Masuko, T. Kobayashi, and T. Kitamura.
Simultaneous modeling of spectrum, pitch and duration in HMM-based
speech synthesis. In Proc. Eurospeech, pages 2347–2350, 1999.<br/>
J. Yamagishi. Average-Voice-Based Speech Synthesis. PhD thesis, Tokyo
Institute of Technology, 2006.<br/>
T. Yoshimura, T. Masuko, K. Tokuda, T. Kobayashi, and T. Kitamura.
Speaker interpolation for HMM-based speech synthesis system. J.
Acoust. Soc. Jpn. (E), 21(4):199–206, 2000.<br/>
K. Shichiri, A. Sawabe, K. Tokuda, T. Masuko, T. Kobayashi, and
T. Kitamura. Eigenvoices for HMM-based speech synthesis. In Proc.
ICSLP, pages 1269–1272, 2002.<br/>
K. Tokuda, H. Zen, J. Yamagishi, T. Masuko, S. Sako, T. Toda, A.W.
Black, T. Nose, and K. Oura. The HMM-based speech synthesis system
(HTS). http://hts.sp.nitech.ac.jp/.<br/>
R. Sproat, J. Hirschberg, and D. Yarowsky. A corpus-based synthesizer.
In Proc. ICSLP, pages 563–566, 1992.<br/>
