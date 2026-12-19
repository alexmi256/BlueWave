#include "bw_test.h"
#include "safety_limits.h"
#include "synth.h"

#include <stdlib.h>
#include <string.h>

#define SR_HZ ((double)BW_SYNTH_SAMPLE_RATE_HZ)
#define TEST_MAX_FRAMES 16000u
#define TEST_BLOCK 512u

static int16_t g_ch[BW_SYNTH_VOICES][TEST_MAX_FRAMES];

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

static void render_into_global(bw_synth_t *synth, size_t frames)
{
    int16_t *out[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    bw_synth_render(synth, out, frames);
}

static void render_into_global_at(bw_synth_t *synth, size_t offset,
                                  size_t frames)
{
    int16_t *out[BW_SYNTH_VOICES] = {g_ch[0] + offset, g_ch[1] + offset,
                                     g_ch[2] + offset};
    bw_synth_render(synth, out, frames);
}

static bw_motor_params_t motor_params(uint8_t waveform, uint16_t frequency_hz,
                                      uint8_t amplitude_pct, uint16_t phase_deg,
                                      uint16_t ramp_ms)
{
    bw_motor_params_t params = {
        .waveform = waveform,
        .frequency_hz = frequency_hz,
        .amplitude_pct = amplitude_pct,
        .phase_deg = phase_deg,
        .ramp_ms = ramp_ms,
    };
    return params;
}

static int32_t i32_abs(int32_t value)
{
    return value < 0 ? -value : value;
}

static int16_t peak_abs(const int16_t *samples, size_t count)
{
    int32_t peak = 0;
    for (size_t i = 0; i < count; i++) {
        int32_t value = i32_abs((int32_t)samples[i]);
        if (value > peak) {
            peak = value;
        }
    }
    return (int16_t)peak;
}

static bool all_zero(const int16_t *samples, size_t count)
{
    for (size_t i = 0; i < count; i++) {
        if (samples[i] != 0) {
            return false;
        }
    }
    return true;
}

static int32_t max_sample_step(const int16_t *samples, size_t count,
                               int32_t previous, bool *has_previous)
{
    int32_t max_step = 0;
    for (size_t i = 0; i < count; i++) {
        int32_t value = (int32_t)samples[i];
        if (*has_previous) {
            int32_t diff = i32_abs(value - previous);
            if (diff > max_step) {
                max_step = diff;
            }
        }
        previous = value;
        *has_previous = true;
    }
    return max_step;
}

static double measure_frequency(const int16_t *samples, size_t count,
                                size_t skip)
{
    double first_crossing = -1.0;
    double last_crossing = -1.0;
    size_t crossings = 0;
    int32_t previous = (int32_t)samples[skip];

    for (size_t i = skip + 1u; i < count; i++) {
        int32_t current = (int32_t)samples[i];
        if (previous <= 0 && current > 0) {
            double fraction = (double)(-previous) / (double)(current - previous);
            double time = (double)(i - 1u) + fraction;
            if (first_crossing < 0.0) {
                first_crossing = time;
            }
            last_crossing = time;
            crossings++;
        }
        previous = current;
    }

    BW_TEST_ASSERT(crossings >= 2u);
    return (double)(crossings - 1u) *
           SR_HZ / (last_crossing - first_crossing);
}

static int16_t render_settled_peak(uint8_t amp_pct, uint8_t master_pct,
                                   uint8_t mute)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_global(&synth, master_pct, mute, 20u));
    bw_motor_params_t params =
        motor_params(BW_WAVEFORM_SINE, 200u, amp_pct, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &params));
    render_into_global(&synth, TEST_MAX_FRAMES);
    return peak_abs(&g_ch[0][1000], TEST_MAX_FRAMES - 1000u);
}

static void test_contract_normalization(void)
{
    BW_TEST_ASSERT(BW_SYNTH_SAMPLE_RATE_HZ == 16000u);
    BW_TEST_ASSERT(BW_FREQ_MIN_HZ == 20u);
    BW_TEST_ASSERT(BW_FREQ_MAX_HZ_DEFAULT == 1000u);
    BW_TEST_ASSERT(BW_AMPLITUDE_MAX_PCT == 100u);
    BW_TEST_ASSERT(BW_AMPLITUDE_CEILING_DEFAULT_PCT == 100u);
    BW_TEST_ASSERT(BW_HIGH_AMP_LIMIT_PCT == 50u);
    BW_TEST_ASSERT(BW_HIGH_AMP_MAX_MS == 5000u);
    BW_TEST_ASSERT(BW_PEAK_AMP_LIMIT_PCT == 75u);
    BW_TEST_ASSERT(BW_PEAK_AMP_MAX_MS == 2500u);
    BW_TEST_ASSERT(BW_LIMIT_RAMP_MS < BW_PEAK_AMP_MAX_MS);
    BW_TEST_ASSERT(BW_RAMP_MIN_MS == 20u);
    BW_TEST_ASSERT(BW_RAMP_MAX_MS == 5000u);
    BW_TEST_ASSERT(BW_SILENCE_RAMP_MS == 300u);
    BW_TEST_ASSERT(BW_STEP_MIN_MS == 1u);
    BW_TEST_ASSERT(BW_STEP_MAX_MS == 65535u);
    BW_TEST_ASSERT(BW_MAX_SEQUENCE_STEPS == 128u);
    BW_TEST_ASSERT(BW_MAX_PRESETS == 16u);
    BW_TEST_ASSERT(BW_LEASE_TIMEOUT_MS == 3000u);

    BW_TEST_ASSERT((int)BW_WAVEFORM_OFF == 0);
    BW_TEST_ASSERT((int)BW_WAVEFORM_SINE == 1);
    BW_TEST_ASSERT((int)BW_WAVEFORM_TRIANGLE == 2);
    BW_TEST_ASSERT((int)BW_WAVEFORM_PULSE == 3);

    bw_motor_params_t motor_defaults = bw_synth_default_motor_params();
    BW_TEST_ASSERT(motor_defaults.waveform == BW_WAVEFORM_OFF);
    BW_TEST_ASSERT(motor_defaults.frequency_hz == 200u);
    BW_TEST_ASSERT(motor_defaults.amplitude_pct == 0u);
    BW_TEST_ASSERT(motor_defaults.phase_deg == 0u);
    BW_TEST_ASSERT(motor_defaults.ramp_ms == 50u);

    bw_global_params_t global_defaults = bw_synth_default_global_params();
    BW_TEST_ASSERT(global_defaults.master_amplitude_pct == 100u);
    BW_TEST_ASSERT(global_defaults.mute == 0u);
    BW_TEST_ASSERT(global_defaults.run_latch == 1u);

    bw_synth_t synth;
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_motor_params(&synth, 0u) != NULL);
    BW_TEST_ASSERT(bw_synth_motor_params(&synth, 3u) == NULL);
    BW_TEST_ASSERT(bw_synth_global_params(&synth) != NULL);
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->master_amplitude_pct == 100u);
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->run_latch == 1u);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        const bw_motor_params_t *stored = bw_synth_motor_params(&synth, v);
        BW_TEST_ASSERT(stored->waveform == BW_WAVEFORM_OFF);
        BW_TEST_ASSERT(stored->frequency_hz == 200u);
        BW_TEST_ASSERT(stored->amplitude_pct == 0u);
        BW_TEST_ASSERT(stored->phase_deg == 0u);
        BW_TEST_ASSERT(stored->ramp_ms == 50u);
    }

    /* Valid values in range normalise per docs/protocol.md section 5.1. */
    bw_motor_params_t params =
        motor_params(BW_WAVEFORM_SINE, 440u, 10u, 360u, 0u);
    BW_TEST_ASSERT(bw_synth_normalize_motor_params(&params));
    BW_TEST_ASSERT(params.phase_deg == 0u);
    BW_TEST_ASSERT(params.ramp_ms == 20u);
    BW_TEST_ASSERT(params.frequency_hz == 440u);
    BW_TEST_ASSERT(params.amplitude_pct == 10u);

    /* frequency_hz 0 forces waveform off and frequency 0, keeping other fields. */
    params = motor_params(BW_WAVEFORM_PULSE, 0u, 50u, 90u, 75u);
    BW_TEST_ASSERT(bw_synth_normalize_motor_params(&params));
    BW_TEST_ASSERT(params.waveform == BW_WAVEFORM_OFF);
    BW_TEST_ASSERT(params.frequency_hz == 0u);
    BW_TEST_ASSERT(params.amplitude_pct == 50u);
    BW_TEST_ASSERT(params.phase_deg == 90u);
    BW_TEST_ASSERT(params.ramp_ms == 75u);

    /* Boundary values accepted. */
    params = motor_params(BW_WAVEFORM_TRIANGLE, 20u, 100u, 0u, 5000u);
    BW_TEST_ASSERT(bw_synth_normalize_motor_params(&params));
    params = motor_params(BW_WAVEFORM_TRIANGLE, 1000u, 0u, 359u, 20u);
    BW_TEST_ASSERT(bw_synth_normalize_motor_params(&params));

    /* Out-of-range values rejected and left unchanged. */
    bw_motor_params_t bad[] = {
        motor_params(4u, 200u, 10u, 0u, 50u),
        motor_params(BW_WAVEFORM_SINE, 1u, 10u, 0u, 50u),
        motor_params(BW_WAVEFORM_SINE, 19u, 10u, 0u, 50u),
        motor_params(BW_WAVEFORM_SINE, 1001u, 10u, 0u, 50u),
        motor_params(BW_WAVEFORM_SINE, 200u, 101u, 0u, 50u),
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 361u, 50u),
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 5001u),
    };
    for (size_t i = 0; i < sizeof(bad) / sizeof(bad[0]); i++) {
        bw_motor_params_t before = bad[i];
        bw_motor_params_t candidate = before;
        BW_TEST_ASSERT(!bw_synth_normalize_motor_params(&candidate));
        BW_TEST_ASSERT(memcmp(&before, &candidate, sizeof(before)) == 0);
    }
    BW_TEST_ASSERT(!bw_synth_normalize_motor_params(NULL));

    BW_TEST_PASS("contract and parameter normalisation match docs/protocol.md");
}

