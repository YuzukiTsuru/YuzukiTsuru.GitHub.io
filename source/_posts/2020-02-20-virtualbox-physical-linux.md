---
title: 'Booting a Linux System on a Physical Hard Drive with VirtualBox on Windows'
tags: [Linux, DevOps, Biology]
date: 2020-02-20 00:00:00
---

## Steps

Download and open VirtualBox, then navigate to its installation directory:

```cmd
CD C:\"Program Files"\Oracle\VirtualBox
```

Then execute:

```cmd
VBoxManage internalcommands createrawvmdk -filename "FILENAME" -rawdisk "\\.\PhysicalDrive#"
```

Where `#` is the physical disk number and `FILENAME` is the generated raw-disk descriptor VMDK file. You can check the physical disk number using the `diskpart` command:

```cmd
C:\Program Files\Oracle\VirtualBox>diskpart

Microsoft DiskPart version 10.0.17763.1

Copyright (C) Microsoft Corporation.
On computer: GloomyGhost

DISKPART> list disk

  Disk ###  Status          Size     Free     Dyn  Gpt
  --------  -------------  -------  -------  ---  ---
  Disk 0    Online         1863 GB      0 B        *
  Disk 1    Online          931 GB      0 B        *
  Disk 2    Online          238 GB      0 B        *

DISKPART> |
```

Here, the target is Disk 1 and the generated VMDK descriptor path is `F:\VM\Main.vmdk`, so the command is:

```cmd
VBoxManage internalcommands createrawvmdk -filename "F:\VM\Main.vmdk" -rawdisk "\\.\PhysicalDrive1"
```

Launch the VirtualBox application and create a VM using this VMDK disk file.

## Common Issues

### Error: VERR_FILE_NOT_FOUND

```cmd
VBoxManage internalcommands createrawvmdk -filename "F:\VM\Main.vmdk" -rawdisk "\\.\PhysicalDrive3"
VBoxManage.exe: error: Cannot open the raw disk: VERR_FILE_NOT_FOUND
```

Disk `3` cannot be found; re-verify the disk index.

### Error: VERR_SHARING_VIOLATION

```cmd
VBoxManage internalcommands createrawvmdk -filename "F:\VM\Main.vmdk" -rawdisk "\\.\PhysicalDrive2"
VBoxManage.exe: error: Cannot open the raw disk: VERR_SHARING_VIOLATION
```

The disk is in use by another program; please check and close it.

### Boot Disk Not Found?

Enable EFI in the VM settings.
