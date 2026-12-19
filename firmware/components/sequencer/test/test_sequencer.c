#include "bw_test.h"
#include "safety_limits.h"
#include "sequencer.h"
#include "synth.h"

#include <stdlib.h>
#include <string.h>

#define TEST_CAPTURE 12000u
#define TEST_BLOCK 256u

static int16_t g_raw[BW_SYNTH_VOICES][TEST_CAPTURE];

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

static bw_motor_params_t motor_off(uint16_t ramp_ms)
{
    return motor_params(BW_WAVEFORM_OFF, 0u, 0u, 0u, ramp_ms);
}

static bw_sequencer_step_t make_step(uint16_t duration_ms,
                                     bw_motor_params_t motor0,
                                     bw_motor_params_t motor1,
                                     bw_motor_params_t motor2)
{
    bw_sequencer_step_t step = {
        .duration_ms = duration_ms,
        .motor = {motor0, motor1, motor2},
    };
    return step;
}

static bw_sequencer_step_t simple_step(uint16_t duration_ms,
                                       uint16_t frequency_hz,
                                       uint8_t amplitude_pct,
                                       uint16_t ramp_ms)
{
    return make_step(duration_ms,
                     motor_params(BW_WAVEFORM_SINE, frequency_hz,
                                  amplitude_pct, 0u, ramp_ms),
                     motor_off(ramp_ms), motor_off(ramp_ms));
}

static void render_global(bw_sequencer_t *seq, bw_synth_t *synth,
                          size_t offset, size_t frames)
{
    int16_t *out[BW_SYNTH_VOICES] = {
        g_raw[0] + offset, g_raw[1] + offset, g_raw[2] + offset};
    bw_sequencer_render(seq, synth, out, frames);
}

static void render_buffer(bw_sequencer_t *seq, bw_synth_t *synth,
                          int16_t *const ch[BW_SYNTH_VOICES], size_t offset,
                          size_t frames)
{
    int16_t *out[BW_SYNTH_VOICES] = {
        ch[0] ? ch[0] + offset : NULL,
        ch[1] ? ch[1] + offset : NULL,
        ch[2] ? ch[2] + offset : NULL,
    };
    bw_sequencer_render(seq, synth, out, frames);
}

static bool motor_eq(const bw_motor_params_t *a, const bw_motor_params_t *b)
{
    return a->waveform == b->waveform &&
           a->frequency_hz == b->frequency_hz &&
           a->amplitude_pct == b->amplitude_pct &&
           a->phase_deg == b->phase_deg &&
           a->ramp_ms == b->ramp_ms;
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
                               int32_t *previous, bool *has_previous)
{
    int32_t max_step = 0;
    for (size_t i = 0; i < count; i++) {
        int32_t value = (int32_t)samples[i];
        if (*has_previous) {
            int32_t diff = i32_abs(value - *previous);
            if (diff > max_step) {
                max_step = diff;
            }
        }
        *previous = value;
        *has_previous = true;
    }
    return max_step;
}

static int32_t max_step_channel(const int16_t *samples, size_t count)
{
    int32_t previous = 0;
    bool has_previous = false;
    return max_sample_step(samples, count, &previous, &has_previous);
}

static void build_sequence(bw_sequencer_t *seq, const bw_sequencer_step_t *steps,
                           uint8_t count, uint8_t loop_mode, uint16_t loop_count)
{
    bw_sequencer_init(seq);
    BW_TEST_ASSERT(bw_sequencer_clear_staging(seq) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_append(seq, 0u, count, steps) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_commit(seq, loop_mode, loop_count) ==
                   BW_SEQ_OK);
}

static void test_step_wire_format(void)
{
    /* Fixture F9 step (docs/protocol.md section 10): 1000 ms; motor 1 sine
     * 200 Hz 20 % 0 deg ramp 50 ms; motors 2/3 off at 0 Hz, ramp 50 ms. */
    static const uint8_t f9[BW_SEQUENCER_WIRE_STEP_SIZE] = {
        0xe8, 0x03, 0x01, 0xc8, 0x00, 0x14, 0x00, 0x00, 0x32, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x32, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x32, 0x00,
    };

    bw_sequencer_step_t step;
    BW_TEST_ASSERT(bw_sequencer_step_from_wire(f9, &step));
    BW_TEST_ASSERT(step.duration_ms == 1000u);
    BW_TEST_ASSERT(step.motor[0].waveform == BW_WAVEFORM_SINE);
    BW_TEST_ASSERT(step.motor[0].frequency_hz == 200u);
    BW_TEST_ASSERT(step.motor[0].amplitude_pct == 20u);
    BW_TEST_ASSERT(step.motor[0].phase_deg == 0u);
    BW_TEST_ASSERT(step.motor[0].ramp_ms == 50u);
    for (uint8_t v = 1u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(step.motor[v].waveform == BW_WAVEFORM_OFF);
        BW_TEST_ASSERT(step.motor[v].frequency_hz == 0u);
        BW_TEST_ASSERT(step.motor[v].amplitude_pct == 0u);
        BW_TEST_ASSERT(step.motor[v].phase_deg == 0u);
        BW_TEST_ASSERT(step.motor[v].ramp_ms == 50u);
    }

    uint8_t reencoded[BW_SEQUENCER_WIRE_STEP_SIZE];
    bw_sequencer_step_to_wire(&step, reencoded);
    BW_TEST_ASSERT(memcmp(f9, reencoded, sizeof(f9)) == 0);

    /* Wire decoding normalises per docs/protocol.md section 5.1. */
    bw_sequencer_step_t raw = make_step(
        10u, motor_params(BW_WAVEFORM_SINE, 0u, 5u, 360u, 0u),
        motor_off(50u), motor_off(50u));
    uint8_t raw_wire[BW_SEQUENCER_WIRE_STEP_SIZE];
    bw_sequencer_step_to_wire(&raw, raw_wire);
    bw_sequencer_step_t normalized;
    BW_TEST_ASSERT(bw_sequencer_step_from_wire(raw_wire, &normalized));
    BW_TEST_ASSERT(normalized.motor[0].waveform == BW_WAVEFORM_OFF);
    BW_TEST_ASSERT(normalized.motor[0].frequency_hz == 0u);
    BW_TEST_ASSERT(normalized.motor[0].amplitude_pct == 5u);
    BW_TEST_ASSERT(normalized.motor[0].phase_deg == 0u);
    BW_TEST_ASSERT(normalized.motor[0].ramp_ms == 20u);

    /* Each invalid field rejects the whole step and leaves *out unchanged. */
    struct {
        size_t offset;
        size_t size;
        uint16_t value;
    } cases[] = {
        {0u, 2u, 0u},     /* duration_ms = 0 */
        {2u, 1u, 4u},     /* waveform = 4 */
        {3u, 2u, 19u},    /* frequency 19 Hz */
        {3u, 2u, 1001u},  /* frequency above default ceiling */
        {5u, 1u, 101u},   /* amplitude > 100 % */
        {6u, 2u, 361u},   /* phase > 360 deg */
        {8u, 2u, 5001u},  /* ramp > 5000 ms */
    };

    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        uint8_t bad[BW_SEQUENCER_WIRE_STEP_SIZE];
        memcpy(bad, f9, sizeof(bad));
        if (cases[i].size == 1u) {
            bad[cases[i].offset] = (uint8_t)cases[i].value;
        } else {
            bad[cases[i].offset] = (uint8_t)(cases[i].value & 0xFFu);
            bad[cases[i].offset + 1u] =
                (uint8_t)((cases[i].value >> 8) & 0xFFu);
        }
        bw_sequencer_step_t untouched = make_step(
            1234u, motor_off(20u), motor_off(20u), motor_off(20u));
        BW_TEST_ASSERT(!bw_sequencer_step_from_wire(bad, &untouched));
        BW_TEST_ASSERT(untouched.duration_ms == 1234u);
    }

    BW_TEST_PASS("step wire format matches F9 and rejects invalid fields");
}

