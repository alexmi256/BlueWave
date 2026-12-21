# 06 — ESP32-H2 SuperMini board and wiring guide

This is the standalone wiring and board guide for the **ESP32-H2 SuperMini** board variant
(U1 alternative to the WeAct ESP32-S3). The original **WeAct Studio ESP32-S3 Core N16R8** guide is
[05 — Hardware notes](05-hardware.md); the S3-specific scope there — pin map §2, single-motor power
path §4.3, single-motor wiring/checklist §4.6–§4.7 and the three-motor TDM bus/H4 sections
§4.8–§4.13 — applies to that board only. Shared rules that do not change between boards live in
[05 — Hardware notes](05-hardware.md):

- MAX98357A `SD`/`GAIN` channel strapping and wrong-channel fallback: §3.
- Drive limits, H5 thermal data and the production amplitude/time limiter: §4.1.
- BTL output rule, logic levels and decoupling placement: §4.4–§4.5.
- Motor polarity convention, harness gauges/labels, PS1/fuse/BOM, assembly order and the general
  three-motor pre-power checklist: §4.8–§4.13.

The board-specific differences — GPIO map, native USB-C flashing/console, board 5 V rail and
battery pads — are in this file. Use the guide that matches the board in hand; never reuse S3 GPIO
numbers on an H2 board (or H2 numbers on an S3 board), and never flash an S3 image to an H2 board or
vice versa.

