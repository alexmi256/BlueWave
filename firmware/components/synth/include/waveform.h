#ifndef BLUEWAVE_WAVEFORM_H
#define BLUEWAVE_WAVEFORM_H

/*
 * Shared fixed-point waveform tables for the synth and pattern modules
 * (docs/protocol.md section 5.1). Phase is a 32-bit accumulator: 0 deg = 0,
 * 0x40000000 = 90 deg = +32767. Pulse is the v1 50 % square (Q5).
 */

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Single waveform sample at full scale +/-32767. waveform 1=sine 2=triangle
 * 3=pulse; any other value returns 0. */
int32_t bw_waveform_lookup(uint8_t waveform, uint32_t phase);

/* Crossfade between the three waveforms with Q16 weights (weights may not sum
 * to exactly Q16 during a glide, matching the synth's existing behaviour).
 * Result is clamped to +/-32767. */
int32_t bw_waveform_mix(uint32_t phase, int32_t sine_weight,
                        int32_t triangle_weight, int32_t pulse_weight);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_WAVEFORM_H */