static void test_waveform_frequency(void)
{
    const uint8_t waveforms[] = {BW_WAVEFORM_SINE, BW_WAVEFORM_TRIANGLE,
                                 BW_WAVEFORM_PULSE};
    const uint16_t frequencies[] = {20u, 200u, 440u, 1000u};

    for (size_t w = 0; w < sizeof(waveforms) / sizeof(waveforms[0]); w++) {
        for (size_t f = 0; f < sizeof(frequencies) / sizeof(frequencies[0]); f++) {
            bw_synth_t synth;
            bw_synth_init(&synth);
            bw_motor_params_t params =
                motor_params(waveforms[w], frequencies[f], 10u, 0u, 20u);
            BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &params));
            render_into_global(&synth, TEST_MAX_FRAMES);

            double measured =
                measure_frequency(g_ch[0], TEST_MAX_FRAMES, 1000u);
            double error = measured - (double)frequencies[f];
            if (error < 0.0) {
                error = -error;
            }
            BW_TEST_ASSERT(error < 0.25);
            BW_TEST_ASSERT(!all_zero(g_ch[0], TEST_MAX_FRAMES));
        }
    }

    /* Q5 default pulse is a 50 % square: equal high/low samples per cycles. */
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t pulse =
        motor_params(BW_WAVEFORM_PULSE, 200u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &pulse));
    render_into_global(&synth, TEST_MAX_FRAMES);
    size_t high = 0;
    for (size_t i = 1000u; i < 9000u; i++) {
        if (g_ch[0][i] > 0) {
            high++;
        }
    }
    BW_TEST_ASSERT(high >= 3980u && high <= 4020u);

    BW_TEST_PASS("frequency accuracy per waveform and 50 % pulse duty");
}

static void test_amplitude_bounds(void)
{
    struct {
        uint8_t amp;
        uint8_t master;
        double effective_pct;
    } cases[] = {
        {0u, 100u, 0.0},
        {5u, 100u, 5.0},
        {10u, 100u, 10.0},
        {100u, 100u, 100.0},
        {100u, 10u, 10.0},
        {50u, 50u, 25.0},
        {10u, 50u, 5.0},
    };

    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        int16_t peak = render_settled_peak(cases[i].amp, cases[i].master, 0u);
        if (cases[i].effective_pct == 0.0) {
            BW_TEST_ASSERT(peak == 0);
            continue;
        }
        double expected = 32767.0 * cases[i].effective_pct / 100.0;
        double tolerance = expected * 0.03;
        if (tolerance < 3.0) {
            tolerance = 3.0;
        }
        BW_TEST_ASSERT((double)peak >= expected - tolerance);
        BW_TEST_ASSERT((double)peak <= expected + tolerance);
        BW_TEST_ASSERT(peak <= BW_SYNTH_PCM_MAX);
    }

    /* Zero amplitude with an otherwise active target stays exact zero. */
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t zero =
        motor_params(BW_WAVEFORM_PULSE, 200u, 0u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &zero));
    render_into_global(&synth, 2048u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 2048u));

    BW_TEST_PASS("amplitude bounds and effective output scaling");
}

static void test_phase_continuity(void)
{
    /* Phase accumulator continues across waveform off/on (no reset). */
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t sine =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &sine));
    render_into_global(&synth, 256u);
    uint32_t phase_before = synth.voices[0].phase;
    const uint32_t inc_200 =
        (uint32_t)(((uint64_t)(200u * 65536u) << 16) / 16000u);

    bw_motor_params_t off =
        motor_params(BW_WAVEFORM_OFF, 200u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &off));
    render_into_global(&synth, 1u);
    BW_TEST_ASSERT(synth.voices[0].phase == phase_before + inc_200);

    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &sine));
    render_into_global(&synth, 1u);
    BW_TEST_ASSERT(synth.voices[0].phase ==
                   phase_before + inc_200 + inc_200);

    /* 180 degree phase offset inverts the waveform exactly after the glide. */
    bw_synth_t dual;
    bw_synth_init(&dual);
    bw_motor_params_t p0 =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u);
    bw_motor_params_t p180 =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 180u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&dual, 0u, &p0));
    BW_TEST_ASSERT(bw_synth_set_motor(&dual, 1u, &p180));
    render_into_global(&dual, 1600u);
    for (size_t i = 1000u; i < 1600u; i++) {
        BW_TEST_ASSERT((int32_t)g_ch[1][i] == -(int32_t)g_ch[0][i]);
    }

    BW_TEST_PASS("phase accumulator continuity and phase offset");
}

static void test_ramp_block_boundary(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t slow =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 500u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &slow));

    render_into_global(&synth, 4000u);
    int32_t amp_current = synth.voices[0].amp_q16.current;
    BW_TEST_ASSERT(amp_current > 0);
    BW_TEST_ASSERT(amp_current < 10 * 65536);

    /* A mid-ramp update starts from the instantaneous value, not a jump. */
    bw_motor_params_t fast =
        motor_params(BW_WAVEFORM_TRIANGLE, 300u, 2u, 90u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &fast));
    BW_TEST_ASSERT(synth.voices[0].amp_q16.target == 2 * 65536);
    BW_TEST_ASSERT(synth.voices[0].amp_q16.total == 320);
    render_into_global(&synth, 1u);
    int32_t amp_after_one = synth.voices[0].amp_q16.current;
    int32_t one_step_delta = i32_abs(amp_after_one - amp_current);
    BW_TEST_ASSERT(one_step_delta < 2000);

    render_into_global(&synth, 400u);
    BW_TEST_ASSERT(synth.voices[0].amp_q16.current == 2 * 65536);
    BW_TEST_ASSERT(synth.voices[0].amp_q16.remaining == 0u);
    int16_t peak = peak_abs(&g_ch[0][320], 80u);
    double expected = 32767.0 * 0.02;
    BW_TEST_ASSERT((double)peak >= expected * 0.95);
    BW_TEST_ASSERT((double)peak <= expected * 1.05);

    BW_TEST_PASS("parameter updates apply at block boundaries and restart glides");
}

static void test_soft_start_stop_global(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    render_into_global(&synth, TEST_BLOCK);
    BW_TEST_ASSERT(all_zero(g_ch[0], TEST_BLOCK));

    bw_motor_params_t sine =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 50u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &sine));
    render_into_global(&synth, 1600u);
    int16_t peak = peak_abs(&g_ch[0][1000], 600u);
    BW_TEST_ASSERT(peak >= 3200 && peak <= 3277);

    /* Master gain scales after the motor target. */
    BW_TEST_ASSERT(bw_synth_set_global(&synth, 50u, 0u, 50u));
    render_into_global(&synth, 1600u);
    peak = peak_abs(&g_ch[0][1000], 600u);
    BW_TEST_ASSERT(peak >= 1580 && peak <= 1690);

    /* Mute ramps master gain to exact silence, stored targets untouched. */
    BW_TEST_ASSERT(bw_synth_set_global(&synth, 50u, 1u, 50u));
    render_into_global(&synth, 1600u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][900], 700u));
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->mute == 1u);
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->master_amplitude_pct == 50u);

    BW_TEST_ASSERT(bw_synth_set_global(&synth, 100u, 0u, 50u));
    render_into_global(&synth, 1600u);
    peak = peak_abs(&g_ch[0][1000], 600u);
    BW_TEST_ASSERT(peak >= 3200 && peak <= 3277);

    /* ALL_STOP / run=0 ramp to exact zero but keep stored targets. */
    BW_TEST_ASSERT(bw_synth_stop_all(&synth, 50u));
    render_into_global(&synth, 1600u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][900], 700u));
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->run_latch == 0u);
    const bw_motor_params_t *stored = bw_synth_motor_params(&synth, 0u);
    BW_TEST_ASSERT(stored->waveform == BW_WAVEFORM_SINE);
    BW_TEST_ASSERT(stored->frequency_hz == 200u);
    BW_TEST_ASSERT(stored->amplitude_pct == 10u);

    /* SET_RUN(1) glides from silence back to the stored targets. */
    BW_TEST_ASSERT(bw_synth_set_run(&synth, 1u, 50u));
    render_into_global(&synth, 1600u);
    peak = peak_abs(&g_ch[0][1000], 600u);
    BW_TEST_ASSERT(peak >= 3200 && peak <= 3277);
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->run_latch == 1u);

    BW_TEST_PASS("soft start, stop, master gain, mute and run latch");
}

static void test_i1_continuity(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    render_into_global(&synth, 100u);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(all_zero(g_ch[v], 100u));
    }

    bw_motor_params_t sine =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 50u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &sine));
    render_into_global(&synth, 1600u);
    BW_TEST_ASSERT(i32_abs((int32_t)g_ch[0][0]) <= 2);
    bool have_prev = false;
    int32_t prev = 0;
    int32_t step = max_sample_step(g_ch[0], 1600u, prev, &have_prev);
    BW_TEST_ASSERT(step <= 320);
    prev = g_ch[0][1599];

    /* Waveform crossfade + frequency glide + phase offset glide in one update. */
    bw_motor_params_t sweep =
        motor_params(BW_WAVEFORM_TRIANGLE, 300u, 10u, 90u, 50u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &sweep));
    render_into_global(&synth, 1600u);
    step = max_sample_step(g_ch[0], 1600u, prev, &have_prev);
    BW_TEST_ASSERT(step <= 500);
    prev = g_ch[0][1599];

    /* Pulse has a natural 50 % square edge; its step stays bounded by 2*peak. */
    bw_motor_params_t pulse =
        motor_params(BW_WAVEFORM_PULSE, 1000u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &pulse));
    render_into_global(&synth, 1600u);
    step = max_sample_step(g_ch[0], 1600u, prev, &have_prev);
    BW_TEST_ASSERT(step <= 6600);

    /* Waveform off fades to exact zero over ramp, no step discontinuity. */
    bw_synth_t fade;
    bw_synth_init(&fade);
    BW_TEST_ASSERT(bw_synth_set_motor(&fade, 0u, &sine));
    render_into_global(&fade, 1600u);
    have_prev = false;
    prev = 0;
    step = max_sample_step(g_ch[0], 1600u, prev, &have_prev);
    BW_TEST_ASSERT(step <= 320);
    prev = g_ch[0][1599];

    bw_motor_params_t off =
        motor_params(BW_WAVEFORM_OFF, 200u, 10u, 0u, 50u);
    BW_TEST_ASSERT(bw_synth_set_motor(&fade, 0u, &off));
    render_into_global(&fade, 1600u);
    step = max_sample_step(g_ch[0], 1600u, prev, &have_prev);
    BW_TEST_ASSERT(step <= 320);
    BW_TEST_ASSERT(all_zero(&g_ch[0][900], 700u));

    /* Global stop/start ramps: bounded step, exact silence, small first sample. */
    bw_synth_t gate;
    bw_synth_init(&gate);
    BW_TEST_ASSERT(bw_synth_set_run(&gate, 0u, 50u));
    render_into_global(&gate, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));
    BW_TEST_ASSERT(bw_synth_set_motor(&gate, 0u, &sine));
    render_into_global(&gate, 100u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 100u));
    BW_TEST_ASSERT(bw_synth_set_run(&gate, 1u, 50u));
    render_into_global(&gate, 1600u);
    have_prev = false;
    prev = 0;
    step = max_sample_step(g_ch[0], 1600u, prev, &have_prev);
    BW_TEST_ASSERT(step <= 320);
    BW_TEST_ASSERT(i32_abs((int32_t)g_ch[0][0]) <= 8);
    int16_t peak = peak_abs(&g_ch[0][1000], 600u);
    BW_TEST_ASSERT(peak >= 3200 && peak <= 3277);

    /* Running voice stopped by gate ramps down without a click. */
    prev = g_ch[0][1599];
    BW_TEST_ASSERT(bw_synth_set_run(&gate, 0u, 50u));
    render_into_global(&gate, 1600u);
    step = max_sample_step(g_ch[0], 1600u, prev, &have_prev);
    BW_TEST_ASSERT(step <= 320);
    BW_TEST_ASSERT(all_zero(&g_ch[0][900], 700u));

    BW_TEST_PASS("I1 continuity: bounded sample steps across glides/start/stop");
}