static void test_timing_total_duration(void)
{
    bw_sequencer_t seq;
    bw_synth_t synth;
    bw_synth_init(&synth);

    bw_sequencer_step_t steps[3] = {
        simple_step(100u, 200u, 10u, 20u),
        make_step(250u,
                  motor_params(BW_WAVEFORM_TRIANGLE, 300u, 8u, 0u, 20u),
                  motor_off(20u), motor_off(20u)),
        make_step(50u,
                  motor_params(BW_WAVEFORM_PULSE, 500u, 5u, 0u, 20u),
                  motor_off(20u), motor_off(20u)),
    };
    build_sequence(&seq, steps, 3u, BW_SEQ_LOOP_ONCE, 0u);

    bw_sequencer_status_t st;
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_IDLE);
    BW_TEST_ASSERT(st.play_state == 0u);
    BW_TEST_ASSERT(st.active_step_count == 3u);
    BW_TEST_ASSERT(st.staging_step_count == 0u);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);
    BW_TEST_ASSERT(st.loop_mode == BW_SEQ_LOOP_ONCE);

    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.play_state == 1u);
    BW_TEST_ASSERT(st.current_step == 0u);
    BW_TEST_ASSERT(st.step_elapsed_ms == 0u);
    BW_TEST_ASSERT(st.loops_completed == 0u);

    /* Step 0: 100 ms = 1600 samples at 16 kHz. */
    render_global(&seq, &synth, 0u, 1599u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 0u);
    BW_TEST_ASSERT(st.step_elapsed_ms == 99u);

    render_global(&seq, &synth, 1599u, 1u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.current_step == 1u);
    BW_TEST_ASSERT(st.step_elapsed_ms == 0u);
    BW_TEST_ASSERT(st.loops_completed == 0u);

    /* Step 1: 250 ms = 4000 samples. */
    render_global(&seq, &synth, 1600u, 3999u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.current_step == 1u);
    BW_TEST_ASSERT(st.step_elapsed_ms == 249u);

    render_global(&seq, &synth, 5599u, 1u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.current_step == 2u);
    BW_TEST_ASSERT(st.step_elapsed_ms == 0u);

    /* Step 2: 50 ms = 800 samples; total = 400 ms = 6400 samples. */
    render_global(&seq, &synth, 5600u, 799u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 2u);

    render_global(&seq, &synth, 6399u, 1u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_IDLE);
    BW_TEST_ASSERT(st.play_state == 0u);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);
    BW_TEST_ASSERT(st.step_elapsed_ms == 0u);
    BW_TEST_ASSERT(st.loops_completed == 1u);

    /* Timing is exactly the sum of steps: 1599 + 1 + 3999 + 1 + 799 + 1. */
    BW_TEST_PASS("timing: multi-step total duration equals sum at 16 kHz");
}

static void test_deterministic_stepping(void)
{
    bw_sequencer_step_t steps[3] = {
        simple_step(37u, 200u, 10u, 20u),
        simple_step(53u, 300u, 8u, 20u),
        simple_step(29u, 450u, 6u, 20u),
    };
    const size_t total = 37u * 16u + 53u * 16u + 29u * 16u; /* 1904 */

    static int16_t ref[BW_SYNTH_VOICES][2048];
    static int16_t alt[BW_SYNTH_VOICES][2048];

    bw_sequencer_t seq_a;
    bw_synth_t synth_a;
    bw_synth_init(&synth_a);
    build_sequence(&seq_a, steps, 3u, BW_SEQ_LOOP_ONCE, 0u);
    BW_TEST_ASSERT(bw_sequencer_start(&seq_a, &synth_a) == BW_SEQ_OK);

    /* Run A: many irregular block sizes. */
    int16_t *ref_ptrs[BW_SYNTH_VOICES] = {ref[0], ref[1], ref[2]};
    size_t done = 0u;
    uint32_t block = 1u;
    while (done < total) {
        size_t n = block;
        if (n > total - done) {
            n = total - done;
        }
        render_buffer(&seq_a, &synth_a, ref_ptrs, done, n);
        done += n;
        block = (block * 3u + 5u) % 53u + 1u;
    }
    bw_sequencer_status_t st_a;
    bw_sequencer_status(&seq_a, &st_a);

    /* Run B: different block schedule (two large blocks). */
    bw_sequencer_t seq_b;
    bw_synth_t synth_b;
    bw_synth_init(&synth_b);
    build_sequence(&seq_b, steps, 3u, BW_SEQ_LOOP_ONCE, 0u);
    BW_TEST_ASSERT(bw_sequencer_start(&seq_b, &synth_b) == BW_SEQ_OK);
    int16_t *alt_ptrs[BW_SYNTH_VOICES] = {alt[0], alt[1], alt[2]};
    render_buffer(&seq_b, &synth_b, alt_ptrs, 0u, 1000u);
    render_buffer(&seq_b, &synth_b, alt_ptrs, 1000u, total - 1000u);
    bw_sequencer_status_t st_b;
    bw_sequencer_status(&seq_b, &st_b);

    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(memcmp(ref[v], alt[v], total * sizeof(int16_t)) ==
                       0);
    }
    BW_TEST_ASSERT(st_a.state == st_b.state);
    BW_TEST_ASSERT(st_a.current_step == st_b.current_step);
    BW_TEST_ASSERT(st_a.loops_completed == st_b.loops_completed);
    BW_TEST_ASSERT(st_a.error_code == st_b.error_code);
    BW_TEST_ASSERT(peak_abs(ref[0], total) > 300);

    BW_TEST_PASS("deterministic stepping independent of render block size");
}

