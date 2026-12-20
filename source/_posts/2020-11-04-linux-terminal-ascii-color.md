---
title: Linux Terminal Emulator ASCII Control Codes and Colors
tags: [Linux]
fullTable: true
date: 2020-11-04 00:00:00
---

| Command `echo -e ${cmd}` | Effect                           |
| ------------------------ | -------------------------------- |
| `\033[?25l`              | Hide cursor                      |
| `\033[?25h`              | Show cursor                      |
| `\33[0m`                 | Reset all attributes             |
| `\33[1m`                 | Set high brightness              |
| `\33[4m`                 | Underline                        |
| `\33[5m`                 | Blink                            |
| `\33[7m`                 | Reverse video                    |
| `\33[8m`                 | Conceal                          |
| `\33[30m -- \33[37m`     | Set foreground color             |
| `\33[40m -- \33[47m`     | Set background color             |
| `\33[nA`                 | Move cursor up n lines           |
| `\33[nB`                 | Move cursor down n lines         |
| `\33[nC`                 | Move cursor right n columns      |
| `\33[nD`                 | Move cursor left n columns       |
| `\33[y;xH`               | Set cursor position              |
| `\33[2J`                 | Clear screen                     |
| `\33[K`                  | Clear from cursor to end of line |
| `\33[s`                  | Save cursor position             |
| `\33[u`                  | Restore cursor position          |
| `\33[?25l`               | Hide cursor                      |
| `\33[?25h`               | Show cursor                      |

| Background Color Range | 40----49   |
| ---------------------- | ---------- |
| 40                     | Black      |
| 41                     | Dark Red   |
| 42                     | Green      |
| 43                     | Yellow     |
| 44                     | Blue       |
| 45                     | Purple     |
| 46                     | Dark Green |
| 47                     | White      |

| Foreground Color | 30----39   |
| ---------------- | ---------- |
| 30               | Black      |
| 31               | Red        |
| 32               | Green      |
| 33               | Yellow     |
| 34               | Blue       |
| 35               | Purple     |
| 36               | Dark Green |
| 37               | White      |