static void test_i2_independence(void)
{
    bw_synth_t a;
    bw_synth_t b;
    bw_synth_init(&a);
    bw_synth_init(&b);

    bw_motor_params_t shared =
        motor_params(BW_WAVEFORM_SINE, 300u, 8u, 0u, 50u);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(bw_synth_set_motor(&a, v, &shared));
        BW_TEST_ASSERT(bw_synth_set_motor(&b, v, &shared));
    }

    int16_t abuf[BW_SYNTH_VOICES][TEST_BLOCK];
    int16_t bbuf[BW_SYNTH_VOICES][TEST_BLOCK];
    int16_t *aout[BW_SYNTH_VOICES] = {abuf[0], abuf[1], abuf[2]};
    int16_t *bout[BW_SYNTH_VOICES] = {bbuf[0], bbuf[1], bbuf[2]};

    bw_synth_render(&a, aout, TEST_BLOCK);
    bw_synth_render(&b, bout, TEST_BLOCK);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(memcmp(abuf[v], bbuf[v], sizeof(abuf[v])) == 0);
    }

    /* Change only voice 0 on synth A; voices 1 and 2 must be bit-identical. */
    bw_motor_params_t changed =
        motor_params(BW_WAVEFORM_PULSE, 777u, 100u, 180u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&a, 0u, &changed));
    bw_synth_render(&a, aout, TEST_BLOCK);
    bw_synth_render(&b, bout, TEST_BLOCK);

    BW_TEST_ASSERT(memcmp(abuf[0], bbuf[0], sizeof(abuf[0])) != 0);
    BW_TEST_ASSERT(memcmp(abuf[1], bbuf[1], sizeof(abuf[1])) == 0);
    BW_TEST_ASSERT(memcmp(abuf[2], bbuf[2], sizeof(abuf[2])) == 0);

    /* Equal-target voices stay equal to each other. */
    BW_TEST_ASSERT(memcmp(abuf[1], abuf[2], sizeof(abuf[1])) == 0);

    BW_TEST_PASS("I2 independence: changing voice 1 never alters voice 2");
}

static void test_i3_inactive_zero_state(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    render_into_global(&synth, TEST_BLOCK);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(all_zero(g_ch[v], TEST_BLOCK));
    }

    bw_motor_params_t active =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u);
    bw_motor_params_t stored_off =
        motor_params(BW_WAVEFORM_OFF, 333u, 7u, 45u, 30u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &active));
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 1u, &stored_off));

    const bw_motor_params_t *stored = bw_synth_motor_params(&synth, 1u);
    BW_TEST_ASSERT(stored->waveform == BW_WAVEFORM_OFF);
    BW_TEST_ASSERT(stored->frequency_hz == 333u);
    BW_TEST_ASSERT(stored->amplitude_pct == 7u);
    BW_TEST_ASSERT(stored->phase_deg == 45u);
    BW_TEST_ASSERT(stored->ramp_ms == 30u);

    uint32_t phase_before = synth.voices[1].phase;
    render_into_global(&synth, TEST_MAX_FRAMES);
    BW_TEST_ASSERT(peak_abs(g_ch[0], TEST_MAX_FRAMES) > 3000);
    BW_TEST_ASSERT(all_zero(g_ch[1], TEST_MAX_FRAMES));
    BW_TEST_ASSERT(all_zero(g_ch[2], TEST_MAX_FRAMES));
    BW_TEST_ASSERT(synth.voices[1].phase != phase_before);

    /* Re-enable voice 1: stored frequency/amplitude/phase are retained. */
    bw_motor_params_t enabled =
        motor_params(BW_WAVEFORM_SINE, 333u, 7u, 45u, 50u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 1u, &enabled));
    render_into_global(&synth, TEST_MAX_FRAMES);
    BW_TEST_ASSERT(!all_zero(g_ch[1], TEST_MAX_FRAMES));
    double measured = measure_frequency(g_ch[1], TEST_MAX_FRAMES, 1000u);
    double error = measured - 333.0;
    if (error < 0.0) {
        error = -error;
    }
    BW_TEST_ASSERT(error < 0.25);
    int16_t peak = peak_abs(&g_ch[1][1000], TEST_MAX_FRAMES - 1000u);
    double expected = 32767.0 * 0.07;
    BW_TEST_ASSERT((double)peak >= expected * 0.97);
    BW_TEST_ASSERT((double)peak <= expected * 1.03);

    BW_TEST_PASS("I3 disabled/unfitted voices exact zero with state retained");
}

static void test_i5_safety_clamps(void)
{
    BW_TEST_ASSERT(BW_AMPLITUDE_CEILING_DEFAULT_PCT == 100u);
    BW_TEST_ASSERT(BW_FREQ_MIN_HZ >= 20u);
    BW_TEST_ASSERT(BW_FREQ_MAX_HZ_DEFAULT <= 1000u);
    BW_TEST_ASSERT(BW_RAMP_MIN_MS >= 20u);

    /* Ceiling applied after motor * master scaling; 100 % is allowed and the
     * continuous limiter is tested separately below. */
    int16_t peak_sat = render_settled_peak(100u, 100u, 0u);
    BW_TEST_ASSERT(peak_sat >= 32000 && peak_sat <= 32767);
    int16_t peak_master10 = render_settled_peak(100u, 10u, 0u);
    BW_TEST_ASSERT(peak_master10 >= 3180 && peak_master10 <= 3277);
    int16_t peak_amp10 = render_settled_peak(10u, 100u, 0u);
    BW_TEST_ASSERT(peak_amp10 >= 3180 && peak_amp10 <= 3277);
    int16_t peak_5 = render_settled_peak(5u, 100u, 0u);
    BW_TEST_ASSERT(peak_5 >= 1590 && peak_5 <= 1680);
    int16_t peak_muted = render_settled_peak(100u, 100u, 1u);
    BW_TEST_ASSERT(peak_muted == 0);

    /* Direct engine input clamps frequency floor/ceiling and zero -> silence. */
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t low =
        motor_params(BW_WAVEFORM_SINE, 5u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &low));
    BW_TEST_ASSERT(bw_synth_motor_params(&synth, 0u)->frequency_hz == 20u);
    render_into_global(&synth, TEST_MAX_FRAMES);
    double f_low = measure_frequency(g_ch[0], TEST_MAX_FRAMES, 1000u);
    double err_low = f_low - 20.0;
    if (err_low < 0.0) {
        err_low = -err_low;
    }
    BW_TEST_ASSERT(err_low < 0.25);

    bw_synth_t high;
    bw_synth_init(&high);
    bw_motor_params_t over =
        motor_params(BW_WAVEFORM_SINE, 5000u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&high, 0u, &over));
    BW_TEST_ASSERT(bw_synth_motor_params(&high, 0u)->frequency_hz == 1000u);
    render_into_global(&high, TEST_MAX_FRAMES);
    double f_high = measure_frequency(g_ch[0], TEST_MAX_FRAMES, 1000u);
    double err_high = f_high - 1000.0;
    if (err_high < 0.0) {
        err_high = -err_high;
    }
    BW_TEST_ASSERT(err_high < 0.5);

    bw_synth_t zero;
    bw_synth_init(&zero);
    bw_motor_params_t dc =
        motor_params(BW_WAVEFORM_SINE, 0u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&zero, 0u, &dc));
    BW_TEST_ASSERT(bw_synth_motor_params(&zero, 0u)->waveform == BW_WAVEFORM_OFF);
    BW_TEST_ASSERT(bw_synth_motor_params(&zero, 0u)->frequency_hz == 0u);
    render_into_global(&zero, 2048u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 2048u));

    /* Minimum ramp clamp: ramp_ms 0 takes effect as 20 ms, not instantly. */
    bw_synth_t fast;
    bw_synth_init(&fast);
    bw_motor_params_t instant =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 0u);
    BW_TEST_ASSERT(bw_synth_set_motor(&fast, 0u, &instant));
    BW_TEST_ASSERT(bw_synth_motor_params(&fast, 0u)->ramp_ms == 20u);
    BW_TEST_ASSERT(fast.voices[0].amp_q16.total == 320);
    render_into_global(&fast, 400u);
    int16_t early_peak = peak_abs(&g_ch[0][0], 160u);
    int16_t settled_peak = peak_abs(&g_ch[0][320], 80u);
    BW_TEST_ASSERT(early_peak < 1200);
    BW_TEST_ASSERT(settled_peak >= 3100 && settled_peak <= 3277);

    /* Zero-Hz while active fades off without sweeping below the 20 Hz floor. */
    bw_synth_t active;
    bw_synth_init(&active);
    bw_motor_params_t run_sine =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&active, 0u, &run_sine));
    render_into_global(&active, 1000u);
    BW_TEST_ASSERT(peak_abs(g_ch[0], 1000u) > 3000);

    bw_motor_params_t zero_request =
        motor_params(BW_WAVEFORM_SINE, 0u, 10u, 0u, 50u);
    BW_TEST_ASSERT(bw_synth_set_motor(&active, 0u, &zero_request));
    BW_TEST_ASSERT(bw_synth_motor_params(&active, 0u)->waveform ==
                   BW_WAVEFORM_OFF);
    BW_TEST_ASSERT(bw_synth_motor_params(&active, 0u)->frequency_hz == 0u);
    int16_t one_sample[BW_SYNTH_VOICES][1];
    int16_t *one_out[BW_SYNTH_VOICES] = {
        one_sample[0], one_sample[1], one_sample[2]};
    for (size_t i = 0; i < 1600u; i++) {
        bw_synth_render(&active, one_out, 1u);
        BW_TEST_ASSERT(active.voices[0].freq_q16.current >=
                       (int32_t)BW_FREQ_MIN_HZ * 65536);
        if (i >= 800u) {
            BW_TEST_ASSERT(one_sample[0][0] == 0);
        }
    }
    BW_TEST_ASSERT(bw_synth_motor_params(&active, 0u)->waveform ==
                   BW_WAVEFORM_OFF);
    BW_TEST_ASSERT(bw_synth_motor_params(&active, 0u)->frequency_hz == 0u);

    /* Re-enabling from stored zero-Hz also stays at or above the floor. */
    BW_TEST_ASSERT(bw_synth_set_motor(&active, 0u, &run_sine));
    for (size_t i = 0; i < 400u; i++) {
        bw_synth_render(&active, one_out, 1u);
        BW_TEST_ASSERT(active.voices[0].freq_q16.current >=
                       (int32_t)BW_FREQ_MIN_HZ * 65536);
    }
    BW_TEST_ASSERT(active.voices[0].freq_q16.current ==
                   (int32_t)200 * 65536);

    /* Global input clamp matches protocol range. */
    BW_TEST_ASSERT(bw_synth_set_global(&fast, 250u, 0u, 0u));
    BW_TEST_ASSERT(bw_synth_global_params(&fast)->master_amplitude_pct == 100u);
    BW_TEST_ASSERT(bw_synth_set_global(&fast, 100u, 9u, 20u));
    BW_TEST_ASSERT(bw_synth_global_params(&fast)->mute == 1u);

    BW_TEST_PASS("I5 safety clamps: amplitude ceiling, 20 Hz floor, 1000 Hz "
                 "ceiling, zero-Hz silence, minimum ramp");
}