static void test_loop_modes(void)
{
    bw_sequencer_step_t steps[2] = {
        simple_step(10u, 200u, 10u, 20u),
        simple_step(10u, 300u, 8u, 20u),
    };
    const size_t pass_samples = 10u * 16u * 2u; /* 320 */

    /* ONCE: one pass then IDLE with loops_completed = 1. */
    bw_sequencer_t once_seq;
    bw_synth_t once_synth;
    bw_synth_init(&once_synth);
    build_sequence(&once_seq, steps, 2u, BW_SEQ_LOOP_ONCE, 0u);
    BW_TEST_ASSERT(bw_sequencer_start(&once_seq, &once_synth) == BW_SEQ_OK);
    render_global(&once_seq, &once_synth, 0u, pass_samples - 1u);
    bw_sequencer_status_t st;
    bw_sequencer_status(&once_seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 1u);
    BW_TEST_ASSERT(st.loops_completed == 0u);
    render_global(&once_seq, &once_synth, pass_samples - 1u, 1u);
    bw_sequencer_status(&once_seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_IDLE);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);
    BW_TEST_ASSERT(st.loops_completed == 1u);

    /* REPEAT 3: wrap after passes 1 and 2, IDLE after pass 3. */
    bw_sequencer_t rep_seq;
    bw_synth_t rep_synth;
    bw_synth_init(&rep_synth);
    build_sequence(&rep_seq, steps, 2u, BW_SEQ_LOOP_REPEAT, 3u);
    BW_TEST_ASSERT(bw_sequencer_start(&rep_seq, &rep_synth) == BW_SEQ_OK);
    render_global(&rep_seq, &rep_synth, 0u, pass_samples);
    bw_sequencer_status(&rep_seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 0u);
    BW_TEST_ASSERT(st.loops_completed == 1u);

    render_global(&rep_seq, &rep_synth, pass_samples, pass_samples);
    bw_sequencer_status(&rep_seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 0u);
    BW_TEST_ASSERT(st.loops_completed == 2u);

    render_global(&rep_seq, &rep_synth, 2u * pass_samples, pass_samples);
    bw_sequencer_status(&rep_seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_IDLE);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);
    BW_TEST_ASSERT(st.loops_completed == 3u);

    /* FOREVER: wraps every pass and keeps playing. */
    bw_sequencer_t forever_seq;
    bw_synth_t forever_synth;
    bw_synth_init(&forever_synth);
    build_sequence(&forever_seq, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(bw_sequencer_start(&forever_seq, &forever_synth) ==
                   BW_SEQ_OK);
    render_global(&forever_seq, &forever_synth, 0u, 5u * pass_samples);
    bw_sequencer_status(&forever_seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 0u);
    BW_TEST_ASSERT(st.loops_completed == 5u);

    /* Commit loop metadata validation. */
    bw_sequencer_t vseq;
    bw_sequencer_init(&vseq);
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&vseq) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_append(&vseq, 0u, 1u, steps) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_commit(&vseq, 3u, 0u) ==
                   BW_SEQ_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(bw_sequencer_commit(&vseq, 1u, 0u) ==
                   BW_SEQ_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(bw_sequencer_commit(&vseq, 0u, 1u) ==
                   BW_SEQ_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(bw_sequencer_commit(&vseq, 2u, 1u) ==
                   BW_SEQ_ERR_OUT_OF_RANGE);
    bw_sequencer_status(&vseq, &st);
    BW_TEST_ASSERT(st.active_step_count == 0u);
    BW_TEST_ASSERT(st.error_code == BW_SEQ_ERR_OUT_OF_RANGE);

    BW_TEST_PASS("loop modes: ONCE, REPEAT count, FOREVER and validation");
}

static void test_128_step_capacity(void)
{
    bw_sequencer_t seq;
    bw_sequencer_init(&seq);
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&seq) == BW_SEQ_OK);

    bw_sequencer_step_t batch[BW_MAX_STEPS_PER_APPEND];
    for (uint8_t i = 0u; i < BW_MAX_STEPS_PER_APPEND; i++) {
        batch[i] = simple_step(1u, (uint16_t)(200u + i), 10u, 20u);
    }
    for (uint8_t base = 0u; base < BW_SEQUENCER_MAX_STEPS;
         base = (uint8_t)(base + BW_MAX_STEPS_PER_APPEND)) {
        BW_TEST_ASSERT(bw_sequencer_append(&seq, base,
                                           BW_MAX_STEPS_PER_APPEND,
                                           batch) == BW_SEQ_OK);
    }

    bw_sequencer_status_t st;
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.staging_step_count == BW_SEQUENCER_MAX_STEPS);
    BW_TEST_ASSERT(st.active_step_count == 0u);

    /* One more step is rejected and leaves staging at exactly 128. */
    bw_sequencer_step_t extra = simple_step(1u, 250u, 10u, 20u);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 128u, 1u, &extra) ==
                   BW_SEQ_ERR_SEQUENCE_TOO_LARGE);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 1u, &extra) ==
                   BW_SEQ_ERR_SEQUENCE_CHUNK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.staging_step_count == BW_SEQUENCER_MAX_STEPS);
    BW_TEST_ASSERT(st.error_code == BW_SEQ_ERR_SEQUENCE_CHUNK);

    BW_TEST_ASSERT(bw_sequencer_commit(&seq, BW_SEQ_LOOP_ONCE, 0u) ==
                   BW_SEQ_OK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.active_step_count == BW_SEQUENCER_MAX_STEPS);
    BW_TEST_ASSERT(st.staging_step_count == 0u);

    /* The 128-step table plays all 2048 samples (128 x 1 ms x 16). */
    bw_synth_t synth;
    bw_synth_init(&synth);
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);
    render_global(&seq, &synth, 0u, 2047u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 127u);
    render_global(&seq, &synth, 2047u, 1u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_IDLE);
    BW_TEST_ASSERT(st.loops_completed == 1u);
    BW_TEST_ASSERT(st.active_step_count == BW_SEQUENCER_MAX_STEPS);

    /* Crossing the 128-step boundary while a table is active leaves the
     * active table untouched. */
    static bw_seq_table_t active_before;
    active_before = seq.active;
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&seq) == BW_SEQ_OK);
    for (uint8_t base = 0u; base < 120u;
         base = (uint8_t)(base + BW_MAX_STEPS_PER_APPEND)) {
        BW_TEST_ASSERT(bw_sequencer_append(&seq, base,
                                           BW_MAX_STEPS_PER_APPEND,
                                           batch) == BW_SEQ_OK);
    }
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 120u, 5u, batch) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 125u, 4u, batch) ==
                   BW_SEQ_ERR_SEQUENCE_TOO_LARGE);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.staging_step_count == 125u);
    BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                          sizeof(seq.active)) == 0);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 125u, 3u, batch) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_commit(&seq, BW_SEQ_LOOP_FOREVER, 0u) ==
                   BW_SEQ_OK);
    active_before = seq.active;

    /* Invalid steps are rejected atomically without changing staging. */
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&seq) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 1u, batch) == BW_SEQ_OK);
    bw_sequencer_step_t valid = simple_step(5u, 200u, 10u, 20u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.staging_step_count == 1u);

    struct {
        bw_sequencer_step_t step;
    } invalid_steps[] = {
        {make_step(0u, motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u),
                   motor_off(20u), motor_off(20u))},
        {make_step(5u, motor_params(4u, 200u, 10u, 0u, 20u),
                   motor_off(20u), motor_off(20u))},
        {make_step(5u, motor_params(BW_WAVEFORM_SINE, 19u, 10u, 0u, 20u),
                   motor_off(20u), motor_off(20u))},
        {make_step(5u, motor_params(BW_WAVEFORM_SINE, 1001u, 10u, 0u, 20u),
                   motor_off(20u), motor_off(20u))},
        {make_step(5u, motor_params(BW_WAVEFORM_SINE, 200u, 101u, 0u, 20u),
                   motor_off(20u), motor_off(20u))},
        {make_step(5u, motor_params(BW_WAVEFORM_SINE, 200u, 10u, 361u, 20u),
                   motor_off(20u), motor_off(20u))},
        {make_step(5u, motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 5001u),
                   motor_off(20u), motor_off(20u))},
    };
    for (size_t i = 0u; i < sizeof(invalid_steps) / sizeof(invalid_steps[0]);
         i++) {
        BW_TEST_ASSERT(bw_sequencer_append(&seq, 1u, 1u,
                                           &invalid_steps[i].step) ==
                       BW_SEQ_ERR_OUT_OF_RANGE);
        bw_sequencer_status(&seq, &st);
        BW_TEST_ASSERT(st.staging_step_count == 1u);
        BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                              sizeof(seq.active)) == 0);
    }

    BW_TEST_ASSERT(bw_sequencer_append(&seq, 1u, 0u, &valid) ==
                   BW_SEQ_ERR_BAD_ARGUMENT);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 1u, 9u, &valid) ==
                   BW_SEQ_ERR_BAD_ARGUMENT);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 2u, 1u, &valid) ==
                   BW_SEQ_ERR_SEQUENCE_CHUNK);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 1u, &valid) ==
                   BW_SEQ_ERR_SEQUENCE_CHUNK);

    /* Appended raw parameters are stored normalised. */
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&seq) == BW_SEQ_OK);
    bw_sequencer_step_t unnormalized = make_step(
        5u, motor_params(BW_WAVEFORM_SINE, 0u, 5u, 360u, 0u),
        motor_off(0u), motor_off(5001u));
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 1u, &unnormalized) ==
                   BW_SEQ_ERR_OUT_OF_RANGE);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.staging_step_count == 0u);
    unnormalized.motor[2] = motor_off(50u);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 1u, &unnormalized) ==
                   BW_SEQ_OK);
    BW_TEST_ASSERT(seq.staging.steps[0].motor[0].waveform == BW_WAVEFORM_OFF);
    BW_TEST_ASSERT(seq.staging.steps[0].motor[0].frequency_hz == 0u);
    BW_TEST_ASSERT(seq.staging.steps[0].motor[0].phase_deg == 0u);
    BW_TEST_ASSERT(seq.staging.steps[0].motor[0].ramp_ms == 20u);

    BW_TEST_PASS("128-step table handled; oversized/invalid rejected atomically");
}