Status: dual-board firmware support (`BW_BOARD=s3|h2`) is merged and builds in CI (issue #92),
including the H2 target/defaults, pin set and build directories documented in
[`firmware/README.md`](../firmware/README.md). The H2 also has a compile-time Zigbee-only transport
(`BW_TRANSPORT=zigbee`, same I2S pins/profiles, no NimBLE); see
[`docs/07-zigbee.md`](07-zigbee.md) and [`docs/zigbee-cluster.md`](zigbee-cluster.md). **No H2 board
has been flashed, wired or bench-tested in that work**: the H2 wiring/checklists below are
documentation-only, the MAX98357A strap table remains assumed until the channel-isolation test in
issue #90, and the Li-ion battery pack path is still open in issue #40.

## 1. Board overview and research summary

| Item | ESP32-H2 SuperMini fact | Source / status |
|---|---|---|
| SoC / module | ESP32-H2FH4S, 32-bit RISC-V single core up to 96 MHz | ✅ Espressif ESP32-H2 datasheet v1.3; board sources |
| Flash | **4 MB in-package flash** (GPIO6/7/15–21 not broken out to headers) | ✅ datasheet; board sources |
| SRAM / PSRAM | **320 KB SRAM, no PSRAM** (no extra SPIRAM; board defaults disable it) | ✅ datasheet; `firmware/sdkconfig.defaults.h2` |
| Radios | **BLE 5.3 LE + IEEE 802.15.4; no Wi-Fi** | ✅ datasheet; board sources |
| I2S / TDM | One I2S peripheral with TDM support (`SOC_I2S_SUPPORTS_TDM=1`); no MCLK needed for MAX98357A | ✅ datasheet; `firmware/README.md` |
| USB-C | **Native USB-C Serial/JTAG on GPIO26/27, no USB-UART bridge/CH340**; flashes as USB CDC (`/dev/ttyACM0`), tool `esptool --chip esp32h2` | ✅ datasheet; board sources; verified only by firmware build docs, not yet on an H2 board |
| Buttons | `BOOT` button on **GPIO9**, `RESET` button | ✅ board sources |
| LEDs | Blue LED **GPIO13**; WS2812 RGB LED **GPIO8**; green charge LED | ✅ board sources |
| Power | Header pins `5V`, `GND`, `3V3`; onboard 3.3 V LDO rated **~500 mA max**; `B+`/`B−` Li-ion charge solder pads and onboard charger | ✅ board sources; electrical limits not yet measured on our unit |
| Headers | 18 header pins = 9 per side = 15 GPIOs + `5V`/`GND`/`3V3`; interior solder pads `IO22`, `IO25`, `IO26`, `IO27`, `B+`, `B−` | ✅ board sources; **verify silkscreen/continuity on your revision** |

### 1.1 Differences from the WeAct ESP32-S3 N16R8

| Item | WeAct ESP32-S3 N16R8 (`s3`) | ESP32-H2 SuperMini (`h2`) |
|---|---|---|
| SoC / core | ESP32-S3, dual-core Xtensa | ESP32-H2FH4S, single-core RISC-V 96 MHz |
| Flash / PSRAM | 16 MB flash, 8 MB octal PSRAM | **4 MB flash, no PSRAM** |
| Radios | Wi-Fi + BLE | **BLE 5.3 + 802.15.4, no Wi-Fi** |
| I2S pins (WS/LRC / BCLK / DIN) | GPIO4 / GPIO5 / GPIO6 | **GPIO10 / GPIO11 / GPIO12** |
| USB flashing / console | USB-C `UART` via CH340/CH343 bridge (`/dev/ttyUSB0`); native USB on GPIO19/20 | **Native USB-C Serial/JTAG on GPIO26/27 (`/dev/ttyACM0`); no bridge** |
| BOOT button | GPIO0 | **GPIO9** |
| On-board LEDs | WS2812B RGB on GPIO48; red power LED | Blue LED GPIO13; WS2812 RGB GPIO8; green charge LED |
| Board power / battery | `5V`/`3V3`/`GND` header pins, no charger | `5V`/`3V3`/`GND` header pins; **B+/B− Li-ion charge solder pads + onboard charger**; 3.3 V LDO ~500 mA max |

### 1.2 Firmware memory headroom (measured build sizes, no H2 runtime claim)

Measured with ESP-IDF v6.1.1 via `idf.py size` in the H2 build directories (from
[`firmware/README.md`](../firmware/README.md); H2 hardware validation is still pending the owner):

| H2 variant | App `.bin` | Total image | DIRAM used / total | DIRAM free | Factory partition free |
|---|---|---|---|---|---|
| `std_bringup` | 677,744 B | 677,375 B | 125,029 / 258,000 B (48.46 %) | 132,971 B | 78 % |
| `tdm8_16` | 678,608 B | 678,241 B | 125,029 / 258,000 B (48.46 %) | 132,971 B | 78 % |

The H2 bootloader is 21,248 B and the shared partition table is 3,072 B; both H2 profiles fit the
3 MiB `factory` partition (`partitions.csv`, ends at `0x351000`) inside the 4 MB flash with 78 % app
partition headroom. The 320 KB SRAM leaves ~133 KB of static DIRAM headroom with NimBLE enabled at
build time. This is a build-size measurement only, not an H2 heap/runtime validation.

## 2. Pin map

### 2.1 Header layout and verification

The board has **9 header pins per side**:

- **Left header** (positions 1–9 in the order documented below): `IO9`, `IO10`, `IO11`, `IO12`,
  `IO13`, `IO14`, `3V3`, `GND`, `5V`.
- **Right header** (positions 1–9): `IO8`, `IO5`, `IO4`, `IO3`, `IO2`, `IO1`, `IO0`, `IO23`, `IO24`.
- **Interior solder pads** (not on the breadboard headers): `IO22`, `IO25`, `IO26`, `IO27`, `B+`, `B−`.

Board orientations and silkscreen order can differ between generic/third-party SuperMini revisions.
Before connecting anything, **match the silkscreen labels on your board and verify continuity
(unpowered) for power/ground and the pins you intend to use**; do not assume the left/right pin
order below without checking. The pin tables are written from the sources at the bottom of this
file; no pinout images are copied.

### 2.2 Complete header pinout table

All GPIOs are **3.3 V logic and are not 5 V tolerant**. Never connect 5 V to `3V3` or to any GPIO,
and never use the `3V3` pin as the amplifier `VIN` supply. Only pins marked **use** are used by
BlueWave; the others are listed so the map is unambiguous.

| Header | Position | Silkscreen | Role / notes | BlueWave use / caution |
|---|---|---|---|---|
| Left | 1 | `IO9` | `BOOT` button; strapping pin | **Avoid** — download-mode button/strapping |
| Left | 2 | `IO10` | Safe LP GPIO, no flash/strap/USB/UART/LED conflict | **LRC/WS use** (`LRC` to A1–A3) |
| Left | 3 | `IO11` | Safe LP GPIO, no conflict | **BCLK use** (`BCLK` to A1–A3) |
| Left | 4 | `IO12` | Safe LP GPIO, no conflict | **DIN use** (`DIN` to A1–A3) |
| Left | 5 | `IO13` | On-board blue LED | **Avoid** — LED connected |
| Left | 6 | `IO14` | Safe general-purpose GPIO | Unused; available |
| Left | 7 | `3V3` | Onboard 3.3 V LDO output (~500 mA max) | **Never** amp `VIN`; never connect 5 V here; leave unconnected to amps |
| Left | 8 | `GND` | Common ground | **Ground use** — star with amp/PS1/USB ground |
| Left | 9 | `5V` | Board 5 V rail (USB VBUS when USB-C powered; verify revision) | Single-motor bench amp `VIN` option only with §3 cautions; not a GPIO; **never** external 5 V into this pin while USB is attached; never `3V3` |
| Right | 1 | `IO8` | WS2812 RGB LED data; strapping pin | **Avoid** — RGB LED + strapping; reserve |
| Right | 2 | `IO5` | ADC-capable GPIO | Unused; available |
| Right | 3 | `IO4` | ADC-capable GPIO | Unused; available |
| Right | 4 | `IO3` | ADC-capable GPIO | Unused; available |
| Right | 5 | `IO2` | ADC-capable GPIO | Unused; available |
| Right | 6 | `IO1` | ADC-capable GPIO | Unused; available |
| Right | 7 | `IO0` | General-purpose GPIO | Unused; available |
| Right | 8 | `IO23` | UART0 | **Avoid** — UART0 (native USB is the console) |
| Right | 9 | `IO24` | UART0 | **Avoid** — UART0 (native USB is the console) |

### 2.3 Interior pads, flash pins and on-board functions

| Pin / function | Location | Notes | Use |
|---|---|---|---|
| `IO22` | Interior solder pad | Safe general-purpose GPIO | Unused; available |
| `IO25` | Interior solder pad | Strapping pin (no pull) | **Avoid** |
| `IO26` | Interior solder pad | Native USB D− / USB Serial/JTAG | **Avoid** — USB console/flashing |
| `IO27` | Interior solder pad | Native USB D+ / USB Serial/JTAG | **Avoid** — USB console/flashing |
| `B+` | Interior solder pad | Li-ion battery positive / charger | Battery path issue #40 open; verify polarity before connecting a cell |
| `B−` | Interior solder pad | Li-ion battery negative / charger | Battery path issue #40 open; verify polarity before connecting a cell |
| GPIO6, GPIO7, GPIO15–21 | Not broken out | In-package flash pins | **Never use** (not on headers; do not wire to them) |
| ADC inputs | GPIO1–GPIO5 (right header) | 5 ADC-capable pins | Not used by BlueWave I2S |
| BOOT / RESET / LEDs | GPIO9 (`BOOT`), `RESET` button, GPIO13 blue LED, GPIO8 WS2812 RGB LED, green charge LED | On-board functions | Avoid GPIO8/9/13 for I2S; `BOOT`+`RESET` used for recovery |
| USB-C | GPIO26/27 native USB Serial/JTAG | Flashing/console at 115200 baud, `/dev/ttyACM0` | Use USB-C for power/flashing/logs; **no CH340/USB-UART bridge** |

### 2.4 Pin avoidance summary

- **GPIO8** (right pin 1): WS2812 RGB LED data and strapping pin; avoid.
- **GPIO9** (left pin 1): `BOOT` button and strapping pin; avoid.
- **GPIO25** (interior pad): strapping pin with no pull; avoid.
- **GPIO13** (left pin 5): on-board blue LED; avoid.
- **GPIO26/27** (interior pads): native USB Serial/JTAG on the USB-C port; avoid.
- **GPIO23/24** (right pins 8/9): UART0; avoid (the H2 uses native USB Serial/JTAG for the
  console).
- **GPIO6, GPIO7, GPIO15–21**: in-package flash, not broken out; never use.
- **`5V`/`3V3`/`GND`**: power pins, not GPIOs; never connect `5V` to `3V3` or any GPIO; never
  power the amplifier from `3V3`.
- **No GPIO is 5 V tolerant**: MAX98357A `BCLK`/`LRC`/`DIN` are driven at 3.3 V only; `SD`/`GAIN`
  are static straps to the amp's own `VIN`/`GND`, never ESP32 GPIO outputs (section 3/4 and
  [docs/05 §3](05-hardware.md)).

