#ifndef BLUEWAVE_ZIGBEE_PATTERNS_H
#define BLUEWAVE_ZIGBEE_PATTERNS_H

/*
 * Zigbee firmware pattern contract helpers (docs/zigbee-cluster.md, #100).
 *
 * Quick pattern IDs 1..9 match the web Quick pattern defaults
 * (`web/js/quick-patterns.js` + `web/js/firmware-patterns.js`) and ID 10 is
 * the firmware Random Sequence kind 5. This module is pure: no ESP-IDF calls,
 * no heap allocation and no floating point. Quick templates are normalized
 * except for `motor_mask`, which the caller fills with the fitted active_mask.
 */

#include <stdbool.h>
#include <stdint.h>

#include "pattern.h"
#include "pattern_random.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Random Sequence bounds live at 0x0050..0x005E (all UINT8).
 * The ZCL attribute IDs themselves are declared in zigbee_bridge.h. */
#define BW_ZB_RANDOM_ATTR_BASE 0x0050u
#define BW_ZB_RANDOM_ATTR_COUNT 15u

enum {
    BW_ZB_RANDOM_OFF_DURATION_MIN_S = 0,
    BW_ZB_RANDOM_OFF_DURATION_MAX_S,
    BW_ZB_RANDOM_OFF_FREQUENCY_MIN_10HZ,
    BW_ZB_RANDOM_OFF_FREQUENCY_MAX_10HZ,
    BW_ZB_RANDOM_OFF_RATE_MIN_HALF_HZ,
    BW_ZB_RANDOM_OFF_RATE_MAX_HALF_HZ,
    BW_ZB_RANDOM_OFF_DUTY_MIN_PCT,
    BW_ZB_RANDOM_OFF_DUTY_MAX_PCT,
    BW_ZB_RANDOM_OFF_DEPTH_MIN_PCT,
    BW_ZB_RANDOM_OFF_DEPTH_MAX_PCT,
    BW_ZB_RANDOM_OFF_AMPLITUDE_MIN_PCT,
    BW_ZB_RANDOM_OFF_AMPLITUDE_MAX_PCT,
    BW_ZB_RANDOM_OFF_KIND_MASK,
    BW_ZB_RANDOM_OFF_WAVEFORM_MASK,
    BW_ZB_RANDOM_OFF_ENVELOPE_MASK
};

#define BW_ZB_QUICK_PATTERN_COUNT 9u
#define BW_ZB_PATTERN_ID_NONE 0u
#define BW_ZB_PATTERN_ID_MAX 10u
#define BW_ZB_PATTERN_ID_RANDOM 10u

/* Attribute-order producer-side Random Sequence bounds record. */
typedef struct {
    uint8_t duration_min_s;
    uint8_t duration_max_s;
    uint8_t frequency_min_10hz;
    uint8_t frequency_max_10hz;
    uint8_t rate_min_half_hz;
    uint8_t rate_max_half_hz;
    uint8_t duty_min_pct;
    uint8_t duty_max_pct;
    uint8_t depth_min_pct;
    uint8_t depth_max_pct;
    uint8_t amplitude_min_pct;
    uint8_t amplitude_max_pct;
    uint8_t kind_mask;
    uint8_t waveform_mask;
    uint8_t envelope_mask;
} bw_zb_random_bounds_t;

/* Fill the web #87 Random Sequence defaults: duration 1..30 s, carrier
 * 20..250 Hz (2..25 x10 Hz), rate 0.5..8.0 Hz (1..16 half-Hz; attribute max
 * is 20), duty 20..70 %, depth 30..100 %, amplitude 10..50 %, all masks
 * enabled. */
void bw_zb_random_bounds_defaults(bw_zb_random_bounds_t *out);

/* Indexed access to the 15 bounds fields in attribute-offset order. */
bool bw_zb_random_bounds_set(bw_zb_random_bounds_t *bounds, uint8_t offset,
                             uint8_t value);
bool bw_zb_random_bounds_get(const bw_zb_random_bounds_t *bounds,
                             uint8_t offset, uint8_t *value);

/* Full all-or-nothing validation matching kind 5 RandomParams (range, 5 %
 * grid, min<=max, nonzero masks/reserved bits, BEAT >=2 10 Hz steps, GATE
 * rate_max >= 1 Hz, fitted motor_mask). */
bool bw_zb_random_bounds_validate(const bw_zb_random_bounds_t *bounds,
                                  uint8_t motor_mask);

/* Convert a validated/mutable bounds record to kind 5 wire parameters. */
bool bw_zb_random_bounds_to_params(const bw_zb_random_bounds_t *bounds,
                                   uint8_t motor_mask,
                                   bw_random_params_t *out);

/* Quick preset ID 1..9 -> normalized PatternParams with `motor_mask` set.
 * Returns false for unsupported IDs or an invalid motor_mask. */
bool bw_zb_quick_pattern_params(uint8_t pattern_id, uint8_t motor_mask,
                                bw_pattern_params_t *out);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_ZIGBEE_PATTERNS_H */
