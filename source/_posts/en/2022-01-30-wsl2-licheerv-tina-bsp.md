---
title: 'Building LicheeRV Tina BSP with WSL2'
tags: [Linux, WSL, 'Tina Linux']
date: 2022-01-30 00:00:00
---

Download the WSL image: Link: https://pan.baidu.com/s/1geVQFcTpkoVgc-HNcHuENw Extraction code: `di1l`

Ensure WSL and the WSL2 kernel update/patches are installed on Windows, then import the WSL image:

```bash
wsl --import <Distro> <InstallLocation> <FileName>
```

For example, to import the Tina development environment into `D:\VirtVM\Tina_build` and name it `TinaBuild`:

```bash
wsl --import TinaBuild D:\VirtVM\Tina_build Tina_WSL2.tar.gz
```

Convert the imported distribution to WSL2:

```bash
wsl --set-version TinaBuild 2
```

Enter the Tina development environment:

```bash
cd tina-d1-open
source build/envsetup.sh
lunch
```

Image credentials:

```
Username: tina
Password: tina
```

![603c0a3c-f1db-4836-b364-e8e0686b2ad9-image.png](/images/post/2022-01-30-wsl2-licheerv-tina-bsp/1643525748441-603c0a3c-f1db-4836-b364-e8e0686b2ad9-image.png)
