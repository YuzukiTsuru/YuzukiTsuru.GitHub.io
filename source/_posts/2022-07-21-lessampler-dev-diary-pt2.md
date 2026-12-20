---
title: lessampler Dev Diary (Part 2)
tags: [C++, lessampler]
date: 2022-07-21 00:00:00
---

I've been hooked on FFXIV lately, so here is a quick post.

## `terminate called after throwing an instance of 'std::invalid_argument'` Caused by Linux Bash

![image-20220721232317584](/images/post/2022-07-21-lessampler-dev-diary-pt2/image-20220721232317584.png)

On a whim, I tried running lessampler on Linux and hit an error.

It looks like a `stoi` conversion error. The only call site is in `libUTAU`'s command-line parser, which converts `!120` to `120` for the tempo.

![image-20220721232453060](/images/post/2022-07-21-lessampler-dev-diary-pt2/image-20220721232453060.png)

So I launched the debugger to inspect the input data—and strangely enough, running it inside the IDE worked without any issues.

![image-20220721232658909](/images/post/2022-07-21-lessampler-dev-diary-pt2/image-20220721232658909.png)

The culprit turned out to be bash. Because of bash history expansion, `!` cannot be passed unescaped as an argument (running it directly produces `event not found`), so I had added an escape backslash.

![image-20220721232820098](/images/post/2022-07-21-lessampler-dev-diary-pt2/image-20220721232820098.png)

Suspecting the escaping, I ran `strace` to check.

![image-20220721232941845](/images/post/2022-07-21-lessampler-dev-diary-pt2/image-20220721232941845.png)

And sure enough, two layers of escaping had been added. Well, that explains it.
