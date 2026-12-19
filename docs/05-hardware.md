# 05 — Hardware notes

This file is the working hardware reference for BlueWave. Owner decision (2026-12-18): no
multimeter bench measurements. Motor limits are provisional/unmeasured and the generic AliExpress
MAX98357A breakouts' on-board straps are assumed until F4's empirical channel-isolation test. The
pin map source is WeAct Studio vendor schematic/pin documentation plus the esptool-identified
module; a physical silkscreen check is optional, not a gate. Items marked **assumed/provisional**
are replaced only when an empirical check (F4, H5) records a result here.

## 1. Parts

| Ref | Part | Qty | Notes |
|---|---|---|---|
| U1 | WeAct Studio ESP32-S3 Core N16R8 (ESP32-S3-WROOM-1-N16R8) | 1 | BLE, synthesis, I2S master. ESP32-S3, 16 MB flash, 8 MB embedded PSRAM; pin map from WeAct vendor schematic/pin docs + esptool module identity |
| A1–A3 | MAX98357A I2S mono class-D amplifier breakout | 3 of 5 | Generic AliExpress boards; one per motor; I2S/TDM input, BTL speaker output, no MCLK needed. On-board SD/GAIN resistors unverified; Table 7 strap wiring assumed, verified empirically in F4 |
| M1–M3 | FOSTER 643235 PS5 DualSense voice-coil actuator | 3 of 4 | Mirror-and-coil LRA driven like a small speaker. **No public datasheet found; unmeasured** (owner decision: no multimeter bench pass). Provisional 639897 reference: 5.7 Ω, 1.0 Vrms, 65 Hz, 28 g; initial digital amplitude ≤10 % full scale; on-device temperature checks in H5 |
| PS1 | 5 V supply, ≥3 A (final value from H4 power budget) | 1 | Barrel/screw-terminal or USB-C; bench supply with current limit preferred for bring-up |

## 2. Pin map (WeAct vendor schematic/pin docs + esptool-identified module)

Source: WeAct Studio vendor schematic and pin documentation for the ESP32-S3 Core N16R8, plus the
module identified by esptool (ESP32-S3, 16 MB flash, 8 MB embedded PSRAM). H3 records this pin map
in docs/05 section 2; a physical silkscreen check is optional and not a gate, and no multimeter
measurement is required.

| Signal | ESP32-S3 GPIO | Connects to | Notes |
|---|---|---|---|
| BCLK | GPIO4 | `BCLK` on A1, A2, A3 (shared) | I2S bit clock, master output |
| WS / LRCLK / LRC | GPIO5 | `LRC` on A1, A2, A3 (shared) | Word select / frame sync |
| DIN (data out) | GPIO6 | `DIN` on A1, A2, A3 (shared) | Serial data from ESP32 to all amps |
| GND | GND pins | Amp `GND`, PSU negative, motor return is BTL (do **not** ground it) | Common ground, star at PSU/bulk cap |
| 5 V | VIN pin / PSU | Amp `VIN` of each board, PSU +5 V | Local decoupling at each amp |

- **Avoid:** GPIO35–37 (octal PSRAM on N16R8), GPIO19/20 (native USB), GPIO26–32 (module internal
  SPI flash, not exposed), GPIO43/44 (UART0), strapping pins GPIO0/3/45/46, and GPIO48 if it is the
  on-board RGB LED. Do not put a pull-up or load on strapping pins.
- MCLK is not needed by MAX98357A; leave it unassigned.
- In TDM the ESP32-S3 only needs one I2S peripheral for all three motors. Its second I2S peripheral
  is unused (it is the fallback in ADR 0001 if TDM fails on hardware).

## 3. MAX98357A wiring and channel strapping

**The strap table is assumed for generic AliExpress breakout boards.** Owner decision (2026-12-18):
H2 is a closed as-not-planned decision record; the boards' on-board `SD`/`GAIN` resistors are
unverified and no continuity/resistance bench measurement is taken. The wiring follows the
MAX98357A datasheet Table 7 / AN6643 Table 2 assuming `SD_MODE` direct high; F4's empirical
channel-isolation test is the verification.

Every board is wired the same way except for the `GAIN` pin:

| Board | Motor | `SD` pin | `GAIN` pin | TDM channel selected (with SD high) |
|---|---|---|---|---|
| A1 | Motor 1 | directly to `VIN` | `GND` | 0 |
| A2 | Motor 2 | directly to `VIN` | `VIN` (0 Ω) | 1 |
| A3 | Motor 3 | directly to `VIN` | floating (no connection) | 2 |

