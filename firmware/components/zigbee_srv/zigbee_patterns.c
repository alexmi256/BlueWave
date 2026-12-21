#include "zigbee_patterns.h"

#include <string.h>

/*
 * Quick pattern presets 1..9 mirror the web defaults:
 *   web/js/quick-patterns.js QUICK_PATTERN_CONFIGS
 *   web/js/firmware-patterns.js rawParamsFromQuickConfig
 * All are looping firmware patterns with amplitude 50 %, ramp 50 ms,
 * phase 0 and phase spread 0. Keep these fields in sync with the web configs
 * and docs/zigbee-cluster.md section 3.4.
 */
static const bw_pattern_params_t k_quick_patterns[BW_ZB_QUICK_PATTERN_COUNT] = {
    /* 1 Pulse buzz: SWELL 65 Hz Pulse depth 0, rate 2000 mHz, sine. */
    {
        .kind = BW_PATTERN_KIND_SWELL,
        .motor_mask = 0u,
        .waveform = 3u /* pulse */,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 65u,
        .frequency_b_hz = 0u,
        .rate_mhz = 2000u,
        .envelope_shape = BW_PATTERN_ENV_SINE,
        .duty_pct = 0u,
        .depth_pct = 0u,
        .amplitude_pct = 50u,
        .attack_ms = 0u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 50u,
    },
    /* 2 Two-tone beat: BEAT 48+54 Hz Pulse. */
    {
        .kind = BW_PATTERN_KIND_BEAT,
        .motor_mask = 0u,
        .waveform = 3u /* pulse */,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 48u,
        .frequency_b_hz = 54u,
        .rate_mhz = 0u,
        .envelope_shape = 0u,
        .duty_pct = 0u,
        .depth_pct = 0u,
        .amplitude_pct = 50u,
        .attack_ms = 0u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 50u,
    },
    /* 3 Ping / tap: PING 70 Hz Pulse rate 2500 mHz, 2/20/3 ms. */
    {
        .kind = BW_PATTERN_KIND_PING,
        .motor_mask = 0u,
        .waveform = 3u /* pulse */,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 70u,
        .frequency_b_hz = 0u,
        .rate_mhz = 2500u,
        .envelope_shape = 0u,
        .duty_pct = 0u,
        .depth_pct = 0u,
        .amplitude_pct = 50u,
        .attack_ms = 2u,
        .sustain_ms = 20u,
        .decay_ms = 3u,
        .ramp_ms = 50u,
    },
    /* 4 Chug: GATE 40 Hz Pulse rate 4000 mHz, duty 50 %, edge 4 ms. */
    {
        .kind = BW_PATTERN_KIND_GATE,
        .motor_mask = 0u,
        .waveform = 3u /* pulse */,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 40u,
        .frequency_b_hz = 0u,
        .rate_mhz = 4000u,
        .envelope_shape = 0u,
        .duty_pct = 50u,
        .depth_pct = 0u,
        .amplitude_pct = 50u,
        .attack_ms = 4u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 50u,
    },
    /* 5 Slow throb: GATE 55 Hz Triangle rate 1500 mHz, duty 35 %, edge 8 ms. */
    {
        .kind = BW_PATTERN_KIND_GATE,
        .motor_mask = 0u,
        .waveform = 2u /* triangle */,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 55u,
        .frequency_b_hz = 0u,
        .rate_mhz = 1500u,
        .envelope_shape = 0u,
        .duty_pct = 35u,
        .depth_pct = 0u,
        .amplitude_pct = 50u,
        .attack_ms = 8u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 50u,
    },
    /* 6 Swell: SWELL 65 Hz Pulse rate 1200 mHz, triangle, depth 90 %. */
    {
        .kind = BW_PATTERN_KIND_SWELL,
        .motor_mask = 0u,
        .waveform = 3u /* pulse */,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 65u,
        .frequency_b_hz = 0u,
        .rate_mhz = 1200u,
        .envelope_shape = BW_PATTERN_ENV_TRIANGLE,
        .duty_pct = 0u,
        .depth_pct = 90u,
        .amplitude_pct = 50u,
        .attack_ms = 0u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 50u,
    },
    /* 7 Heartbeat: PING 45 Hz Pulse double tap rate 1333 mHz, 5/70/10 ms. */
    {
        .kind = BW_PATTERN_KIND_PING,
        .motor_mask = 0u,
        .waveform = 3u /* pulse */,
        .flags = BW_PATTERN_FLAG_DOUBLE_TAP,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 45u,
        .frequency_b_hz = 0u,
        .rate_mhz = 1333u,
        .envelope_shape = 0u,
        .duty_pct = 0u,
        .depth_pct = 0u,
        .amplitude_pct = 50u,
        .attack_ms = 5u,
        .sustain_ms = 70u,
        .decay_ms = 10u,
        .ramp_ms = 50u,
    },
    /* 8 Rumble: SWELL 28 Hz Triangle depth 0, rate 1000 mHz, sine. */
    {
        .kind = BW_PATTERN_KIND_SWELL,
        .motor_mask = 0u,
        .waveform = 2u /* triangle */,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 28u,
        .frequency_b_hz = 0u,
        .rate_mhz = 1000u,
        .envelope_shape = BW_PATTERN_ENV_SINE,
        .duty_pct = 0u,
        .depth_pct = 0u,
        .amplitude_pct = 50u,
        .attack_ms = 0u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 50u,
    },
    /* 9 Stutter: GATE 90 Hz Pulse rate 10000 mHz, duty 20 %, edge 2 ms. */
    {
        .kind = BW_PATTERN_KIND_GATE,
        .motor_mask = 0u,
        .waveform = 3u /* pulse */,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 90u,
        .frequency_b_hz = 0u,
        .rate_mhz = 10000u,
        .envelope_shape = 0u,
        .duty_pct = 20u,
        .depth_pct = 0u,
        .amplitude_pct = 50u,
        .attack_ms = 2u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 50u,
    },
};

