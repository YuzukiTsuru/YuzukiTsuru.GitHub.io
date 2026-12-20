---
title: Accessing an Intranet Server via SSH from the Internet (Part 1)
tags: [DevOps]
date: 2018-06-15 00:00:00
---

With the widespread adoption of fiber broadband, more and more households now have fiber connections. However, due to IP address shortages in many regions, even though your router dials PPPoE and supports port forwarding, your external DDNS address may still be unreachable. The easiest way to check is to inspect your router's WAN IP: if it starts with `100`, it is a carrier-grade NAT (intranet) IP. Another simple check is to set up DDNS and ping your DDNS domain name—if the resolved IP differs from the IP assigned to your router's PPPoE interface, you are also behind an intranet.

Behind an intranet, you cannot directly access your home server from outside.

## Solution

First, you need a server with a public IP address.

> Q: What if I don't have one?<br>
> A: Rent a VPS, or use a commercial tunneling service (such as Oray or Nat123).

Servers typically run one of two operating systems: Linux or Windows.

### Linux Method:

With a server (VPS) that has a public IP, download the corresponding `frp` server binary based on your server's OS and architecture. Since my server runs 64-bit Linux, I download the matching release from the official repository: [https://github.com/fatedier/frp/releases](https://github.com/fatedier/frp/releases).

![https://github.com/740291272/Image-blog/blob/master/2018515/4B600B60-D615-4C60-94B6-9BA392076134.png?raw=true](https://github.com/740291272/Image-blog/blob/master/2018515/4B600B60-D615-4C60-94B6-9BA392076134.png?raw=true)

Open `frps.ini` in an editor (`sudo nano frps.ini`) and enter the following configuration:

```
[common]
bind_addr = 0.0.0.0
bind_port = 4433
token = 12345678
```

For the server, `bind_addr` must be `0.0.0.0`. You can choose `bind_port` freely; if the port does not work, try another one or update your server's firewall (security group) rules.

### Windows Method:

With a server (VPS) that has a public IP, download the corresponding `frp` server binary based on your server's OS and architecture. Since my server runs 64-bit Windows, I download the matching release from the official repository: [https://github.com/fatedier/frp/releases](https://github.com/fatedier/frp/releases).

![x](https://github.com/740291272/Image-blog/blob/master/2018515/E3D901E8-283A-43B4-84B7-DA075B3313A4.png?raw=true)

Next, create a `.bat` file with the following contents:

```bat
@ECHO OFF
frps.exe -c frps.ini
pause
```

Edit `frps.ini` as follows:

```
[common]
bind_addr = 0.0.0.0
bind_port = 4433
token = 12345678
```

For the server, `bind_addr` must be `0.0.0.0`. You can choose `bind_port` freely; if the port does not work, try another one or update your server's firewall (security group) rules.
