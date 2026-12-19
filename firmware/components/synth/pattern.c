#include "pattern.h"

#include <string.h>

#include "synth.h"
#include "waveform.h"

#define Q16 BW_PATTERN_Q16_ONE
#define SAMPLES_PER_MS (BW_SAMPLE_RATE_HZ / 1000u)
#define SAMPLES_PER_SEC (BW_SAMPLE_RATE_HZ)

static bool is_valid_kind(uint8_t kind)
{
    return kind >= (uint8_t)BW_PATTERN_KIND_GATE &&
           kind <= (uint8_t)BW_PATTERN_KIND_BEAT;
}

bool bw_pattern_normalize_params(bw_pattern_params_t *params)
{
    if (params == NULL) {
        return false;
    }

    bw_pattern_params_t p = *params;
    bool valid = true;

    if (!is_valid_kind(p.kind)) {
        return false;
    }
    if (p.motor_mask < 1u || (p.motor_mask & (uint8_t)~0x07u) != 0u) {
        return false;
    }
    if (p.waveform < 1u || p.waveform > 3u) {
        return false;
    }
    if ((p.flags & (uint8_t)~BW_PATTERN_FLAG_DOUBLE_TAP) != 0u) {
        return false;
    }
    if (p.flags == BW_PATTERN_FLAG_DOUBLE_TAP &&
        p.kind != (uint8_t)BW_PATTERN_KIND_PING) {
        return false;
    }
    if (p.phase_deg > BW_PHASE_MAX_DEG ||
        p.phase_spread_deg > BW_PHASE_MAX_DEG) {
        return false;
    }
    if (p.frequency_a_hz < BW_FREQ_MIN_HZ ||
        p.frequency_a_hz > BW_FREQ_MAX_HZ_DEFAULT) {
        return false;
    }
    if (p.amplitude_pct > BW_AMPLITUDE_MAX_PCT) {
        return false;
    }
    if (p.ramp_ms > BW_RAMP_MAX_MS) {
        return false;
    }

    switch (p.kind) {
    case BW_PATTERN_KIND_GATE:
        if (p.frequency_b_hz != 0u || p.envelope_shape != 0u ||
            p.depth_pct != 0u || p.sustain_ms != 0u || p.decay_ms != 0u) {
            valid = false;
        }
        if (p.rate_mhz < BW_PATTERN_RATE_GATE_MIN_MHZ ||
            p.rate_mhz > BW_PATTERN_RATE_GATE_MAX_MHZ) {
            valid = false;
        }
        if (p.duty_pct < BW_PATTERN_DUTY_MIN_PCT ||
            p.duty_pct > BW_PATTERN_DUTY_MAX_PCT) {
            valid = false;
        }
        if (p.attack_ms < BW_PATTERN_EDGE_MIN_MS ||
            p.attack_ms > BW_PATTERN_ENV_MAX_MS) {
            valid = false;
        }
        break;
    case BW_PATTERN_KIND_PING: {
        if (p.frequency_b_hz != 0u || p.envelope_shape != 0u ||
            p.duty_pct != 0u || p.depth_pct != 0u) {
            valid = false;
        }
        if (p.rate_mhz < BW_PATTERN_RATE_PING_MIN_MHZ ||
            p.rate_mhz > BW_PATTERN_RATE_PING_MAX_MHZ) {
            valid = false;
        }
        if (p.attack_ms < BW_PATTERN_EDGE_MIN_MS ||
            p.attack_ms > BW_PATTERN_ENV_MAX_MS ||
            p.sustain_ms > BW_PATTERN_ENV_MAX_MS ||
            p.decay_ms < BW_PATTERN_EDGE_MIN_MS ||
            p.decay_ms > BW_PATTERN_ENV_MAX_MS) {
            valid = false;
        }
        break;
    }
    case BW_PATTERN_KIND_SWELL:
        if (p.frequency_b_hz != 0u || p.duty_pct != 0u ||
            p.attack_ms != 0u || p.sustain_ms != 0u || p.decay_ms != 0u) {
            valid = false;
        }
        if (p.rate_mhz < BW_PATTERN_RATE_SWELL_MIN_MHZ ||
            p.rate_mhz > BW_PATTERN_RATE_SWELL_MAX_MHZ) {
            valid = false;
        }
        if (p.envelope_shape > (uint8_t)BW_PATTERN_ENV_RAMP) {
            valid = false;
        }
        if (p.depth_pct > BW_AMPLITUDE_MAX_PCT) {
            valid = false;
        }
        break;
    case BW_PATTERN_KIND_BEAT:
        if (p.envelope_shape != 0u || p.duty_pct != 0u ||
            p.depth_pct != 0u || p.attack_ms != 0u || p.sustain_ms != 0u ||
            p.decay_ms != 0u || p.rate_mhz != 0u) {
            valid = false;
        }
        if (p.frequency_b_hz < BW_FREQ_MIN_HZ ||
            p.frequency_b_hz > BW_FREQ_MAX_HZ_DEFAULT ||
            p.frequency_b_hz == p.frequency_a_hz) {
            valid = false;
        }
        break;
    default:
        valid = false;
        break;
    }
    if (!valid) {
        return false;
    }

    /* PING burst must fit inside the cycle (or half cycle for double-tap). */
    if (p.kind == BW_PATTERN_KIND_PING) {
        uint32_t period_samples = (SAMPLES_PER_SEC * 1000u) / p.rate_mhz;
        uint32_t trigger_samples =
            (p.flags & BW_PATTERN_FLAG_DOUBLE_TAP) ? (period_samples / 2u)
                                                   : period_samples;
        uint32_t burst_ms = (uint32_t)p.attack_ms + p.sustain_ms + p.decay_ms;
        if (burst_ms * SAMPLES_PER_MS > trigger_samples) {
            return false;
        }
    }

    if (p.phase_deg == BW_PHASE_MAX_DEG) {
        p.phase_deg = 0u;
    }
    if (p.phase_spread_deg == BW_PHASE_MAX_DEG) {
        p.phase_spread_deg = 0u;
    }
    if (p.ramp_ms < BW_RAMP_MIN_MS) {
        p.ramp_ms = (uint16_t)BW_RAMP_MIN_MS;
    }
    *params = p;
    return true;
}

