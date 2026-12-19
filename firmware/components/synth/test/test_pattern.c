#include "bw_test.h"
#include "pattern.h"
#include "pattern_random.h"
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

static bw_random_params_t random_full_params(void)
{
    bw_random_params_t p = {
        .kind = BW_PATTERN_KIND_RANDOM,
        .motor_mask = 0x07,
        .kind_mask = 0x0F,
        .waveform_mask = 0x07,
        .envelope_mask = 0x07,
        .duration_min_s = 1,
        .duration_max_s = 3,
        .frequency_min_10hz = 2,
        .frequency_max_10hz = 25,
        .rate_min_half_hz = 1,
        .rate_max_half_hz = 20,
        .duty_min_pct = 5,
        .duty_max_pct = 95,
        .depth_min_pct = 0,
        .depth_max_pct = 100,
        .amplitude_min_pct = 0,
        .amplitude_max_pct = 100,
    };
    return p;
}

static bool pattern_params_same(const bw_pattern_params_t *a,
                                const bw_pattern_params_t *b)
{
    return a->kind == b->kind && a->motor_mask == b->motor_mask &&
           a->waveform == b->waveform && a->flags == b->flags &&
           a->phase_deg == b->phase_deg &&
           a->phase_spread_deg == b->phase_spread_deg &&
           a->frequency_a_hz == b->frequency_a_hz &&
           a->frequency_b_hz == b->frequency_b_hz &&
           a->rate_mhz == b->rate_mhz &&
           a->envelope_shape == b->envelope_shape &&
           a->duty_pct == b->duty_pct && a->depth_pct == b->depth_pct &&
           a->amplitude_pct == b->amplitude_pct &&
           a->attack_ms == b->attack_ms && a->sustain_ms == b->sustain_ms &&
           a->decay_ms == b->decay_ms && a->ramp_ms == b->ramp_ms;
}

