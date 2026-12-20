---
title: 'Fourier Transform? Is It Edible? (Part 1): Quantizing and Recording Sound'
tags: [DSP]
mathjax: true
plot: true
date: 2020-05-31 00:00:00
---

# Sound

Perceiving [sound] is a human instinct. Music, speech, rustling leaves, chirping insects, and singing birds are all [sound].  
Sound associated with technological devices is referred to as [audio]. Sound played on a television, voice in a telephone call, and the like are all [audio].

Sound originates from vibration. The eardrum senses vibrations in the air and produces auditory perception in the brain.

The figure below depicts the most basic sine wave: $sin(x)$

<span class="plot" id="function-continuity-singal"></span>

<script>
functionPlot({
  title: 'sin(x)',
  disableZoom: true,
  yAxis: {domain: [-1.5, 1.5]},
  height: 250,
  width: 330,
  target: '#function-continuity-singal',
  data: [{
    fn: 'sin(x)'
  }]
})
</script>

# Quantizing Sound

<span class="plot" id="function-continuity-sin-x"></span>

<script>
functionPlot({
  title: 'sin(x)',
  disableZoom: true,
  yAxis: {domain: [-1.5, 1.5]},
  height: 250,
  width: 330,
  target: '#function-continuity-sin-x',
  data: [{
    fn: 'sin(x)',
    }, {
    points: [
      [-Math.PI, -Math.sin(Math.PI)],
      [-Math.PI/2, -Math.sin(Math.PI/2)],
      [0, 0],
      [Math.PI/2, Math.sin(Math.PI/2)],
      [Math.PI, Math.sin(Math.PI)]
    ],
    fnType: 'points',
    graphType: 'scatter'
  }, {
    points: [
      [-Math.PI, 0],
      [-Math.PI/2, 0],
      [0, 0],
      [Math.PI/2, 0],
      [Math.PI, 0]
    ],
    fnType: 'points',
    graphType: 'scatter'
  }]
})
</script>

For a computer to process sound, the sound must first be converted into numbers through two steps: [Sampling] and [Quantization]. Sampling discretizes time into discrete values, and quantization discretizes amplitude into discrete values.

First we sample (obtaining a sequence of values), then we quantize (rounding), and finally we obtain a sequence of numbers. Each number is called a [Sample] or [Signal].

> In the figure, the red dots represent quantized discrete data, and the green dots represent sampled discrete data.
>
> Time: $\{-\pi , -\frac{\pi}{2},  0,  \frac{\pi}{2},  \pi\}$  
> Amplitude: $\{sin(-\pi) , sin(-\frac{\pi}{2}),  0,  sin(\frac{\pi}{2}),  sin(\pi)\}$

### Key Parameters of [Sampling] and [Quantization]:

1. Duration (`dur`): Total length of the sound in seconds. The higher the value, the more samples there are.
1. Sampling Rate (`fs`): Number of samples per second. The higher the value, the better the audio quality. Computer audio files typically use a sampling rate of `48000Hz` or `44100Hz`. Voice transmission on mobile phones and landlines is standardized at `8000Hz`.
1. Bit Depth (`bit`): Number of bits required for a single sample. The higher the value, the better the audio quality. Computer audio files are typically `16-bit` or `24-bit`. Each `16-bit` sample is an integer in `[-32768, +32767]`, which matches the C `short` type.
1. Channel: Total number of audio signal streams played simultaneously.

Incidentally, regardless of whether it is audio or other data, any data obtained through sampling and quantization is collectively referred to as `PCM data` (Pulse Code Modulation, PCM).

Here we use C++ to allocate a PCM array.

```cpp
int chn = 2;               // channel
int fs = 48000;            // sampling rate (times/second)
int t = 1;                 // duration      (second)
int n = fs * t * chn;      // sample number (times)
auto pcm = new short[n];   // PCM data
```