static void test_stopped_store_resume(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t sine =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &sine));
    render_into_global(&synth, 1000u);

    /* Enter a long stop ramp and advance partway through it. */
    BW_TEST_ASSERT(bw_synth_set_run(&synth, 0u, 200u));
    render_into_global(&synth, 800u);
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->run_latch == 0u);

    /* STOPPED target updates store only and must not alter the audible fade. */
    bw_synth_t control = synth;
    int32_t amp_current = synth.voices[0].amp_q16.current;
    int32_t amp_target = synth.voices[0].amp_q16.target;
    uint32_t amp_remaining = synth.voices[0].amp_q16.remaining;
    int32_t freq_current = synth.voices[0].freq_q16.current;
    int32_t freq_target = synth.voices[0].freq_q16.target;
    uint32_t wave_remaining = synth.voices[0].wave_q16[0].remaining;
    int32_t master_current = synth.master_gain_q16.current;
    int32_t master_target = synth.master_gain_q16.target;
    uint32_t master_remaining = synth.master_gain_q16.remaining;

    bw_motor_params_t stopped_target =
        motor_params(BW_WAVEFORM_TRIANGLE, 300u, 5u, 90u, 5000u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &stopped_target));
    BW_TEST_ASSERT(bw_synth_set_global(&synth, 50u, 0u, 20u));
    const bw_motor_params_t *stored = bw_synth_motor_params(&synth, 0u);
    BW_TEST_ASSERT(stored->waveform == BW_WAVEFORM_TRIANGLE);
    BW_TEST_ASSERT(stored->frequency_hz == 300u);
    BW_TEST_ASSERT(stored->amplitude_pct == 5u);
    BW_TEST_ASSERT(stored->phase_deg == 90u);
    BW_TEST_ASSERT(stored->ramp_ms == 5000u);
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->master_amplitude_pct == 50u);

    BW_TEST_ASSERT(synth.voices[0].amp_q16.current == amp_current);
    BW_TEST_ASSERT(synth.voices[0].amp_q16.target == amp_target);
    BW_TEST_ASSERT(synth.voices[0].amp_q16.remaining == amp_remaining);
    BW_TEST_ASSERT(synth.voices[0].freq_q16.current == freq_current);
    BW_TEST_ASSERT(synth.voices[0].freq_q16.target == freq_target);
    BW_TEST_ASSERT(synth.voices[0].wave_q16[0].remaining == wave_remaining);
    BW_TEST_ASSERT(synth.master_gain_q16.current == master_current);
    BW_TEST_ASSERT(synth.master_gain_q16.target == master_target);
    BW_TEST_ASSERT(synth.master_gain_q16.remaining == master_remaining);

    int16_t affected[BW_SYNTH_VOICES][200];
    int16_t control_out[BW_SYNTH_VOICES][200];
    int16_t *affected_ptrs[BW_SYNTH_VOICES] = {
        affected[0], affected[1], affected[2]};
    int16_t *control_ptrs[BW_SYNTH_VOICES] = {
        control_out[0], control_out[1], control_out[2]};
    bw_synth_render(&synth, affected_ptrs, 200u);
    bw_synth_render(&control, control_ptrs, 200u);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(memcmp(affected[v], control_out[v],
                              sizeof(affected[v])) == 0);
    }

    /* Finish the stop ramp: exact silence. */
    render_into_global(&synth, 8000u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][7600], 400u));

    /* SET_RUN(1) applies stored targets over the command ramp, not the 5 s one. */
    BW_TEST_ASSERT(bw_synth_set_run(&synth, 1u, 20u));
    BW_TEST_ASSERT(synth.voices[0].amp_q16.total == 320);
    BW_TEST_ASSERT(synth.voices[0].freq_q16.total == 320);
    BW_TEST_ASSERT(synth.voices[0].phase_q16.total == 320);
    BW_TEST_ASSERT(synth.voices[0].wave_q16[0].total == 320);
    BW_TEST_ASSERT(synth.voices[0].wave_q16[1].total == 320);
    BW_TEST_ASSERT(synth.master_gain_q16.total == 320);
    BW_TEST_ASSERT(synth.output_gate_q16.total == 320);

    render_into_global(&synth, 400u);
    BW_TEST_ASSERT(synth.voices[0].amp_q16.current == 5 * 65536);
    BW_TEST_ASSERT(synth.voices[0].freq_q16.current == 300 * 65536);
    BW_TEST_ASSERT(synth.voices[0].phase_q16.current == 90 * 65536);
    BW_TEST_ASSERT(synth.voices[0].wave_q16[0].current == 0);
    BW_TEST_ASSERT(synth.voices[0].wave_q16[1].current == 65536);
    BW_TEST_ASSERT(synth.master_gain_q16.current == 50 * 65536);
    BW_TEST_ASSERT(synth.output_gate_q16.current == 65536);
    int16_t peak = peak_abs(&g_ch[0][300], 100u);
    double expected = 32767.0 * 0.05 * 0.50;
    BW_TEST_ASSERT((double)peak >= expected * 0.95);
    BW_TEST_ASSERT((double)peak <= expected * 1.05);

    BW_TEST_PASS("STOPPED stores targets only and SET_RUN(1) resumes over "
                 "its command ramp");
}

static void test_no_dynamic_allocation(void)
{
    static int16_t ch[BW_SYNTH_VOICES][256];
    int16_t *out[BW_SYNTH_VOICES] = {ch[0], ch[1], ch[2]};

#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 1;
    g_alloc_calls = 0;
#endif

    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t params =
        motor_params(BW_WAVEFORM_SINE, 440u, 10u, 90u, 50u);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        (void)bw_synth_set_motor(&synth, v, &params);
    }
    (void)bw_synth_set_global(&synth, 80u, 0u, 50u);
    for (size_t block = 0; block < 16u; block++) {
        bw_synth_render(&synth, out, 256u);
    }
    (void)bw_synth_stop_all(&synth, BW_SILENCE_RAMP_MS);
    for (size_t block = 0; block < 8u; block++) {
        bw_synth_render(&synth, out, 256u);
    }
    (void)bw_synth_normalize_motor_params(&params);

#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif

    BW_TEST_PASS("no dynamic allocation in synth init/update/render paths");
}

static bw_pattern_params_t synth_pattern_gate(void)
{
    bw_pattern_params_t p = {
        .kind = BW_PATTERN_KIND_GATE,
        .motor_mask = 0x05,
        .waveform = BW_WAVEFORM_SINE,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 200u,
        .frequency_b_hz = 0u,
        .rate_mhz = 10000u,
        .envelope_shape = 0u,
        .duty_pct = 50u,
        .depth_pct = 0u,
        .amplitude_pct = 100u,
        .attack_ms = 5u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 20u,
    };
    return p;
}

static bw_pattern_params_t synth_pattern_swell(void)
{
    bw_pattern_params_t p = {
        .kind = BW_PATTERN_KIND_SWELL,
        .motor_mask = 0x07,
        .waveform = BW_WAVEFORM_SINE,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 200u,
        .frequency_b_hz = 0u,
        .rate_mhz = 1000u,
        .envelope_shape = BW_PATTERN_ENV_SINE,
        .duty_pct = 0u,
        .depth_pct = 0u,
        .amplitude_pct = 100u,
        .attack_ms = 0u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 100u,
    };
    return p;
}

static bw_pattern_params_t synth_pattern_beat(void)
{
    bw_pattern_params_t p = {
        .kind = BW_PATTERN_KIND_BEAT,
        .motor_mask = 0x07,
        .waveform = BW_WAVEFORM_SINE,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 200u,
        .frequency_b_hz = 210u,
        .rate_mhz = 0u,
        .envelope_shape = 0u,
        .duty_pct = 0u,
        .depth_pct = 0u,
        .amplitude_pct = 100u,
        .attack_ms = 0u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 20u,
    };
    return p;
}

static void test_pattern_gate_mask(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_pattern_params_t p = synth_pattern_gate();
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &p));
    BW_TEST_ASSERT(bw_synth_pattern_active(&synth));
    const bw_pattern_params_t *stored = bw_synth_pattern_params(&synth);
    BW_TEST_ASSERT(stored != NULL && stored->kind == BW_PATTERN_KIND_GATE);
    /* Stored live motor targets are untouched by pattern configuration. */
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        const bw_motor_params_t *m = bw_synth_motor_params(&synth, v);
        BW_TEST_ASSERT(m->waveform == BW_WAVEFORM_OFF &&
                       m->amplitude_pct == 0u);
    }
    render_into_global(&synth, TEST_MAX_FRAMES);
    int16_t peak0 = peak_abs(&g_ch[0][2000], TEST_MAX_FRAMES - 2000u);
    int16_t peak1 = peak_abs(&g_ch[1][2000], TEST_MAX_FRAMES - 2000u);
    int16_t peak2 = peak_abs(&g_ch[2][2000], TEST_MAX_FRAMES - 2000u);
    BW_TEST_ASSERT(peak0 >= 30000 && peak0 <= 32767);
    BW_TEST_ASSERT(peak2 >= 30000 && peak2 <= 32767);
    BW_TEST_ASSERT(all_zero(g_ch[1], TEST_MAX_FRAMES));
    BW_TEST_ASSERT(peak1 == 0);
    BW_TEST_PASS("pattern gate mask selects channels and respects ceiling");
}