static void test_atomic_commit(void)
{
    bw_sequencer_step_t pair[2] = {
        simple_step(100u, 200u, 10u, 20u),
        simple_step(100u, 300u, 8u, 20u),
    };
    bw_sequencer_t seq;
    bw_synth_t synth;
    bw_synth_init(&synth);
    build_sequence(&seq, pair, 2u, BW_SEQ_LOOP_FOREVER, 0u);

    bw_seq_table_t active_before = seq.active;
    bw_sequencer_status_t st;
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.active_step_count == 2u);
    BW_TEST_ASSERT(st.loop_mode == BW_SEQ_LOOP_FOREVER);

    /* An incomplete upload in staging does not touch the active table. */
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&seq) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 1u, pair) == BW_SEQ_OK);
    BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                          sizeof(seq.active)) == 0);

    /* Failed commit while playing is INVALID_STATE; active and staging live
     * are unchanged and playback keeps stepping on the old table. */
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);
    render_global(&seq, &synth, 0u, 1000u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.current_step == 0u);
    BW_TEST_ASSERT(st.step_elapsed_ms == 62u); /* 1000 / 16 */
    BW_TEST_ASSERT(bw_sequencer_commit(&seq, BW_SEQ_LOOP_ONCE, 0u) ==
                   BW_SEQ_ERR_INVALID_STATE);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.error_code == BW_SEQ_ERR_INVALID_STATE);
    BW_TEST_ASSERT(st.active_step_count == 2u);
    BW_TEST_ASSERT(st.staging_step_count == 1u);
    BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                          sizeof(seq.active)) == 0);

    /* Staging clear/append during playback only affect staging. */
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&seq) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 1u, &pair[1]) == BW_SEQ_OK);
    BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                          sizeof(seq.active)) == 0);
    render_global(&seq, &synth, 1000u, 500u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.current_step == 0u); /* still old 1600-sample step */
    BW_TEST_ASSERT(st.step_elapsed_ms == 93u); /* 1500 / 16 */

    /* Stop and exercise failed commits; active table stays untouched. */
    BW_TEST_ASSERT(bw_sequencer_stop(&seq, &synth) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&seq) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_commit(&seq, BW_SEQ_LOOP_ONCE, 0u) ==
                   BW_SEQ_ERR_SEQUENCE_INVALID);
    BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                          sizeof(seq.active)) == 0);

    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 1u, &pair[1]) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_commit(&seq, 3u, 0u) ==
                   BW_SEQ_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(bw_sequencer_commit(&seq, BW_SEQ_LOOP_REPEAT, 0u) ==
                   BW_SEQ_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(bw_sequencer_commit(&seq, BW_SEQ_LOOP_ONCE, 1u) ==
                   BW_SEQ_ERR_OUT_OF_RANGE);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.staging_step_count == 1u);
    BW_TEST_ASSERT(st.active_step_count == 2u);
    BW_TEST_ASSERT(st.loop_mode == BW_SEQ_LOOP_FOREVER);
    BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                          sizeof(seq.active)) == 0);

    /* A valid commit finally replaces the active table and clears staging. */
    BW_TEST_ASSERT(bw_sequencer_commit(&seq, BW_SEQ_LOOP_REPEAT, 4u) ==
                   BW_SEQ_OK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.active_step_count == 1u);
    BW_TEST_ASSERT(st.staging_step_count == 0u);
    BW_TEST_ASSERT(st.loop_mode == BW_SEQ_LOOP_REPEAT);
    BW_TEST_ASSERT(st.loop_count == 4u);
    BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                          sizeof(seq.active)) != 0);

    BW_TEST_PASS("atomic commit: failed/incomplete uploads leave active intact");
}