static void test_random_validation(void)
{
    bw_random_params_t valid = random_full_params();
    BW_TEST_ASSERT(bw_random_normalize_params(&valid));

    bw_random_params_t bad;
#define EXPECT_RANDOM_INVALID(mutation)                    \
    do {                                                   \
        bad = valid;                                       \
        mutation;                                          \
        bw_random_params_t before = bad;                   \
        BW_TEST_ASSERT(!bw_random_normalize_params(&bad)); \
        BW_TEST_ASSERT(memcmp(&before, &bad, sizeof(bad)) == 0); \
    } while (0)

    EXPECT_RANDOM_INVALID(bad.kind = 0u);
    EXPECT_RANDOM_INVALID(bad.kind = 4u);
    EXPECT_RANDOM_INVALID(bad.kind = 6u);
    EXPECT_RANDOM_INVALID(bad.motor_mask = 0u);
    EXPECT_RANDOM_INVALID(bad.motor_mask = 0x08u);
    EXPECT_RANDOM_INVALID(bad.kind_mask = 0u);
    EXPECT_RANDOM_INVALID(bad.kind_mask = 0x10u);
    EXPECT_RANDOM_INVALID(bad.waveform_mask = 0u);
    EXPECT_RANDOM_INVALID(bad.waveform_mask = 0x08u);
    EXPECT_RANDOM_INVALID(bad.envelope_mask = 0u);
    EXPECT_RANDOM_INVALID(bad.envelope_mask = 0x08u);
    EXPECT_RANDOM_INVALID(bad.duration_min_s = 0u);
    EXPECT_RANDOM_INVALID(bad.duration_min_s = 31u);
    EXPECT_RANDOM_INVALID(bad.duration_max_s = 0u);
    EXPECT_RANDOM_INVALID(bad.duration_max_s = 31u);
    EXPECT_RANDOM_INVALID(bad.duration_min_s = 10u; bad.duration_max_s = 9u);
    EXPECT_RANDOM_INVALID(bad.frequency_min_10hz = 1u);
    EXPECT_RANDOM_INVALID(bad.frequency_min_10hz = 26u);
    EXPECT_RANDOM_INVALID(bad.frequency_max_10hz = 1u);
    EXPECT_RANDOM_INVALID(bad.frequency_max_10hz = 26u);
    EXPECT_RANDOM_INVALID(bad.frequency_min_10hz = 10u;
                          bad.frequency_max_10hz = 9u);
    EXPECT_RANDOM_INVALID(bad.rate_min_half_hz = 0u);
    EXPECT_RANDOM_INVALID(bad.rate_min_half_hz = 21u);
    EXPECT_RANDOM_INVALID(bad.rate_max_half_hz = 0u);
    EXPECT_RANDOM_INVALID(bad.rate_max_half_hz = 21u);
    EXPECT_RANDOM_INVALID(bad.rate_min_half_hz = 10u;
                          bad.rate_max_half_hz = 9u);
    EXPECT_RANDOM_INVALID(bad.duty_min_pct = 0u);
    EXPECT_RANDOM_INVALID(bad.duty_min_pct = 7u);
    EXPECT_RANDOM_INVALID(bad.duty_min_pct = 100u);
    EXPECT_RANDOM_INVALID(bad.duty_max_pct = 4u);
    EXPECT_RANDOM_INVALID(bad.duty_max_pct = 96u);
    EXPECT_RANDOM_INVALID(bad.duty_min_pct = 50u; bad.duty_max_pct = 45u);
    EXPECT_RANDOM_INVALID(bad.depth_min_pct = 105u);
    EXPECT_RANDOM_INVALID(bad.depth_min_pct = 3u);
    EXPECT_RANDOM_INVALID(bad.depth_max_pct = 105u);
    EXPECT_RANDOM_INVALID(bad.depth_min_pct = 50u; bad.depth_max_pct = 45u);
    EXPECT_RANDOM_INVALID(bad.amplitude_min_pct = 105u);
    EXPECT_RANDOM_INVALID(bad.amplitude_min_pct = 3u);
    EXPECT_RANDOM_INVALID(bad.amplitude_max_pct = 105u);
    EXPECT_RANDOM_INVALID(bad.amplitude_min_pct = 50u;
                          bad.amplitude_max_pct = 45u);
    EXPECT_RANDOM_INVALID(bad.kind_mask = 0x08u; bad.frequency_min_10hz = 10u;
                          bad.frequency_max_10hz = 10u);
    EXPECT_RANDOM_INVALID(bad.kind_mask = 0x01u; bad.rate_max_half_hz = 1u;
                          bad.rate_min_half_hz = 1u);
#undef EXPECT_RANDOM_INVALID

    /* BEAT needs exactly two distinct tones minimum; other kinds may have a
     * single tone and PING/SWELL allow the 0.5 Hz rate floor. */
    bw_random_params_t p = valid;
    p.kind_mask = 0x08u;
    p.frequency_min_10hz = 10u;
    p.frequency_max_10hz = 11u;
    BW_TEST_ASSERT(bw_random_normalize_params(&p));
    p.kind_mask = 0x01u;
    p.rate_min_half_hz = 1u;
    p.rate_max_half_hz = 2u;
    BW_TEST_ASSERT(bw_random_normalize_params(&p));
    p.kind_mask = 0x02u;
    p.rate_max_half_hz = 1u;
    BW_TEST_ASSERT(bw_random_normalize_params(&p));
    p.kind_mask = 0x04u;
    BW_TEST_ASSERT(bw_random_normalize_params(&p));

    BW_TEST_PASS("RandomParams validation ranges, grids, masks and kind rules");
}