static void test_pattern_beat_ceiling(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_pattern_params_t p = synth_pattern_beat();
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &p));
    render_into_global(&synth, TEST_MAX_FRAMES);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        int16_t peak = peak_abs(&g_ch[v][1000], TEST_MAX_FRAMES - 1000u);
        BW_TEST_ASSERT(peak >= 25000 && peak <= 32767);
    }
    int16_t peak_full = peak_abs(g_ch[0], TEST_MAX_FRAMES);
    BW_TEST_ASSERT(peak_full <= BW_SYNTH_PCM_MAX);

    /* Master gain still scales after the beat mix. */
    bw_synth_t half;
    bw_synth_init(&half);
    BW_TEST_ASSERT(bw_synth_set_global(&half, 5u, 0u, 20u));
    BW_TEST_ASSERT(bw_synth_set_pattern(&half, &p));
    render_into_global(&half, TEST_MAX_FRAMES);
    int16_t peak_half = peak_abs(&g_ch[0][1000], TEST_MAX_FRAMES - 1000u);
    BW_TEST_ASSERT(peak_half >= 1500 && peak_half <= 1640);

    /* Invalid pattern params are rejected defensively without changing state. */
    bw_pattern_params_t bad = p;
    bad.frequency_b_hz = bad.frequency_a_hz;
    BW_TEST_ASSERT(!bw_synth_set_pattern(&half, &bad));
    BW_TEST_ASSERT(bw_synth_pattern_active(&half));

    BW_TEST_PASS("pattern two-tone beat and ceiling/master scaling");
}

static void test_pattern_ramps_and_stop(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    const bw_pattern_params_t swell = synth_pattern_swell();
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &swell));

    /* Soft start from silence over 100 ms ramp: early peak much lower than
     * settled peak, first sample essentially zero. */
    render_into_global(&synth, TEST_MAX_FRAMES);
    BW_TEST_ASSERT(i32_abs(g_ch[0][0]) < 32);
    int16_t early = peak_abs(g_ch[0], 160u);
    int16_t settled = peak_abs(&g_ch[0][4000], 4000u);
    BW_TEST_ASSERT(settled >= 30000 && settled <= 32767);
    BW_TEST_ASSERT(early < settled / 3);

    /* Pattern switch while active: no step discontinuity across the boundary. */
    bw_pattern_params_t beat = synth_pattern_beat();
    beat.ramp_ms = 100u;
    bw_synth_t switched;
    bw_synth_init(&switched);
    BW_TEST_ASSERT(bw_synth_set_pattern(&switched, &swell));
    render_into_global(&switched, 3200u);
    int16_t prev = g_ch[0][3199];
    bool has_prev = true;
    int32_t max_step = 0;
    BW_TEST_ASSERT(bw_synth_set_pattern(&switched, &beat));
    render_into_global(&switched, 3200u);
    max_step = max_sample_step(g_ch[0], 3200u, prev, &has_prev);
    /* Continuity bound: a full-scale 200 Hz sine moves ~2573 PCM/sample
     * naturally; allow crossfade headroom while still rejecting an un-glided
     * step to a different phase/amplitude. */
    BW_TEST_ASSERT(max_step < 3000);

    /* PATTERN_OFF ramps to exact zero and stays silent after gate cleanup. */
    BW_TEST_ASSERT(bw_synth_pattern_off(&switched, 100u));
    BW_TEST_ASSERT(!bw_synth_pattern_active(&switched));
    render_into_global(&switched, 3200u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][2000], 1200u));
    BW_TEST_ASSERT(all_zero(&g_ch[1][2000], 1200u));
    BW_TEST_ASSERT(all_zero(&g_ch[2][2000], 1200u));

    /* Pattern start overrides STOPPED latch; SET_RUN(0) stops it again. */
    BW_TEST_ASSERT(bw_synth_set_run(&synth, 0u, 20u));
    render_into_global(&synth, 1000u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][500], 500u));
    bw_pattern_params_t gate = synth_pattern_gate();
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &gate));
    BW_TEST_ASSERT(synth.global.run_latch == 1u);
    render_into_global(&synth, TEST_MAX_FRAMES);
    BW_TEST_ASSERT(peak_abs(&g_ch[0][4000], 8000u) >= 2500);
    BW_TEST_ASSERT(bw_synth_set_run(&synth, 0u, 20u));
    BW_TEST_ASSERT(!bw_synth_pattern_active(&synth));
    render_into_global(&synth, 2000u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][1000], 1000u));

    BW_TEST_PASS("pattern soft start, switch crossfade, stop and stop override");
}

static void test_pattern_stop_no_live_leak(void)
{
    /* Stored live targets on every motor; pattern only selects motor 1. */
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t live_m1 =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u);
    bw_motor_params_t live_m2 =
        motor_params(BW_WAVEFORM_SINE, 300u, 10u, 0u, 20u);
    bw_motor_params_t live_m3 =
        motor_params(BW_WAVEFORM_SINE, 400u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &live_m1));
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 1u, &live_m2));
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 2u, &live_m3));
    render_into_global(&synth, 4000u);
    BW_TEST_ASSERT(peak_abs(&g_ch[1][2000], 2000u) > 1000);

    bw_pattern_params_t pattern = synth_pattern_swell();
    pattern.motor_mask = 0x01; /* only motor 1; motors 2/3 unselected */
    pattern.ramp_ms = 20u;
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &pattern));
    render_into_global(&synth, 8000u);
    /* Pattern masks the stored live layer completely once the ramp settles. */
    BW_TEST_ASSERT(all_zero(&g_ch[1][400], 7600u));
    BW_TEST_ASSERT(all_zero(&g_ch[2][400], 7600u));
    BW_TEST_ASSERT(peak_abs(&g_ch[0][4000], 4000u) > 1000);

    /* PATTERN_OFF fade must not unmask the excluded live targets. */
    BW_TEST_ASSERT(bw_synth_pattern_off(&synth, 100u));
    render_into_global(&synth, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[1], 1600u));
    BW_TEST_ASSERT(all_zero(g_ch[2], 1600u));
    BW_TEST_ASSERT(g_ch[0][1599] == 0);
    render_into_global(&synth, 3200u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 3200u));
    BW_TEST_ASSERT(all_zero(g_ch[1], 3200u));
    BW_TEST_ASSERT(all_zero(g_ch[2], 3200u));

    /* ALL_STOP from a pattern also fades only the pattern, then SET_RUN(1)
     * restores stored live targets (not the old pattern). */
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &live_m1));
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 1u, &live_m2));
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 2u, &live_m3));
    render_into_global(&synth, 4000u);
    pattern = synth_pattern_swell();
    pattern.motor_mask = 0x01;
    pattern.ramp_ms = 20u;
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &pattern));
    render_into_global(&synth, 8000u);
    BW_TEST_ASSERT(all_zero(&g_ch[1][400], 7600u));
    BW_TEST_ASSERT(all_zero(&g_ch[2][400], 7600u));
    BW_TEST_ASSERT(bw_synth_set_run(&synth, 0u, 100u));
    BW_TEST_ASSERT(!bw_synth_pattern_active(&synth));
    render_into_global(&synth, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[1], 1600u));
    BW_TEST_ASSERT(all_zero(g_ch[2], 1600u));
    render_into_global(&synth, 3200u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 3200u));

    BW_TEST_ASSERT(bw_synth_set_run(&synth, 1u, 20u));
    render_into_global(&synth, 4000u);
    BW_TEST_ASSERT(peak_abs(&g_ch[1][2000], 2000u) > 1000);
    BW_TEST_ASSERT(peak_abs(&g_ch[2][2000], 2000u) > 1000);

    BW_TEST_PASS("pattern stop/off fades do not leak hidden live targets");
}

static void test_pattern_amplitude_switch(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_pattern_params_t high = synth_pattern_swell();
    high.amplitude_pct = 10u;
    high.ramp_ms = 100u;
    bw_pattern_params_t low = high;
    low.amplitude_pct = 2u;

    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &high));
    render_into_global(&synth, 4020u);
    BW_TEST_ASSERT(peak_abs(&g_ch[0][2000], 2020u) >= 3000);
    /* Sample 4019 is near the 200 Hz sine peak, making an instantaneous
     * amplitude step on the next sample obvious. */
    BW_TEST_ASSERT(g_ch[0][4019] > 3000);

    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &low));
    render_into_global_at(&synth, 4020u, 3200u);
    int16_t prev = g_ch[0][4018];
    bool has_prev = true;
    int32_t max_step =
        max_sample_step(&g_ch[0][4019], 220u, prev, &has_prev);
    BW_TEST_ASSERT(max_step < 700);
    int16_t settled_low = peak_abs(&g_ch[0][6420], 800u);
    BW_TEST_ASSERT(settled_low >= 600 && settled_low <= 700);

    /* Sample 7219 is again near the peak; switching low -> high must glide. */
    BW_TEST_ASSERT(g_ch[0][7219] > 600);
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &high));
    render_into_global_at(&synth, 7220u, 3200u);
    prev = g_ch[0][7218];
    has_prev = true;
    max_step = max_sample_step(&g_ch[0][7219], 220u, prev, &has_prev);
    BW_TEST_ASSERT(max_step < 700);
    int16_t settled_high = peak_abs(&g_ch[0][9620], 800u);
    BW_TEST_ASSERT(settled_high >= 3000 && settled_high <= 3277);

    BW_TEST_PASS("pattern amplitude switches glide without an amplitude step");
}