static void test_step_ramps_and_continuity(void)
{
    bw_sequencer_step_t steps[2] = {
        make_step(50u,
                  motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u),
                  motor_params(BW_WAVEFORM_SINE, 300u, 8u, 0u, 20u),
                  motor_params(BW_WAVEFORM_SINE, 400u, 5u, 0u, 20u)),
        make_step(100u,
                  motor_params(BW_WAVEFORM_TRIANGLE, 300u, 6u, 90u, 100u),
                  motor_params(BW_WAVEFORM_SINE, 500u, 7u, 180u, 20u),
                  motor_params(BW_WAVEFORM_SINE, 100u, 9u, 180u, 300u)),
    };
    bw_sequencer_t seq;
    bw_synth_t synth;
    bw_synth_init(&synth);
    build_sequence(&seq, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);

    /* Finish step 0 (50 ms = 800 samples): the boundary applies step 1's
     * per-motor ramp_ms values to the synth glides. */
    render_global(&seq, &synth, 0u, 800u);
    bw_sequencer_status_t st;
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 1u);
    BW_TEST_ASSERT(st.step_elapsed_ms == 0u);

    BW_TEST_ASSERT(synth.voices[0].amp_q16.total == 100u * 16u);
    BW_TEST_ASSERT(synth.voices[0].freq_q16.total == 100u * 16u);
    BW_TEST_ASSERT(synth.voices[0].phase_q16.total == 100u * 16u);
    BW_TEST_ASSERT(synth.voices[1].amp_q16.total == 20u * 16u);
    BW_TEST_ASSERT(synth.voices[1].freq_q16.total == 20u * 16u);
    BW_TEST_ASSERT(synth.voices[1].phase_q16.total == 20u * 16u);
    BW_TEST_ASSERT(synth.voices[2].amp_q16.total == 300u * 16u);
    BW_TEST_ASSERT(synth.voices[2].freq_q16.total == 300u * 16u);
    BW_TEST_ASSERT(synth.voices[2].phase_q16.total == 300u * 16u);

    /* Render through step 1 (1600 samples), its wrap to step 0 at sample
     * 2400, and a little of the new pass. */
    render_global(&seq, &synth, 800u, 1700u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 0u);
    BW_TEST_ASSERT(st.loops_completed == 1u);

    /* Step 0 ramps (20 ms) are re-applied on the wrap seam. */
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(synth.voices[v].freq_q16.total == 20u * 16u ||
                       synth.voices[v].freq_q16.total == 1);
    }

    int32_t worst_step = 0;
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        int32_t step = max_step_channel(g_raw[v], 2500u);
        if (step > worst_step) {
            worst_step = step;
        }
    }
    BW_TEST_ASSERT(worst_step <= 800);
    BW_TEST_ASSERT(peak_abs(g_raw[0], 2500u) > 1500);

    BW_TEST_PASS("step transitions apply per-step ramp_ms with bounded steps");
}

static void test_loop_seam_continuity(void)
{
    bw_sequencer_step_t steps[2] = {
        make_step(100u,
                  motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 50u),
                  motor_params(BW_WAVEFORM_SINE, 250u, 8u, 0u, 50u),
                  motor_params(BW_WAVEFORM_TRIANGLE, 300u, 6u, 0u, 50u)),
        make_step(100u,
                  motor_params(BW_WAVEFORM_TRIANGLE, 300u, 8u, 45u, 50u),
                  motor_params(BW_WAVEFORM_SINE, 150u, 9u, 180u, 50u),
                  motor_params(BW_WAVEFORM_SINE, 400u, 5u, 90u, 50u)),
    };
    bw_sequencer_t seq;
    bw_synth_t synth;
    bw_synth_init(&synth);
    build_sequence(&seq, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);

    /* 3 full passes = 3 * 200 ms = 9600 samples; seams at 3200 and 6400. */
    const size_t seam = 1600u * 2u;
    const size_t total = seam * 3u;
    render_global(&seq, &synth, 0u, total);
    bw_sequencer_status_t st;
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 0u);
    BW_TEST_ASSERT(st.loops_completed == 3u);

    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(max_step_channel(g_raw[v], total) <= 700);
    }
    for (size_t s = seam; s <= 2u * seam; s += seam) {
        BW_TEST_ASSERT(peak_abs(&g_raw[0][s - 200u], 400u) > 2000);
        BW_TEST_ASSERT(peak_abs(&g_raw[1][s - 200u], 400u) > 1500);
    }

    /* Single-step loop seam: retriggering identical targets is continuous. */
    bw_sequencer_step_t single = make_step(
        100u,
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 50u),
        motor_off(50u), motor_off(50u));
    bw_sequencer_t sseq;
    bw_synth_t ssynth;
    bw_synth_init(&ssynth);
    build_sequence(&sseq, &single, 1u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(bw_sequencer_start(&sseq, &ssynth) == BW_SEQ_OK);
    render_global(&sseq, &ssynth, 0u, 1600u * 3u);
    bw_sequencer_status(&sseq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.loops_completed == 3u);
    BW_TEST_ASSERT(max_step_channel(g_raw[0], 1600u * 3u) <= 600);
    BW_TEST_ASSERT(peak_abs(&g_raw[0][1400u], 400u) > 2000);

    BW_TEST_PASS("loop seam: seamless last-to-first with bounded discontinuity");
}

