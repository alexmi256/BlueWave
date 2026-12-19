#ifndef BLUEWAVE_SYNTH_H
#define BLUEWAVE_SYNTH_H

/*
 * Pure 3-voice synth engine (docs/02-architecture.md section 3.2,
 * docs/protocol.md section 5). No ESP-IDF calls, no heap allocation.
 *
 * Motor 1/2/3 map to voices 0/1/2 and TDM slots 0/1/2. The engine always
 * computes all three voices; active_mask is an output-backend concern.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pattern.h"
#include "pattern_random.h"
#include "safety_limits.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BW_SYNTH_VOICES 3u
#define BW_SYNTH_SAMPLE_RATE_HZ BW_SAMPLE_RATE_HZ
#define BW_SYNTH_PCM_MAX 32767

/* Wire enum from docs/protocol.md section 5.1; pulse is a 50 % square (Q5). */
typedef enum {
    BW_WAVEFORM_OFF = 0,
    BW_WAVEFORM_SINE = 1,
    BW_WAVEFORM_TRIANGLE = 2,
    BW_WAVEFORM_PULSE = 3
} bw_waveform_t;

/*
 * Motor parameters in the units and ranges of docs/protocol.md section 5.1.
 * This is internal state, not a packed wire struct: serialization lives in
 * the protocol/preset modules. `ramp_ms` is stored as the effective value
 * max(wire value, BW_RAMP_MIN_MS); `phase_deg` is normalised 0..359.
 * Amplitude is the stored target 0..100 % (not pre-clamped by the safety
 * ceiling; the ceiling applies after all scaling at render time).
 */
typedef struct {
    uint8_t waveform;      /* bw_waveform_t: 0 off, 1 sine, 2 triangle, 3 pulse */
    uint16_t frequency_hz; /* 0 (silence) or 20..1000 Hz */
    uint8_t amplitude_pct; /* 0..100 % */
    uint16_t phase_deg;    /* 0..359 degrees (360 normalises to 0) */
    uint16_t ramp_ms;      /* 20..5000 ms */
} bw_motor_params_t;

/* Global state from docs/protocol.md sections 5.2 and 6.1. */
typedef struct {
    uint8_t master_amplitude_pct; /* 0..100 %, default 100 */
    uint8_t mute;                 /* 0/1, default 0; 1 ramps master gain to 0 */
    uint8_t run_latch;            /* 1 running (default), 0 latched stopped */
} bw_global_params_t;

/*
 * Fixed-point linear glide state. Values use Q16 in the parameter's own unit
 * (Hz, %, degrees, or normalised weight 0..65536). All arithmetic is integer;
 * no floating point is used in the render path.
 */
typedef struct {
    int32_t current;
    int32_t target;
    int32_t step;
    int32_t rem;
    int32_t accum;
    int32_t total;
    uint32_t remaining;
} bw_synth_glide_t;

/*
 * Per-motor continuous high-amplitude limiter state. Timers count 16 kHz
 * samples while the pre-limiter effective amplitude is continuously above the
 * thresholds in safety_limits.h (docs/05 section 4.1, docs/protocol.md 5.3).
 * cap_q16 is the absolute effective-amplitude cap in Q16 percent; it ramps
 * over BW_LIMIT_RAMP_MS so the clamp reaches its target by the deadline
 * without a sample step.
 */
typedef struct {
    uint32_t above_high_samples; /* continuous samples above 50 % */
    uint32_t above_peak_samples; /* continuous samples above 75 % */
    bw_synth_glide_t cap_q16;    /* Q16 percent, 50..100 */
} bw_synth_limiter_t;

typedef struct {
    bw_motor_params_t params;          /* stored normalised target */
    uint32_t phase;                    /* 32-bit phase accumulator */
    bw_synth_glide_t freq_q16;         /* Q16 Hz */
    bw_synth_glide_t amp_q16;          /* Q16 percent */
    bw_synth_glide_t phase_q16;        /* Q16 degrees */
    bw_synth_glide_t wave_q16[3];      /* Q16 weights: sine, triangle, pulse */
    bw_synth_limiter_t limiter;        /* per-motor continuous drive limiter */
} bw_synth_voice_t;

/*
 * Complete engine state (fixed size, safe to allocate statically). Fields are
 * exposed for static allocation and host inspection; callers should use the
 * API below rather than mutating them directly.
 */
typedef struct {
    bw_synth_voice_t voices[BW_SYNTH_VOICES];
    bw_global_params_t global;
    uint8_t active_mask;               /* fitted motors; unfitted reset limiter */
    bw_synth_glide_t master_gain_q16;  /* 0..100 % Q16, mute folded into target */
    bw_synth_glide_t output_gate_q16;  /* 0..1 Q16, run latch soft stop/start */

    /* Firmware pattern primitive layer (docs/protocol.md section 7.6). The
     * live voices keep running underneath for click-free crossfades. */
    bool pattern_on;
    bw_pattern_state_t pattern_cur;
    bw_pattern_state_t pattern_prev;
    bool pattern_has_prev;
    bw_synth_glide_t pattern_blend_q16;    /* prev -> cur crossfade */
    bw_synth_glide_t pattern_presence_q16; /* live -> pattern crossfade */
    bool output_gate_cleanup_pending;      /* finish silence fade at gate==0 */
    bool output_gate_auto_reopen;          /* PATTERN_OFF reopens silent gate */

    /* Random Sequence pattern kind 5 (docs/protocol.md section 7.6, #85).
     * `pattern_cur` always holds the currently generated kind 1..4 segment;
     * the RandomParams config is kept unchanged for GET_PATTERN. */
    bool pattern_is_random;
    bw_random_params_t random_params;
    bw_random_rng_t random_rng;
    bw_pattern_params_t random_prev;
    bool random_has_prev;
    uint32_t random_segment_remaining; /* samples until next segment */
} bw_synth_t;

