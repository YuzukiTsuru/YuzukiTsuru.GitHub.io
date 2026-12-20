---
title: 'How to Configure USB Type-C CC Pins'
tags: [Hardware, USB]
mathjax: true
date: 2022-01-08 00:00:00
---

Life is short; use Type-C.

Announced in late 2013 and entering mass production in 2014, USB Type-C has evolved over the years into the mainstream USB connector.

With reversible orientation, a compact 8.3 × 2.5 mm footprint, high current delivery, and high-speed data transfer, it is now widely adopted across modern devices.

## USB Type-C 24-Pin Receptacle Pinout

![Type-C Receptacle](/images/post/2022-01-08-type-c-cc-configuration/20210508230603660879.png)

## USB Type-C 24-Pin Plug Pinout

![Type-C Plug](/images/post/2022-01-08-type-c-cc-configuration/20210508230654145762.png)

Of course, if a device only needs power or operates at USB 2.0 speeds, simpler connector variants are available. The differences among commonly available Type-C receptacles are summarized below:

| Pin  | 2-Pin      | 6-Pin         | 8-Pin               | 10-Pin  | 12-Pin  | 14-Pin  | 16-Pin  | 24-Pin |
| ---- | ---------- | ------------- | ------------------- | ------- | ------- | ------- | ------- | ------ |
| GND  | ✅         | ✅            | ✅                  | ✅      | ✅      | ✅      | ✅      | ✅     |
| VBUS | ✅         | ✅            | ✅                  | ✅      | ✅      | ✅      | ✅      | ✅     |
| TX1+ |            |               |                     |         |         |         |         | ✅     |
| TX1- |            |               |                     |         |         |         |         | ✅     |
| CC1  |            | ✅            | ✅                  | ✅      | ✅      | ✅      | ✅      | ✅     |
| D1+  |            |               |                     | ✅      | ✅      | ✅      | ✅      | ✅     |
| D1-  |            |               |                     | ✅      | ✅      | ✅      | ✅      | ✅     |
| SBU1 |            |               | ✅                  |         | ✅      | ✅      | ✅      | ✅     |
| RX2- |            |               |                     |         |         |         |         | ✅     |
| RX2+ |            |               |                     |         |         |         |         | ✅     |
| TX2+ |            |               |                     |         |         |         |         | ✅     |
| TX2- |            |               |                     |         |         |         |         | ✅     |
| CC2  |            | ✅            |                     | ✅      | ✅      | ✅      | ✅      | ✅     |
| D2+  |            |               | ✅                  | ✅      | ✅      | ✅      | ✅      | ✅     |
| D2-  |            |               | ✅                  | ✅      | ✅      | ✅      | ✅      | ✅     |
| SBU2 |            |               |                     |         | ✅      | ✅      | ✅      | ✅     |
| RX1- |            |               |                     |         |         |         |         | ✅     |
| RX1+ |            |               |                     |         |         |         |         | ✅     |
| USB  | Power only | CC power only | Single-side USB 2.0 | USB 2.0 | USB 2.0 | USB 2.0 | USB 2.0 | USB 4  |

# Type-C CC: Configuration Channel

When a freshly fabricated Type-C board works fine with a USB-A to USB-C cable but fails completely with a USB-C to USB-C cable, the cause is almost always CC configuration. On a Type-C connector, there is a pair of less familiar pins labeled `CC`, which stands for Configuration Channel. Their primary functions are carrying USB PD communication and identifying the attached UFP device type.

## For Power Delivery

USB follows a host/device architecture with one host and one peripheral (for example, a PC as host and a USB flash drive as device). We define the Downstream Facing Port (DFP) as the source side that supplies power, and the Upstream Facing Port (UFP) as the sink side. The DFP places pull-up resistors `Rp` on its CC pins, while the UFP places pull-down resistors `Rd` on its CC pins. Before a DFP and UFP are connected, VBUS on the DFP has no output. Once connected, the CC line completes the circuit, the DFP detects the UFP's `Rd` pull-down resistor, and the DFP enables its VBUS FET switch to supply VBUS power to the UFP.

