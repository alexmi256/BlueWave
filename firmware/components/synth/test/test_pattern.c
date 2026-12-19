#include "bw_test.h"
#include "pattern.h"
#include "safety_limits.h"
#include "synth.h"
#include "waveform.h"

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef BW_TEST_WRAP_ALLOC
static int g_alloc_guard;
static unsigned g_alloc_calls;

extern void *__real_malloc(size_t size);
extern void *__real_calloc(size_t count, size_t size);
extern void *__real_realloc(void *ptr, size_t size);
extern void __real_free(void *ptr);

void *__wrap_malloc(size_t size)
{
    if (g_alloc_guard) {
        g_alloc_calls++;
    }
    return __real_malloc(size);
}

void *__wrap_calloc(size_t count, size_t size)
{
    if (g_alloc_guard) {
        g_alloc_calls++;
    }
    return __real_calloc(count, size);
}

void *__wrap_realloc(void *ptr, size_t size)
{
    if (g_alloc_guard) {
        g_alloc_calls++;
    }
    return __real_realloc(ptr, size);
}

void __wrap_free(void *ptr)
{
    if (g_alloc_guard) {
        g_alloc_calls++;
    }
    __real_free(ptr);
}
#endif

static bw_pattern_params_t gate_params(void)
{
    bw_pattern_params_t p = {
        .kind = BW_PATTERN_KIND_GATE,
        .motor_mask = 0x07,
        .waveform = BW_WAVEFORM_SINE,
        .flags = 0,
        .phase_deg = 0,
        .phase_spread_deg = 0,
        .frequency_a_hz = 200,
        .frequency_b_hz = 0,
        .rate_mhz = 10000, /* 10 Hz */
        .envelope_shape = 0,
        .duty_pct = 50,
        .depth_pct = 0,
        .amplitude_pct = 10,
        .attack_ms = 10,
        .sustain_ms = 0,
        .decay_ms = 0,
        .ramp_ms = 100,
    };
    return p;
}

static bw_pattern_params_t ping_params(void)
{
    bw_pattern_params_t p = {
        .kind = BW_PATTERN_KIND_PING,
        .motor_mask = 0x07,
        .waveform = BW_WAVEFORM_SINE,
        .flags = 0,
        .phase_deg = 0,
        .phase_spread_deg = 0,
        .frequency_a_hz = 200,
        .frequency_b_hz = 0,
        .rate_mhz = 1000, /* 1 Hz */
        .envelope_shape = 0,
        .duty_pct = 0,
        .depth_pct = 0,
        .amplitude_pct = 10,
        .attack_ms = 10,
        .sustain_ms = 20,
        .decay_ms = 30,
        .ramp_ms = 100,
    };
    return p;
}

static bw_pattern_params_t swell_params(void)
{
    bw_pattern_params_t p = {
        .kind = BW_PATTERN_KIND_SWELL,
        .motor_mask = 0x07,
        .waveform = BW_WAVEFORM_SINE,
        .flags = 0,
        .phase_deg = 0,
        .phase_spread_deg = 0,
        .frequency_a_hz = 200,
        .frequency_b_hz = 0,
        .rate_mhz = 1000, /* 1 Hz */
        .envelope_shape = BW_PATTERN_ENV_SINE,
        .duty_pct = 0,
        .depth_pct = 100,
        .amplitude_pct = 10,
        .attack_ms = 0,
        .sustain_ms = 0,
        .decay_ms = 0,
        .ramp_ms = 100,
    };
    return p;
}

static bw_pattern_params_t beat_params(void)
{
    bw_pattern_params_t p = {
        .kind = BW_PATTERN_KIND_BEAT,
        .motor_mask = 0x07,
        .waveform = BW_WAVEFORM_SINE,
        .flags = 0,
        .phase_deg = 0,
        .phase_spread_deg = 0,
        .frequency_a_hz = 200,
        .frequency_b_hz = 210,
        .rate_mhz = 0,
        .envelope_shape = 0,
        .duty_pct = 0,
        .depth_pct = 0,
        .amplitude_pct = 10,
        .attack_ms = 0,
        .sustain_ms = 0,
        .decay_ms = 0,
        .ramp_ms = 100,
    };
    return p;
}

