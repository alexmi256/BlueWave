# ADR 0005 — Three-motor state and protocol from day one, with a reported active-slot mask

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

The kit has one motor wired for initial bring-up, but the end product has three controlled
independently. The user suggested either developing the global 3-motor structure from the start
(with commands to unattached motors ignored) or building single-motor code first and retrofitting.
The first option risks extra early complexity; the second risks a protocol/state rewrite and a
throwaway single-motor UI/data model right before the most delicate step (adding TDM and two more
motors).

## Decision

- Model **three motors (1, 2, 3 ↔ TDM slots 0, 1, 2)** and the parameter/sequence schemas from the
  first firmware and web commits. The synth always maintains three voices; sequence steps always
  carry all three motor parameter sets.
- A compile-time **hardware profile** reports an `active_mask` (e.g. `0b001` in the single-motor
  bring-up; `0b111` with the TDM three-motor build). Commands for an unfitted motor are accepted and
  retained in state, but the output backend emits zero for that slot and never drives it. The device
  info response carries the mask; the UI disables panels for absent motors with a "not fitted"
  indication.
- The UI is developed as **one reusable panel component bound to a motor index**. M2 renders only
  panel 0; M3 renders three panels from the same component; M4 adds global controls that operate on
  the top of that state.
- The bring-up backend (`std_bringup`, left slot only) and final backend (`tdm8_16`) sit behind the
  same engine interface, so the temporary single-motor I2S format does not change the data model.
- Keep the two I2S backends as the explicit seam; do not add a separate protocol opcode set for
  "single-motor mode".

## Trade-off

| Option | Why rejected / kept |
|---|---|
| **Chosen:** 3-motor model + active mask from day one | No protocol/state/UI rewrite at M3; commands have identical semantics throughout; "ignored" is well-defined as "retained in state, zero output, not fitted". Cost: slightly more state and tests in M2; the single-motor UI must handle an absent-motor mask from the start. |
| Single-motor model first, retrofit later | Faster first demo perhaps, but changes every layer (protocol schema, C structs, JS codec, UI state, sequence format, tests) exactly when hardware bring-up of TDM is riskiest; risk of shipping v1 with an incompatible sequence format. |
| Single-motor model with 3-motor protocol variant flag | Two code paths to test/support; drift between them; rejected as strictly worse than a mask on one model. |
| Wait to write any web UI until 3-motor TDM works | Slower feedback on user experience; the user explicitly wants to iterate on the single-motor panel first. |

## Reopen if

- The engine cannot afford three voices in the single-motor bring-up build (memory/CPU) — very
  unlikely on ESP32-S3 at 16 kHz, but if measured, a compile-time "voices=1" optimization limited to
  the synth must preserve the 3-slot protocol and state shape.
- The hardware idea changes to fewer or more than three motors (e.g. six actuators) → version the
  model and protocol rather than special-casing.