static void test_pattern_restart_during_stop_ramp(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t live =
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &live));
    render_into_global(&synth, 4020u);
    BW_TEST_ASSERT(g_ch[0][4019] > 3000);

    /* Start ALL_STOP and interrupt it 25 ms into the 100 ms ramp. */
    BW_TEST_ASSERT(bw_synth_set_run(&synth, 0u, 100u));
    render_into_global_at(&synth, 4020u, 400u);
    BW_TEST_ASSERT(peak_abs(&g_ch[0][4020], 400u) > 1000);
    BW_TEST_ASSERT(synth.output_gate_q16.current > 0);

    bw_pattern_params_t pattern = synth_pattern_swell();
    pattern.ramp_ms = 100u;
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &pattern));
    render_into_global_at(&synth, 4420u, 4000u);
    int16_t prev = g_ch[0][4418];
    bool has_prev = true;
    int32_t max_step =
        max_sample_step(&g_ch[0][4419], 220u, prev, &has_prev);
    BW_TEST_ASSERT(max_step < 800);
    BW_TEST_ASSERT(peak_abs(&g_ch[0][7000], 1000u) >= 3000);

    /* Error-tolerance sanity: the state machine still has run_latch=1 and an
     * active pattern after overriding the stop. */
    BW_TEST_ASSERT(synth.global.run_latch == 1u);
    BW_TEST_ASSERT(bw_synth_pattern_active(&synth));

    BW_TEST_PASS("SET_PATTERN interrupts a stop ramp without a click");
}


#define LIMITER_LONG_FRAMES 96000u /* 6 s at 16 kHz */
static int16_t g_long[BW_SYNTH_VOICES][LIMITER_LONG_FRAMES];

static void render_long_at(bw_synth_t *synth, size_t offset, size_t frames)
{
    int16_t *out[BW_SYNTH_VOICES] = {
        g_long[0] + offset, g_long[1] + offset, g_long[2] + offset};
    bw_synth_render(synth, out, frames);
}

static size_t find_threshold_start(bw_synth_t *synth, uint8_t voice,
                                   bool peak, size_t search_frames)
{
    memset(g_long, 0, sizeof(g_long));
    size_t found = SIZE_MAX;
    for (size_t i = 0; i < search_frames; i++) {
        render_long_at(synth, i, 1u);
        uint32_t count = peak
                             ? synth->voices[voice].limiter.above_peak_samples
                             : synth->voices[voice].limiter.above_high_samples;
        if (found == SIZE_MAX && count == 1u) {
            found = i;
        }
    }
    return found;
}

static void test_limiter_live_timing_and_click(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t params =
        motor_params(BW_WAVEFORM_SINE, 200u, 100u, 45u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &params));

    /* Locate the exact sample where each continuous-time threshold is first
     * exceeded (the 20 ms amp ramp crosses 50 % then 75 %). */
    size_t high_start =
        find_threshold_start(&synth, 0u, false, 1000u);
    BW_TEST_ASSERT(high_start != SIZE_MAX);
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &params));
    size_t peak_start = find_threshold_start(&synth, 0u, true, 1000u);
    BW_TEST_ASSERT(peak_start != SIZE_MAX);
    BW_TEST_ASSERT(peak_start >= high_start);

    /* Continue rendering the rest of the 6 s buffer from sample 1000. */
    render_long_at(&synth, 1000u, LIMITER_LONG_FRAMES - 1000u);

    /* Stored target is never mutated by the limiter. */
    BW_TEST_ASSERT(bw_synth_motor_params(&synth, 0u)->amplitude_pct == 100u);
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->master_amplitude_pct ==
                   100u);

    size_t peak_deadline =
        peak_start + (size_t)BW_PEAK_AMP_MAX_MS * 16u - 1u;
    size_t high_deadline =
        high_start + (size_t)BW_HIGH_AMP_MAX_MS * 16u - 1u;

    int16_t expected75 = (int16_t)((BW_SYNTH_PCM_MAX * 75 + 50) / 100);
    int16_t expected50 = (int16_t)((BW_SYNTH_PCM_MAX * 50 + 50) / 100);

    int16_t early = peak_abs(&g_long[0][16000u], 16000u);
    BW_TEST_ASSERT(early >= 32000);
    int16_t mid =
        peak_abs(&g_long[0][peak_deadline], high_deadline - peak_deadline);
    BW_TEST_ASSERT(mid <= expected75 + 40);
    BW_TEST_ASSERT(mid >= expected75 - 100);
    int16_t late =
        peak_abs(&g_long[0][high_deadline], LIMITER_LONG_FRAMES - high_deadline);
    BW_TEST_ASSERT(late <= expected50 + 40);
    BW_TEST_ASSERT(late >= expected50 - 100);
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current ==
                   (int32_t)BW_HIGH_AMP_LIMIT_PCT * 65536);

    /* Click-free: the 20 ms de-click ramp keeps every sample step within the
     * natural 200 Hz full-scale sine step bound even with phase 45 deg so the
     * deadlines land near the waveform peak. */
    int32_t prev = 0;
    bool has_prev = false;
    int32_t max_step =
        max_sample_step(g_long[0], LIMITER_LONG_FRAMES, prev, &has_prev);
    BW_TEST_ASSERT(max_step <= 2700);

    BW_TEST_PASS("limiter 100% -> 75% at 2.5 s -> 50% at 5 s, click-free");
}

static void test_limiter_threshold_variants(void)
{
    int16_t expected50 = (int16_t)((BW_SYNTH_PCM_MAX * 50 + 50) / 100);
    int16_t expected60 = (int16_t)((BW_SYNTH_PCM_MAX * 60 + 50) / 100);
    int16_t expected75 = (int16_t)((BW_SYNTH_PCM_MAX * 75 + 50) / 100);

    /* 75% exactly: >75 timer never runs; >50 clamps to 50% at 5 s. */
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t params =
        motor_params(BW_WAVEFORM_SINE, 200u, 75u, 45u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &params));
    size_t high_start = find_threshold_start(&synth, 0u, false, 1000u);
    BW_TEST_ASSERT(high_start != SIZE_MAX);
    render_long_at(&synth, 1000u, LIMITER_LONG_FRAMES - 1000u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);
    int16_t early = peak_abs(&g_long[0][16000u], 16000u);
    BW_TEST_ASSERT(early >= expected75 - 100 && early <= expected75 + 100);
    int16_t before_high =
        peak_abs(&g_long[0][48000u], 16000u); /* 3-4 s, past 2.5 s */
    BW_TEST_ASSERT(before_high >= expected75 - 100 &&
                   before_high <= expected75 + 100);
    size_t high_deadline =
        high_start + (size_t)BW_HIGH_AMP_MAX_MS * 16u - 1u;
    int16_t late =
        peak_abs(&g_long[0][high_deadline], LIMITER_LONG_FRAMES - high_deadline);
    BW_TEST_ASSERT(late <= expected50 + 40 && late >= expected50 - 100);

    /* 60%: same only->50% limit at 5 s. */
    bw_synth_init(&synth);
    params = motor_params(BW_WAVEFORM_SINE, 200u, 60u, 45u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &params));
    high_start = find_threshold_start(&synth, 0u, false, 1000u);
    BW_TEST_ASSERT(high_start != SIZE_MAX);
    render_long_at(&synth, 1000u, LIMITER_LONG_FRAMES - 1000u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);
    int16_t mid60 = peak_abs(&g_long[0][16000u], 16000u);
    BW_TEST_ASSERT(mid60 >= expected60 - 120 && mid60 <= expected60 + 120);
    high_deadline = high_start + (size_t)BW_HIGH_AMP_MAX_MS * 16u - 1u;
    int16_t late60 =
        peak_abs(&g_long[0][high_deadline], LIMITER_LONG_FRAMES - high_deadline);
    BW_TEST_ASSERT(late60 <= expected50 + 40 && late60 >= expected50 - 100);

    /* <=50% is unlimited: 50% for 6 s stays at 50%. */
    bw_synth_init(&synth);
    params = motor_params(BW_WAVEFORM_SINE, 200u, 50u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &params));
    render_long_at(&synth, 0u, LIMITER_LONG_FRAMES);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_high_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current == 100 * 65536);
    int16_t unlimited55 = peak_abs(&g_long[0][80000u], 16000u);
    BW_TEST_ASSERT(unlimited55 <= expected50 + 40 &&
                   unlimited55 >= expected50 - 100);

    /* Master scaling happens before the limiter: 100% * master 50% = 50%. */
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_global(&synth, 50u, 0u, 20u));
    params = motor_params(BW_WAVEFORM_SINE, 200u, 100u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &params));
    render_long_at(&synth, 0u, LIMITER_LONG_FRAMES);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_high_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current == 100 * 65536);
    int16_t scaled = peak_abs(&g_long[0][80000u], 16000u);
    BW_TEST_ASSERT(scaled <= expected50 + 40 && scaled >= expected50 - 100);

    BW_TEST_PASS("limiter threshold variants 75/60/<=50 and master scaling");
}

