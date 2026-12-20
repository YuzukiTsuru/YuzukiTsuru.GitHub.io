---
title: 'Arch Linux: Modifying the Network Connectivity Check Server and Disabling Connectivity Checking'
tags: [Linux]
date: 2021-07-30 00:00:00
---

### Modifying the Network Connectivity Check Server

```bash
nano /etc/NetworkManager/conf.d/20-connectivity.conf
```

Replace the `uri` URL:

```bash
[connectivity]
uri=http://nmcheck.gnome.org/check_network_status.txt
```

### Force-Disabling Network Connectivity Checking

```bash
[connectivity]
enabled=false
```

### References

- https://wiki.archlinux.org/title/NetworkManager#Checking_connectivity

- https://www.reddit.com/r/gnome/comments/ke9ytm/network_manager_popup/
- https://www.reddit.com/r/archlinux/comments/keai0g/does_anyone_know_if_this_is_normal/
- https://forum.garudalinux.org/t/you-need-to-log-in-to-this-network/2184/2
- https://forum.endeavouros.com/t/strange-network-message-kde/10456/2
