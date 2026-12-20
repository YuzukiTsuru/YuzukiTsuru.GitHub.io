---
title: Sending Hexadecimal Commands Over a Serial Port with PySerial in Python
tags: [USB, Python, Algorithm]
date: 2020-10-25 00:00:00
---

Convert hex strings to bytes using `binascii`.

```python
import binascii
import serial

def order_list(hex='00000000'):
    hex_list = []
    for i in hex.split():
        hex_list.append(binascii.a2b_hex(i))
    return hex_list

ser = serial.Serial('/dev/ttyAMA0', 115200)
ser.writelines(order_list('770000000000ee'))
```