static void test_limiter_independence_and_reset(void)
{
    int16_t expected40 = (int16_t)((BW_SYNTH_PCM_MAX * 40 + 50) / 100);
    int16_t expected50 = (int16_t)((BW_SYNTH_PCM_MAX * 50 + 50) / 100);
    int16_t expected60 = (int16_t)((BW_SYNTH_PCM_MAX * 60 + 50) / 100);
    int16_t expected75 = (int16_t)((BW_SYNTH_PCM_MAX * 75 + 50) / 100);

    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t m0 =
        motor_params(BW_WAVEFORM_SINE, 200u, 100u, 0u, 20u);
    bw_motor_params_t m1 =
        motor_params(BW_WAVEFORM_SINE, 200u, 50u, 0u, 20u);
    bw_motor_params_t m2 =
        motor_params(BW_WAVEFORM_SINE, 200u, 60u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &m0));
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 1u, &m1));
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 2u, &m2));
    render_long_at(&synth, 0u, LIMITER_LONG_FRAMES);

    /* 1-2 s: all at requested level. */
    BW_TEST_ASSERT(peak_abs(&g_long[0][16000u], 16000u) >= 32000);
    int16_t p1 = peak_abs(&g_long[1][16000u], 16000u);
    int16_t p2 = peak_abs(&g_long[2][16000u], 16000u);
    BW_TEST_ASSERT(p1 >= expected50 - 100 && p1 <= expected50 + 100);
    BW_TEST_ASSERT(p2 >= expected60 - 120 && p2 <= expected60 + 120);

    /* 3-4 s: only motor 1 at 75%; motor 2 still 50%; motor 3 still 60%. */
    int16_t m0_mid = peak_abs(&g_long[0][48000u], 16000u);
    int16_t m1_mid = peak_abs(&g_long[1][48000u], 16000u);
    int16_t m2_mid = peak_abs(&g_long[2][48000u], 16000u);
    BW_TEST_ASSERT(m0_mid <= expected75 + 40 && m0_mid >= expected75 - 100);
    BW_TEST_ASSERT(m1_mid >= expected50 - 100 && m1_mid <= expected50 + 100);
    BW_TEST_ASSERT(m2_mid >= expected60 - 120 && m2_mid <= expected60 + 120);

    /* 5.2-6 s: motor 1 and motor 3 clamp to 50%; motor 2 unchanged. */
    int16_t m0_late = peak_abs(&g_long[0][83200u], 12800u);
    int16_t m1_late = peak_abs(&g_long[1][83200u], 12800u);
    int16_t m2_late = peak_abs(&g_long[2][83200u], 12800u);
    BW_TEST_ASSERT(m0_late <= expected50 + 40 && m0_late >= expected50 - 100);
    BW_TEST_ASSERT(m1_late >= expected50 - 100 && m1_late <= expected50 + 100);
    BW_TEST_ASSERT(m2_late <= expected50 + 40 && m2_late >= expected50 - 100);
    BW_TEST_ASSERT(synth.voices[1].limiter.cap_q16.current == 100 * 65536);
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current == 50 * 65536);
    BW_TEST_ASSERT(synth.voices[2].limiter.cap_q16.current == 50 * 65536);
    BW_TEST_ASSERT(bw_synth_motor_params(&synth, 0u)->amplitude_pct == 100u);
    BW_TEST_ASSERT(bw_synth_motor_params(&synth, 1u)->amplitude_pct == 50u);
    BW_TEST_ASSERT(bw_synth_motor_params(&synth, 2u)->amplitude_pct == 60u);

    /* Mute/off resets both timers and releases the cap. */
    bw_synth_init(&synth);
    bw_motor_params_t p100 =
        motor_params(BW_WAVEFORM_SINE, 200u, 100u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p100));
    render_long_at(&synth, 0u, 48000u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples > 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current < 100 * 65536);
    BW_TEST_ASSERT(bw_synth_set_global(&synth, 100u, 1u, 20u));
    render_long_at(&synth, 0u, 1000u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_high_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current == 100 * 65536);
    BW_TEST_ASSERT(bw_synth_set_global(&synth, 100u, 0u, 20u));
    render_long_at(&synth, 0u, 32000u); /* 2 s: fresh timers still < 2.5 s */
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples > 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current == 100 * 65536);
    render_long_at(&synth, 0u, 16000u); /* 3 s total: peak cap engaged */
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current <=
                   (int32_t)BW_PEAK_AMP_LIMIT_PCT * 65536);

    /* Dropping to 60% resets only the >75 timer; time above 50 continues. */
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p100));
    render_long_at(&synth, 0u, 32000u); /* 2 s above both */
    uint32_t high_before = synth.voices[0].limiter.above_high_samples;
    BW_TEST_ASSERT(high_before > 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples > 0u);
    bw_motor_params_t p60 =
        motor_params(BW_WAVEFORM_SINE, 200u, 60u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p60));
    render_long_at(&synth, 0u, 16000u); /* 1 s at 60% */
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_high_samples >
                   high_before);
    /* Dropping to <=50% resets both timers. */
    bw_motor_params_t p50 =
        motor_params(BW_WAVEFORM_SINE, 200u, 50u, 0u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p50));
    render_long_at(&synth, 0u, 16000u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_high_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current == 100 * 65536);

    /* Unfitted motor resets timers/output limiter state. */
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p100));
    bw_synth_set_active_mask(&synth, 0x06u);
    render_long_at(&synth, 0u, 48000u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_high_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current == 100 * 65536);

    /* Dropping the requested amplitude to <=50% resets the timers and
     * releases the cap over the de-click ramp without a sample step. */
    bw_synth_init(&synth);
    bw_motor_params_t p100_phase =
        motor_params(BW_WAVEFORM_SINE, 200u, 100u, 45u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p100_phase));
    render_long_at(&synth, 0u, 88000u); /* 5.5 s: capped at 50% */
    int16_t prev = g_long[0][87999u];
    bool has_prev = true;
    bw_motor_params_t p50_phase =
        motor_params(BW_WAVEFORM_SINE, 200u, 50u, 45u, 20u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p50_phase));
    render_long_at(&synth, 0u, 1600u);
    int32_t release_step =
        max_sample_step(g_long[0], 1600u, prev, &has_prev);
    BW_TEST_ASSERT(release_step <= 2700);
    /* The output never surges above the requested 50% while the cap opens. */
    int16_t release_peak = peak_abs(g_long[0], 1600u);
    BW_TEST_ASSERT(release_peak <= expected50 + 40);
    int16_t settled = peak_abs(&g_long[0][800u], 800u);
    BW_TEST_ASSERT(settled >= expected50 - 100 && settled <= expected50 + 100);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_high_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);

    /* A long downward ramp to 40% stays capped at 50% until the glided
     * amplitude actually falls below 50%, then settles at 40% (no boost). */
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p100_phase));
    render_long_at(&synth, 0u, 88000u);
    bw_motor_params_t p40_phase =
        motor_params(BW_WAVEFORM_SINE, 200u, 40u, 45u, 5000u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p40_phase));
    render_long_at(&synth, 0u, 88000u); /* 5.5 s after command */
    int16_t ramp_peak = peak_abs(g_long[0], 88000u);
    BW_TEST_ASSERT(ramp_peak <= expected50 + 40);
    int16_t ramp_late = peak_abs(&g_long[0][80000u], 8000u); /* 5-5.5 s */
    BW_TEST_ASSERT(ramp_late >= expected40 - 100 &&
                   ramp_late <= expected40 + 100);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_high_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);

    /* A long downward target change does not reset the >75 timer while the
     * glided effective output is still above 75%; the clamp still engages. */
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p100_phase));
    render_long_at(&synth, 0u, 32000u); /* 2 s */
    uint32_t peak_before = synth.voices[0].limiter.above_peak_samples;
    BW_TEST_ASSERT(peak_before > 0u);
    bw_motor_params_t p75_slow =
        motor_params(BW_WAVEFORM_SINE, 200u, 75u, 45u, 5000u);
    BW_TEST_ASSERT(bw_synth_set_motor(&synth, 0u, &p75_slow));
    render_long_at(&synth, 0u, 4800u); /* 0.3 s: glided amplitude still >75% */
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples > peak_before);
    render_long_at(&synth, 4800u, 16000u); /* 3.3 s total */
    BW_TEST_ASSERT(synth.voices[0].limiter.cap_q16.current <=
                   (int32_t)BW_PEAK_AMP_LIMIT_PCT * 65536);

    BW_TEST_PASS("limiter per-motor independence and timer reset rules");
}

static void test_limiter_pattern_envelope_interaction(void)
{
    int16_t expected50 = (int16_t)((BW_SYNTH_PCM_MAX * 50 + 50) / 100);
    int16_t expected75 = (int16_t)((BW_SYNTH_PCM_MAX * 75 + 50) / 100);

    /* Constant 100% SWELL depth 0: pattern path gets the same 2.5/5 s caps. */
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_pattern_params_t swell = synth_pattern_swell();
    swell.ramp_ms = 20u;
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &swell));
    render_long_at(&synth, 0u, LIMITER_LONG_FRAMES);
    int16_t early = peak_abs(&g_long[0][16000u], 16000u);
    BW_TEST_ASSERT(early >= 32000);
    int16_t mid = peak_abs(&g_long[0][48000u], 16000u); /* 3-4 s */
    BW_TEST_ASSERT(mid <= expected75 + 40 && mid >= expected75 - 100);
    int16_t late = peak_abs(&g_long[0][83200u], 12800u); /* 5.2-6 s */
    BW_TEST_ASSERT(late <= expected50 + 40 && late >= expected50 - 100);
    const bw_pattern_params_t *stored = bw_synth_pattern_params(&synth);
    BW_TEST_ASSERT(stored != NULL && stored->amplitude_pct == 100u);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(bw_synth_motor_params(&synth, v)->amplitude_pct == 0u);
    }

    /* Pattern amplitude 100% * master 50% is 50% effective: unlimited. */
    bw_synth_t half;
    bw_synth_init(&half);
    BW_TEST_ASSERT(bw_synth_set_global(&half, 50u, 0u, 20u));
    BW_TEST_ASSERT(bw_synth_set_pattern(&half, &swell));
    render_long_at(&half, 0u, LIMITER_LONG_FRAMES);
    BW_TEST_ASSERT(half.voices[0].limiter.above_high_samples == 0u);
    BW_TEST_ASSERT(half.voices[0].limiter.above_peak_samples == 0u);
    int16_t half_late = peak_abs(&g_long[0][83200u], 12800u);
    BW_TEST_ASSERT(half_late <= expected50 + 40 &&
                   half_late >= expected50 - 100);

    /* 1 Hz SWELL with depth 100% crosses below 75/50 every cycle, so the
     * continuous timers reset and the pattern peaks stay un-clamped. */
    bw_synth_t wave;
    bw_synth_init(&wave);
    bw_pattern_params_t swing = synth_pattern_swell();
    swing.ramp_ms = 20u;
    swing.depth_pct = 100u;
    swing.rate_mhz = 1000u;
    swing.envelope_shape = BW_PATTERN_ENV_SINE;
    BW_TEST_ASSERT(bw_synth_set_pattern(&wave, &swing));
    render_long_at(&wave, 0u, LIMITER_LONG_FRAMES);
    int16_t swing_late = peak_abs(&g_long[0][64000u], 32000u); /* 4-6 s */
    BW_TEST_ASSERT(swing_late >= 30000);
    BW_TEST_ASSERT(wave.voices[0].limiter.cap_q16.current == 100 * 65536);

    BW_TEST_PASS("limiter respects pattern envelope and master scaling");
}

static bw_random_params_t synth_random_full(void)
{
    bw_random_params_t p = {
        .kind = BW_PATTERN_KIND_RANDOM,
        .motor_mask = 0x07,
        .kind_mask = 0x0F,
        .waveform_mask = 0x07,
        .envelope_mask = 0x07,
        .duration_min_s = 1,
        .duration_max_s = 1,
        .frequency_min_10hz = 10,
        .frequency_max_10hz = 25,
        .rate_min_half_hz = 2,
        .rate_max_half_hz = 10,
        .duty_min_pct = 25,
        .duty_max_pct = 50,
        .depth_min_pct = 20,
        .depth_max_pct = 60,
        .amplitude_min_pct = 10,
        .amplitude_max_pct = 20,
    };
    return p;
}

