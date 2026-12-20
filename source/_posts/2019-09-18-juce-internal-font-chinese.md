---
title: Using Embedded Fonts in JUCE to Render Chinese and Other Scripts
tags: [C++, JUCE]
date: 2019-09-18 00:00:00
---

1. Add the font file to your project.

2. Add the following to your project's `initialise` method:

```cpp
Typeface::Ptr getTypefaceForFont(const Font &f);
LookAndFeel::setDefaultLookAndFeel(&customLookAndFeel);
```

Example:

```cpp
void initialise (const String& commandLine) override
{
    // This method is where you should put your application's initialisation code..
    Typeface::Ptr getTypefaceForFont(const Font &f);
    LookAndFeel::setDefaultLookAndFeel(&customLookAndFeel);
    mainWindow.reset (new MainWindow (getApplicationName()));
}
```

Next, add the following class as a private member in your `Main` file:

```cpp
class CustomFontLookAndFeel : public LookAndFeel_V4 {
    public:
    CustomFontLookAndFeel() {
        LookAndFeel::setDefaultLookAndFeel(this);
    }

    static const Font getCustomFont() {
        static auto typeface = Typeface::createSystemTypefaceFor(BinaryData::SiHei_otf, BinaryData::SiHei_otfSize);
        return Font(typeface);
    }
    Typeface::Ptr getTypefaceForFont(const Font &f) override {
        return getCustomFont().getTypeface();
    }
    private:
} customLookAndFeel;
```

Here, `SiHei_otf` is the name of the embedded font file resource.
