---
title: Accessing X Window from WSL (1 | 2)
tags: [Linux, WSL, DevOps]
date: 2021-03-05 00:00:00
---

For WSL 1, add:

```bash
export DISPLAY="127.0.0.1:0"
```

For WSL 2, use a script to automatically retrieve the IP address:

```bash
export DISPLAY="`grep nameserver /etc/resolv.conf | sed 's/nameserver //'`:0"
```
