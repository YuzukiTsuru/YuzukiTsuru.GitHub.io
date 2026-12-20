---
title: 'Installing WSL on a Non-System Drive in Windows'
tags: [Linux, WSL, Windows]
mathjax: true
date: 2021-12-26 00:00:00
---

While working on the Allwinner D1 Tina SDK BSP recently, the build environment broke and started throwing errors.

After checking repeatedly, it looked like I had accidentally deleted a critical file.

This gave me a good excuse to rebuild the setup and move the WSL environment over to the `D:` drive, since installing four BSPs had already consumed 160 GB of disk space.

1. Enable the Windows WSL feature $\gets$ No tutorial needed for this step.

2. Download the native WSL installation package.

   Here is one way to obtain it; you can also download WSL packages from GitHub, GitLab, or SourceForge.
   1. Open the [Microsoft WSL distribution download page](https://docs.microsoft.com/zh-cn/windows/wsl/install-manual#downloading-distributions).
   2. Choose your preferred WSL distribution.
      ![image-20211226205044356](/images/post/2021-12-26-wsl-install-non-system-drive/image-20211226205044356.png)
   3. Download the `.appx` file.

3. Copy the `.appx` file to the `D:` drive.

4. Rename `*.appx` to `*.zip`, for example renaming `Ubuntu_1804.2019.522.0_x64.appx` to `Ubuntu_1804.2019.522.0_x64.zip`.

5. Extract the ZIP archive.

6. Double-click the `.exe` file to start the installation.

   ![image-20211226205637251](/images/post/2021-12-26-wsl-install-non-system-drive/image-20211226205637251.png)

7. Installation complete.

   ![image-20211226205941186](/images/post/2021-12-26-wsl-install-non-system-drive/image-20211226205941186.png)

8. To switch to WSL 2, run `wsl --set-version <DistroName> 2` in CMD—for example, `wsl --set-version Ubuntu-18.04 2`.

9. If you later want to remove this environment, run `wsl -l` in CMD to find the distribution name to delete (here, `Ubuntu-18.04`).

   ![image-20211226205752445](/images/post/2021-12-26-wsl-install-non-system-drive/image-20211226205752445.png)

10. Then run `wsl --unregister Ubuntu-18.04`.

    ![image-20211226205847499](/images/post/2021-12-26-wsl-install-non-system-drive/image-20211226205847499.png)