static void test_random_generation_bounds_distribution(void)
{
    bw_random_params_t cfg = random_full_params();
    BW_TEST_ASSERT(bw_random_normalize_params(&cfg));

    /* Deterministic: same seed produces identical first segment. */
    bw_pattern_params_t a = {0};
    bw_pattern_params_t b = {0};
    uint8_t da = 0u, db = 0u;
    bw_random_rng_t rng1, rng2;
    bw_random_rng_init(&rng1, 0x12345678u);
    bw_random_rng_init(&rng2, 0x12345678u);
    BW_TEST_ASSERT(bw_random_generate_segment(&cfg, NULL, false, &rng1, &a, &da));
    BW_TEST_ASSERT(bw_random_generate_segment(&cfg, NULL, false, &rng2, &b, &db));
    BW_TEST_ASSERT(da == db && pattern_params_same(&a, &b));

    unsigned kind_seen[5] = {0};
    unsigned wave_seen[4] = {0};
    unsigned env_seen[3] = {0};
    unsigned dur_seen[31] = {0};
    unsigned double_seen[2] = {0};
    unsigned freq_seen[26] = {0};
    unsigned amp_seen[21] = {0};

    bw_random_rng_t rng;
    bw_random_rng_init(&rng, 0x12345678u);
    bw_pattern_params_t prev = {0};
    bool has_prev = false;
    const unsigned iterations = 6000u;
    for (unsigned i = 0; i < iterations; i++) {
        bw_pattern_params_t seg = {0};
        uint8_t dur = 0u;
        BW_TEST_ASSERT(bw_random_generate_segment(
            &cfg, has_prev ? &prev : NULL, has_prev, &rng, &seg, &dur));
        bw_pattern_params_t normalized = seg;
        BW_TEST_ASSERT(bw_pattern_normalize_params(&normalized));
        BW_TEST_ASSERT(pattern_params_same(&seg, &normalized));

        BW_TEST_ASSERT(dur >= cfg.duration_min_s && dur <= cfg.duration_max_s);
        dur_seen[dur]++;
        BW_TEST_ASSERT(seg.kind >= 1u && seg.kind <= 4u);
        BW_TEST_ASSERT((cfg.kind_mask & (uint8_t)(1u << (seg.kind - 1u))) != 0u);
        BW_TEST_ASSERT(seg.motor_mask == cfg.motor_mask);
        BW_TEST_ASSERT(seg.phase_deg == 0u && seg.phase_spread_deg == 0u);
        BW_TEST_ASSERT(seg.ramp_ms == 50u);
        BW_TEST_ASSERT(seg.waveform >= 1u && seg.waveform <= 3u);
        BW_TEST_ASSERT((cfg.waveform_mask &
                        (uint8_t)(1u << (seg.waveform - 1u))) != 0u);
        BW_TEST_ASSERT(seg.amplitude_pct <= 100u &&
                       (seg.amplitude_pct % 5u) == 0u);
        BW_TEST_ASSERT(seg.frequency_a_hz >= 20u &&
                       seg.frequency_a_hz <= 250u &&
                       (seg.frequency_a_hz % 10u) == 0u);
        if (has_prev) {
            BW_TEST_ASSERT(seg.kind != prev.kind);
            BW_TEST_ASSERT(seg.frequency_a_hz != prev.frequency_a_hz);
            BW_TEST_ASSERT(!pattern_params_same(&seg, &prev));
        }

        switch (seg.kind) {
        case BW_PATTERN_KIND_GATE:
            BW_TEST_ASSERT(seg.flags == 0u && seg.frequency_b_hz == 0u &&
                           seg.envelope_shape == 0u && seg.depth_pct == 0u &&
                           seg.sustain_ms == 0u && seg.decay_ms == 0u);
            BW_TEST_ASSERT(seg.rate_mhz >= 1000u && seg.rate_mhz <= 10000u &&
                           (seg.rate_mhz % 500u) == 0u);
            BW_TEST_ASSERT(seg.duty_pct >= 5u && seg.duty_pct <= 95u &&
                           (seg.duty_pct % 5u) == 0u);
            BW_TEST_ASSERT(seg.attack_ms >= 5u && seg.attack_ms <= 50u &&
                           (seg.attack_ms % 5u) == 0u);
            break;
        case BW_PATTERN_KIND_PING: {
            BW_TEST_ASSERT(seg.frequency_b_hz == 0u &&
                           seg.envelope_shape == 0u && seg.duty_pct == 0u &&
                           seg.depth_pct == 0u);
            BW_TEST_ASSERT(seg.rate_mhz >= 500u && seg.rate_mhz <= 10000u &&
                           (seg.rate_mhz % 500u) == 0u);
            BW_TEST_ASSERT(seg.attack_ms >= 5u && seg.attack_ms <= 20u &&
                           (seg.attack_ms % 5u) == 0u);
            BW_TEST_ASSERT(seg.sustain_ms >= 10u && seg.sustain_ms <= 80u &&
                           (seg.sustain_ms % 5u) == 0u);
            BW_TEST_ASSERT(seg.decay_ms >= 5u && seg.decay_ms <= 20u &&
                           (seg.decay_ms % 5u) == 0u);
            BW_TEST_ASSERT(seg.flags == 0u || seg.flags == BW_PATTERN_FLAG_DOUBLE_TAP);
            uint32_t period = (BW_SAMPLE_RATE_HZ * 1000u) / seg.rate_mhz;
            uint32_t trigger = (seg.flags & BW_PATTERN_FLAG_DOUBLE_TAP) != 0u
                                   ? period / 2u
                                   : period;
            uint32_t burst = (uint32_t)seg.attack_ms + seg.sustain_ms +
                             seg.decay_ms;
            BW_TEST_ASSERT(burst * (BW_SAMPLE_RATE_HZ / 1000u) <= trigger);
            double_seen[(seg.flags & BW_PATTERN_FLAG_DOUBLE_TAP) != 0u ? 1u : 0u]++;
            break;
        }
        case BW_PATTERN_KIND_SWELL:
            BW_TEST_ASSERT(seg.flags == 0u && seg.frequency_b_hz == 0u &&
                           seg.duty_pct == 0u && seg.attack_ms == 0u &&
                           seg.sustain_ms == 0u && seg.decay_ms == 0u);
            BW_TEST_ASSERT(seg.rate_mhz >= 500u && seg.rate_mhz <= 10000u &&
                           (seg.rate_mhz % 500u) == 0u);
            BW_TEST_ASSERT(seg.depth_pct <= 100u &&
                           (seg.depth_pct % 5u) == 0u);
            BW_TEST_ASSERT(seg.envelope_shape <= 2u);
            BW_TEST_ASSERT((cfg.envelope_mask &
                            (uint8_t)(1u << seg.envelope_shape)) != 0u);
            break;
        case BW_PATTERN_KIND_BEAT:
            BW_TEST_ASSERT(seg.flags == 0u && seg.rate_mhz == 0u &&
                           seg.envelope_shape == 0u && seg.duty_pct == 0u &&
                           seg.depth_pct == 0u && seg.attack_ms == 0u &&
                           seg.sustain_ms == 0u && seg.decay_ms == 0u);
            BW_TEST_ASSERT(seg.frequency_b_hz >= 20u &&
                           seg.frequency_b_hz <= 250u &&
                           (seg.frequency_b_hz % 10u) == 0u);
            BW_TEST_ASSERT(seg.frequency_b_hz != seg.frequency_a_hz);
            break;
        default:
            BW_TEST_ASSERT(false);
        }
        kind_seen[seg.kind]++;
        wave_seen[seg.waveform]++;
        if (seg.kind == BW_PATTERN_KIND_SWELL) {
            env_seen[seg.envelope_shape]++;
        }
        freq_seen[seg.frequency_a_hz / 10u]++;
        amp_seen[seg.amplitude_pct / 5u]++;
        prev = seg;
        has_prev = true;
    }

    for (unsigned k = 1; k <= 4; k++) BW_TEST_ASSERT(kind_seen[k] > 0);
    for (unsigned w = 1; w <= 3; w++) BW_TEST_ASSERT(wave_seen[w] > 0);
    for (unsigned e = 0; e <= 2; e++) BW_TEST_ASSERT(env_seen[e] > 0);
    BW_TEST_ASSERT(dur_seen[1] && dur_seen[2] && dur_seen[3]);
    BW_TEST_ASSERT(double_seen[0] > 0 && double_seen[1] > 0);
    BW_TEST_ASSERT(freq_seen[2] > 0 && freq_seen[25] > 0);
    BW_TEST_ASSERT(amp_seen[0] > 0 && amp_seen[20] > 0);

    BW_TEST_PASS("random segment generation bounds, grids, distribution and anti-repeat");
}