static void test_start_stop_latency(void)
{
    bw_sequencer_step_t step = simple_step(100u, 200u, 10u, 20u);
    bw_sequencer_t seq;
    bw_synth_t synth;
    bw_synth_init(&synth);
    build_sequence(&seq, &step, 1u, BW_SEQ_LOOP_FOREVER, 0u);

    bw_sequencer_status_t st;
    render_global(&seq, &synth, 0u, 100u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_IDLE);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(all_zero(g_raw[v], 100u));
    }

    /* Start takes effect within one render block (first sample of block 0). */
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.current_step == 0u);
    render_global(&seq, &synth, 100u, TEST_BLOCK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.step_elapsed_ms == TEST_BLOCK / 16u);
    BW_TEST_ASSERT(peak_abs(&g_raw[0][100u], TEST_BLOCK) > 1500);
    size_t first_nonzero = TEST_BLOCK;
    for (size_t i = 0u; i < TEST_BLOCK; i++) {
        if (g_raw[0][100u + i] != 0) {
            first_nonzero = i;
            break;
        }
    }
    BW_TEST_ASSERT(first_nonzero < 16u);

    /* Settle the 20 ms ramp, then stop: state changes immediately and the
     * 300 ms silence ramp is continuous and reaches exact zero. */
    render_global(&seq, &synth, 100u + TEST_BLOCK, 1200u);
    size_t settle_end = 100u + TEST_BLOCK + 1200u;
    BW_TEST_ASSERT(bw_sequencer_stop(&seq, &synth) == BW_SEQ_OK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_STOPPED);
    BW_TEST_ASSERT(st.play_state == 0u);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);
    BW_TEST_ASSERT(st.step_elapsed_ms == 0u);
    BW_TEST_ASSERT(st.loops_completed == 0u);

    const size_t fade_samples = BW_SILENCE_RAMP_MS * 16u; /* 4800 */
    render_global(&seq, &synth, settle_end, fade_samples);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_STOPPED);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);

    BW_TEST_ASSERT(peak_abs(&g_raw[0][settle_end], 320u) > 1000);
    size_t after_fade = settle_end + fade_samples;
    render_global(&seq, &synth, after_fade, 64u);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(max_step_channel(g_raw[v], after_fade) <= 600);
        BW_TEST_ASSERT(all_zero(&g_raw[v][after_fade], 64u));
    }

    /* Start from a latched-stopped synth (run_latch=0) still begins within
     * one block with a soft start. */
    BW_TEST_ASSERT(bw_synth_set_run(&synth, 0u, 20u) == true);
    size_t restart = after_fade + 64u;
    render_global(&seq, &synth, restart, 400u);
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_synth_global_params(&synth)->run_latch == 1u);
    render_global(&seq, &synth, restart + 400u, TEST_BLOCK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.loops_completed == 0u);
    BW_TEST_ASSERT(peak_abs(&g_raw[0][restart + 400u], TEST_BLOCK) > 1000);

    /* Starting from a stopped latch uses the shortest step-0 motor ramp for
     * the shared gate, so no motor's per-motor ramp is stretched. */
    bw_sequencer_t ramp_seq;
    bw_synth_t ramp_synth;
    bw_synth_init(&ramp_synth);
    bw_sequencer_step_t ramp_step = make_step(
        50u,
        motor_params(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u),
        motor_params(BW_WAVEFORM_TRIANGLE, 300u, 8u, 0u, 80u),
        motor_params(BW_WAVEFORM_SINE, 400u, 6u, 0u, 5000u));
    build_sequence(&ramp_seq, &ramp_step, 1u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(bw_synth_set_run(&ramp_synth, 0u, 20u) == true);
    static int16_t stop_block[BW_SYNTH_VOICES][400];
    int16_t *stop_out[BW_SYNTH_VOICES] = {
        stop_block[0], stop_block[1], stop_block[2]};
    bw_synth_render(&ramp_synth, stop_out, 400u); /* gate now fully closed */
    BW_TEST_ASSERT(bw_sequencer_start(&ramp_seq, &ramp_synth) == BW_SEQ_OK);
    BW_TEST_ASSERT(ramp_synth.output_gate_q16.total == 20u * 16u);
    BW_TEST_ASSERT(ramp_synth.voices[0].amp_q16.total == 20u * 16u);
    BW_TEST_ASSERT(ramp_synth.voices[1].amp_q16.total == 80u * 16u);
    BW_TEST_ASSERT(ramp_synth.voices[2].amp_q16.total == 5000u * 16u);

    BW_TEST_PASS("start/stop latency within one render block; smooth stop fade");
}

