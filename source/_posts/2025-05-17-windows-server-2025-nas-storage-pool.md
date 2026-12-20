---
title: 'Replacing a Disk in a Windows Server 2025 NAS Storage Pool'
tags: [Windows, NAS]
date: 2025-05-17 00:00:00
---

A disk in the NAS recently dropped offline and became unusable, requiring a replacement.

First, inspect the failed disk:

```powershell
Get-PhysicalDisk | Where-Object –Property HealthStatus –ne Healthy
```

![image-20250517092336041](../images/post/2025-05-17-windows-server-2025-nas-storage-pool/image-20250517092336041.png)

After inserting the new disk and adding it to the storage pool, run the following commands to retire the failed disk:

```powershell
$FailedDisk = Get-PhysicalDisk | Where-Object –Property HealthStatus –ne Healthy
$FailedDisk | Set-PhysicalDisk –Usage Retired
```

![image-20250517092438671](../images/post/2025-05-17-windows-server-2025-nas-storage-pool/image-20250517092438671.png)

Next, rebuild the virtual disk by clicking Repair Virtual Disk:

![image-20250517092454435](../images/post/2025-05-17-windows-server-2025-nas-storage-pool/image-20250517092454435.png)

Wait for the repair to complete, then remove the damaged disk.