- **Why `SD` tied directly to `VIN`:** in TDM mode the channel is chosen by `SD_MODE` *and*
  `GAIN_SLOT` together (datasheet Table 7, AN6643 Table 2). With SD_MODE high (= VDD), GAIN to
  GND/VDD/float selects channels 0/1/2. If SD ends up pulled up through a resistor (e.g. a module's
  on-board pull-up) the voltage can fall into the `RLARGE` band, where the same GAIN states select
  channels 5–7 instead (Table 7: GAIN GND → 5, float → 6, VDD → 7). Wiring the `SD` pin straight
  to `VIN` is assumed to bypass any on-board pull-up on generic modules; no physical board check
  is a gate.
- **Assume, do not measure (H2 closed):** the generic breakouts are assumed to have standard
  MAX98357A pinouts, work with `SD` tied directly to `VIN`, and have differential BTL `+`/`−`
  speaker terminals. No trace cutting, resistor removal or board inspection is required before the
  build; record any board difference noticed during assembly. F4 verifies the actual channel
  selection on hardware.
- **If a board selects the wrong TDM channel (F4 / bring-up):** stop and check, in order:
  1. Verify the wiring and `SD_MODE`/`GAIN_SLOT` combination against MAX98357A datasheet Table 7 /
     AN6643 Table 2 (`SD` tied directly to `VIN`; `GAIN` GND / `VIN` / float for channels 0 / 1 / 2),
     plus BCLK/LRCLK/frame-sync timing and 3.3 V logic levels.
  2. Try the alternate SD pull-up band only as a firmware-assisted workaround: if the module's
     on-board network places `SD_MODE` in the `RLARGE` band, Table 7 maps GAIN GND → channel 5,
     float → 6, VDD → 7. The current A1/A2/A3 GAIN wiring (GND / VIN / float) therefore selects
     channels 5 / 7 / 6, not 0 / 1 / 2. Using those channels requires changing `tdm8_16`'s slot
     mask from slots 0–2 to slots 5–7 and updating the motor-to-slot mapping in firmware (or
     re-strapping GAIN to match the desired order), and recording both the strap wiring and
     profile change. If that change is not practical, continue to step 3.
  3. If TDM still does not decode or isolate correctly, stop, record the failing evidence, and fall
     back to ADR 0001's two-bus standard-I2S plan (I2S0 stereo L/R for motors 1–2 and I2S1 left for
     motor 3) rather than hacking around it.
- **Speaker output:** connect the motor's two leads between the board's `+` and `−` speaker
  terminals. Never connect either lead to ground. Assign a polarity convention (e.g. red = `+`) and
  keep it identical for M1–M3 so phase offsets are meaningful; if a motor is wired reversed,
  note it so software can compensate with a 180° phase offset.
- **Gain in TDM is fixed at 12 dB** regardless of the `GAIN` strap (the strap only selects the
  channel). In the standard-I2S bring-up mode, GAIN instead selects gain (GND = 12 dB for A1; VDD =
  6 dB for A2; float = 9 dB for A3).
- **Bring-up and final wiring are the same.** In 2-slot standard I2S, SD high selects the left
  channel on all boards; with only A1 populated it receives whatever the standard backend puts in
  the left slot. No rewire is needed when switching to TDM.

### 3.1 TDM frame format (firmware backend `tdm8_16`)

| Parameter | Value | Why |
|---|---|---|
| Sample rate (LRCLK) | 16 000 Hz | Supported by MAX98357A (valid LRCLK list: 8/16/32/44.1/48/88.2/96 kHz); enough for the haptic band and the synth ceiling; matches hapStak's clips |
| Data bit width / slot bit width | 16 / 16 | TDM mode requires 16- or 32-bit slots |
| Total slots per frame | 8 | MAX98357A TDM is 8-channel; also the ESP32-S3 maximum for 16-bit slots |
| Slot mask | slots 0, 1, 2 active | Motor 1/2/3 = board A1/A2/A3 |
| Slots 3–7 | zero samples | Unused channels must stay silent |
| `skip_mask` | false | Keep a fixed 8-slot (128 BCLK) frame |
| Frame sync format | PCM-short, 1-BCLK WS pulse | Matches MAX98357A TDM auto-detection ("short channel sync pulse on LRCLK") |
| Frame length | 128 BCLK; BCLK = 2.048 MHz | 8 × 16 bits × 16 kHz |
| Gain | 12 dB fixed | MAX98357A TDM mode |