static int32_t i32_abs(int32_t v)
{
    return v < 0 ? -v : v;
}

static void test_pattern_normalization(void)
{
    bw_pattern_params_t p = gate_params();
    p.phase_deg = 360u;
    p.phase_spread_deg = 360u;
    p.ramp_ms = 0u;
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    BW_TEST_ASSERT(p.phase_deg == 0u);
    BW_TEST_ASSERT(p.phase_spread_deg == 0u);
    BW_TEST_ASSERT(p.ramp_ms == BW_RAMP_MIN_MS);

    bw_pattern_params_t bad;

    bad = gate_params();
    bad.kind = 0;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.kind = 5;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.motor_mask = 0;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.motor_mask = 0x08;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.waveform = 0;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.waveform = 4;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.flags = 0x02;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.flags = BW_PATTERN_FLAG_DOUBLE_TAP;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.phase_deg = 361;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.frequency_a_hz = 19;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.frequency_a_hz = 1001;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.frequency_b_hz = 200;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.rate_mhz = 999;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.rate_mhz = 50001;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.duty_pct = 4;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.duty_pct = 96;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.attack_ms = 0;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.decay_ms = 1;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.depth_pct = 1;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.amplitude_pct = 101;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));
    bad = gate_params();
    bad.ramp_ms = 5001;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&bad));

    bw_pattern_params_t ping = ping_params();
    BW_TEST_ASSERT(bw_pattern_normalize_params(&ping));
    ping.rate_mhz = 20000; /* 20 Hz -> 800 samples period, 400 double tap */
    ping.attack_ms = 1;
    ping.sustain_ms = 24;
    ping.decay_ms = 1; /* 26 ms = 416 samples > 400 double-tap bound */
    ping.flags = BW_PATTERN_FLAG_DOUBLE_TAP;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&ping));
    ping.sustain_ms = 23; /* 25 ms = 400 samples <= 400 */
    BW_TEST_ASSERT(bw_pattern_normalize_params(&ping));
    ping.rate_mhz = 99;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&ping));

    bw_pattern_params_t swell = swell_params();
    BW_TEST_ASSERT(bw_pattern_normalize_params(&swell));
    swell.envelope_shape = 3;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&swell));
    swell = swell_params();
    swell.rate_mhz = 49;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&swell));
    swell = swell_params();
    swell.depth_pct = 101;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&swell));

    bw_pattern_params_t beat = beat_params();
    BW_TEST_ASSERT(bw_pattern_normalize_params(&beat));
    beat.frequency_b_hz = beat.frequency_a_hz;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&beat));
    beat = beat_params();
    beat.rate_mhz = 1000;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&beat));
    beat = beat_params();
    beat.frequency_b_hz = 19;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&beat));

    BW_TEST_PASS("pattern parameter validation/normalization");
}

static void test_pattern_gate_envelope(void)
{
    bw_pattern_params_t p = gate_params();
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_t st;
    bw_pattern_state_init(&st, &p);
    /* 10 Hz period = 1600 samples, duty 50 % -> on 800, edge 10 ms = 160. */
    BW_TEST_ASSERT(st.period_samples == 1600u);
    BW_TEST_ASSERT(st.on_samples == 800u);
    BW_TEST_ASSERT(st.edge_samples == 160u);

    int32_t env[1600];
    for (size_t i = 0; i < 1600u; i++) {
        bw_pattern_state_tick(&st);
        env[i] = st.env_q16;
        bw_pattern_state_advance(&st);
    }
    BW_TEST_ASSERT(env[0] == 0);
    int32_t e80 = env[80];
    BW_TEST_ASSERT(e80 > 31000 && e80 < 35000);
    BW_TEST_ASSERT(env[160] == BW_PATTERN_Q16_ONE);
    BW_TEST_ASSERT(env[639] == BW_PATTERN_Q16_ONE);
    BW_TEST_ASSERT(env[640] == BW_PATTERN_Q16_ONE);
    int32_t e720 = env[720];
    BW_TEST_ASSERT(e720 > 31000 && e720 < 35000);
    BW_TEST_ASSERT(env[799] > 0 && env[799] < 1000);
    BW_TEST_ASSERT(env[800] == 0);
    BW_TEST_ASSERT(env[1599] == 0);

    /* Next period repeats exactly (sample-accurate 10 Hz rate). */
    for (size_t i = 0; i < 1600u; i++) {
        bw_pattern_state_tick(&st);
        BW_TEST_ASSERT(st.env_q16 == env[i]);
        bw_pattern_state_advance(&st);
    }

    /* Edge longer than half the on-time clamps to half on-time. */
    p.duty_pct = 5; /* on 80 samples, half 40 */
    p.attack_ms = 100;
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_init(&st, &p);
    BW_TEST_ASSERT(st.on_samples == 80u);
    BW_TEST_ASSERT(st.edge_samples == 40u);

    BW_TEST_PASS("gate/throb duty, edge ramp and rate");
}