void bw_zb_random_bounds_defaults(bw_zb_random_bounds_t *out)
{
    if (out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    out->duration_min_s = 1u;
    out->duration_max_s = 30u;
    out->frequency_min_10hz = 2u;
    out->frequency_max_10hz = 25u;
    out->rate_min_half_hz = 1u;
    out->rate_max_half_hz = 16u; /* 0.5..8.0 Hz default (max attr is 20) */
    out->duty_min_pct = 20u;
    out->duty_max_pct = 70u;
    out->depth_min_pct = 30u;
    out->depth_max_pct = 100u;
    out->amplitude_min_pct = 10u;
    out->amplitude_max_pct = 50u;
    out->kind_mask = 0x0Fu;
    out->waveform_mask = 0x07u;
    out->envelope_mask = 0x07u;
}

bool bw_zb_random_bounds_set(bw_zb_random_bounds_t *bounds, uint8_t offset,
                             uint8_t value)
{
    if (bounds == NULL || offset >= BW_ZB_RANDOM_ATTR_COUNT) {
        return false;
    }
    switch (offset) {
    case BW_ZB_RANDOM_OFF_DURATION_MIN_S:
        bounds->duration_min_s = value;
        return true;
    case BW_ZB_RANDOM_OFF_DURATION_MAX_S:
        bounds->duration_max_s = value;
        return true;
    case BW_ZB_RANDOM_OFF_FREQUENCY_MIN_10HZ:
        bounds->frequency_min_10hz = value;
        return true;
    case BW_ZB_RANDOM_OFF_FREQUENCY_MAX_10HZ:
        bounds->frequency_max_10hz = value;
        return true;
    case BW_ZB_RANDOM_OFF_RATE_MIN_HALF_HZ:
        bounds->rate_min_half_hz = value;
        return true;
    case BW_ZB_RANDOM_OFF_RATE_MAX_HALF_HZ:
        bounds->rate_max_half_hz = value;
        return true;
    case BW_ZB_RANDOM_OFF_DUTY_MIN_PCT:
        bounds->duty_min_pct = value;
        return true;
    case BW_ZB_RANDOM_OFF_DUTY_MAX_PCT:
        bounds->duty_max_pct = value;
        return true;
    case BW_ZB_RANDOM_OFF_DEPTH_MIN_PCT:
        bounds->depth_min_pct = value;
        return true;
    case BW_ZB_RANDOM_OFF_DEPTH_MAX_PCT:
        bounds->depth_max_pct = value;
        return true;
    case BW_ZB_RANDOM_OFF_AMPLITUDE_MIN_PCT:
        bounds->amplitude_min_pct = value;
        return true;
    case BW_ZB_RANDOM_OFF_AMPLITUDE_MAX_PCT:
        bounds->amplitude_max_pct = value;
        return true;
    case BW_ZB_RANDOM_OFF_KIND_MASK:
        bounds->kind_mask = value;
        return true;
    case BW_ZB_RANDOM_OFF_WAVEFORM_MASK:
        bounds->waveform_mask = value;
        return true;
    case BW_ZB_RANDOM_OFF_ENVELOPE_MASK:
        bounds->envelope_mask = value;
        return true;
    default:
        return false;
    }
}

bool bw_zb_random_bounds_get(const bw_zb_random_bounds_t *bounds,
                             uint8_t offset, uint8_t *value)
{
    if (bounds == NULL || value == NULL) {
        return false;
    }
    switch (offset) {
    case BW_ZB_RANDOM_OFF_DURATION_MIN_S:
        *value = bounds->duration_min_s;
        return true;
    case BW_ZB_RANDOM_OFF_DURATION_MAX_S:
        *value = bounds->duration_max_s;
        return true;
    case BW_ZB_RANDOM_OFF_FREQUENCY_MIN_10HZ:
        *value = bounds->frequency_min_10hz;
        return true;
    case BW_ZB_RANDOM_OFF_FREQUENCY_MAX_10HZ:
        *value = bounds->frequency_max_10hz;
        return true;
    case BW_ZB_RANDOM_OFF_RATE_MIN_HALF_HZ:
        *value = bounds->rate_min_half_hz;
        return true;
    case BW_ZB_RANDOM_OFF_RATE_MAX_HALF_HZ:
        *value = bounds->rate_max_half_hz;
        return true;
    case BW_ZB_RANDOM_OFF_DUTY_MIN_PCT:
        *value = bounds->duty_min_pct;
        return true;
    case BW_ZB_RANDOM_OFF_DUTY_MAX_PCT:
        *value = bounds->duty_max_pct;
        return true;
    case BW_ZB_RANDOM_OFF_DEPTH_MIN_PCT:
        *value = bounds->depth_min_pct;
        return true;
    case BW_ZB_RANDOM_OFF_DEPTH_MAX_PCT:
        *value = bounds->depth_max_pct;
        return true;
    case BW_ZB_RANDOM_OFF_AMPLITUDE_MIN_PCT:
        *value = bounds->amplitude_min_pct;
        return true;
    case BW_ZB_RANDOM_OFF_AMPLITUDE_MAX_PCT:
        *value = bounds->amplitude_max_pct;
        return true;
    case BW_ZB_RANDOM_OFF_KIND_MASK:
        *value = bounds->kind_mask;
        return true;
    case BW_ZB_RANDOM_OFF_WAVEFORM_MASK:
        *value = bounds->waveform_mask;
        return true;
    case BW_ZB_RANDOM_OFF_ENVELOPE_MASK:
        *value = bounds->envelope_mask;
        return true;
    default:
        return false;
    }
}

bool bw_zb_random_bounds_to_params(const bw_zb_random_bounds_t *bounds,
                                   uint8_t motor_mask,
                                   bw_random_params_t *out)
{
    if (bounds == NULL || out == NULL) {
        return false;
    }
    memset(out, 0, sizeof(*out));
    out->kind = (uint8_t)BW_PATTERN_KIND_RANDOM;
    out->motor_mask = motor_mask;
    out->kind_mask = bounds->kind_mask;
    out->waveform_mask = bounds->waveform_mask;
    out->envelope_mask = bounds->envelope_mask;
    out->duration_min_s = bounds->duration_min_s;
    out->duration_max_s = bounds->duration_max_s;
    out->frequency_min_10hz = bounds->frequency_min_10hz;
    out->frequency_max_10hz = bounds->frequency_max_10hz;
    out->rate_min_half_hz = bounds->rate_min_half_hz;
    out->rate_max_half_hz = bounds->rate_max_half_hz;
    out->duty_min_pct = bounds->duty_min_pct;
    out->duty_max_pct = bounds->duty_max_pct;
    out->depth_min_pct = bounds->depth_min_pct;
    out->depth_max_pct = bounds->depth_max_pct;
    out->amplitude_min_pct = bounds->amplitude_min_pct;
    out->amplitude_max_pct = bounds->amplitude_max_pct;
    return true;
}

bool bw_zb_random_bounds_validate(const bw_zb_random_bounds_t *bounds,
                                  uint8_t motor_mask)
{
    bw_random_params_t params;
    if (!bw_zb_random_bounds_to_params(bounds, motor_mask, &params)) {
        return false;
    }
    return bw_random_normalize_params(&params);
}

bool bw_zb_quick_pattern_params(uint8_t pattern_id, uint8_t motor_mask,
                                bw_pattern_params_t *out)
{
    if (out == NULL || pattern_id < 1u ||
        pattern_id > BW_ZB_QUICK_PATTERN_COUNT) {
        return false;
    }
    bw_pattern_params_t params = k_quick_patterns[pattern_id - 1u];
    params.motor_mask = motor_mask;
    if (!bw_pattern_normalize_params(&params)) {
        return false;
    }
    *out = params;
    return true;
}