static uint32_t phase_increment(uint16_t freq_hz)
{
    return (uint32_t)(((uint64_t)freq_hz << 32) / (uint64_t)BW_SAMPLE_RATE_HZ);
}

static uint32_t phase_offset_u32(uint16_t deg)
{
    /* Same convention as synth: 360 deg = full turn, 90 deg = 0x40000000. */
    return (uint32_t)(((uint64_t)deg << 32) / (uint64_t)BW_PHASE_MAX_DEG);
}

void bw_pattern_state_init(bw_pattern_state_t *state,
                           const bw_pattern_params_t *params)
{
    if (state == NULL || params == NULL) {
        return;
    }
    memset(state, 0, sizeof(*state));
    state->params = *params;
    state->inc_a = phase_increment(params->frequency_a_hz);
    state->inc_b = (params->kind == (uint8_t)BW_PATTERN_KIND_BEAT)
                       ? phase_increment(params->frequency_b_hz)
                       : 0u;
    for (uint8_t motor = 0; motor < BW_PATTERN_MOTOR_COUNT; motor++) {
        uint32_t deg = (uint32_t)params->phase_deg +
                       (uint32_t)params->phase_spread_deg * (uint32_t)motor;
        state->offset[motor] = phase_offset_u32((uint16_t)(deg % 360u));
    }

    switch (params->kind) {
    case BW_PATTERN_KIND_GATE: {
        uint32_t period = (SAMPLES_PER_SEC * 1000u) / params->rate_mhz;
        if (period == 0u) {
            period = 1u;
        }
        uint32_t on = (period * params->duty_pct) / 100u;
        if (on == 0u) {
            on = 1u;
        }
        uint32_t edge = (uint32_t)params->attack_ms * SAMPLES_PER_MS;
        if (edge > on / 2u) {
            edge = on / 2u;
        }
        state->period_samples = period;
        state->on_samples = on;
        state->edge_samples = edge;
        break;
    }
    case BW_PATTERN_KIND_PING: {
        uint32_t period = (SAMPLES_PER_SEC * 1000u) / params->rate_mhz;
        if (period == 0u) {
            period = 1u;
        }
        if ((params->flags & BW_PATTERN_FLAG_DOUBLE_TAP) != 0u) {
            period /= 2u;
            if (period == 0u) {
                period = 1u;
            }
        }
        state->period_samples = period;
        state->attack_samples = (uint32_t)params->attack_ms * SAMPLES_PER_MS;
        state->sustain_samples = (uint32_t)params->sustain_ms * SAMPLES_PER_MS;
        state->decay_samples = (uint32_t)params->decay_ms * SAMPLES_PER_MS;
        break;
    }
    case BW_PATTERN_KIND_SWELL: {
        uint32_t period = (SAMPLES_PER_SEC * 1000u) / params->rate_mhz;
        if (period == 0u) {
            period = 1u;
        }
        state->period_samples = period;
        state->lfo_inc =
            (uint32_t)(((uint64_t)1u << 32) / (uint64_t)period);
        break;
    }
    case BW_PATTERN_KIND_BEAT:
        state->period_samples = 0u;
        break;
    default:
        break;
    }
    state->env_q16 = Q16;
}

void bw_pattern_state_continue(bw_pattern_state_t *state,
                               const bw_pattern_params_t *params,
                               const bw_pattern_state_t *previous)
{
    if (state == NULL || params == NULL) {
        return;
    }
    uint32_t phase_a = previous != NULL ? previous->phase_a : 0u;
    uint32_t phase_b = previous != NULL ? previous->phase_b : 0u;
    bw_pattern_state_init(state, params);
    state->phase_a = phase_a;
    state->phase_b = phase_b;
}