static void test_status_snapshot(void)
{
    bw_sequencer_t seq;
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_sequencer_init(&seq);

    bw_sequencer_status_t st;
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_IDLE);
    BW_TEST_ASSERT(st.play_state == 0u);
    BW_TEST_ASSERT(st.loop_mode == 0u);
    BW_TEST_ASSERT(st.loop_count == 0u);
    BW_TEST_ASSERT(st.staging_step_count == 0u);
    BW_TEST_ASSERT(st.active_step_count == 0u);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);
    BW_TEST_ASSERT(st.step_elapsed_ms == 0u);
    BW_TEST_ASSERT(st.loops_completed == 0u);
    BW_TEST_ASSERT(st.error_code == BW_SEQ_OK);

    /* Start without an active table fails and latches the error code. */
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) ==
                   BW_SEQ_ERR_INVALID_STATE);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.error_code == BW_SEQ_ERR_INVALID_STATE);

    bw_sequencer_step_t steps[2] = {
        simple_step(10u, 200u, 10u, 20u),
        simple_step(20u, 300u, 8u, 20u),
    };
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&seq) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 2u, steps) == BW_SEQ_OK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.error_code == BW_SEQ_OK);
    BW_TEST_ASSERT(st.staging_step_count == 2u);
    BW_TEST_ASSERT(st.active_step_count == 0u);

    BW_TEST_ASSERT(bw_sequencer_commit(&seq, BW_SEQ_LOOP_REPEAT, 2u) ==
                   BW_SEQ_OK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.loop_mode == BW_SEQ_LOOP_REPEAT);
    BW_TEST_ASSERT(st.loop_count == 2u);
    BW_TEST_ASSERT(st.staging_step_count == 0u);
    BW_TEST_ASSERT(st.active_step_count == 2u);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);

    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);
    render_global(&seq, &synth, 0u, 160u); /* 10 ms step 0 */
    render_global(&seq, &synth, 160u, 80u); /* 5 ms into 20 ms step 1 */
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(st.play_state == 1u);
    BW_TEST_ASSERT(st.current_step == 1u);
    BW_TEST_ASSERT(st.step_elapsed_ms == 5u);
    BW_TEST_ASSERT(st.loops_completed == 0u);

    BW_TEST_ASSERT(bw_sequencer_stop(&seq, &synth) == BW_SEQ_OK);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_STOPPED);
    BW_TEST_ASSERT(st.play_state == 0u);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);
    BW_TEST_ASSERT(st.step_elapsed_ms == 0u);
    BW_TEST_ASSERT(st.loop_mode == BW_SEQ_LOOP_REPEAT);
    BW_TEST_ASSERT(st.loop_count == 2u);
    BW_TEST_ASSERT(st.active_step_count == 2u);
    BW_TEST_ASSERT(st.loops_completed == 0u);

    BW_TEST_PASS("status snapshot reports state, step, loops and error code");
}

static void test_preserves_live_targets(void)
{
    bw_synth_t synth;
    bw_synth_init(&synth);
    bw_motor_params_t live[BW_SYNTH_VOICES] = {
        motor_params(BW_WAVEFORM_SINE, 220u, 9u, 30u, 60u),
        motor_params(BW_WAVEFORM_TRIANGLE, 330u, 7u, 90u, 80u),
        motor_params(BW_WAVEFORM_SINE, 440u, 5u, 180u, 100u),
    };
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(bw_synth_set_motor(&synth, v, &live[v]));
    }

    bw_sequencer_step_t steps[2] = {
        make_step(20u,
                  motor_params(BW_WAVEFORM_SINE, 150u, 7u, 0u, 20u),
                  motor_params(BW_WAVEFORM_TRIANGLE, 250u, 6u, 45u, 20u),
                  motor_params(BW_WAVEFORM_SINE, 350u, 6u, 90u, 20u)),
        make_step(20u,
                  motor_params(BW_WAVEFORM_TRIANGLE, 400u, 8u, 180u, 20u),
                  motor_params(BW_WAVEFORM_SINE, 500u, 5u, 270u, 20u),
                  motor_params(BW_WAVEFORM_TRIANGLE, 600u, 5u, 0u, 20u)),
    };
    bw_sequencer_t seq;
    build_sequence(&seq, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);

    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(motor_eq(bw_synth_motor_params(&synth, v), &live[v]));
    }

    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(motor_eq(bw_synth_motor_params(&synth, v), &live[v]));
    }

    render_global(&seq, &synth, 0u, 100u);
    render_global(&seq, &synth, 100u, 300u); /* crosses into step 1 */
    render_global(&seq, &synth, 400u, 1000u); /* wraps to step 0 */
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(motor_eq(bw_synth_motor_params(&synth, v), &live[v]));
    }

    BW_TEST_ASSERT(bw_sequencer_stop(&seq, &synth) == BW_SEQ_OK);
    render_global(&seq, &synth, 1400u, 4800u);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(motor_eq(bw_synth_motor_params(&synth, v), &live[v]));
    }

    /* Natural end fade also leaves stored live targets untouched. */
    BW_TEST_ASSERT(bw_sequencer_clear_staging(&seq) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_append(&seq, 0u, 1u, steps) == BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_commit(&seq, BW_SEQ_LOOP_ONCE, 0u) ==
                   BW_SEQ_OK);
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);
    render_global(&seq, &synth, 0u, 320u);
    BW_TEST_ASSERT(bw_sequencer_stop(&seq, &synth) == BW_SEQ_OK);
    render_global(&seq, &synth, 320u, 4800u);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(motor_eq(bw_synth_motor_params(&synth, v), &live[v]));
    }

    BW_TEST_PASS("sequence playback preserves stored live targets");
}