static void test_synth_random_pattern_lifecycle(void)
{
    bw_random_params_t cfg = synth_random_full();
    BW_TEST_ASSERT(bw_random_normalize_params(&cfg));

    /* Invalid config is rejected atomically and leaves no pattern active. */
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_random_params_t bad = cfg;
    bad.kind_mask = 0x08u;
    bad.frequency_min_10hz = 20u;
    bad.frequency_max_10hz = 20u;
    BW_TEST_ASSERT(!bw_synth_set_random(&synth, &bad, 1u));
    BW_TEST_ASSERT(!bw_synth_pattern_active(&synth));
    BW_TEST_ASSERT(!bw_synth_pattern_is_random(&synth));
    BW_TEST_ASSERT(bw_synth_random_params(&synth) == NULL);

    /* 2 s duration timer: switch happens after exactly 2*16000 samples. */
    cfg.duration_min_s = 2u;
    cfg.duration_max_s = 2u;
    BW_TEST_ASSERT(bw_synth_set_random(&synth, &cfg, 0xABCD1234u));
    BW_TEST_ASSERT(bw_synth_pattern_active(&synth));
    BW_TEST_ASSERT(bw_synth_pattern_is_random(&synth));
    const bw_random_params_t *stored = bw_synth_random_params(&synth);
    BW_TEST_ASSERT(stored != NULL && stored->duration_min_s == 2u &&
                   stored->kind_mask == cfg.kind_mask);
    const bw_pattern_params_t *seg = bw_synth_pattern_params(&synth);
    BW_TEST_ASSERT(seg != NULL && seg->kind >= 1u && seg->kind <= 4u);
    bw_pattern_params_t first = *seg;
    BW_TEST_ASSERT(synth.random_segment_remaining == 32000u);

    render_into_global(&synth, 16000u);
    BW_TEST_ASSERT(synth.random_segment_remaining == 16000u);
    render_into_global(&synth, 16000u);
    BW_TEST_ASSERT(synth.random_segment_remaining == 0u);
    BW_TEST_ASSERT(bw_synth_pattern_params(&synth)->kind == first.kind);
    /* Next sample starts the new segment with the existing crossfade. */
    render_into_global(&synth, 1u);
    const bw_pattern_params_t *second = bw_synth_pattern_params(&synth);
    BW_TEST_ASSERT(second != NULL);
    BW_TEST_ASSERT(second->kind != first.kind);
    BW_TEST_ASSERT(second->frequency_a_hz != first.frequency_a_hz);
    BW_TEST_ASSERT(synth.random_segment_remaining == 31999u);
    BW_TEST_ASSERT(stored->duration_min_s == 2u &&
                   stored->kind_mask == cfg.kind_mask);
    BW_TEST_ASSERT(bw_synth_pattern_active(&synth));

    /* Crossfade across a segment boundary has no step discontinuity. */
    cfg = synth_random_full();
    cfg.amplitude_min_pct = 20u;
    cfg.amplitude_max_pct = 20u;
    cfg.frequency_min_10hz = 10u; /* 100 Hz */
    cfg.frequency_max_10hz = 25u; /* 250 Hz */
    bw_synth_t cont;
    bw_synth_init(&cont);
    BW_TEST_ASSERT(bw_synth_set_random(&cont, &cfg, 0x55AA55AAu));
    memset(g_long, 0, sizeof(g_long));
    render_long_at(&cont, 0u, 16000u);
    int16_t prev = g_long[0][15999u];
    bool has_prev = true;
    render_long_at(&cont, 16000u, 16000u);
    int32_t max_step = max_sample_step(g_long[0], 32000u, prev, &has_prev);
    /* Natural 250 Hz at 20 % moves ~640 PCM/sample; the 50 ms phase-continuous
     * crossfade must stay well below an un-glided segment step. */
    BW_TEST_ASSERT(max_step < 2200);
    BW_TEST_ASSERT(cont.pattern_is_random);

    /* Unselected motors stay silent; stored live targets stay untouched. */
    cfg = synth_random_full();
    cfg.motor_mask = 0x05u;
    cfg.amplitude_min_pct = 20u;
    cfg.amplitude_max_pct = 20u;
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_random(&synth, &cfg, 42u));
    render_into_global(&synth, 16000u);
    BW_TEST_ASSERT(all_zero(g_ch[1], 16000u));
    BW_TEST_ASSERT(peak_abs(&g_ch[0][2000], 12000u) > 1000);
    BW_TEST_ASSERT(peak_abs(&g_ch[2][2000], 12000u) > 1000);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(bw_synth_motor_params(&synth, v)->waveform ==
                           BW_WAVEFORM_OFF &&
                       bw_synth_motor_params(&synth, v)->amplitude_pct == 0u);
    }

    /* Clear/off/stop all drop the active Random Sequence slot. */
    BW_TEST_ASSERT(bw_synth_clear_pattern(&synth, 20u));
    BW_TEST_ASSERT(!bw_synth_pattern_active(&synth));
    BW_TEST_ASSERT(!bw_synth_pattern_is_random(&synth));
    BW_TEST_ASSERT(bw_synth_random_params(&synth) == NULL);
    render_into_global(&synth, 1000u);

    BW_TEST_ASSERT(bw_synth_set_random(&synth, &cfg, 43u));
    BW_TEST_ASSERT(bw_synth_pattern_off(&synth, 20u));
    BW_TEST_ASSERT(!bw_synth_pattern_active(&synth));
    BW_TEST_ASSERT(!bw_synth_pattern_is_random(&synth));
    render_into_global(&synth, 1000u);

    BW_TEST_ASSERT(bw_synth_set_random(&synth, &cfg, 44u));
    BW_TEST_ASSERT(bw_synth_set_run(&synth, 0u, 20u));
    BW_TEST_ASSERT(!bw_synth_pattern_active(&synth));
    BW_TEST_ASSERT(!bw_synth_pattern_is_random(&synth));

    /* A normal kind replaces Random Sequence cleanly. */
    BW_TEST_ASSERT(bw_synth_set_random(&synth, &cfg, 45u));
    bw_pattern_params_t gate = synth_pattern_gate();
    BW_TEST_ASSERT(bw_synth_set_pattern(&synth, &gate));
    BW_TEST_ASSERT(bw_synth_pattern_active(&synth));
    BW_TEST_ASSERT(!bw_synth_pattern_is_random(&synth));
    BW_TEST_ASSERT(bw_synth_random_params(&synth) == NULL);
    BW_TEST_ASSERT(bw_synth_pattern_params(&synth)->kind == BW_PATTERN_KIND_GATE);

    BW_TEST_PASS("random pattern lifecycle, 16 kHz duration timer, crossfade, mask and preemption");
}

static void test_synth_random_safety_limiter(void)
{
    int16_t expected50 = (int16_t)((BW_SYNTH_PCM_MAX * 50 + 50) / 100);
    int16_t expected75 = (int16_t)((BW_SYNTH_PCM_MAX * 75 + 50) / 100);

    bw_random_params_t cfg = {
        .kind = BW_PATTERN_KIND_RANDOM,
        .motor_mask = 0x07,
        .kind_mask = 0x04, /* SWELL only */
        .waveform_mask = 0x01, /* sine only */
        .envelope_mask = 0x01,
        .duration_min_s = 30,
        .duration_max_s = 30,
        .frequency_min_10hz = 20, /* 200 Hz */
        .frequency_max_10hz = 20,
        .rate_min_half_hz = 2, /* 1 Hz */
        .rate_max_half_hz = 2,
        .duty_min_pct = 50,
        .duty_max_pct = 50,
        .depth_min_pct = 0, /* constant 100 % envelope */
        .depth_max_pct = 0,
        .amplitude_min_pct = 100,
        .amplitude_max_pct = 100,
    };
    bw_synth_t synth;
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_random(&synth, &cfg, 7u));
    render_long_at(&synth, 0u, LIMITER_LONG_FRAMES);

    int16_t early = peak_abs(&g_long[0][16000u], 16000u);
    BW_TEST_ASSERT(early >= 32000);
    int16_t mid = peak_abs(&g_long[0][48000u], 16000u); /* 3-4 s */
    BW_TEST_ASSERT(mid <= expected75 + 40 && mid >= expected75 - 100);
    int16_t late = peak_abs(&g_long[0][83200u], 12800u); /* 5.2-6 s */
    BW_TEST_ASSERT(late <= expected50 + 40 && late >= expected50 - 100);
    const bw_random_params_t *stored = bw_synth_random_params(&synth);
    BW_TEST_ASSERT(stored != NULL && stored->amplitude_max_pct == 100u);
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(bw_synth_motor_params(&synth, v)->amplitude_pct == 0u);
    }

    /* Master 50 % scales random segments down; limiter timers stay idle. */
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_synth_set_global(&synth, 50u, 0u, 20u));
    BW_TEST_ASSERT(bw_synth_set_random(&synth, &cfg, 8u));
    render_long_at(&synth, 0u, LIMITER_LONG_FRAMES);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_high_samples == 0u);
    BW_TEST_ASSERT(synth.voices[0].limiter.above_peak_samples == 0u);

    BW_TEST_PASS("random pattern safety ceiling, master scaling and limiter interaction");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"synth_contract_normalization", test_contract_normalization},
    {"synth_waveform_frequency", test_waveform_frequency},
    {"synth_amplitude_bounds", test_amplitude_bounds},
    {"synth_phase_continuity", test_phase_continuity},
    {"synth_ramp_block_boundary", test_ramp_block_boundary},
    {"synth_soft_start_stop_global", test_soft_start_stop_global},
    {"synth_stopped_store_resume", test_stopped_store_resume},
    {"synth_I1_continuity", test_i1_continuity},
    {"synth_I2_independence", test_i2_independence},
    {"synth_I3_inactive_zero_state", test_i3_inactive_zero_state},
    {"synth_I5_safety_clamps", test_i5_safety_clamps},
    {"synth_no_dynamic_allocation", test_no_dynamic_allocation},
    {"synth_pattern_gate_mask", test_pattern_gate_mask},
    {"synth_pattern_beat_ceiling", test_pattern_beat_ceiling},
    {"synth_pattern_ramps_and_stop", test_pattern_ramps_and_stop},
    {"synth_pattern_stop_no_live_leak", test_pattern_stop_no_live_leak},
    {"synth_pattern_amplitude_switch", test_pattern_amplitude_switch},
    {"synth_pattern_restart_during_stop_ramp",
     test_pattern_restart_during_stop_ramp},
    {"synth_limiter_live_timing_and_click",
     test_limiter_live_timing_and_click},
    {"synth_limiter_threshold_variants",
     test_limiter_threshold_variants},
    {"synth_limiter_independence_and_reset",
     test_limiter_independence_and_reset},
    {"synth_limiter_pattern_envelope_interaction",
     test_limiter_pattern_envelope_interaction},
    {"synth_random_pattern_lifecycle",
     test_synth_random_pattern_lifecycle},
    {"synth_random_safety_limiter",
     test_synth_random_safety_limiter},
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
