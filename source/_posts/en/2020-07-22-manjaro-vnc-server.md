---
title: 'Setting Up a VNC Server on Manjaro'
tags: [Linux, DevOps]
date: 2020-07-22 00:00:00
---

1. Install the VNC server

```bash
[yuzuki@YuzukiTsuru ~]$ sudo pacman -S tigervnc
```

2. Initialize the VNC server and enable it on boot

```bash
[yuzuki@YuzukiTsuru ~]$ vncserver
[yuzuki@YuzukiTsuru ~]$ sudo systemctl enable vncserver
```

3. Edit the configuration file

```bash
[yuzuki@YuzukiTsuru ~]$ nano /home/yuzuki/.vnc/xstartup
```

Modify the contents as follows:

```
#!/bin/sh

unset SESSION_MANAGER
unset DBUS_SESSION_BUS_ADDRESS
OS=`uname -s`
if [ $OS = 'Linux' ]; then
  case "$WINDOWMANAGER" in
    *gnome*)
      if [ -e /etc/SuSE-release ]; then
        PATH=$PATH:/opt/gnome/bin
        export PATH
      fi
      ;;
  esac
fi
if [ -x /etc/X11/xinit/xinitrc ]; then
  exec /etc/X11/xinit/xinitrc
fi
if [ -f /etc/X11/xinit/xinitrc ]; then
  exec sh /etc/X11/xinit/xinitrc
fi
[ -r $HOME/.Xresources ] && xrdb $HOME/.Xresources
xsetroot -solid grey
xterm -geometry 80x24+10+10 -ls -title "$VNCDESKTOP Desktop" &
twm &
```

```
#!/bin/sh

unset SESSION_MANAGER
unset DBUS_SESSION_BUS_ADDRESS
OS=`uname -s`
if [ $OS = 'Linux' ]; then
  case "$WINDOWMANAGER" in
    *gnome*)
      if [ -e /etc/SuSE-release ]; then
        PATH=$PATH:/opt/gnome/bin
        export PATH
      fi
      ;;
  esac
fi
# Select your desktop environment here; configurations are not interchangeable across desktop environments
# xfce:
startxfce4 &
# gnome
gnome-panel &
gnome-settings-daemon &
metacity &
nautilus &
# kde
startkde &
```