The chosen H2 I2S pins are **WS/LRC=GPIO10, BCLK=GPIO11, DIN=GPIO12** — three consecutive
left-header GPIOs (`IO10`, `IO11`, `IO12`, left pins 2/3/4) with no conflict. Their order matches
the MAX98357A breakout order **LRC, BCLK, DIN** (`WS/LRC < BCLK < DIN`), so a straight 3-pin cable
needs no crossed wires. They are the same pins for both output profiles (`std_bringup` and
`tdm8_16`).

> **Wiring-change note (issue #96):** H2 boards being newly wired use the new order **LRC=GPIO10
> (left pin 2), BCLK=GPIO11 (left pin 3), DIN=GPIO12 (left pin 4)**; DIN is unchanged. Existing
> wired **S3** harnesses must swap their LRC and BCLK wires: old BCLK=GPIO4 / LRC=GPIO5 → new
> **LRC=GPIO4 / BCLK=GPIO5** (DIN stays GPIO6).

## 3. H2 single-motor wiring table (H2 + A1 + M1)

This mirrors the S3 single-motor wiring in [docs/05 §4.6](05-hardware.md), with the H2 pin map and
power path. **The wiring is TDM-ready from the start** (`SD` tied directly to `VIN`, A1 `GAIN` to
`GND`), so adding A2/A3 later needs no rewire of A1. Firmware profile: `std_bringup`
(`active_mask=0x01`, motor 1 only). Start first power-on conservatively (e.g. **≤10 %** amplitude,
20–1000 Hz, ≥100 ms ramp) and note that production firmware enforces the H5 per-motor continuous
limits (>50 %/5 s → ≤50 %, >75 %/2.5 s → ≤75 %; [docs/05 §4.1](05-hardware.md)).

| Net / connection | From (H2 / supply) | To (A1 / M1 / decoupling) | Notes / voltage |
|---|---|---|---|
| I2S word select | H2 left pin 2 (`IO10`, GPIO10) | A1 `LRC` (WS/LRCLK) | 3.3 V CMOS; direct; never 5 V |
| I2S bit clock | H2 left pin 3 (`IO11`, GPIO11) | A1 `BCLK` | 3.3 V CMOS; direct; never 5 V |
| I2S serial data | H2 left pin 4 (`IO12`, GPIO12) | A1 `DIN` | 3.3 V CMOS, H2 → amp; never 5 V |
| 5 V rail (option A, external supply) | External 5 V supply (current-limited if available) `+5 V` | A1 `VIN`; bulk cap `+`; local 10 µF/0.1 µF positive side | H2 remains USB-C powered for flashing/console; common GND with the external supply; **do not** connect the external 5 V to H2 `5V` pin; one 5 V source per rail; never `3V3` |
| 5 V rail (option B, owner single-motor bench path) | H2 left pin 9 (`5V`, USB VBUS rail from the H2 USB-C port) | A1 `VIN`; bulk cap `+`; local 10 µF/0.1 µF positive side | **One A1 + one M1 only**, low amplitude/short runs; known-good short USB cable and capable USB port/charger; verify silkscreen/continuity first; never `3V3`; stop on reset/brownout/USB current limit; never add A2/A3 or sustain high amplitude on USB bus power |
| Common ground | H2 left pin 8 (`GND`); USB/external supply negative | A1 `GND`; bulk cap `−`; local decoupling ground; M1 is **not** grounded | Star at supply/bulk cap; keep the high-current loop short |
| `SD` strap | A1 `VIN` node (5 V rail) | A1 `SD` directly (no resistor) | Static `SD_MODE = VDD`; not an ESP32 GPIO; assumed generic-module strap, verified empirically by the #90 channel test |
| `GAIN` strap | A1 `GND` (0 Ω) | A1 `GAIN` | Selects TDM channel 0 / std 2-slot left; assumed generic-module strap; wrong-channel fallback [docs/05 §3](05-hardware.md) |
| BTL speaker `+` | A1 `+` speaker terminal | M1 lead marked `+` (e.g. red) | Differential BTL; never ground, `5V` or `3V3` |
| BTL speaker `−` | A1 `−` speaker terminal | M1 other lead (marked `−`) | Differential BTL; never ground, `5V` or `3V3`; keep the pair short/twisted |
| Bulk decoupling | 5 V rail / GND at A1 | 470 µF low-ESR capacitor across A1 `VIN`–`GND` | Polarity marked; placed at the distribution point/next to A1 |
| Local decoupling | 5 V rail / GND at A1 | 10 µF + 0.1 µF ceramic across A1 `VIN`–`GND` | Immediately at A1 `VIN`/`GND` pins, short leads |
| USB-C supply/flashing | Host USB-C → H2 USB-C (native Serial/JTAG) | H2 board power and console only | No CH340/USB-UART bridge; `/dev/ttyACM0`; 115200 baud; not an amp signal |
| Unused H2 pins | `3V3` (left pin 7), `IO9`, `IO13`, other GPIOs | Not connected to A1/M1 | Leave `3V3` unconnected to the amp; no amp input driven above 3.3 V |

**Power-path choices and cautions.**

- **Option A (external 5 V for A1 while H2 is USB-C powered)** is the conservative bench choice when
  a separate 5 V supply is available: the H2 stays on USB-C for flashing/logging, A1 gets its own
  5 V supply, and the two share only `GND`. Never connect the external supply's `+5 V` to the H2
  `5V` pin while USB is attached.
- **Option B (H2 `5V` header pin feeding A1 `VIN`)** follows the S3 bench convention in
  [docs/05 §4.3](05-hardware.md) for a single amp/motor, low-amplitude first bring-up only. The H2
  `5V` header pin is the board's USB 5 V rail (board reviews note that this 5 V pin is live when the
  board is connected via USB; verify your board revision). USB 2.0 ports are typically 500 mA class
  and BLE/amp transients can sag a weak port or long cable: use a known-good short USB cable, add
  the 470 µF bulk + local decoupling, start at low amplitude, and **stop** if the H2 resets/browns
  out, the USB port current-limits, or the amp cuts out. Do not run three amps or sustained
  high-amplitude drive from USB bus power.