/* Defaults from docs/protocol.md sections 5.1-5.2. */
bw_motor_params_t bw_synth_default_motor_params(void);
bw_global_params_t bw_synth_default_global_params(void);

/*
 * Protocol-boundary normalisation/validation for MotorParams
 * (docs/protocol.md section 5.1). Returns false (leaving *params unchanged)
 * for out-of-range waveform, frequency (1..19 or > max), amplitude, phase or
 * ramp. On success writes the normalised values: frequency 0 forces
 * waveform=off and frequency=0, phase 360 becomes 0, ramp below 20 becomes 20.
 */
bool bw_synth_normalize_motor_params(bw_motor_params_t *params);

/*
 * Boot-silent initialisation: all voices off with the documented defaults,
 * master 100 %, unmuted, run latch 1, phase accumulators at 0.
 */
void bw_synth_init(bw_synth_t *synth);

/*
 * Set the fitted-motor mask (bits 0..2, default 0x07). Unfitted motors are
 * still rendered by the pure engine but their limiter timers reset as
 * off/silent hardware (I3; backend emits exact zero for their slot).
 */
void bw_synth_set_active_mask(bw_synth_t *synth, uint8_t active_mask);

/*
 * Apply a new stored live target for voice 0..2. Under a running latch the
 * update is applied at the next render block boundary (call between render
 * calls); frequency, amplitude, phase offset and waveform crossfade glide from
 * their current instantaneous values over params->ramp_ms. While latched
 * stopped the target is stored only and applied by the next
 * bw_synth_set_run(1, ...) over that command's ramp. Defensive safety clamping
 * is applied even if the caller bypassed protocol validation. Returns false
 * only for a null pointer or invalid voice index.
 */
bool bw_synth_set_motor(bw_synth_t *synth, uint8_t voice,
                        const bw_motor_params_t *params);

/*
 * Apply global master amplitude/mute. Master gain (mute folded into a zero
 * target) glides over ramp_ms; per-motor stored targets are untouched. While
 * latched stopped the globals are stored only and applied by the next
 * bw_synth_set_run(1, ...) over that command's ramp.
 */
bool bw_synth_set_global(bw_synth_t *synth, uint8_t master_amplitude_pct,
                         uint8_t mute, uint16_t ramp_ms);

/*
 * Set the global run latch. run=0 ramps the output gate to exact silence over
 * ramp_ms and preserves stored targets (ALL_STOP / SET_RUN(0)); subsequent
 * target updates are stored only while latched stopped. run=1 latches running
 * and glides the output gate from its current level back in over ramp_ms
 * (SET_RUN(1)); from a stopped state this is the soft start and also glides
 * all stored live targets and globals over the command ramp.
 */
bool bw_synth_set_run(bw_synth_t *synth, uint8_t run, uint16_t ramp_ms);

/* ALL_STOP helper: same as bw_synth_set_run(synth, 0, ramp_ms). */
bool bw_synth_stop_all(bw_synth_t *synth, uint16_t ramp_ms);

/*
 * Render `frames` samples into three channel buffers (channel-major,
 * out[voice][0..frames-1], signed 16-bit PCM at BW_SYNTH_SAMPLE_RATE_HZ).
 * No allocation, no blocking calls, no ESP-IDF calls. `out[voice]` may be NULL
 * to skip writing that channel while still advancing its voice state.
 */
void bw_synth_render(bw_synth_t *synth, int16_t *const out[BW_SYNTH_VOICES],
                     size_t frames);

/*
 * Firmware pattern primitives (docs/protocol.md section 7.6). set_pattern
 * validates/normalizes the parameters, overrides a stopped run latch with a
 * soft start, preserves carrier phase continuity across pattern switches and
 * crossfades from the current output over params->ramp_ms. Stored live motor
 * targets are never modified. clear_pattern fades the pattern out over
 * ramp_ms revealing the live/sequence layer underneath (live/sequence
 * preemption); pattern_active turns false immediately for status purposes.
 * pattern_off fades the current mixed output to exact silence over ramp_ms while
 * keeping the hidden live layer muted (PATTERN_OFF), then reopens the silent
 * gate so stored targets are not exposed.
 */
bool bw_synth_set_pattern(bw_synth_t *synth,
                          const bw_pattern_params_t *params);
/*
 * Random Sequence pattern (kind 5): validate the RandomParams config, seed
 * the deterministic RNG with `seed`, generate the first kind 1..4 segment and
 * start/replace the active pattern exactly like bw_synth_set_pattern() with a
 * 50 ms phase-continuous crossfade. Subsequent segments are generated
 * automatically on the 16 kHz sample clock at each segment's duration.
 */
bool bw_synth_set_random(bw_synth_t *synth,
                         const bw_random_params_t *params, uint32_t seed);
bool bw_synth_clear_pattern(bw_synth_t *synth, uint16_t ramp_ms);
bool bw_synth_pattern_off(bw_synth_t *synth, uint16_t ramp_ms);
bool bw_synth_pattern_active(const bw_synth_t *synth);
const bw_pattern_params_t *bw_synth_pattern_params(const bw_synth_t *synth);
bool bw_synth_pattern_is_random(const bw_synth_t *synth);
const bw_random_params_t *bw_synth_random_params(const bw_synth_t *synth);

/* Read-only accessors for stored targets and global state. */
const bw_motor_params_t *bw_synth_motor_params(const bw_synth_t *synth,
                                               uint8_t voice);
const bw_global_params_t *bw_synth_global_params(const bw_synth_t *synth);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_SYNTH_H */
