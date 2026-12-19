#ifndef BLUEWAVE_PATTERN_RANDOM_H
#define BLUEWAVE_PATTERN_RANDOM_H

/*
 * Pure Random Sequence pattern generator (docs/protocol.md section 7.6,
 * kind 5, issue #85). No ESP-IDF calls, no heap allocation, no floating
 * point. The synth owns one deterministic RNG stream per active Random
 * Sequence; firmware seeds it from esp_random() at pattern start through the
 * executor, while host tests inject fixed seeds/streams.
 */

#include <stdbool.h>
#include <stdint.h>

#include "pattern.h"
#include "safety_limits.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BW_PATTERN_KIND_RANDOM 5u

typedef struct {
    uint8_t kind;                 /* BW_PATTERN_KIND_RANDOM (5) */
    uint8_t motor_mask;           /* 0x01..0x07 */
    uint8_t kind_mask;            /* bits 0..3 = GATE/PING/SWELL/BEAT */
    uint8_t waveform_mask;        /* bits 0..2 = sine/triangle/pulse */
    uint8_t envelope_mask;        /* bits 0..2 = sine/triangle/ramp */
    uint8_t duration_min_s;       /* 1..30 */
    uint8_t duration_max_s;       /* 1..30, >= min */
    uint8_t frequency_min_10hz;   /* 2..25 -> 20..250 Hz step 10 */
    uint8_t frequency_max_10hz;   /* 2..25, >= min */
    uint8_t rate_min_half_hz;     /* 1..20 -> 0.5..10 Hz step 0.5 */
    uint8_t rate_max_half_hz;     /* 1..20, >= min */
    uint8_t duty_min_pct;         /* 5..95, multiple of 5 */
    uint8_t duty_max_pct;         /* 5..95, multiple of 5, >= min */
    uint8_t depth_min_pct;        /* 0..100, multiple of 5 */
    uint8_t depth_max_pct;        /* 0..100, multiple of 5, >= min */
    uint8_t amplitude_min_pct;    /* 0..100, multiple of 5 */
    uint8_t amplitude_max_pct;    /* 0..100, multiple of 5, >= min */
} bw_random_params_t;

/* Deterministic splitmix64-based RNG abstraction. */
typedef struct {
    uint64_t state;
} bw_random_rng_t;

void bw_random_rng_init(bw_random_rng_t *rng, uint32_t seed);
uint32_t bw_random_rng_next(bw_random_rng_t *rng);

/*
 * Validate RandomParams all-or-nothing (range/grid alignment/min<=max/masks
 * nonzero/zero reserved bits, BEAT needs >=2 distinct 10 Hz tones, GATE needs
 * a rate >= 1 Hz in range). Returns false leaving *params unchanged.
 */
bool bw_random_normalize_params(bw_random_params_t *params);

/*
 * Generate one valid kind 1..4 PatternParams segment + its duration in whole
 * seconds. Every output field stays inside the configured ranges/stepped
 * grids and passes bw_pattern_normalize_params(). Anti-repeat: never repeats
 * the previous kind when more than one kind is enabled, never repeats the
 * previous carrier frequency when the frequency range has more than one grid
 * value, and rerolls deterministically until the generated params differ
 * from `previous` when a differing combination exists.
 */
bool bw_random_generate_segment(const bw_random_params_t *params,
                                const bw_pattern_params_t *previous,
                                bool has_previous, bw_random_rng_t *rng,
                                bw_pattern_params_t *out_params,
                                uint8_t *out_duration_s);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_PATTERN_RANDOM_H */
