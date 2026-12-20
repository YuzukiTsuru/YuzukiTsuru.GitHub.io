---
title: Singing Signal Feature Analysis and Comparison with Speech Signals
tags: [DSP, 'Speech Synthesis']
mathjax: true
date: 2019-06-20 00:00:00
---

Required libraries:

- numpy
- librosa
- scipy
- matplotlib

Before starting the analysis, load the audio into a variable for inspection.
The audio file <code>song070_f00005j_063.wav</code> is synthesized using the <code>f00005j</code> voicebank from <a href="http://sinsy.jp" title="Sinsy.jp">Sinsy.jp</a>.

```python
import librosa
y, sr = librosa.load('song070_f00005j_063.wav', sr=None)  # Librosa defaults to a sampling rate of 22050; set sr=None to read the original sampling rate
```

You can print the waveform array:

```python
print(y)
---
[0.0000000e+00 0.0000000e+00 0.0000000e+00 ... 2.9368461e-05 3.1804815e-05
 0.0000000e+00]
```

Here, `sr` is the audio sampling rate, commonly 11025 Hz, 22050 Hz, 24000 Hz, 44100 Hz, or 48000 Hz:

```python
print(sr)
---
48000
```

Speech signal analysis methods generally fall into two categories:

- Time-domain methods
- Frequency-domain methods

<h3>Time-Domain Methods</h3>

Time-domain methods operate on one-dimensional waveforms.
The corresponding code is as follows:

```python
import librosa.display
from matplotlib import pyplot as plt
librosa.display.waveplot(y, sr)
plt.show()
```

From the plot, you can observe the audio duration, syllable positions, and distinguish between voiced and unvoiced segments.
However, the main limitation of time-domain methods is the lack of an intuitive frequency representation.

<h3>Frequency-Domain Methods</h3>

The spectrum of a speech signal is generally time-varying, so it can be analyzed using the Short-Time Fourier Transform (STFT), defined as:

$$
X_{n}\left(\mathrm{e}^{j \omega}\right)=\sum_{m=-\infty}^{+\infty} x(m) w(n-m) \mathrm{e}^{-j \omega m}
$$

As shown in the equation:
The Short-Time Fourier Transform has two independent variables ($n$ and $ω$), making it both a discrete function of time $n$ and a continuous function of angular frequency $ω$. In the equation, $w(n)$ is the window function; as $n$ takes different values, different short segments of speech are extracted. The subscript $n$ is used here to distinguish it from the standard Fourier transform. Because the shape of the window affects the short-time spectrum, the window function should have the following properties:

1. High frequency resolution, i.e., a narrow and sharp main lobe;
2. Large side-lobe attenuation, resulting in low spectral leakage at other frequency components. These two conditions are mutually contradictory and cannot both be satisfied simultaneously; therefore, a trade-off is typically made by choosing a Hamming ($hamming$) window.

Frequency-domain analysis is a graphical method for studying linear systems using their frequency characteristics. Like the transfer function, frequency characteristics can represent the dynamic behavior of a linear system or component. Frequency-domain analysis based on frequency characteristics compensates for the shortcomings of time-domain analysis and has therefore been widely adopted. Frequency characteristic refers to the complex ratio of a system's frequency response to a sinusoidal input signal, while frequency response refers to the steady-state component of a linear system's output under a sinusoidal input. The advantages of frequency-domain analysis mainly include:

<ol>
<li>Although the frequency characteristic is a steady-state property, it reflects not only steady-state performance, but can also be used to study system stability and transient performance without solving for the roots of the characteristic equation.</li>
<li>Frequency characteristics have well-defined correspondences with the transient performance metrics of second-order systems, making it convenient to analyze the influence of system parameters on transient response.</li>
<li>The frequency characteristic of a linear system can be obtained analytically with ease.</li>
<li>The frequency characteristics of many components and stable systems can be measured experimentally, which is particularly valuable for components and systems whose dynamic equations are difficult to derive from physical laws.</li>
<li>Frequency-domain analysis is not limited to linear systems and can also be extended to the analysis of certain nonlinear systems.</li>
</ol>

However, both time-domain and frequency-domain analyses have their own limitations: time-domain analysis provides no intuitive display of the speech signal's frequency characteristics, whereas frequency-domain analysis lacks information about how the speech signal evolves over time. Consequently, spectrogram analysis is used to analyze speech signals. Spectrogram analysis describes a dynamic spectrum, reflecting how the speech spectrum varies over time, and combines the strengths of both time-domain and frequency-domain analyses. A spectrogram is the visual representation of spectrogram analysis, using a two-dimensional plane to represent three-dimensional information: the horizontal axis represents time, the vertical axis represents frequency, and the value at each coordinate point represents speech signal energy. Since three-dimensional information is depicted on a two-dimensional plane, energy magnitude is encoded by color, with darker or more intense colors indicating stronger speech energy at that point.

Plotting procedure:

1. Extract Log-Mel Spectrogram features

<blockquote>
  The Log-Mel Spectrogram is a widely used feature in speech recognition and environmental sound classification. Because CNNs have demonstrated strong capabilities in image processing, spectrogram features of audio signals are increasingly used—even more frequently than MFCCs.
  The Log-Mel Spectrogram feature is represented as a two-dimensional array, where 128 denotes the Mel-frequency dimension (frequency domain) and 1637 denotes the number of time frames (time domain), making it a time-frequency representation of the audio signal. Here, n_fft specifies the window size (1024), hop_length specifies the step size between adjacent windows (512, meaning a 50% overlap between adjacent windows), and n_mels specifies the number of Mel bands (128).
</blockquote>

```python
melspec = librosa.feature.melspectrogram(y, sr, n_fft=1024, hop_length=512, n_mels=128)
logmelspec = librosa.power_to_db(melspec)
librosa.display.specshow(logmelspec, sr=sr, x_axis='time', y_axis='mel')
print(logmelspec.shape)
plt.show()
---
(128, 1637)
```
