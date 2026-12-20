---
title: 'Starting the WSL SSH Service Without Opening WSL or Entering a Password'
tags: [Linux, WSL, DevOps]
date: 2020-04-04 00:00:00
---

A single command (in `CMD`):

```bash
wsl -d ubuntu -u root /etc/init.d/ssh start
```