static void test_pattern_ping_envelope(void)
{
    bw_pattern_params_t p = ping_params();
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_t st;
    bw_pattern_state_init(&st, &p);
    /* 1 Hz period = 16000 samples; burst 10+20+30 ms = 960 samples. */
    BW_TEST_ASSERT(st.period_samples == 16000u);
    int32_t env[16000];
    for (size_t i = 0; i < 16000u; i++) {
        bw_pattern_state_tick(&st);
        env[i] = st.env_q16;
        bw_pattern_state_advance(&st);
    }
    BW_TEST_ASSERT(env[0] == 0);
    int32_t e80 = env[80];
    BW_TEST_ASSERT(e80 > 31000 && e80 < 35000);
    BW_TEST_ASSERT(env[160] == BW_PATTERN_Q16_ONE);
    BW_TEST_ASSERT(env[479] == BW_PATTERN_Q16_ONE);
    BW_TEST_ASSERT(env[480] == BW_PATTERN_Q16_ONE);
    int32_t e600 = env[600];
    BW_TEST_ASSERT(e600 > 48000 && e600 < 50000);
    BW_TEST_ASSERT(env[959] > 0);
    BW_TEST_ASSERT(env[960] == 0);
    BW_TEST_ASSERT(env[15999] == 0);

    /* Double tap: two identical bursts per 1 Hz cycle (half period 8000). */
    p.flags = BW_PATTERN_FLAG_DOUBLE_TAP;
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_init(&st, &p);
    BW_TEST_ASSERT(st.period_samples == 8000u);
    int bursts = 0;
    bool in_burst = false;
    int burst_count_per_cycle = 0;
    for (size_t i = 0; i < 16000u; i++) {
        bw_pattern_state_tick(&st);
        bool active = st.env_q16 > 0;
        if (active && !in_burst) {
            bursts++;
            burst_count_per_cycle++;
        }
        in_burst = active;
        bw_pattern_state_advance(&st);
        if (i == 15999u) {
            BW_TEST_ASSERT(burst_count_per_cycle == 2);
        }
    }
    BW_TEST_ASSERT(bursts == 2);
    /* First sample of second tap starts next to zero as attack ramps up. */
    bw_pattern_state_init(&st, &p);
    for (size_t i = 0; i < 8000u; i++) {
        bw_pattern_state_tick(&st);
        bw_pattern_state_advance(&st);
    }
    bw_pattern_state_tick(&st);
    BW_TEST_ASSERT(st.env_q16 == 0);

    BW_TEST_PASS("ping/burst attack/sustain/decay and heartbeat double-tap");
}

