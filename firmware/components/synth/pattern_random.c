#include "pattern_random.h"

#include <string.h>

#define RANDOM_ATTEMPTS 32u
#define SAMPLES_PER_MS (BW_SAMPLE_RATE_HZ / 1000u)

static bool pct_on_grid5(uint8_t value)
{
    return (value % BW_PATTERN_RANDOM_PCT_STEP) == 0u;
}

bool bw_random_normalize_params(bw_random_params_t *params)
{
    if (params == NULL) {
        return false;
    }
    bw_random_params_t p = *params;

    if (p.kind != (uint8_t)BW_PATTERN_KIND_RANDOM) {
        return false;
    }
    if (p.motor_mask < 1u || (p.motor_mask & (uint8_t)~0x07u) != 0u) {
        return false;
    }
    if (p.kind_mask < 1u || (p.kind_mask & (uint8_t)~0x0Fu) != 0u) {
        return false;
    }
    if (p.waveform_mask < 1u ||
        (p.waveform_mask & (uint8_t)~0x07u) != 0u) {
        return false;
    }
    if (p.envelope_mask < 1u ||
        (p.envelope_mask & (uint8_t)~0x07u) != 0u) {
        return false;
    }
    if (p.duration_min_s < BW_PATTERN_RANDOM_DURATION_MIN_S ||
        p.duration_min_s > BW_PATTERN_RANDOM_DURATION_MAX_S ||
        p.duration_max_s < BW_PATTERN_RANDOM_DURATION_MIN_S ||
        p.duration_max_s > BW_PATTERN_RANDOM_DURATION_MAX_S ||
        p.duration_max_s < p.duration_min_s) {
        return false;
    }
    if (p.frequency_min_10hz < BW_PATTERN_RANDOM_FREQ_MIN_10HZ ||
        p.frequency_min_10hz > BW_PATTERN_RANDOM_FREQ_MAX_10HZ ||
        p.frequency_max_10hz < BW_PATTERN_RANDOM_FREQ_MIN_10HZ ||
        p.frequency_max_10hz > BW_PATTERN_RANDOM_FREQ_MAX_10HZ ||
        p.frequency_max_10hz < p.frequency_min_10hz) {
        return false;
    }
    if (p.rate_min_half_hz < BW_PATTERN_RANDOM_RATE_MIN_HALF_HZ ||
        p.rate_min_half_hz > BW_PATTERN_RANDOM_RATE_MAX_HALF_HZ ||
        p.rate_max_half_hz < BW_PATTERN_RANDOM_RATE_MIN_HALF_HZ ||
        p.rate_max_half_hz > BW_PATTERN_RANDOM_RATE_MAX_HALF_HZ ||
        p.rate_max_half_hz < p.rate_min_half_hz) {
        return false;
    }
    if (p.duty_min_pct < BW_PATTERN_RANDOM_DUTY_MIN_PCT ||
        p.duty_min_pct > BW_PATTERN_RANDOM_DUTY_MAX_PCT ||
        p.duty_max_pct < BW_PATTERN_RANDOM_DUTY_MIN_PCT ||
        p.duty_max_pct > BW_PATTERN_RANDOM_DUTY_MAX_PCT ||
        p.duty_max_pct < p.duty_min_pct ||
        !pct_on_grid5(p.duty_min_pct) || !pct_on_grid5(p.duty_max_pct)) {
        return false;
    }
    if (p.depth_min_pct > BW_AMPLITUDE_MAX_PCT ||
        p.depth_max_pct > BW_AMPLITUDE_MAX_PCT ||
        p.depth_max_pct < p.depth_min_pct ||
        !pct_on_grid5(p.depth_min_pct) || !pct_on_grid5(p.depth_max_pct)) {
        return false;
    }
    if (p.amplitude_min_pct > BW_AMPLITUDE_MAX_PCT ||
        p.amplitude_max_pct > BW_AMPLITUDE_MAX_PCT ||
        p.amplitude_max_pct < p.amplitude_min_pct ||
        !pct_on_grid5(p.amplitude_min_pct) ||
        !pct_on_grid5(p.amplitude_max_pct)) {
        return false;
    }
    /* BEAT needs two distinct 10 Hz-grid tones. */
    if ((p.kind_mask & 0x08u) != 0u &&
        p.frequency_max_10hz < (uint8_t)(p.frequency_min_10hz + 1u)) {
        return false;
    }
    /* GATE requires at least one valid rate >= 1 Hz. */
    if ((p.kind_mask & 0x01u) != 0u &&
        p.rate_max_half_hz < BW_PATTERN_RANDOM_GATE_RATE_MIN_HALF_HZ) {
        return false;
    }
    *params = p;
    return true;
}

