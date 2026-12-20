---
title: Raspbian GUI Configuration
tags: [Linux]
date: 2018-02-14 00:00:00
---

Raspbian GUI Configuration

# What You Will Do:<br>

1. Prepare materials<br>
2. Choose an OS<br>
3. Set up the base system<br>
4. Set up the desktop environment<br>

## What You Need to Prepare:<br>

1. Any version of Raspberry Pi<br> 2. A Raspbian system image (with or without desktop)<br>
2. An SD / MicroSD card (at least 4 GB or larger)<br> 4. Keyboard and mouse<br> 5. TV / monitor<br> 6. A computer running Linux, macOS, or Windows (for flashing Raspbian)<br> 7. Network connection<br>

## Base Setup

### Flashing the OS (details omitted)

### Configure System Settings (Language / Keyboard):

`sudo raspi-config`

### Update the System

`sudo apt-get update`<br>
`sudo apt-get upgrade`<br>
`sudo apt-get dist-upgrade`<br>
`sudo reboot`<br>

### If You Want to Switch Desktop Environments on a Desktop-Included Image

`sudo apt-get autoremove raspberrypi-ui-mods`

`sudo apt-get autoremove --no-install-recommends raspberrypi-ui-mods lxterminal gvfs`

## Installing the GUI

### Install the Display Server:

`sudo apt-get install --no-install-recommends xserver-xorg`

### Choose One Desktop Environment (Install Only One)

#### Raspberry Pi Desktop (RPD)

`sudo apt-get install raspberrypi-ui-mods`

`sudo apt-get install --no-install-recommends raspberrypi-ui-mods lxterminal gvfs`

#### LXDE

`sudo apt-get install lxde-core lxappearance`

#### XFCE

`sudo apt-get install xfce4 xfce4-terminal`

#### MATE

`sudo apt-get install mate-desktop-environment-core`

### Install the Display Manager

`sudo apt-get install lightdm`

### Launch Your Desktop

`startx`