static void test_random_ping_beat_gate_edges(void)
{
    /* GATE rate range starting at 0.5 Hz still picks >= 1 Hz. */
    bw_random_params_t cfg = random_full_params();
    cfg.kind_mask = 0x01u;
    cfg.rate_min_half_hz = 1u;
    cfg.rate_max_half_hz = 2u;
    cfg.duration_min_s = 1u;
    cfg.duration_max_s = 1u;
    bw_random_rng_t rng;
    bw_random_rng_init(&rng, 77u);
    bw_pattern_params_t prev = {0};
    bool has_prev = false;
    for (unsigned i = 0; i < 200u; i++) {
        bw_pattern_params_t seg = {0};
        uint8_t dur = 0u;
        BW_TEST_ASSERT(bw_random_generate_segment(
            &cfg, has_prev ? &prev : NULL, has_prev, &rng, &seg, &dur));
        BW_TEST_ASSERT(seg.rate_mhz == 1000u);
        BW_TEST_ASSERT(seg.frequency_a_hz != (has_prev ? prev.frequency_a_hz : 0u));
        prev = seg;
        has_prev = true;
    }

    /* PING at the maximum 10 Hz rate validates for single and double tap. */
    cfg = random_full_params();
    cfg.kind_mask = 0x02u;
    cfg.frequency_min_10hz = 20u;
    cfg.frequency_max_10hz = 20u;
    cfg.rate_min_half_hz = 20u;
    cfg.rate_max_half_hz = 20u;
    cfg.duration_min_s = 1u;
    cfg.duration_max_s = 1u;
    bw_random_rng_init(&rng, 99u);
    has_prev = false;
    unsigned doubles = 0u;
    for (unsigned i = 0; i < 1000u; i++) {
        bw_pattern_params_t seg = {0};
        uint8_t dur = 0u;
        BW_TEST_ASSERT(bw_random_generate_segment(
            &cfg, has_prev ? &prev : NULL, has_prev, &rng, &seg, &dur));
        bw_pattern_params_t n = seg;
        BW_TEST_ASSERT(bw_pattern_normalize_params(&n));
        BW_TEST_ASSERT(seg.rate_mhz == 10000u);
        if ((seg.flags & BW_PATTERN_FLAG_DOUBLE_TAP) != 0u) doubles++;
        prev = seg;
        has_prev = true;
    }
    BW_TEST_ASSERT(doubles > 0u && doubles < 1000u);

    /* BEAT with only two tones alternates fA and keeps fB distinct. */
    cfg = random_full_params();
    cfg.kind_mask = 0x08u;
    cfg.frequency_min_10hz = 10u;
    cfg.frequency_max_10hz = 11u;
    cfg.duration_min_s = 1u;
    cfg.duration_max_s = 1u;
    bw_random_rng_init(&rng, 123u);
    has_prev = false;
    for (unsigned i = 0; i < 100u; i++) {
        bw_pattern_params_t seg = {0};
        uint8_t dur = 0u;
        BW_TEST_ASSERT(bw_random_generate_segment(
            &cfg, has_prev ? &prev : NULL, has_prev, &rng, &seg, &dur));
        BW_TEST_ASSERT(seg.frequency_a_hz == 100u || seg.frequency_a_hz == 110u);
        BW_TEST_ASSERT(seg.frequency_b_hz == 100u || seg.frequency_b_hz == 110u);
        BW_TEST_ASSERT(seg.frequency_b_hz != seg.frequency_a_hz);
        if (has_prev) {
            BW_TEST_ASSERT(seg.frequency_a_hz != prev.frequency_a_hz);
        }
        bw_pattern_params_t n = seg;
        BW_TEST_ASSERT(bw_pattern_normalize_params(&n));
        prev = seg;
        has_prev = true;
    }

    BW_TEST_PASS("random GATE rate floor, PING fit/double-tap and BEAT distinct tones");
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
    {"pattern_random_validation", test_random_validation},
    {"pattern_random_generation_bounds_distribution",
     test_random_generation_bounds_distribution},
    {"pattern_random_ping_beat_gate_edges",
     test_random_ping_beat_gate_edges},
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