void bw_random_rng_init(bw_random_rng_t *rng, uint32_t seed)
{
    if (rng == NULL) {
        return;
    }
    rng->state = (uint64_t)seed;
}

static uint64_t splitmix64_next(bw_random_rng_t *rng)
{
    rng->state += UINT64_C(0x9E3779B97F4A7C15);
    uint64_t z = rng->state;
    z = (z ^ (z >> 30)) * UINT64_C(0xBF58476D1CE4E5B9);
    z = (z ^ (z >> 27)) * UINT64_C(0x94D049BB133111EB);
    return z ^ (z >> 31);
}

uint32_t bw_random_rng_next(bw_random_rng_t *rng)
{
    if (rng == NULL) {
        return 0u;
    }
    return (uint32_t)(splitmix64_next(rng) >> 32);
}

/* Uniform in 0..bound-1 using rejection sampling (no modulo bias). */
static uint32_t rng_bounded(bw_random_rng_t *rng, uint32_t bound)
{
    if (bound <= 1u) {
        return 0u;
    }
    uint32_t limit = UINT32_MAX - (UINT32_MAX % bound);
    uint32_t value;
    do {
        value = bw_random_rng_next(rng);
    } while (value >= limit);
    return value % bound;
}

static uint32_t rng_inclusive(bw_random_rng_t *rng, uint32_t lo,
                              uint32_t hi)
{
    if (hi <= lo) {
        return lo;
    }
    return lo + rng_bounded(rng, hi - lo + 1u);
}

static bool pick_enabled_kind(uint8_t kind_mask, bool has_previous,
                              uint8_t previous_kind, bw_random_rng_t *rng,
                              uint8_t *out_kind)
{
    uint8_t list[4];
    uint8_t count = 0u;
    uint8_t total = 0u;
    for (uint8_t kind = 1u; kind <= 4u; kind++) {
        if ((kind_mask & (uint8_t)(1u << (kind - 1u))) != 0u) {
            total++;
        }
    }
    for (uint8_t kind = 1u; kind <= 4u; kind++) {
        if ((kind_mask & (uint8_t)(1u << (kind - 1u))) == 0u) {
            continue;
        }
        if (has_previous && total > 1u && kind == previous_kind) {
            continue;
        }
        list[count++] = kind;
    }
    if (count == 0u) {
        return false;
    }
    *out_kind = list[rng_bounded(rng, count)];
    return true;
}

static uint8_t pick_waveform(uint8_t waveform_mask, bw_random_rng_t *rng)
{
    uint8_t list[3];
    uint8_t count = 0u;
    for (uint8_t w = 0u; w < 3u; w++) {
        if ((waveform_mask & (uint8_t)(1u << w)) != 0u) {
            list[count++] = (uint8_t)(w + 1u);
        }
    }
    return list[rng_bounded(rng, count)];
}

static uint8_t pick_envelope(uint8_t envelope_mask, bw_random_rng_t *rng)
{
    uint8_t list[3];
    uint8_t count = 0u;
    for (uint8_t e = 0u; e < 3u; e++) {
        if ((envelope_mask & (uint8_t)(1u << e)) != 0u) {
            list[count++] = e;
        }
    }
    return list[rng_bounded(rng, count)];
}

static uint32_t grid_pick_excluding(bw_random_rng_t *rng, uint32_t lo,
                                    uint32_t hi, uint32_t exclude,
                                    bool has_exclude)
{
    if (hi <= lo) {
        return lo;
    }
    uint32_t count = hi - lo + 1u;
    if (has_exclude && exclude >= lo && exclude <= hi) {
        uint32_t index = rng_bounded(rng, count - 1u);
        if (index >= exclude - lo) {
            index++;
        }
        return lo + index;
    }
    return lo + rng_bounded(rng, count);
}