Note the ESP32-S3 limit: it supports at most 4 slots at 32-bit width (and 8 at 16-bit), so the
MAX98357A's 32-bit-slot TDM mode (256 BCLK/frame) is **not** available on this chip. Do not
"upgrade" the slots to 32-bit without reopening ADR 0001.

### 3.2 Bring-up format (firmware backend `std_bringup`)

Standard I2S (Philips), stereo 2-slot frame, 16-bit, 16 kHz, mono data placed in the left slot, MCLK
unused. Motor 1/A1 only. This exists to prove the chain (F1) and is not the final multi-motor mode.

## 4. Power and electrical notes (conservative provisional values; H3 documents, H4 finalises)

- **Drive level reference (provisional/unmeasured).** Foster 639897 is rated 1.0 Vrms into 5.7 Ω →
  0.175 W, 0.175 A rms. FOSTER 643235 is unmeasured and the owner will not take multimeter bench
  measurements. Begin at a conservative digital amplitude ≤10 % of full scale and do not raise it
  without on-device temperature checks showing margin (H5). The MAX98357A can deliver watts into
  4 Ω, far more than a small voice coil's rated dissipation; the amp's own current limit protects
  the amp, not the actuator. Firmware ceilings are the primary protection.
- **Average vs peak current.** Three motors at the 0.175 W provisional reference draw about 0.53 W of
  acoustic/mechanical power (≈0.6 W from 5 V after amp losses), while ESP32-S3 peaks (radio + CPU)
  and amp transient peaks add headroom. A 5 V ≥3 A supply is the recommended starting rating; H3
  computes the power budget and H4 finalises it from the provisional reference (no bench
  measurement required).
- **Decoupling.** Place bulk capacitance (e.g. 470 µF low-ESR) near the amp VIN distribution point
  and local ceramic decoupling (10 µF + 0.1 µF) at each amp VIN–GND. Keep the high-current 5 V and
  ground loop short and separate from the I2S lines; star ground at the supply/bulk cap.
- **Logic levels.** I2S signals are 3.3 V from the ESP32; MAX98357A digital inputs accept them.
  `SD_MODE` is tied to the amp `VIN` rail (5 V), which is the intended direct-high condition in the
  datasheet table (VDD); do not drive `SD` from a 3.3 V GPIO through a resistor without revisiting
  the Table 5/7 resistor calculations.
- **No DC, no audio input:** these amps are digital-input only; there is no analog path.
- **Shielding/EMI:** filterless class-D outputs switch at high frequency; keep motor leads short and
  twisted, away from the I2S clock lines where practical. The voice-coil inductance and the plate
  act as the load; no output LC filter is required by the datasheet.
- **Thermal:** voice-coil actuators heat with sustained drive. On-device temperature checks replace
  bench measurements: record motor/amp/ambient temperatures during H5 runs (starting at ≤10 %
  digital amplitude) and include motor/amp temperature checks in M4's 30-minute run.

## 5. Mechanical interface (planned; ME1/ME2)

- Motors sit on a circle under the plate, **120° apart**, with a consistent vibration axis and
  polarity (plan assumption Q2: axis normal to the plate; revisit after ME1's spike). Each motor is
  rigidly coupled to the plate (clamp, bracket or adhesive chosen in ME1/ME2) so vibration reaches
  the plate rather than the frame.
- Motor leads are labelled M1/M2/M3 with polarity marked; the harness plan is issue H4.
- Plate material, thickness, size and media (salt/sand) start as described in the brief's open
  questions and are refined by the spike (ME1) and catalogue experiments (ME3).

## 6. Where the numbers live

| Data | Owner | Location / status |
|---|---|---|
| Motor DCR, dimensions, polarity | Not measured (H1 closed as not-planned decision record) | Provisional 639897 reference and ≤10 % initial digital amplitude in this file; on-device temperature checks in H5; polarity convention applied at wiring (section 3) |
| Breakout revision & strap verification | Assumed generic modules (H2 closed as not-planned decision record) | This file section 3 (assumed Table 7 straps, wrong-channel fallback); F4 empirical channel-isolation table in docs/media/F4/ |
| Pin map | H3 | Section 2 of this file (WeAct vendor pin docs + esptool-identified module; silkscreen check optional, not a gate) |
| Drive ceilings (amplitude %, freq limits, duty) | H5 | This file + firmware limits header (provisional ≤10 % default until H5 temperature checks) |
| TDM frame scope captures & channel isolation | F4 | docs/media/F4/ + comment |
| Plate feasibility & pattern catalogue | ME1, ME3 | docs/07-plate-feasibility.md (ME1), docs/08-pattern-catalogue.md (ME3) |