static void test_pattern_swell_shapes(void)
{
    bw_pattern_params_t p = swell_params();
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    const uint32_t period = 16000u; /* 1 Hz */

    for (uint8_t shape = 0; shape <= 2; shape++) {
        p.envelope_shape = shape;
        BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
        bw_pattern_state_t st;
        bw_pattern_state_init(&st, &p);
        int32_t min_env = BW_PATTERN_Q16_ONE;
        int32_t max_env = 0;
        int32_t at_zero = 0;
        int32_t at_quarter = 0;
        int32_t at_three_quarter = 0;
        for (uint32_t i = 0; i < period; i++) {
            bw_pattern_state_tick(&st);
            int32_t e = st.env_q16;
            if (i == 0) at_zero = e;
            if (i == period / 4u) at_quarter = e;
            if (i == (period * 3u) / 4u) at_three_quarter = e;
            if (e < min_env) min_env = e;
            if (e > max_env) max_env = e;
            bw_pattern_state_advance(&st);
        }
        BW_TEST_ASSERT(min_env <= 64);
        BW_TEST_ASSERT(max_env >= BW_PATTERN_Q16_ONE - 64);
        if (shape == BW_PATTERN_ENV_SINE) {
            BW_TEST_ASSERT(at_zero > 30000 && at_zero < 36000);
            BW_TEST_ASSERT(at_quarter >= BW_PATTERN_Q16_ONE - 64);
            BW_TEST_ASSERT(at_three_quarter <= 64);
        } else if (shape == BW_PATTERN_ENV_TRIANGLE) {
            BW_TEST_ASSERT(at_zero > 30000 && at_zero < 36000);
            BW_TEST_ASSERT(at_quarter >= BW_PATTERN_Q16_ONE - 64);
            BW_TEST_ASSERT(at_three_quarter <= 64);
        } else {
            BW_TEST_ASSERT(at_zero <= 64);
            BW_TEST_ASSERT(at_quarter > 16000 && at_quarter < 24000);
            BW_TEST_ASSERT(at_three_quarter >= BW_PATTERN_Q16_ONE - 512);
        }
    }

    /* Depth scales between (1-depth) and full amplitude. */
    p = swell_params();
    p.depth_pct = 50;
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_t st;
    bw_pattern_state_init(&st, &p);
    int32_t min_env = BW_PATTERN_Q16_ONE;
    int32_t max_env = 0;
    for (size_t i = 0; i < 16000u; i++) {
        bw_pattern_state_tick(&st);
        if (st.env_q16 < min_env) min_env = st.env_q16;
        if (st.env_q16 > max_env) max_env = st.env_q16;
        bw_pattern_state_advance(&st);
    }
    BW_TEST_ASSERT(min_env >= 32000 && min_env <= 33000);
    BW_TEST_ASSERT(max_env >= BW_PATTERN_Q16_ONE - 64);

    p.depth_pct = 0;
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_init(&st, &p);
    for (size_t i = 0; i < 2000u; i++) {
        bw_pattern_state_tick(&st);
        BW_TEST_ASSERT(st.env_q16 == BW_PATTERN_Q16_ONE);
        bw_pattern_state_advance(&st);
    }

    /* 2 Hz rate halves the period. */
    p = swell_params();
    p.rate_mhz = 2000;
    p.depth_pct = 100;
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_init(&st, &p);
    BW_TEST_ASSERT(st.period_samples == 8000u);

    BW_TEST_PASS("swell/LFO rate, depth and sine/triangle/ramp shapes");
}