static bool params_equal(const bw_pattern_params_t *a,
                         const bw_pattern_params_t *b)
{
    return a->kind == b->kind && a->motor_mask == b->motor_mask &&
           a->waveform == b->waveform && a->flags == b->flags &&
           a->phase_deg == b->phase_deg &&
           a->phase_spread_deg == b->phase_spread_deg &&
           a->frequency_a_hz == b->frequency_a_hz &&
           a->frequency_b_hz == b->frequency_b_hz &&
           a->rate_mhz == b->rate_mhz && a->envelope_shape == b->envelope_shape &&
           a->duty_pct == b->duty_pct && a->depth_pct == b->depth_pct &&
           a->amplitude_pct == b->amplitude_pct &&
           a->attack_ms == b->attack_ms && a->sustain_ms == b->sustain_ms &&
           a->decay_ms == b->decay_ms && a->ramp_ms == b->ramp_ms;
}

static void generate_candidate(const bw_random_params_t *p,
                               const bw_pattern_params_t *previous,
                               bool has_previous, bw_random_rng_t *rng,
                               bw_pattern_params_t *out,
                               uint8_t *out_duration_s)
{
    memset(out, 0, sizeof(*out));
    out->motor_mask = p->motor_mask;
    out->flags = 0u;
    out->phase_deg = 0u;
    out->phase_spread_deg = 0u;
    out->ramp_ms = (uint16_t)BW_PATTERN_RANDOM_SEGMENT_RAMP_MS;

    *out_duration_s = (uint8_t)rng_inclusive(rng, p->duration_min_s,
                                             p->duration_max_s);

    uint8_t previous_kind =
        (has_previous && previous != NULL) ? previous->kind : 0u;
    uint8_t kind = 0u;
    if (!pick_enabled_kind(p->kind_mask, has_previous, previous_kind, rng,
                           &kind)) {
        kind = (uint8_t)BW_PATTERN_KIND_GATE;
    }
    out->kind = kind;
    out->waveform = pick_waveform(p->waveform_mask, rng);
    out->amplitude_pct = (uint8_t)(
        rng_inclusive(rng, p->amplitude_min_pct / BW_PATTERN_RANDOM_PCT_STEP,
                      p->amplitude_max_pct / BW_PATTERN_RANDOM_PCT_STEP) *
        BW_PATTERN_RANDOM_PCT_STEP);

    uint32_t previous_freq10 = 0u;
    bool has_previous_freq = false;
    if (has_previous && previous != NULL &&
        previous->frequency_a_hz >= BW_FREQ_MIN_HZ &&
        (previous->frequency_a_hz % 10u) == 0u) {
        previous_freq10 = previous->frequency_a_hz / 10u;
        if (previous_freq10 >= p->frequency_min_10hz &&
            previous_freq10 <= p->frequency_max_10hz) {
            has_previous_freq = true;
        }
    }
    uint32_t freq_a10 = grid_pick_excluding(
        rng, p->frequency_min_10hz, p->frequency_max_10hz, previous_freq10,
        has_previous_freq);
    out->frequency_a_hz = (uint16_t)(freq_a10 * 10u);

    switch (kind) {
    case BW_PATTERN_KIND_GATE: {
        uint32_t rate_min = p->rate_min_half_hz;
        if (rate_min < BW_PATTERN_RANDOM_GATE_RATE_MIN_HALF_HZ) {
            rate_min = BW_PATTERN_RANDOM_GATE_RATE_MIN_HALF_HZ;
        }
        uint32_t half_hz = rng_inclusive(rng, rate_min, p->rate_max_half_hz);
        out->rate_mhz = (uint16_t)(half_hz * 500u);
        out->duty_pct = (uint8_t)(
            rng_inclusive(rng, p->duty_min_pct / BW_PATTERN_RANDOM_PCT_STEP,
                          p->duty_max_pct / BW_PATTERN_RANDOM_PCT_STEP) *
            BW_PATTERN_RANDOM_PCT_STEP);
        uint32_t attack_units = rng_inclusive(
            rng, BW_PATTERN_RANDOM_GATE_ATTACK_MIN_MS / BW_PATTERN_RANDOM_PCT_STEP,
            BW_PATTERN_RANDOM_GATE_ATTACK_MAX_MS / BW_PATTERN_RANDOM_PCT_STEP);
        out->attack_ms =
            (uint16_t)(attack_units * BW_PATTERN_RANDOM_PCT_STEP);
        break;
    }
    case BW_PATTERN_KIND_PING: {
        uint32_t half_hz =
            rng_inclusive(rng, p->rate_min_half_hz, p->rate_max_half_hz);
        out->rate_mhz = (uint16_t)(half_hz * 500u);
        uint32_t attack = BW_PATTERN_RANDOM_PING_ATTACK_MIN_MS +
                          rng_bounded(rng, 4u) * BW_PATTERN_RANDOM_PCT_STEP;
        uint32_t sustain = BW_PATTERN_RANDOM_PING_SUSTAIN_MIN_MS +
                           rng_bounded(rng, 15u) * BW_PATTERN_RANDOM_PCT_STEP;
        uint32_t decay = BW_PATTERN_RANDOM_PING_DECAY_MIN_MS +
                         rng_bounded(rng, 4u) * BW_PATTERN_RANDOM_PCT_STEP;
        bool double_tap = (rng_bounded(rng, 2u) != 0u);
        uint32_t period_samples =
            (BW_SAMPLE_RATE_HZ * 1000u) / out->rate_mhz;
        uint32_t trigger = double_tap ? (period_samples / 2u) : period_samples;
        while ((attack + sustain + decay) * SAMPLES_PER_MS > trigger) {
            if (sustain > BW_PATTERN_RANDOM_PING_SUSTAIN_MIN_MS) {
                sustain -= BW_PATTERN_RANDOM_PCT_STEP;
            } else if (attack > BW_PATTERN_RANDOM_PING_ATTACK_MIN_MS) {
                attack -= BW_PATTERN_RANDOM_PCT_STEP;
            } else if (decay > BW_PATTERN_RANDOM_PING_DECAY_MIN_MS) {
                decay -= BW_PATTERN_RANDOM_PCT_STEP;
            } else {
                double_tap = false;
                trigger = period_samples;
                break;
            }
        }
        if (double_tap &&
            (attack + sustain + decay) * SAMPLES_PER_MS > period_samples / 2u) {
            double_tap = false;
        }
        out->flags = double_tap ? BW_PATTERN_FLAG_DOUBLE_TAP : 0u;
        out->attack_ms = (uint16_t)attack;
        out->sustain_ms = (uint16_t)sustain;
        out->decay_ms = (uint16_t)decay;
        break;
    }
    case BW_PATTERN_KIND_SWELL: {
        uint32_t half_hz =
            rng_inclusive(rng, p->rate_min_half_hz, p->rate_max_half_hz);
        out->rate_mhz = (uint16_t)(half_hz * 500u);
        out->depth_pct = (uint8_t)(
            rng_inclusive(rng, p->depth_min_pct / BW_PATTERN_RANDOM_PCT_STEP,
                          p->depth_max_pct / BW_PATTERN_RANDOM_PCT_STEP) *
            BW_PATTERN_RANDOM_PCT_STEP);
        out->envelope_shape = pick_envelope(p->envelope_mask, rng);
        break;
    }
    case BW_PATTERN_KIND_BEAT: {
        uint32_t freq_b10 = grid_pick_excluding(
            rng, p->frequency_min_10hz, p->frequency_max_10hz, freq_a10,
            true);
        out->frequency_b_hz = (uint16_t)(freq_b10 * 10u);
        break;
    }
    default:
        break;
    }
}

bool bw_random_generate_segment(const bw_random_params_t *params,
                                const bw_pattern_params_t *previous,
                                bool has_previous, bw_random_rng_t *rng,
                                bw_pattern_params_t *out_params,
                                uint8_t *out_duration_s)
{
    if (params == NULL || rng == NULL || out_params == NULL ||
        out_duration_s == NULL) {
        return false;
    }
    bw_random_params_t normalized = *params;
    if (!bw_random_normalize_params(&normalized)) {
        return false;
    }

    bw_pattern_params_t candidate = {0};
    uint8_t duration_s = 0u;
    for (uint8_t attempt = 0u; attempt < RANDOM_ATTEMPTS; attempt++) {
        generate_candidate(&normalized, previous, has_previous, rng,
                           &candidate, &duration_s);
        if (!has_previous || previous == NULL ||
            !params_equal(&candidate, previous)) {
            break;
        }
    }
    if (!bw_pattern_normalize_params(&candidate)) {
        return false;
    }
    *out_params = candidate;
    *out_duration_s = duration_s;
    return true;
}
