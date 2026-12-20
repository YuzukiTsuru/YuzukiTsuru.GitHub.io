---
title: 'Manjaro :: Arch Linux File XXX Is Corrupted (Invalid or Corrupted Package (PGP Signature))'
tags: [Linux]
date: 2019-10-29 00:00:00
---

1. First, refresh the keys to see if the issue resolves automatically. If not, proceed directly to the next step. (If `archlinux-keyring` is not installed, install it promptly.)

```bash
sudo pacman-key --refresh-keys
```

2. Reinitialize and repopulate the corresponding signing keys:

```bash
sudo pacman-key --init
sudo pacman-key --populate
```

3. Clear the `pacman` package cache:

```bash
sudo pacman -Scc
```

4. Update or install the packages:

```bash
sudo pacman -Syu
```