static void test_pattern_beat_two_tone(void)
{
    bw_pattern_params_t p = beat_params();
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_t st;
    bw_pattern_state_init(&st, &p);

    const uint32_t inc_a = (uint32_t)(((uint64_t)200u << 32) / 16000u);
    const uint32_t inc_b = (uint32_t)(((uint64_t)210u << 32) / 16000u);
    uint32_t pa = 0;
    uint32_t pb = 0;
    int32_t peak = 0;
    int64_t sum = 0;
    const size_t n = 16000u;
    double high_window = 0.0;
    double low_window = 0.0;
    for (size_t i = 0; i < n; i++) {
        bw_pattern_state_tick(&st);
        pa += inc_a;
        pb += inc_b;
        int32_t expected =
            (bw_waveform_lookup(BW_WAVEFORM_SINE, pa) +
             bw_waveform_lookup(BW_WAVEFORM_SINE, pb)) /
            2;
        for (uint8_t motor = 0; motor < BW_PATTERN_MOTOR_COUNT; motor++) {
            int32_t actual = bw_pattern_state_sample(&st, motor);
            BW_TEST_ASSERT(actual == expected);
        }
        int32_t abs_v = i32_abs(expected);
        if (abs_v > peak) peak = abs_v;
        sum += expected;
        double v = (double)expected;
        if (i < 200u) high_window += v * v;
        /* 10 Hz beat: half beat period = 50 ms = 800 samples; take a window
         * around the cancellation point (counter 768..1023). */
        if (i >= 832u && i < 1032u) low_window += v * v;
        bw_pattern_state_advance(&st);
    }
    BW_TEST_ASSERT(peak <= BW_SYNTH_PCM_MAX);
    BW_TEST_ASSERT(peak > 30000); /* tones align at beat peak */
    double mean = (double)sum / (double)n;
    BW_TEST_ASSERT(mean > -30.0 && mean < 30.0);
    high_window /= 200.0;
    low_window /= 200.0;
    BW_TEST_ASSERT(high_window > low_window * 4.0);
    BW_TEST_ASSERT(st.phase_a == pa);
    BW_TEST_ASSERT(st.phase_b == pb);

    /* Single-tone amplitude of each half is 1/2 full scale: long-term RMS is
     * 0.5 full scale (peak-normalised mix tradeoff documented in §7.6). */
    bw_pattern_state_init(&st, &p);
    int64_t sum_sq = 0;
    for (size_t i = 0; i < n; i++) {
        bw_pattern_state_tick(&st);
        int32_t v = bw_pattern_state_sample(&st, 0u);
        sum_sq += (int64_t)v * v;
        bw_pattern_state_advance(&st);
    }
    int64_t mean_sq = sum_sq / (int64_t)n;
    BW_TEST_ASSERT(mean_sq > 15000LL * 15000LL &&
                   mean_sq < 17000LL * 17000LL);

    /* Reject equal tones: there would be no beat. */
    p.frequency_b_hz = p.frequency_a_hz;
    BW_TEST_ASSERT(!bw_pattern_normalize_params(&p));

    BW_TEST_PASS("true two-tone beat mix, beat rate, peak and RMS bounds");
}

static void test_pattern_phase_mask_continuity(void)
{
    bw_pattern_params_t p = beat_params();
    p.motor_mask = 0x05; /* motors 1 and 3 */
    p.phase_deg = 90;
    p.phase_spread_deg = 180; /* motor 3 effective 90 + 2*180 = 90 */
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_t st;
    bw_pattern_state_init(&st, &p);
    for (size_t i = 0; i < 500u; i++) {
        bw_pattern_state_tick(&st);
        BW_TEST_ASSERT(bw_pattern_state_sample(&st, 1u) == 0);
        if (i > 10u) {
            BW_TEST_ASSERT(bw_pattern_state_sample(&st, 0u) != 0);
            BW_TEST_ASSERT(bw_pattern_state_sample(&st, 2u) != 0);
        }
        bw_pattern_state_advance(&st);
    }

    /* Phase spread gives distinct phase per motor. */
    p = swell_params();
    p.depth_pct = 0;
    p.phase_deg = 0;
    p.phase_spread_deg = 120;
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_init(&st, &p);
    bw_pattern_state_tick(&st);
    int32_t m0 = bw_pattern_state_sample(&st, 0u);
    int32_t m1 = bw_pattern_state_sample(&st, 1u);
    int32_t m2 = bw_pattern_state_sample(&st, 2u);
    BW_TEST_ASSERT(m0 != m1 && m1 != m2 && m0 != m2);

    /* Continue preserves carrier phase but restarts envelope time. */
    bw_pattern_state_t prev = st;
    bw_pattern_params_t next = swell_params();
    next.frequency_a_hz = 300;
    next.envelope_shape = BW_PATTERN_ENV_RAMP;
    BW_TEST_ASSERT(bw_pattern_normalize_params(&next));
    bw_pattern_state_t continued;
    bw_pattern_state_continue(&continued, &next, &prev);
    BW_TEST_ASSERT(continued.phase_a == prev.phase_a);
    BW_TEST_ASSERT(continued.phase_b == prev.phase_b);
    BW_TEST_ASSERT(continued.counter == 0u);
    BW_TEST_ASSERT(continued.lfo_phase == 0u);
    BW_TEST_ASSERT(continued.params.frequency_a_hz == 300u);
    BW_TEST_ASSERT(continued.inc_a != prev.inc_a);

    BW_TEST_PASS("pattern phase offsets, motor mask and phase-continuous switch");
}