![20210512152120246798](/images/post/2022-01-08-type-c-cc-configuration/20210512152120246798.png)

Two CC lines are required rather than one because Type-C supports reversible insertion without mechanically flipping wire order: `CC1` detects normal orientation and `CC2` detects flipped orientation.

## Device Type Identification

Because there are two CC pins that can present different termination states, CC is also used to identify UFP capabilities, as shown below:

| CC1       | CC2       | State                             |
| --------- | --------- | --------------------------------- |
| Open      | Open      | No device connected               |
| Pull-down | Open      | Device connected, power supplied  |
| Open      | Pull-down | Device connected, power supplied  |
| Open      | Pull-up   | Charging only, no UFP data access |
| Pull-up   | Open      | Charging only, no UFP data access |
| Pull-up   | Pull-down | Charging with UFP data access     |
| Pull-down | Pull-up   | Charging with UFP data access     |
| Pull-down | Pull-down | Debug Accessory Mode (DAM)        |
| Pull-up   | Pull-up   | Audio accessory connected         |

## Orientation Detection

Since Type-C is reversible, CC pins detect plug orientation. From the DFP's perspective, a pull-down on `CC1` indicates normal orientation, whereas a pull-down on `CC2` indicates flipped orientation. Once orientation is detected, the corresponding high-speed USB lanes are routed—for instance, `CC1` corresponds to `TX1` and `RX1`. As shown on the right side of the diagram below, a MUX is integrated so that 10 Gbps USB 3.1 signals do not split into PCB trace stubs: in normal orientation, the MUX selects `RX1` & `TX1`, and in flipped orientation, it switches to `RX2` & `TX2`.

![20210512152325326856](/images/post/2022-01-08-type-c-cc-configuration/20210512152325326856.png)

## Where Did OTG Go?

USB 2.0 On-The-Go (OTG) is commonly used in portable devices such as smartphones and tablets, allowing them to act as either a USB DFP (host) or a USB peripheral. Legacy USB 2.0 OTG products use a Micro-A/B receptacle rather than Type-C, relying on a dedicated `ID` pin to determine the OTG role.

In USB 2.0 OTG, if the `ID` pin is grounded, the OTG device operates as a USB host (DFP) and supplies power to the attached peripheral; otherwise, it acts as a USB peripheral. The plug's `ID` pin is either grounded or left floating to select host or peripheral operation.

In the USB Type-C receptacle, however, the `ID` pin from Type-A/Type-B/Micro-AB connectors is gone. Instead, Type-C uses the CC pins to negotiate whether a port acts as a DFP or a peripheral. This role-swapping capability is known as a Dual Role Port (DRP) in USB Type-C.

A DRP can act as either a DFP or a UFP, sourcing or sinking power. When a DRP connects to a UFP device, the DRP transitions to DFP mode; when connected to a DFP, it transitions to UFP mode. When two DRP devices are connected together, they perform role negotiation so that one becomes the DFP and the other becomes the UFP, coordinated via software or a dedicated controller IC.

## Current and Power Advertisement

The USB-IF defines the power capabilities of different USB interfaces in the table below:

| Mode              | Max Voltage | Max Current | Notes                            |
| ----------------- | ----------- | ----------- | -------------------------------- |
| USB 2.0           | 5V          | 500mA       |                                  |
| USB 3.1           | 5V          | 900mA       |                                  |
| USB BC 1.2        | 5V          | 1.5A        | Used for legacy phone charging   |
| USB Type-C @ 1.5A | 5V          | 1.5A        |                                  |
| USB Type-C @ 3A   | 5V          | 3A          |                                  |
| USB PD            | 48V         | 5A          | Requires controller IC handshake |

