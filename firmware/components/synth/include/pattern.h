#ifndef BLUEWAVE_PATTERN_H
#define BLUEWAVE_PATTERN_H

/*
 * Pure firmware pattern primitives (docs/protocol.md section 7.6, issue #73).
 * No ESP-IDF calls, no heap allocation, no floating point. Renders gate/throb,
 * ping/burst + heartbeat, swell/LFO and normalized two-tone beat from one
 * compact parameter record. Amplitude ceiling and master scaling happen in
 * the synth after this module's modulated waveform output.
 */

#include <stdbool.h>
#include <stdint.h>

#include "safety_limits.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BW_PATTERN_Q16_ONE 65536
#define BW_PATTERN_MOTOR_COUNT 3u

typedef enum {
    BW_PATTERN_KIND_GATE = 1,
    BW_PATTERN_KIND_PING = 2,
    BW_PATTERN_KIND_SWELL = 3,
    BW_PATTERN_KIND_BEAT = 4
} bw_pattern_kind_t;

typedef enum {
    BW_PATTERN_ENV_SINE = 0,
    BW_PATTERN_ENV_TRIANGLE = 1,
    BW_PATTERN_ENV_RAMP = 2
} bw_pattern_env_t;

#define BW_PATTERN_FLAG_DOUBLE_TAP 0x01u

typedef struct {
    uint8_t kind;                /* bw_pattern_kind_t 1..4 */
    uint8_t motor_mask;          /* bits 0..2 = motors 1..3, nonzero */
    uint8_t waveform;            /* 1 sine, 2 triangle, 3 pulse */
    uint8_t flags;               /* bit0 double_tap (PING only) */
    uint16_t phase_deg;          /* 0..359 base phase */
    uint16_t phase_spread_deg;   /* 0..359 added * motor index */
    uint16_t frequency_a_hz;     /* 20..1000 carrier A */
    uint16_t frequency_b_hz;     /* BEAT second tone 20..1000, else 0 */
    uint16_t rate_mhz;           /* envelope rate in millihertz */
    uint8_t envelope_shape;      /* SWELL 0 sine, 1 triangle, 2 ramp */
    uint8_t duty_pct;            /* GATE 5..95, else 0 */
    uint8_t depth_pct;           /* SWELL 0..100, else 0 */
    uint8_t amplitude_pct;       /* 0..100 requested amplitude */
    uint16_t attack_ms;          /* GATE edge / PING attack 1..5000 */
    uint16_t sustain_ms;         /* PING sustain 0..5000 */
    uint16_t decay_ms;           /* PING decay 1..5000 */
    uint16_t ramp_ms;            /* 20..5000 start/stop/switch glide */
} bw_pattern_params_t;

/*
 * Runtime state for one pattern instance. Phase accumulators are shared
 * across motors (same carrier frequency); per-motor phase offsets are
 * precomputed. `tick()` advances carriers and computes the current sample's
 * envelope; `sample()` returns waveform * envelope at full scale; `advance()`
 * advances the envelope clock.
 */
typedef struct {
    bw_pattern_params_t params;
    uint32_t phase_a;
    uint32_t phase_b;
    uint32_t inc_a;
    uint32_t inc_b;
    uint32_t offset[BW_PATTERN_MOTOR_COUNT];
    uint32_t period_samples;
    uint32_t counter;
    uint32_t on_samples;
    uint32_t edge_samples;
    uint32_t attack_samples;
    uint32_t sustain_samples;
    uint32_t decay_samples;
    uint32_t lfo_phase;
    uint32_t lfo_inc;
    int32_t env_q16;
} bw_pattern_state_t;

/* Validate/normalize wire parameters against docs/protocol.md section 7.6.
 * Returns false leaving *params unchanged on any invalid value. On success:
 * phase 360 -> 0, ramp_ms clamped to >= 20, and all kind-specific unused
 * fields must already be zero. */
bool bw_pattern_normalize_params(bw_pattern_params_t *params);

/* Initialise state at pattern time 0 with carrier phases 0. */
void bw_pattern_state_init(bw_pattern_state_t *state,
                           const bw_pattern_params_t *params);

/*
 * Re-target an existing state while preserving carrier phase continuity from
 * `previous` (used for smooth pattern switches). Envelope time restarts at 0.
 */
void bw_pattern_state_continue(bw_pattern_state_t *state,
                               const bw_pattern_params_t *params,
                               const bw_pattern_state_t *previous);

/* Advance carrier phases and compute env_q16 for the current envelope clock. */
void bw_pattern_state_tick(bw_pattern_state_t *state);

/* Full-scale waveform * envelope sample for motor 0..2. */
int32_t bw_pattern_state_sample(const bw_pattern_state_t *state,
                                uint8_t motor);

/* Advance the envelope clock by one sample (call after sample()). */
void bw_pattern_state_advance(bw_pattern_state_t *state);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_PATTERN_H */