- **Never** power A1 `VIN` from the H2 `3V3` pin or its ~500 mA LDO, and never drive BCLK/LRC/DIN
  above 3.3 V. No motor lead may touch ground, `5V` or `3V3`; the motor connects only between A1
  `+` and `−`.
- The H2 is **not yet bench-validated** (issue #92 supplied firmware support only). Follow the
  [docs/05 §4.7](05-hardware.md) bring-up/abort sequence adapted to the H2 pins above: silence at
  boot, no click, low-amplitude brief runs, visual checks before power, power down before rewiring,
  and record build commit/wiring/observations/date in the issue/media directory.

## 4. H2 three-motor TDM bus wiring table (H2 + A1–A3 + M1–M3 + PS1)

The three-motor harness is the same net concept as [docs/05 §4.8](05-hardware.md) (shared BCLK/LRC/
DIN bus, `SD`→`VIN` on all boards, `GAIN` straps A1 GND / A2 VIN / A3 float, external PS1 5 V ≥3 A
with fuse, 470 µF bulk and local decoupling, twisted BTL motor pairs), with the H2 pin/power
substitutions below. **For the three-motor build, PS1 powers only A1–A3 `VIN`; the H2 board is
powered separately via USB-C on the bench (or B+/B− battery in future issue #40), with a common
ground at the distribution star.** Never power A1–A3 from H2 `3V3`, and never connect PS1 `+5 V` to
the H2 `5V` pin while USB is attached.

| Net | From | To | Notes / rating |
|---|---|---|---|
| `PS1_5V` | PS1 `+5 V` output | Fuse F1 input | External 5 V ≥3 A only (not a laptop USB port); 22 AWG red; one 5 V source for the amp rail |
| `5V` (fused amp distribution rail) | Fuse F1 output (distribution node) | Bulk capacitor `+`; A1 `VIN`; A2 `VIN`; A3 `VIN`; positive sides of all three local 10 µF + 0.1 µF pairs | 22 AWG red, star at distribution point; MAX98357A supply 2.5–5.5 V; **not connected to H2 `5V` or `3V3`**; H2 stays on its own USB-C/battery supply |
| `GND` | PS1 `−` output (via the distribution/bulk-cap GND star) | Bulk capacitor `−`; **H2 left pin 8 (`GND`)**; A1 `GND`; A2 `GND`; A3 `GND`; negative sides of all local 10 µF + 0.1 µF pairs; optional TP_GND | 22 AWG black; common ground star at distribution/bulk cap; H2 must share ground with A1–A3; keep high-current loop short; motor leads are not grounded |
| `LRC` / `WS` | **H2 left pin 2 (`IO10`, GPIO10)** | A1 `LRC` (WS/LRCLK); A2 `LRC`; A3 `LRC`; optional TP_LRC | 3.3 V CMOS shared bus; 24 AWG yellow; all three boards in parallel |
| `BCLK` | **H2 left pin 3 (`IO11`, GPIO11)** | A1 `BCLK`; A2 `BCLK`; A3 `BCLK`; optional TP_BCLK | 3.3 V CMOS shared bus; 24 AWG white; all three boards in parallel; never 5 V |
| `DIN` | **H2 left pin 4 (`IO12`, GPIO12)** | A1 `DIN`; A2 `DIN`; A3 `DIN`; optional TP_DIN | 3.3 V CMOS shared bus, H2 → amps only; 24 AWG blue; never 5 V |
| `SD_A1` | A1 `VIN` node (same 5 V rail) | A1 `SD` directly (no resistor) | Static `SD_MODE = VDD`; not an ESP32 GPIO; assumed generic-module strap, #90 verifies |
| `SD_A2` | A2 `VIN` node | A2 `SD` directly (no resistor) | Same; assumed generic-module strap, #90 verifies |
| `SD_A3` | A3 `VIN` node | A3 `SD` directly (no resistor) | Same; assumed generic-module strap, #90 verifies |
| `GAIN_A1` | A1 `GND` | A1 `GAIN` | 0 Ω to GND; TDM channel 0 / motor 1; assumed, #90 verifies; fallback [docs/05 §3](05-hardware.md) |
| `GAIN_A2` | A2 `VIN` node | A2 `GAIN` | 0 Ω to VIN/VDD; TDM channel 1 / motor 2; assumed, #90 verifies; fallback [docs/05 §3](05-hardware.md) |
| `GAIN_A3` | — (no connection) | A3 `GAIN` floating | Insulate the pin/lead so it touches nothing; TDM channel 2 / motor 3; assumed, #90 verifies; fallback [docs/05 §3](05-hardware.md) |
| `M1+` | A1 `+` speaker terminal | M1 `+` lead (red) | Differential BTL; never ground, 5 V or 3V3 |
| `M1−` | A1 `−` speaker terminal | M1 `−` lead (black) | Differential BTL; twisted with `M1+`; never ground |
| `M2+` | A2 `+` speaker terminal | M2 `+` lead (red) | Differential BTL; never ground, 5 V or 3V3 |
| `M2−` | A2 `−` speaker terminal | M2 `−` lead (black) | Differential BTL; twisted with `M2+`; never ground |
| `M3+` | A3 `+` speaker terminal | M3 `+` lead (red) | Differential BTL; never ground, 5 V or 3V3 |
| `M3−` | A3 `−` speaker terminal | M3 `−` lead (black) | Differential BTL; twisted with `M3+`; never ground |
| Bulk decoupling | `5V` / `GND` at distribution point | 470 µF low-ESR electrolytic across `5V`–`GND` | Marked polarity; placed at the distribution node/star point |
| Local decoupling A1 | A1 `VIN` / `GND` at the board | 10 µF + 0.1 µF ceramic across A1 `VIN`–`GND` | Physically as close as possible to A1 pins with short leads |
| Local decoupling A2 | A2 `VIN` / `GND` at the board | 10 µF + 0.1 µF ceramic across A2 `VIN`–`GND` | Physically as close as possible to A2 pins with short leads |
| Local decoupling A3 | A3 `VIN` / `GND` at the board | 10 µF + 0.1 µF ceramic across A3 `VIN`–`GND` | Physically as close as possible to A3 pins with short leads |
| Optional test points | Shared `BCLK`, `LRC`, `DIN`, `GND` nodes | TP_BCLK, TP_LRC, TP_DIN, TP_GND | Short tap stubs to a 4-pin 2.54 mm header or wire loops; not in series; optional |
| Unused H2 pins | H2 `3V3` (left pin 7), `IO9`, `IO13`, other GPIOs | Not connected to A1–A3/M1–M3 | No amp logic input may exceed 3.3 V; `SD`/`GAIN` are static straps, never GPIO-driven |
| USB-C for H2 (not the amp supply) | Host USB-C → H2 native USB-C port | H2 board power/console only | Bench: H2 on USB-C while PS1 powers only A1–A3; common GND; no PS1 connection to H2 `5V`; future battery path is issue #40 |

### 4.1 TDM profile, active mask and channel-isolation caveat

- H2 uses the same two compile-time output profiles as S3: `std_bringup` (`active_mask = 0x01`,
  motor 1/A1 only, 2-slot standard I2S) and `tdm8_16` (`active_mask = 0x07`, motors 1–3 on slots
  0–2, 8 × 16-bit TDM, 128 BCLK/frame, 16 kHz, PCM-short frame sync). Both use the same H2 pins
  **WS/LRC GPIO10, BCLK GPIO11, DIN GPIO12**; no rewire is needed to switch profiles. The H2 `tdm8_16` frame format is the
  same as [docs/05 §3.1](05-hardware.md).
- `SD`/`GAIN` straps are the assumed generic-breakout Table 7 wiring (A1 `SD`→`VIN`, `GAIN`→`GND`;
  A2 `SD`→`VIN`, `GAIN`→`VIN`; A3 `SD`→`VIN`, `GAIN` floating), expected to select slots 0/1/2.
  **Channel isolation is not yet empirically verified** — issue #90 runs the per-motor
  channel-isolation test, records the results and updates the docs (including any breakout-board
  strap observations).
- **Fallback caveat:** if a breakout's on-board network puts `SD_MODE` in the `RLARGE` band, Table 7
  maps the same `GAIN` wiring (GND / VIN / float) to channels **5 / 7 / 6**, not 0 / 1 / 2. That
  needs a matching `tdm8_16` slot-mask/motor-mapping firmware change and a recorded strap/profile
  change; re-check the wiring/timing first and otherwise fall back to ADR 0001's two-bus standard-I2S
  plan. See [docs/05 §3](05-hardware.md) for the full ordered fallback procedure.
- Drive limits are unchanged: start the first three-motor power-on at low amplitude (e.g. **≤10 %**),
  use soft start/stop and glides, and rely on the H5 per-motor limiter; three-motor thermal/current
  behaviour is not yet bench-verified (issue #90).

### 4.2 H2-specific pre-power inspection checklist

Use this together with the general three-motor build gate in
[docs/05 §4.13](05-hardware.md); make these H2 substitutions and checks. Work unpowered: PS1
disconnected, USB-C cable removed, and the 470 µF bulk capacitor discharged.

1. **Unpowered and counted.** PS1 and USB are disconnected. H2, A1–A3, M1–M3 and PS1 are present and
   labelled; the 470 µF bulk cap and three 10 µF + 0.1 µF local pairs are fitted; the 2 A time-lag
   fuse is fitted in its holder on the PS1 `+5 V` lead.
2. **Shared I2S lines (H2 pins).** H2 left pin 2 (`IO10`, GPIO10) goes to `LRC` on **all** A1, A2
   and A3; left pin 3 (`IO11`, GPIO11) goes to `BCLK` on all three; left pin 4 (`IO12`, GPIO12) goes
   to `DIN` on all three. Confirm no bridge/cross-connection between LRC, BCLK and DIN, no I2S wire
   touches `5V` or GND, no amp logic input is wired to `5V`, and H2 `3V3` (left pin 7) is not
   connected to the amps. (Do **not** use S3 pins GPIO4/5/6 on the H2.)
3. **Amp 5 V rail and decoupling.** PS1 `+5 V` goes through the 2 A fuse to the distribution `5V`
   node, then only to A1/A2/A3 `VIN`. **H2 `5V` (left pin 9) is not connected to PS1 or the amp
   rail** — the H2 is powered separately by USB-C (bench) or the future battery path (#40). Confirm
   no branch goes to H2 `3V3`; the 470 µF bulk cap and all three 10 µF + 0.1 µF pairs are across
   `5V`/`GND` with correct polarity and close to their boards. Visually check terminals, solder
   joints and wire strands for shorts between `5V` and `GND` or adjacent pins.
4. **Common ground.** PS1 `−`, distribution `GND`, bulk cap `−`, **H2 left pin 8 (`GND`)**, all
   A1–A3 `GND` pins and the local decoupling grounds meet at the distribution/bulk-cap star. No
   motor lead is connected to ground.
5. **Straps (assumed generic-module table, [docs/05 §3](05-hardware.md)).** On every board `SD` is
   tied directly to that board's `VIN` with no resistor and no GPIO connection. `GAIN` is A1→`GND`,
   A2→`VIN` (0 Ω), A3 floating and insulated. Confirm the straps are not reversed or swapped
   between boards; issue #90 verifies the resulting channels empirically.
6. **Motor outputs (BTL rule).** A1 `+`/`−` goes only to M1 `+`/`−`; A2 to M2; A3 to M3. Red/`+`
   goes to `+`, black/`−` goes to `−` on all three, pairs are twisted, and no motor lead touches
   ground, `5V`, `3V3` or another amp's output. No bridge between an amp's `+` and `−`.
7. **Harness, labels and strain relief.** All connectors are fully seated/keyed; `M1`/`M2`/`M3` and
   `+`/`−` labels are present at both ends; cable ties/heat-shrink anchor the power trunk and motor
   cables with no tension on pins, crimps or solder joints; optional test points (if fitted) are
   short stubs on BCLK/LRC/DIN/GND only.
8. **H2 supply, one source per rail, firmware settings.** PS1 is a 5 V ≥3 A supply (not a laptop
   USB port) for A1–A3 only. For bench bring-up the H2 is powered from USB-C (its native
   Serial/JTAG port), with PS1 absent from the H2 `5V` pin; never connect USB and PS1 to the same
   H2 `5V` rail. Firmware is the H2 `tdm8_16` build (`BW_BOARD=h2`, `esp32h2` target, build directory
   under `build/h2-tdm/`) with output silent at boot, a conservative initial amplitude (e.g.
   **≤10 %**), frequency 20–1000 Hz and ≥100 ms ramp. Confirm `INFO`/boot log reports `active_mask`
   `0x07` and the H2 pins (WS/LRC GPIO10, BCLK GPIO11, DIN GPIO12).
9. **Power-on gate and first observation.** Apply PS1 (and H2 USB-C power) only after steps 1–8
   pass. Abort immediately for smoke, burning smell, discolouration, unexpected heat, supply
   current limiting/voltage sag, H2 reset/brownout, or a motor moving with no command. Confirm
   silence at boot, then run each motor briefly at low amplitude (e.g. ≤10 %) and low frequency
   (e.g. 60–65 Hz) and verify only the selected motor moves; check motor/amp/H2 warmth after a
   short run and power down before any rewiring.
10. **Record the result and channel isolation.** For the channel-isolation/TDM bring-up (issue #90)
    record build commit, H2 board revision/pin check, wiring/straps, PS1 path/instrument,
    per-motor observations, isolation result, temperatures, abort/fix notes and date in the issue
    comment and `docs/media/` directory. Do not claim channel isolation, H2 runtime behaviour or
    three-motor thermal results before they are measured.

## 5. H2 build, flash and console

Toolchain: ESP-IDF **v6.1.1** (`firmware/idf-version.txt`), matching container
`espressif/idf:v6.1.1`. H2 defaults live in `firmware/sdkconfig.defaults.h2` (`esp32h2` target,
4 MB flash, no SPIRAM/PSRAM, NimBLE, custom shared partition table, and
`CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y` so boot logs and flashing use the native USB-C port).
`firmware/CMakeLists.txt` rejects a board/target mismatch (`BW_BOARD=h2` requires `esp32h2`,
`BW_BOARD=s3` requires `esp32s3`). Keep separate build directories/`SDKCONFIG` paths so an H2
`set-target` never clobbers the S3 `firmware/sdkconfig`.

The commands below follow [`firmware/README.md`](../firmware/README.md), which is the source of truth.

### 5.1 H2 build commands

From `firmware/`:

```sh
# H2 SuperMini, std_bringup
idf.py -B build/h2-std -DBW_BOARD=h2 -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-std/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  set-target esp32h2
idf.py -B build/h2-std -DBW_BOARD=h2 -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-std/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  build

# H2 SuperMini, tdm8_16
idf.py -B build/h2-tdm -DBW_BOARD=h2 -DBW_I2S_PROFILE=tdm8_16 \
  -DSDKCONFIG=build/h2-tdm/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  set-target esp32h2
idf.py -B build/h2-tdm -DBW_BOARD=h2 -DBW_I2S_PROFILE=tdm8_16 \
  -DSDKCONFIG=build/h2-tdm/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  build
```

### 5.2 H2 flash and serial console

The H2 SuperMini uses native USB-C Serial/JTAG (GPIO26/27) — **no CH340/CH343 USB-UART chip** — and
appears as `/dev/ttyACM0` (replace with the board's actual port if different). Console baud is
115200.

```sh
# H2 SuperMini flash + monitor (std_bringup example; swap build dir/profile for tdm8_16)
idf.py -B build/h2-std -DBW_BOARD=h2 -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-std/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  -p /dev/ttyACM0 flash monitor
```

For a manual H2 flash, the tool is `esptool --chip esp32h2`; the `idf.py` build output prints the
full `python -m esptool --chip esp32h2 ... write-flash` command with the bootloader, partition table
and app offsets for that build directory. To recover download mode: hold **BOOT** (GPIO9), tap
**RESET**, release **BOOT**, then retry. On the S3 the BOOT button is GPIO0. Expect the BLE app boot
log to print the compiled board/profile, I2S GPIO pins, sample rate, slot layout/frame length,
active mask and `GATT service ready; advertising as BlueWave`.

### 5.3 S3 build/flash quick reference and board comparison

**S3 (default workflow, unchanged)** — from `firmware/`:

```sh
idf.py set-target esp32s3
idf.py build
# WeAct USB-C labelled UART (CH340/CH343 USB-UART bridge):
idf.py -p /dev/ttyUSB0 flash monitor
```

Side-by-side S3 explicit builds with separate build directories/`SDKCONFIG` are in
[`firmware/README.md`](../firmware/README.md) (`build/s3-std`, `build/s3-tdm`).

| | WeAct ESP32-S3 N16R8 (`BW_BOARD=s3`) | ESP32-H2 SuperMini (`BW_BOARD=h2`) |
|---|---|---|
| IDF target | `esp32s3` | `esp32h2` |
| Flash / PSRAM | 16 MB flash, 8 MB octal PSRAM | 4 MB in-package flash, no PSRAM |
| WS/LRC / BCLK / DIN | GPIO4 / GPIO5 / GPIO6 | **GPIO10 / GPIO11 / GPIO12** |
| Header pins used | left pins 4 / 5 / 6 | **left pins 2 / 3 / 4** (`IO10`/`IO11`/`IO12`) |
| USB flashing/console | CH340/CH343 bridge, `/dev/ttyUSB0` | native USB Serial/JTAG, `/dev/ttyACM0` |
| BOOT recovery pin | GPIO0 | **GPIO9** |
| Board power on three-motor harness | PS1/5 V rail per docs/05 §4.8 | H2 USB-C (bench) or future battery #40, common GND with PS1; PS1 powers A1–A3 only |
| `std_bringup` / `tdm8_16` active mask | `0x01` / `0x07` | `0x01` / `0x07` |
| Pin map guide | [docs/05-hardware.md](05-hardware.md) §2 | This file §2 |

Do not flash an H2 image to an S3 board or vice versa. H2 hardware validation remains pending the
owner; the H2 support merged in issue #92 covers firmware pins, config and CI builds only.

## 6. Battery and power cautions

- **B+/B− Li-ion charge pads.** The H2 SuperMini has interior `B+` and `B−` solder pads and an
  onboard Li-ion charger with a green charge LED. Verify the cell polarity and the pad silkscreen
  before connecting anything; a reversed cell can damage the board. Use a protected Li-ion cell
  (with BMS) and do not leave charging unattended. The battery-powered build (ESP32 + three
  MAX98357A amps from a 3.7 V Li-ion pack) is **still open in issue #40** and is not designed or
  validated here — do not power this guide's amplifier wiring from a bare Li-ion cell.
- **USB vs battery supply.** Power the H2 from one source at a time (USB-C or battery). Do not
  connect an external 5 V supply to the H2 `5V` header pin while a USB cable is attached, and do not
  backfeed USB from an external supply. The board's `5V` pin is on the USB VBUS rail when USB-C is
  connected (verify your board revision); keep it isolated from PS1 in the three-motor build.
- **Do not use the H2 3.3 V LDO for amp VIN.** The onboard LDO is rated ~500 mA max and feeds board
  logic only. Never connect MAX98357A `VIN` to `3V3` (or invert: never connect 5 V to `3V3` or any
  GPIO — the GPIOs are not 5 V tolerant).
- **Three-motor power path.** Amps A1–A3 `VIN` come from the external **PS1 5 V ≥3 A** supply with
  the 2 A time-lag fuse, 470 µF bulk capacitor at the distribution point and local 10 µF + 0.1 µF
  decoupling at each amp ([docs/05 §4.8–§4.13](05-hardware.md)). The H2 is powered separately via
  USB-C on the bench (or future battery path #40) with a common ground to PS1; never run three amps
  from USB bus power or from the H2 `5V` pin.
- **Single-motor bench only.** The H2 `5V` header pin may feed one A1 + one M1 at low amplitude/short
  runs per §3, with the same USB-port/current-limit cautions as the S3 bench path; stop on any
  reset, brownout or overheating and never add A2/A3 to that path.
- **Verify before power.** Generic H2 SuperMini board revisions can differ in silkscreen pin order
  and power routing. Match the silkscreen and verify continuity unpowered before connecting power,
  and confirm no motor lead is connected to ground, `5V` or `3V3`.

## 7. References and sources

Board/SoC sources (facts used in the tables above; own text tables, no pinout images copied):

- Espressif **ESP32-H2 Series Datasheet v1.3**:
  <https://documentation.espressif.com/esp32-h2_datasheet_en.pdf>
- Zephyr **ESP32-H2-SUPERMINI** board documentation:
  <https://docs.zephyrproject.org/latest/boards/others/esp32h2_supermini/doc/index.html>
- AndroidCrypto **ESP32_H2_Super_Mini_LoRa_Transmitter_Project** repository:
  <https://github.com/AndroidCrypto/ESP32_H2_Super_Mini_LoRa_Transmitter_Project>
- AndroidCrypto **ESP32-H2 Super Mini — Small form factor, big impact** board review (Medium):
  <https://medium.com/@androidcrypto/esp32-h2-super-mini-small-form-factor-big-impact-lora-epaper-environment-sensor-and-battery-bcd469ee633a>
- espboards.dev **ESP32-H2 Super Mini pinout/specs**:
  <https://www.espboards.dev/esp32/esp32-h2-super-mini/>
- Zektopic **ESP32-H2 Supermini KiCad library**:
  <https://github.com/Zektopic/esp32-h2-supermini-kicad>

Project references:

- [`firmware/README.md`](../firmware/README.md) — dual-board build/flash commands, H2 defaults,
  memory sizes and measured build notes.
- [`firmware/components/i2s_out/include/i2s_board.h`](../firmware/components/i2s_out/include/i2s_board.h)
  — compile-time S3/H2 pin definitions.
- [`firmware/sdkconfig.defaults.h2`](../firmware/sdkconfig.defaults.h2) and
  [`firmware/partitions.csv`](../firmware/partitions.csv) — H2 target/flash/console defaults and the
  shared 3 MiB factory + 256 KiB NVS layout.
- [05 — Hardware notes](05-hardware.md) — WeAct ESP32-S3 board guide, shared MAX98357A strap rules
  (§3), drive limits/H5 data (§4.1), decoupling/BTL rules (§4.4–§4.5), three-motor harness, BOM,
  assembly and pre-power checklist (§4.8–§4.13).
- [02 — Architecture](02-architecture.md) — board/profile/active-mask model and firmware seams.
- Issues in `alexmi256/BlueWave`: #92 (dual-board firmware/build support), #90 (three-motor TDM
  channel-isolation/bring-up validation), #40 (battery power) and #93 (this H2 wiring/board guide).

**Generic board revisions may vary in pin order and power wiring — always match the silkscreen and
verify continuity before applying power.**
