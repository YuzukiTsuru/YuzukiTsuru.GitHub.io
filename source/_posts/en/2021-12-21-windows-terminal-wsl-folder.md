---
title: 'Setting the WSL Starting Directory in Newer Windows Terminal Versions'
tags: [WSL, Windows]
date: 2021-12-21 00:00:00
---

In older versions, the configuration looked like this:

```
"startingDirectory" : "//wsl$/Ubuntu-18.04/home/<Your Ubuntu Username>"
```

In newer versions, configure it like this:

```
"startingDirectory" : "/home/<Your Ubuntu Username>"
```

Native Linux paths are now supported directly without the `WSL$` prefix. However, backward compatibility was not preserved, even though a single regular expression could have handled it.