static int32_t scale_q16(int64_t value, int32_t q16)
{
    if (q16 <= 0) {
        return 0;
    }
    if (value >= 0) {
        return (int32_t)((value * q16 + (Q16 / 2)) / Q16);
    }
    return -(int32_t)(((-value) * q16 + (Q16 / 2)) / Q16);
}

static int32_t gate_envelope(const bw_pattern_state_t *state)
{
    uint32_t t = state->counter;
    uint32_t on = state->on_samples;
    uint32_t edge = state->edge_samples;
    if (t >= on) {
        return 0;
    }
    if (edge > 0u && t < edge) {
        return (int32_t)(((uint64_t)t * Q16) / edge);
    }
    if (edge > 0u && t >= on - edge) {
        return (int32_t)(((uint64_t)(on - t) * Q16) / edge);
    }
    return Q16;
}

static int32_t ping_envelope(const bw_pattern_state_t *state)
{
    uint32_t t = state->counter;
    uint32_t attack = state->attack_samples;
    uint32_t sustain = state->sustain_samples;
    uint32_t decay = state->decay_samples;
    uint32_t end = attack + sustain + decay;

    if (t < attack) {
        return (int32_t)(((uint64_t)t * Q16) / attack);
    }
    if (t < attack + sustain) {
        return Q16;
    }
    if (t < end) {
        return (int32_t)(((uint64_t)(end - t) * Q16) / decay);
    }
    return 0;
}

static int32_t swell_envelope(const bw_pattern_state_t *state)
{
    const bw_pattern_params_t *p = &state->params;
    int32_t lfo_q16;
    if (p->envelope_shape == (uint8_t)BW_PATTERN_ENV_RAMP) {
        int64_t frac = (int64_t)(state->lfo_phase >> 16);
        if (frac < 49152) {
            lfo_q16 = (int32_t)((frac * Q16) / 49152);
        } else {
            lfo_q16 = (int32_t)(((65536 - frac) * Q16) / 16384);
        }
    } else {
        uint8_t waveform = (p->envelope_shape ==
                            (uint8_t)BW_PATTERN_ENV_TRIANGLE)
                               ? (uint8_t)BW_WAVEFORM_TRIANGLE
                               : (uint8_t)BW_WAVEFORM_SINE;
        int32_t raw = bw_waveform_lookup(waveform, state->lfo_phase);
        lfo_q16 = (int32_t)(Q16 / 2 +
                            ((int64_t)raw * Q16) / (2 * BW_SYNTH_PCM_MAX));
        if (lfo_q16 < 0) {
            lfo_q16 = 0;
        } else if (lfo_q16 > Q16) {
            lfo_q16 = Q16;
        }
    }
    int32_t min_q16 = (Q16 * (100 - (int32_t)p->depth_pct)) / 100;
    int32_t span_q16 = (Q16 * (int32_t)p->depth_pct) / 100;
    return min_q16 +
           (int32_t)(((int64_t)span_q16 * (int64_t)lfo_q16) / Q16);
}

void bw_pattern_state_tick(bw_pattern_state_t *state)
{
    if (state == NULL) {
        return;
    }
    state->phase_a += state->inc_a;
    state->phase_b += state->inc_b;

    switch (state->params.kind) {
    case BW_PATTERN_KIND_GATE:
        state->env_q16 = gate_envelope(state);
        break;
    case BW_PATTERN_KIND_PING:
        state->env_q16 = ping_envelope(state);
        break;
    case BW_PATTERN_KIND_SWELL:
        state->env_q16 = swell_envelope(state);
        break;
    case BW_PATTERN_KIND_BEAT:
        state->env_q16 = Q16;
        break;
    default:
        state->env_q16 = 0;
        break;
    }
}

int32_t bw_pattern_state_sample(const bw_pattern_state_t *state,
                                uint8_t motor)
{
    if (state == NULL || motor >= BW_PATTERN_MOTOR_COUNT) {
        return 0;
    }
    if ((state->params.motor_mask & (uint8_t)(1u << motor)) == 0u) {
        return 0;
    }

    uint32_t phase = state->phase_a + state->offset[motor];
    int32_t sample = bw_waveform_lookup(state->params.waveform, phase);
    if (state->params.kind == (uint8_t)BW_PATTERN_KIND_BEAT) {
        uint32_t phase_b = state->phase_b + state->offset[motor];
        int32_t sample_b = bw_waveform_lookup(state->params.waveform, phase_b);
        /* Equal-power-normalised-by-peak true two-tone mix: each tone at 1/2
         * full scale so the sum peak never exceeds one tone's full scale. */
        sample = (sample + sample_b) / 2;
    }
    return scale_q16(sample, state->env_q16);
}

void bw_pattern_state_advance(bw_pattern_state_t *state)
{
    if (state == NULL) {
        return;
    }
    if (state->period_samples == 0u) {
        return;
    }
    state->counter++;
    if (state->counter >= state->period_samples) {
        state->counter = 0u;
    }
    if (state->params.kind == (uint8_t)BW_PATTERN_KIND_SWELL) {
        state->lfo_phase += state->lfo_inc;
    }
}