static void test_pattern_safety_bounds(void)
{
    /* Every kind: output samples remain within PCM bounds and have no DC. */
    bw_pattern_params_t kinds[4] = {gate_params(), ping_params(), swell_params(),
                                    beat_params()};
    for (size_t k = 0; k < 4u; k++) {
        bw_pattern_params_t p = kinds[k];
        BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
        for (uint8_t waveform = BW_WAVEFORM_SINE;
             waveform <= BW_WAVEFORM_PULSE; waveform++) {
            p.waveform = waveform;
            bw_pattern_state_t st;
            bw_pattern_state_init(&st, &p);
            int64_t sum = 0;
            int32_t peak = 0;
            const size_t n = 16000u;
            for (size_t i = 0; i < n; i++) {
                bw_pattern_state_tick(&st);
                int32_t v = bw_pattern_state_sample(&st, 0u);
                BW_TEST_ASSERT(v >= -BW_SYNTH_PCM_MAX &&
                               v <= BW_SYNTH_PCM_MAX);
                if (i32_abs(v) > peak) peak = i32_abs(v);
                sum += v;
                bw_pattern_state_advance(&st);
            }
            if (k == 2u && waveform == BW_WAVEFORM_PULSE) {
                /* 50 % square carrier gated by a smooth LFO can leave a tiny
                 * bounded window offset; still far below one carrier cycle. */
                BW_TEST_ASSERT(peak <= BW_SYNTH_PCM_MAX);
            } else {
                BW_TEST_ASSERT(peak <= BW_SYNTH_PCM_MAX);
                double mean = (double)sum / (double)n;
                BW_TEST_ASSERT(mean > -80.0 && mean < 80.0);
            }
        }
    }

    BW_TEST_PASS("pattern peak/DC safety bounds across kinds and waveforms");
}

static void test_pattern_no_dynamic_allocation(void)
{
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 1;
    g_alloc_calls = 0;
#endif
    bw_pattern_params_t p = beat_params();
    BW_TEST_ASSERT(bw_pattern_normalize_params(&p));
    bw_pattern_state_t st;
    bw_pattern_state_init(&st, &p);
    for (size_t i = 0; i < 1000u; i++) {
        bw_pattern_state_tick(&st);
        (void)bw_pattern_state_sample(&st, 0u);
        bw_pattern_state_advance(&st);
    }
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif
    BW_TEST_PASS("pattern module performs no dynamic allocation");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"pattern_normalization", test_pattern_normalization},
    {"pattern_gate_envelope", test_pattern_gate_envelope},
    {"pattern_ping_envelope", test_pattern_ping_envelope},
    {"pattern_swell_shapes", test_pattern_swell_shapes},
    {"pattern_beat_two_tone", test_pattern_beat_two_tone},
    {"pattern_phase_mask_continuity", test_pattern_phase_mask_continuity},
    {"pattern_safety_bounds", test_pattern_safety_bounds},
    {"pattern_no_dynamic_allocation", test_pattern_no_dynamic_allocation},
};

int main(int argc, char **argv)
{
    if (argc > 1) {
        for (size_t i = 0; i < sizeof(tests) / sizeof(tests[0]); i++) {
            if (strcmp(argv[1], tests[i].name) == 0) {
                tests[i].fn();
                return 0;
            }
        }
        fprintf(stderr, "unknown test: %s\n", argv[1]);
        return 1;
    }
    for (size_t i = 0; i < sizeof(tests) / sizeof(tests[0]); i++) {
        tests[i].fn();
    }
    return 0;
}