static void test_preempt(void)
{
    bw_sequencer_step_t steps[2] = {
        simple_step(20u, 200u, 10u, 20u),
        simple_step(20u, 300u, 8u, 20u),
    };
    bw_sequencer_t seq;
    bw_synth_t synth;
    bw_synth_init(&synth);
    build_sequence(&seq, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);

    /* One full pass (640 samples) plus 160 samples into step 0 of pass 2. */
    render_global(&seq, &synth, 0u, 800u);
    bw_sequencer_status_t before;
    bw_sequencer_status(&seq, &before);
    BW_TEST_ASSERT(before.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(before.loops_completed == 1u);
    BW_TEST_ASSERT(before.current_step == 0u);
    BW_TEST_ASSERT(before.step_elapsed_ms == 10u);

    bw_seq_table_t active_before = seq.active;
    bw_synth_t synth_before = synth;
    bw_sequencer_preempt(&seq);

    bw_sequencer_status_t after;
    bw_sequencer_status(&seq, &after);
    BW_TEST_ASSERT(after.state == BW_SEQ_STATE_STOPPED);
    BW_TEST_ASSERT(after.play_state == 0u);
    BW_TEST_ASSERT(after.current_step == 0xFFFFu);
    BW_TEST_ASSERT(after.step_elapsed_ms == 0u);
    BW_TEST_ASSERT(after.loops_completed == before.loops_completed);
    BW_TEST_ASSERT(after.active_step_count == before.active_step_count);
    BW_TEST_ASSERT(after.loop_mode == before.loop_mode);
    BW_TEST_ASSERT(after.loop_count == before.loop_count);
    BW_TEST_ASSERT(after.staging_step_count == before.staging_step_count);
    BW_TEST_ASSERT(after.error_code == BW_SEQ_OK);
    BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                          sizeof(seq.active)) == 0);
    BW_TEST_ASSERT(memcmp(&synth, &synth_before, sizeof(synth)) == 0);

    /* Synth output after preempt is untouched: rendering delegates straight
     * to the synth with the same sample stream as an un-preempted copy. */
    bw_synth_t control = synth_before;
    static int16_t control_raw[BW_SYNTH_VOICES][100];
    int16_t *control_out[BW_SYNTH_VOICES] = {
        control_raw[0], control_raw[1], control_raw[2]};
    render_global(&seq, &synth, 0u, 100u);
    bw_synth_render(&control, control_out, 100u);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(memcmp(g_raw[v], control_raw[v],
                              100u * sizeof(int16_t)) == 0);
    }
    bw_sequencer_status(&seq, &after);
    BW_TEST_ASSERT(after.state == BW_SEQ_STATE_STOPPED);
    BW_TEST_ASSERT(after.current_step == 0xFFFFu);
    BW_TEST_ASSERT(after.loops_completed == before.loops_completed);

    /* Preempt while not playing is a harmless no-op. */
    bw_synth_t stopped_before = synth;
    bw_sequencer_preempt(&seq);
    bw_sequencer_status(&seq, &after);
    BW_TEST_ASSERT(after.state == BW_SEQ_STATE_STOPPED);
    BW_TEST_ASSERT(after.loops_completed == before.loops_completed);
    BW_TEST_ASSERT(memcmp(&seq.active, &active_before,
                          sizeof(seq.active)) == 0);
    BW_TEST_ASSERT(memcmp(&synth, &stopped_before, sizeof(synth)) == 0);

    BW_TEST_PASS("preempt stops scheduling, preserves table/loops, no synth touch");
}

static void test_natural_end_fade(void)
{
    bw_sequencer_step_t step = simple_step(100u, 200u, 10u, 20u);
    bw_sequencer_t seq;
    bw_synth_t synth;
    bw_synth_init(&synth);
    build_sequence(&seq, &step, 1u, BW_SEQ_LOOP_ONCE, 0u);
    BW_TEST_ASSERT(bw_sequencer_start(&seq, &synth) == BW_SEQ_OK);

    /* 100 ms = 1600 samples; natural end starts the 300 ms silence fade. */
    const size_t step_samples = 1600u;
    const size_t fade_samples = BW_SILENCE_RAMP_MS * 16u; /* 4800 */
    render_global(&seq, &synth, 0u, step_samples);
    bw_sequencer_status_t st;
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_IDLE);
    BW_TEST_ASSERT(st.play_state == 0u);
    BW_TEST_ASSERT(st.current_step == 0xFFFFu);
    BW_TEST_ASSERT(st.step_elapsed_ms == 0u);
    BW_TEST_ASSERT(st.loops_completed == 1u);

    render_global(&seq, &synth, step_samples, fade_samples + 64u);
    bw_sequencer_status(&seq, &st);
    BW_TEST_ASSERT(st.state == BW_SEQ_STATE_IDLE);
    BW_TEST_ASSERT(st.loops_completed == 1u);

    BW_TEST_ASSERT(peak_abs(&g_raw[0][step_samples], 320u) > 1000);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(max_step_channel(g_raw[v],
                                        step_samples + fade_samples) <= 600);
        BW_TEST_ASSERT(all_zero(&g_raw[v][step_samples + fade_samples], 64u));
    }

    BW_TEST_PASS("natural end fades continuously to exact silence in 300 ms");
}

static void test_no_dynamic_allocation(void)
{
    static int16_t block[BW_SYNTH_VOICES][TEST_BLOCK];
    int16_t *out[BW_SYNTH_VOICES] = {block[0], block[1], block[2]};

#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 1;
    g_alloc_calls = 0;
#endif

    bw_sequencer_t seq;
    bw_synth_t synth;
    bw_sequencer_init(&seq);
    bw_synth_init(&synth);
    bw_sequencer_clear_staging(&seq);
    bw_sequencer_step_t steps[2] = {
        simple_step(5u, 200u, 10u, 20u),
        simple_step(5u, 300u, 8u, 20u),
    };
    (void)bw_sequencer_append(&seq, 0u, 2u, steps);
    (void)bw_sequencer_commit(&seq, BW_SEQ_LOOP_FOREVER, 0u);
    (void)bw_sequencer_start(&seq, &synth);
    for (size_t i = 0u; i < 8u; i++) {
        bw_sequencer_render(&seq, &synth, out, TEST_BLOCK);
    }
    bw_sequencer_status_t st;
    bw_sequencer_status(&seq, &st);
    (void)bw_sequencer_stop(&seq, &synth);
    bw_sequencer_render(&seq, &synth, out, TEST_BLOCK);
    uint8_t wire[BW_SEQUENCER_WIRE_STEP_SIZE];
    bw_sequencer_step_to_wire(&steps[0], wire);
    bw_sequencer_step_t decoded;
    (void)bw_sequencer_step_from_wire(wire, &decoded);

#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif

    BW_TEST_PASS("no dynamic allocation in sequencer API/render paths");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"sequencer_step_wire_format", test_step_wire_format},
    {"sequencer_timing_total_duration", test_timing_total_duration},
    {"sequencer_deterministic_stepping", test_deterministic_stepping},
    {"sequencer_loop_modes", test_loop_modes},
    {"sequencer_128_step_capacity", test_128_step_capacity},
    {"sequencer_atomic_commit", test_atomic_commit},
    {"sequencer_step_ramps_and_continuity", test_step_ramps_and_continuity},
    {"sequencer_loop_seam_continuity", test_loop_seam_continuity},
    {"sequencer_start_stop_latency", test_start_stop_latency},
    {"sequencer_status_snapshot", test_status_snapshot},
    {"sequencer_preserves_live_targets", test_preserves_live_targets},
    {"sequencer_preempt", test_preempt},
    {"sequencer_natural_end_fade", test_natural_end_fade},
    {"sequencer_no_dynamic_allocation", test_no_dynamic_allocation},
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
