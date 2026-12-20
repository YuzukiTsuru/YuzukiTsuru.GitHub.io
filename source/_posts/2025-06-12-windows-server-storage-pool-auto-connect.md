---
title: 'Windows Server Storage Pool: Virtual Disks Do Not Auto-Attach on Startup'
tags: [Windows, NAS]
date: 2025-06-12 00:00:00
---

**Issue**
In a Windows Server storage pool, virtual disks do not automatically attach after system startup and must be attached manually.

**Solution**
**Windows Server 2012**
Run the following PowerShell command to list virtual disks whose `IsManualAttach` property is `True` (these disks will not automatically reattach upon reboot):

```
Get-VirtualDisk | Where-Object {$_.IsManualAttach –eq $True}
```

Use the following command to configure all such virtual disks to attach automatically:

```
Get-VirtualDisk | Where-Object {$_.IsManualAttach –eq $True} | Set-VirtualDisk –IsManualAttach $False
```

**Windows Server 2019**

```
Get-VirtualDisk | Set-VirtualDisk -ismanualattach $false
```