USB 2.0, USB 3.1, and USB BC 1.2 are legacy USB-IF standards that remain compatible with Type-C. Type-C 1.5A and 3A modes are specific to Type-C and require CC pin detection. USB PD additionally requires a dedicated USB PD controller IC to perform protocol handshaking over the connected CC line.

How does Type-C determine which power mode to use? Again, through the CC pins. As noted earlier, the DFP has a pull-up resistor `Rp` and the UFP has a pull-down resistor `Rd`. When connected, they form a voltage divider on the CC pin: `Rd` is fixed at 5.1 kΩ, while `Rp` takes different resistance values depending on the DFP's current capability. Some UFPs measure the voltage on the CC pin to determine the DFP's VBUS capability. Alternatively, the DFP can drive a specific constant-current source onto the CC pin; flowing through `Rd`, it produces a voltage that likewise informs the UFP of the available VBUS current.

![20210512152419799503](/images/post/2022-01-08-type-c-cc-configuration/20210512152419799503.png)

The Type-C specification defines the exact constant-current source values or `Rp` pull-up resistor values a DFP must present on the CC pin for each advertisement mode:

![20210512152438504686](/images/post/2022-01-08-type-c-cc-configuration/20210512152438504686.png)

## Beyond Power Delivery

### PCIe Tunneling

USB PD supports Vendor Defined Messages (VDMs), enabling the host and device to identify each other and enter Alternate Mode. VDMs are also transmitted over the CC pin. In the docking-station example below, once the host (System) detects that the dock contains a PCIe device, it repurposes the Type-C `SBU1`/`SBU2` and `TX2`/`RX2` lines to carry PCIe signals.

![20210512152544309187](/images/post/2022-01-08-type-c-cc-configuration/20210512152544309187.png)

### Audio Accessories

With 3.5 mm jacks increasingly omitted from modern devices, wired headphones often use Type-C for audio. When both `CC1` and `CC2` are pulled up, the system recognizes an audio accessory and routes the left and right audio channels onto `DP`/`DN`, while `SBU1`/`SBU2` serve as `MIC`/`AGND`.

![20210512152602807967](/images/post/2022-01-08-type-c-cc-configuration/20210512152602807967.png)

CC supports many other features as well, though due to BOM cost and controller selection, not every Type-C port implements Alternate Modes such as PCIe or analog audio.

# Designing Type-C Schematics and PCBs

### Replacing a USB 2.0 Micro-B Port

#### 14-Pin

This is straightforward: simply pull each CC pin down to ground through an individual 5.1 kΩ resistor, and leave `SBU` unconnected.

![image-20220108232930232](/images/post/2022-01-08-type-c-cc-configuration/image-20220108232930232.png)

The white outline highlights the CC pull-down resistors.

![image-20220108233958514](/images/post/2022-01-08-type-c-cc-configuration/image-20220108233958514.png)

#### 16-Pin

The 16-pin variant follows the exact same approach:

![image-20220108233113752](/images/post/2022-01-08-type-c-cc-configuration/image-20220108233113752.png)

For a mid-mount (sink-plate) receptacle, route it as shown below; the white circles mark the CC pull-down resistors.

![image-20220108233821630](/images/post/2022-01-08-type-c-cc-configuration/image-20220108233821630.png)

The 24-pin receptacle works the same way (if your BOM budget allows it):

![image-20220108233356844](/images/post/2022-01-08-type-c-cc-configuration/image-20220108233356844.png)

### Replacing USB 3.0 Micro-B

That requires more work: Type-C needs a dedicated MUX/CC controller IC to support reversible SuperSpeed orientation, such as the `VL160` shown here.

![image-20220108233533535](/images/post/2022-01-08-type-c-cc-configuration/image-20220108233533535.png)

USB 3.0 high-speed differential routing requires careful layout; here is a reference design:

![image-20220108234232981](/images/post/2022-01-08-type-c-cc-configuration/image-20220108234232981.png)
