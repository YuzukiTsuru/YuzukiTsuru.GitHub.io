---
title: 'Using Chinese in JUCE Without Bundling External Fonts'
cover: /images/post/2020-02-04-juce-chinese-no-external-font/juce.jpg
date: 2020-02-04 00:00:00
tags: [Linux, Windows, macOS, C++, JUCE]
---

When using JUCE, i18n font handling can be a major issue. Because `CharPointer_ASCII()` in JUCE only accepts 7-bit ASCII characters (0–127), multi-byte characters such as Chinese are not supported.

Therefore, we need to use a different type to accept broader character sets: `CharPointer_UTF8()`

However, this also has a limitation: it does not support standard Chinese string input directly and only accepts UTF-8 encoded escape sequences such as `\xe4\xb8\xad\xe6\x96\x87` (which also avoids certain encoding issues on Windows NT).

JUCE uses UTF-16 -> UTF-8 conversion to display Chinese characters. That part works fine, except JUCE does not know the text is Chinese, so it defaults to loading the local fallback font, causing rendering to fail.

Solution:

Explicitly specify the default typeface in the `initialise` function:

```cpp
void initialise(const String& commandLine) override {
#if JUCE_IOS
    LookAndFeel::getDefaultLookAndFeel().setDefaultSansSerifTypefaceName("Heiti SC");
#elif JUCE_ANDROID
    LookAndFeel::getDefaultLookAndFeel().setDefaultSansSerifTypefaceName("Droid Sans");
#elif JUCE_MAC
    LookAndFeel::getDefaultLookAndFeel().setDefaultSansSerifTypefaceName("Hei");
#elif JUCE_WIN32
    LookAndFeel::getDefaultLookAndFeel().setDefaultSansSerifTypefaceName("YeHei");
#endif
    mainWindow.reset(new MainWindow(getApplicationName()));
}
```

Use:

```cpp
LookAndFeel::getDefaultLookAndFeel().setDefaultSansSerifTypefaceName("Font Name");
```

to configure the font environment. Wherever Chinese text is needed, use JUCE's built-in converter to encode the Chinese characters (the official converter does not support Chinese input, so here is a third-party version that does: [JUCEUTF8](https://github.com/UMUISM/JUCEUTF8)).

Then, when using it in code:

```cpp
CharPointer_UTF8("\xe4\xb8\xad\xe6\x96\x87");

For example:
g.drawText(CharPointer_UTF8("\xe4\xb8\xad\xe6\x96\x87"), getLocalBounds(), Justification::centred, true);
```

Of course, looking at `\xe4\xb8\xad\xe6\x96\x87` gives you no visual indication of what the text says. If you do not need compatibility on Windows, you can use the `L` prefix instead:

```cpp
L"中文";

For example:
g.drawText(L"中文", getLocalBounds(), Justification::centred, true);
```

If you are targeting Windows, it is better to stick with the conversion function.
