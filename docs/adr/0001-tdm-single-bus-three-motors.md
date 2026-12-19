# ADR 0001 — Drive all three motors from one ESP32-S3 I2S peripheral in 8 × 16-bit TDM

- **Status:** Accepted (planning). Bench validation pending in issue F4.
- **Date:** 2026-12-18

## Context

Three MAX98357A boards must each drive one FOSTER 643235 independently. The AMP supports standard
I2S and 8-channel TDM; the ESP32-S3 has two I2S peripherals and supports TDM, but its TDM
implementation allows at most 4 slots at 32-bit slot width, 8 slots at 16-bit and 16 slots at 8-bit.
MAX98357A's TDM modes are 8 × 16-bit (128 BCLK/frame) or 8 × 32-bit (256 BCLK/frame), with channel
selection from the `SD_MODE` + `GAIN_SLOT` pair and gain fixed at 12 dB (verified: datasheet
pp. 17–19, Table 7; AN6643; ESP-IDF I2S docs; see docs/01-research-findings.md).

## Decision

- Use **one** I2S peripheral as TDM master, **8 slots × 16-bit**, **16 kHz LRCLK**, **PCM-short
  frame sync (1-BCLK WS pulse)**, all 8 slots enabled, motors on slots 0–2 and slots 3–7 zeroed
  (`skip_mask` false). BCLK = 128 × 16 kHz = 2.048 MHz.
- Wire all three MAX98357A boards in parallel on BCLK, WS/LRC, DIN; **SD tied directly to each
  board's VIN/VDD**; channel strap on GAIN: **GND → slot 0 (motor 1)**, **VDD with 0 Ω → slot 1
  (motor 2)**, **float → slot 2 (motor 3)**.
- The same board wiring is used during single-motor bring-up with a standard 2-slot I2S backend
  (`std_bringup`); switching to the TDM backend (`tdm8_16`) requires no rewiring.

## Trade-off

| Option | Why rejected / kept |
|---|---|
| **Chosen:** one TDM bus, 8 × 16-bit | One peripheral, one data line, three channels with 3 pins, all three motors share identical sample timing (good for controlled phase offsets). Requires the MAX98357A to detect the TDM PCM-short frame reliably on our boards, and limits samples to 16-bit. |
| Three I2S data lines | ESP32-S3 has only 2 I2S peripherals; not possible without extra hardware. |
| Two I2S buses in standard 2-slot mode (I2S0 L/R = motors 1–2, I2S1 left = motor 3) | **Documented fallback** if F4 fails: uses both peripherals, needs one board strapped for right-channel selection (RSMALL pull-up on SD), seven pins instead of three for I2S, slightly different clock ownership per bus. Same protocol/synth/web; only `i2s_out` and wiring change. |
| MAX98357A TDM with 32-bit slots | 256 BCLK/frame is unsupported by ESP32-S3's 8-slot limit (max 4 slots at 32-bit). |
| External I2S mux/codec or MCU with more I2S ports | New hardware; defeats "wire the kit we have". |

## Reopen if

- F4 cannot get any MAX98357A board to detect TDM or to decode its assigned slot on the bench (after
  checking WS pulse width, frame length, sample rate and SD/GAIN voltages) → switch to the two-bus
  standard-I2S fallback and update docs/05-hardware.md, the pin map, and the bring-up profile.
- A later feature needs more than three motors or more than 16-bit samples per channel → revisit
  the bus architecture with a new ADR.
