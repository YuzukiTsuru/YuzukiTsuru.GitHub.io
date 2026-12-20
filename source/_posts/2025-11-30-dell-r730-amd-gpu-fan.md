---
title: 'Resolving High Fan Speed with AMD GPUs on DELL R730 Servers'
tags: [Windows, DevOps, Toolchain]
date: 2025-11-30 00:00:00
---

In some cases, when testing newly installed, unsupported PCIe devices on a DELL R730 server, the system fans ramp up to full speed after power-on even though the CPU and motherboard temperatures remain normal. This is typically triggered by an uncertified third-party PCIe card. To resolve this issue, you can adjust the server's IPMI configuration to disable the thermal fan response for third-party PCIe cards, reducing fan speed back to normal levels.

## Prerequisites

1. **Root** or administrator privileges on the server.
2. IPMI Tools installed on the server (see the installation steps below if not already installed).
3. Configured iDRAC access (for Windows systems).

## Solution

### Installing IPMI Tools

#### Linux

On Linux systems, install OpenIPMI and IPMI-tools first.

Run the following commands:

```bash
# Install OpenIPMI and IPMI-tools
yum install OpenIPMI OpenIPMI-tools

# Optional: enable IPMI to start automatically at boot
chkconfig ipmi on

# Optional: start the IPMI service manually
service ipmi start
```

#### Windows

On Windows systems, install the Dell EMC iDRAC Tools package. You can download and install [Dell EMC iDRAC Tools for Microsoft Windows Server®](https://www.dell.com/support/home) (v9.4.0) from the official Dell support site.

1. Download and install the iDRAC tools.
2. Ensure your Windows server can reach the iDRAC console.

### Querying the Default Fan Configuration for Third-Party PCIe Devices

Use `ipmitool` to query the current fan configuration and check whether the thermal response for third-party PCIe devices is already disabled.

#### Linux Query Command

Run the following command to query the default fan configuration for third-party PCIe devices:

```bash
ipmitool raw 0x30 0xce 0x01 0x16 0x05 0x00 0x00 0x00
```

#### Windows Query Command

On Windows, query the fan configuration with the following command:

```bash
ipmitool.exe –I lanplus -H <iDRAC’s IP> -U <User Name> -P <Password> raw 0x30 0xce 0x01 0x16 0x05 0x00 0x00 0x00
```

#### Interpreting the Response

- **Disabled**: If the output matches the following, the fan response is disabled:

  ```bash
  16 05 00 00 00 05 00 01 00 00
  ```

- **Enabled**: If the output matches the following, the fan response is enabled:

  ```bash
  16 05 00 00 00 05 00 00 00 00
  ```

### Disabling the Response for Third-Party PCIe Cards

If the fan response is enabled by default, use the IPMI command to disable the thermal fan response for third-party PCIe cards.

#### Linux Disable Command

Run the following command to disable the fan response for third-party PCIe cards:

```bash
ipmitool raw 0x30 0xce 0x00 0x16 0x05 0x00 0x00 0x00 0x05 0x00 0x01 0x00 0x00
```

#### Windows Disable Command

On Windows, use the following command:

```bash
ipmitool.exe –I lanplus -H <iDRAC’s IP> -U <User Name> -P <Password> raw 0x30 0xce 0x00 0x16 0x05 0x00 0x00 0x00 0x05 0x00 0x01 0x00 0x00
```

### Enabling the Response for Third-Party PCIe Cards

If you need to re-enable the fan response, use the following commands.

#### Linux Enable Command

Run the following command to enable the fan response:

```bash
ipmitool raw 0x30 0xce 0x00 0x16 0x05 0x00 0x00 0x00 0x05 0x00 0x00 0x00 0x00
```

#### Windows Enable Command

On Windows, run the following command to enable the response:

```bash
ipmitool.exe –I lanplus -H <iDRAC’s IP> -U <User Name> -P <Password> raw 0x30 0xce 0x00 0x16 0x05 0x00 0x00 0x00 0x05 0x00 0x00 0x00 0x00
```

### Verifying the Configuration

After applying the change, re-run the query command to verify that the fan response has been disabled or enabled as expected:

```bash
ipmitool raw 0x30 0xce 0x01 0x16 0x05 0x00 0x00 0x00
```

If the output indicates the disabled state (`01 00 00` in the trailing bytes, or `00 00` for enabled as noted in the response bytes above), the operation has succeeded.

## Notes

1. Before performing these operations, confirm that the iDRAC console is properly configured and reachable remotely over IP.
2. Ensure the server is not powered off or rebooted unexpectedly during configuration to avoid hardware state instability.
3. On Windows, provide the correct iDRAC IP address and administrator credentials to `ipmitool.exe`.
