---
title: 'Common Utility Scripts'
tags: [Linux, WSL]
date: 2022-02-21 00:00:00
---

A collection of useful scripts compiled for convenience after reinstalling the system.

#### alias

```shell
# My awsome alias
alias repo='/home/yuzuki/.script/repo/repo'
alias theadrvtool='source /home/yuzuki/.script/thead_rvtool.sh'
alias proxy='source /home/yuzuki/.script/proxy.sh'
alias cleanpath='source /home/yuzuki/.script/path.sh'
```

#### Clean WSL PATH

```shell
#!/bin/bash
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:/usr/local/games:/usr/lib/wsl/lib"
```

#### Proxy

```shell
#!/bin/bash
host_ip=$(cat /etc/resolv.conf |grep "nameserver" |cut -f 2 -d " ")
export ALL_PROXY="http://$host_ip:7890"
export http_proxy="http://$host_ip:7890"
export https_proxy="http://$host_ip:7890"
export ftp_proxy="http://$host_ip:7890"
```
