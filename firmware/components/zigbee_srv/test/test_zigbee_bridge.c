#include "bw_test.h"
#include "zigbee_bridge.h"
#include "zigbee_local_guard.h"

#include <pthread.h>
#include <stdint.h>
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

#define BLOCK_FRAMES 160u

static int16_t g_ch[BW_SYNTH_VOICES][BLOCK_FRAMES];

static void render_blocks(bw_zb_bridge_t *bridge, unsigned blocks,
                          int16_t peaks[BW_SYNTH_VOICES])
{
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        peaks[v] = 0;
    }
    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    for (unsigned b = 0u; b < blocks; b++) {
        BW_TEST_ASSERT(bw_zb_bridge_render(bridge, ch, BLOCK_FRAMES) == false);
        for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
            for (size_t i = 0u; i < BLOCK_FRAMES; i++) {
                int16_t s = g_ch[v][i];
                int16_t mag = (s < 0) ? (int16_t)-s : s;
                if (mag > peaks[v]) {
                    peaks[v] = mag;
                }
            }
        }
    }
}

static void render_ms(bw_zb_bridge_t *bridge, uint32_t ms,
                      int16_t peaks[BW_SYNTH_VOICES])
{
    render_blocks(bridge, ms / 10u, peaks);
}

static void assert_silent_after_stop(bw_zb_bridge_t *bridge)
{
    int16_t peaks[BW_SYNTH_VOICES];
    /* The stop ramp is 300 ms; allow one extra 100 ms block then assert
     * exact zero on every channel. */
    render_ms(bridge, 400u, peaks);
    render_ms(bridge, 100u, peaks);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(peaks[v] == 0);
    }
}

static void post_write(bw_zb_bridge_t *bridge, uint16_t attr, uint32_t value)
{
    BW_TEST_ASSERT(bw_zb_bridge_post_write(bridge, attr, value));
}

static uint16_t motor_attr(uint8_t motor, uint16_t offset)
{
    return (uint16_t)(BW_ZB_MOTOR_BLOCK_BASE(motor) + offset);
}

static void configure_motor(bw_zb_bridge_t *bridge, uint8_t motor,
                            uint8_t waveform, uint16_t freq, uint8_t amp,
                            uint16_t phase, uint16_t ramp)
{
    post_write(bridge, motor_attr(motor, BW_ZB_MOTOR_OFF_WAVEFORM), waveform);
    post_write(bridge, motor_attr(motor, BW_ZB_MOTOR_OFF_FREQUENCY_HZ), freq);
    post_write(bridge, motor_attr(motor, BW_ZB_MOTOR_OFF_AMPLITUDE_PCT), amp);
    post_write(bridge, motor_attr(motor, BW_ZB_MOTOR_OFF_PHASE_DEG), phase);
    post_write(bridge, motor_attr(motor, BW_ZB_MOTOR_OFF_RAMP_MS), ramp);
}

static void test_attr_table_and_validation(void)
{
    BW_TEST_ASSERT(bw_zb_attr_count() == 38u);
    bw_zb_attr_info_t info;
    BW_TEST_ASSERT(bw_zb_attr_info(BW_ZB_ATTR_ACTIVE_MASK, &info));
    BW_TEST_ASSERT(info.type == BW_ZB_TYPE_UINT8);
    BW_TEST_ASSERT((info.access & BW_ZB_ACCESS_WRITE) == 0u);
    BW_TEST_ASSERT(info.default_value == 0x07u);
    BW_TEST_ASSERT(bw_zb_attr_info(BW_ZB_ATTR_MODE, &info));
    BW_TEST_ASSERT((info.access & BW_ZB_ACCESS_WRITE) == 0u);
    BW_TEST_ASSERT(bw_zb_attr_info(BW_ZB_ATTR_MASTER_AMPLITUDE, &info));
    BW_TEST_ASSERT(info.min == 0u && info.max == 100u &&
                   info.default_value == 100u);
    BW_TEST_ASSERT(bw_zb_attr_info(BW_ZB_ATTR_MUTE, &info));
    BW_TEST_ASSERT(info.type == BW_ZB_TYPE_BOOL && info.default_value == 0u);
    BW_TEST_ASSERT(bw_zb_attr_info(BW_ZB_ATTR_LIVE_RUN, &info));
    BW_TEST_ASSERT(info.default_value == 0u);
    BW_TEST_ASSERT(bw_zb_attr_info(BW_ZB_ATTR_ALL_STOP, &info));
    BW_TEST_ASSERT((info.access & BW_ZB_ACCESS_WRITE) != 0u &&
                   (info.access & BW_ZB_ACCESS_READ) == 0u);
    BW_TEST_ASSERT(bw_zb_attr_info(0x0004u, &info) == false);
    BW_TEST_ASSERT(bw_zb_attr_info(0x0025u, &info) == false);
    BW_TEST_ASSERT(bw_zb_attr_info(0x9999u, &info) == false);

    for (uint8_t motor = 0u; motor < BW_SYNTH_VOICES; motor++) {
        BW_TEST_ASSERT(bw_zb_attr_info(
            motor_attr(motor, BW_ZB_MOTOR_OFF_WAVEFORM), &info));
        BW_TEST_ASSERT(info.type == BW_ZB_TYPE_UINT8 && info.min == 0u &&
                       info.max == 3u && info.default_value == 0u);
        BW_TEST_ASSERT(bw_zb_attr_info(
            motor_attr(motor, BW_ZB_MOTOR_OFF_FREQUENCY_HZ), &info));
        BW_TEST_ASSERT(info.type == BW_ZB_TYPE_UINT16 && info.min == 20u &&
                       info.max == 1000u && info.default_value == 200u);
        BW_TEST_ASSERT(bw_zb_attr_info(
            motor_attr(motor, BW_ZB_MOTOR_OFF_AMPLITUDE_PCT), &info));
        BW_TEST_ASSERT(info.type == BW_ZB_TYPE_UINT8 && info.min == 0u &&
                       info.max == 100u && info.default_value == 0u);
        BW_TEST_ASSERT(bw_zb_attr_info(
            motor_attr(motor, BW_ZB_MOTOR_OFF_PHASE_DEG), &info));
        BW_TEST_ASSERT(info.type == BW_ZB_TYPE_UINT16 && info.min == 0u &&
                       info.max == 360u && info.default_value == 0u);
        BW_TEST_ASSERT(bw_zb_attr_info(
            motor_attr(motor, BW_ZB_MOTOR_OFF_RAMP_MS), &info));
        BW_TEST_ASSERT(info.type == BW_ZB_TYPE_UINT16 && info.min == 20u &&
                       info.max == 5000u && info.default_value == 50u);
    }

    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_MASTER_AMPLITUDE,
                                        BW_ZB_TYPE_UINT8, 0u) ==
                   BW_ZB_VALIDATE_OK);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_MASTER_AMPLITUDE,
                                        BW_ZB_TYPE_UINT8, 100u) ==
                   BW_ZB_VALIDATE_OK);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_MASTER_AMPLITUDE,
                                        BW_ZB_TYPE_UINT8, 101u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_MASTER_AMPLITUDE,
                                        BW_ZB_TYPE_UINT16, 50u) ==
                   BW_ZB_VALIDATE_WRONG_TYPE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_MUTE, BW_ZB_TYPE_BOOL,
                                        1u) == BW_ZB_VALIDATE_OK);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_MUTE, BW_ZB_TYPE_BOOL,
                                        2u) == BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_ACTIVE_MASK,
                                        BW_ZB_TYPE_UINT8, 1u) ==
                   BW_ZB_VALIDATE_READ_ONLY);
    BW_TEST_ASSERT(bw_zb_validate_write(0x7777u, BW_ZB_TYPE_UINT8, 1u) ==
                   BW_ZB_VALIDATE_UNSUPPORTED_ATTRIBUTE);

    for (uint8_t motor = 0u; motor < BW_SYNTH_VOICES; motor++) {
        uint16_t wf = motor_attr(motor, BW_ZB_MOTOR_OFF_WAVEFORM);
        uint16_t fq = motor_attr(motor, BW_ZB_MOTOR_OFF_FREQUENCY_HZ);
        uint16_t am = motor_attr(motor, BW_ZB_MOTOR_OFF_AMPLITUDE_PCT);
        uint16_t ph = motor_attr(motor, BW_ZB_MOTOR_OFF_PHASE_DEG);
        uint16_t rp = motor_attr(motor, BW_ZB_MOTOR_OFF_RAMP_MS);
        BW_TEST_ASSERT(bw_zb_validate_write(wf, BW_ZB_TYPE_UINT8, 3u) ==
                       BW_ZB_VALIDATE_OK);
        BW_TEST_ASSERT(bw_zb_validate_write(wf, BW_ZB_TYPE_UINT8, 4u) ==
                       BW_ZB_VALIDATE_INVALID_VALUE);
        BW_TEST_ASSERT(bw_zb_validate_write(fq, BW_ZB_TYPE_UINT16, 20u) ==
                       BW_ZB_VALIDATE_OK);
        BW_TEST_ASSERT(bw_zb_validate_write(fq, BW_ZB_TYPE_UINT16, 1000u) ==
                       BW_ZB_VALIDATE_OK);
        BW_TEST_ASSERT(bw_zb_validate_write(fq, BW_ZB_TYPE_UINT16, 19u) ==
                       BW_ZB_VALIDATE_INVALID_VALUE);
        BW_TEST_ASSERT(bw_zb_validate_write(fq, BW_ZB_TYPE_UINT16, 1001u) ==
                       BW_ZB_VALIDATE_INVALID_VALUE);
        BW_TEST_ASSERT(bw_zb_validate_write(am, BW_ZB_TYPE_UINT8, 100u) ==
                       BW_ZB_VALIDATE_OK);
        BW_TEST_ASSERT(bw_zb_validate_write(am, BW_ZB_TYPE_UINT8, 101u) ==
                       BW_ZB_VALIDATE_INVALID_VALUE);
        BW_TEST_ASSERT(bw_zb_validate_write(ph, BW_ZB_TYPE_UINT16, 360u) ==
                       BW_ZB_VALIDATE_OK);
        BW_TEST_ASSERT(bw_zb_validate_write(ph, BW_ZB_TYPE_UINT16, 361u) ==
                       BW_ZB_VALIDATE_INVALID_VALUE);
        BW_TEST_ASSERT(bw_zb_validate_write(rp, BW_ZB_TYPE_UINT16, 20u) ==
                       BW_ZB_VALIDATE_OK);
        BW_TEST_ASSERT(bw_zb_validate_write(rp, BW_ZB_TYPE_UINT16, 5000u) ==
                       BW_ZB_VALIDATE_OK);
        BW_TEST_ASSERT(bw_zb_validate_write(rp, BW_ZB_TYPE_UINT16, 19u) ==
                       BW_ZB_VALIDATE_INVALID_VALUE);
        BW_TEST_ASSERT(bw_zb_validate_write(rp, BW_ZB_TYPE_UINT16, 5001u) ==
                       BW_ZB_VALIDATE_INVALID_VALUE);
    }
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_ALL_STOP,
                                        BW_ZB_TYPE_BOOL, 1u) ==
                   BW_ZB_VALIDATE_OK);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_PATTERN_ID,
                                        BW_ZB_TYPE_UINT8, 10u) ==
                   BW_ZB_VALIDATE_OK);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_PATTERN_ID,
                                        BW_ZB_TYPE_UINT8, 11u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_PATTERN_ACTIVE,
                                        BW_ZB_TYPE_BOOL, 1u) ==
                   BW_ZB_VALIDATE_READ_ONLY);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_DURATION_MIN_S,
                                        BW_ZB_TYPE_UINT8, 0u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_DURATION_MAX_S,
                                        BW_ZB_TYPE_UINT8, 31u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_RATE_MAX_HALF_HZ,
                                        BW_ZB_TYPE_UINT8, 20u) ==
                   BW_ZB_VALIDATE_OK);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_RATE_MAX_HALF_HZ,
                                        BW_ZB_TYPE_UINT8, 21u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_DUTY_MIN_PCT,
                                        BW_ZB_TYPE_UINT8, 22u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_DEPTH_MAX_PCT,
                                        BW_ZB_TYPE_UINT8, 23u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_AMPLITUDE_MIN_PCT,
                                        BW_ZB_TYPE_UINT8, 11u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_KIND_MASK,
                                        BW_ZB_TYPE_UINT8, 0u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_KIND_MASK,
                                        BW_ZB_TYPE_UINT8, 16u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_WAVEFORM_MASK,
                                        BW_ZB_TYPE_UINT8, 8u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_RANDOM_ENVELOPE_MASK,
                                        BW_ZB_TYPE_UINT8, 0u) ==
                   BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_PASS("attribute table, types, ranges and validation");
}

static void test_boot_state_and_silent_target_writes(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    bw_zb_snapshot_t snap;
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.active_mask == 0x07u);
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_IDLE);
    BW_TEST_ASSERT(snap.live_run == 0u && snap.mute == 0u);
    BW_TEST_ASSERT(snap.master_amplitude_pct == 100u);
    BW_TEST_ASSERT(snap.failsafe == 0u);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(snap.motor[v].waveform == 0u);
        BW_TEST_ASSERT(snap.motor[v].frequency_hz == 200u);
        BW_TEST_ASSERT(snap.motor[v].amplitude_pct == 0u);
        BW_TEST_ASSERT(snap.motor[v].phase_deg == 0u);
        BW_TEST_ASSERT(snap.motor[v].ramp_ms == 50u);
    }
    int16_t peaks[BW_SYNTH_VOICES];
    render_ms(&bridge, 100u, peaks);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(peaks[v] == 0);
    }

    /* Invalid posts are rejected without touching stored targets. */
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 101u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, motor_attr(0u, BW_ZB_MOTOR_OFF_RAMP_MS), 19u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_ACTIVE_MASK, 0u));

    /* Writes while live_run=false store targets silently. */
    configure_motor(&bridge, 0u, 1u, 200u, 100u, 45u, 20u);
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 50u);
    bw_zb_bridge_process(&bridge, 100u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_IDLE && snap.live_run == 0u);
    BW_TEST_ASSERT(snap.master_amplitude_pct == 50u);
    BW_TEST_ASSERT(snap.motor[0].waveform == 1u);
    BW_TEST_ASSERT(snap.motor[0].frequency_hz == 200u);
    BW_TEST_ASSERT(snap.motor[0].amplitude_pct == 100u);
    BW_TEST_ASSERT(snap.motor[0].phase_deg == 45u);
    BW_TEST_ASSERT(snap.motor[0].ramp_ms == 20u);
    render_ms(&bridge, 200u, peaks);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(peaks[v] == 0);
    }
    BW_TEST_PASS("boot state, silent target writes and rejects");
}

static void test_live_controls_mute_master_all_stop(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_bridge_t reference;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    bw_zb_bridge_init(&reference, 0x07u, 0u, 1u, 0u);
    configure_motor(&bridge, 0u, 1u, 200u, 100u, 45u, 20u);
    bw_zb_bridge_process(&bridge, 0u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 10u);
    int16_t peaks[BW_SYNTH_VOICES];
    render_ms(&bridge, 200u, peaks);
    BW_TEST_ASSERT(peaks[0] > 30000);
    int16_t full_peak = peaks[0];

    bw_zb_snapshot_t snap;
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_LIVE && snap.live_run == 1u);

    /* Mute applies live; stored motor target and master are unchanged. */
    post_write(&bridge, BW_ZB_ATTR_MUTE, 1u);
    bw_zb_bridge_process(&bridge, 20u);
    render_ms(&bridge, 300u, peaks);
    render_ms(&bridge, 100u, peaks);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(peaks[v] == 0);
    }
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mute == 1u && snap.mode == BW_ZB_MODE_LIVE);
    BW_TEST_ASSERT(snap.master_amplitude_pct == 100u);

    /* Unmute and halve master. */
    post_write(&bridge, BW_ZB_ATTR_MUTE, 0u);
    bw_zb_bridge_process(&bridge, 30u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 30000);
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 50u);
    bw_zb_bridge_process(&bridge, 40u);
    render_ms(&bridge, 100u, peaks);
    render_ms(&bridge, 200u, peaks);
    int16_t expected_half = (int16_t)(full_peak / 2);
    BW_TEST_ASSERT(peaks[0] > expected_half - 1500);
    BW_TEST_ASSERT(peaks[0] < expected_half + 1500);

    /* live_run=false is an explicit stop with the 300 ms ramp; targets stay. */
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 0u);
    bw_zb_bridge_process(&bridge, 50u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u);
    BW_TEST_ASSERT(snap.motor[0].waveform == 1u &&
                   snap.motor[0].amplitude_pct == 100u);
    assert_silent_after_stop(&bridge);

    /* all_stop pulse latches STOPPED and live_run=false; stored targets kept. */
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 60u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 10000);
    post_write(&bridge, BW_ZB_ATTR_ALL_STOP, 1u);
    bw_zb_bridge_process(&bridge, 70u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u);
    BW_TEST_ASSERT(snap.motor[0].amplitude_pct == 100u);
    assert_silent_after_stop(&bridge);

    /* all_stop=false is accepted as a no-op. */
    BW_TEST_ASSERT(bw_zb_bridge_post_write(&bridge, BW_ZB_ATTR_ALL_STOP, 0u));
    bw_zb_bridge_process(&bridge, 80u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED);

    /* live_run=1 resumes the preserved stored targets. */
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 90u);
    render_ms(&bridge, 100u, peaks);
    render_ms(&bridge, 200u, peaks);
    BW_TEST_ASSERT(peaks[0] > expected_half - 1500);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_LIVE);
    (void)reference;
    BW_TEST_PASS("live_run, mute, master, all_stop and stored targets");
}

static void test_precedence_and_phase_normalisation(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    bw_zb_snapshot_t snap;

    /* phase 360 normalises to 0. */
    configure_motor(&bridge, 1u, 2u, 150u, 30u, 360u, 100u);
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 20u);
    post_write(&bridge, BW_ZB_ATTR_MUTE, 1u);
    bw_zb_bridge_process(&bridge, 0u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.motor[1].phase_deg == 0u);
    BW_TEST_ASSERT(snap.master_amplitude_pct == 20u && snap.mute == 1u);
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_IDLE && snap.live_run == 0u);

    /* Concurrent live_run=1 and all_stop=1 in one pass: all_stop wins. */
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    post_write(&bridge, BW_ZB_ATTR_ALL_STOP, 1u);
    bw_zb_bridge_process(&bridge, 10u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u);
    int16_t peaks[BW_SYNTH_VOICES];
    assert_silent_after_stop(&bridge);

    /* Motor + global writes and live_run=1 in one pass start with the new
     * targets/global values. */
    configure_motor(&bridge, 0u, 1u, 200u, 100u, 0u, 20u);
    post_write(&bridge, BW_ZB_ATTR_MUTE, 0u);
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 100u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 20u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 30000);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_LIVE && snap.live_run == 1u);
    BW_TEST_PASS("write precedence, all_stop winning and phase normalisation");
}

static void test_fitted_mask(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_bridge_init(&bridge, 0x01u, 0u, 1u, 0u);
    configure_motor(&bridge, 0u, 1u, 200u, 80u, 0u, 20u);
    configure_motor(&bridge, 1u, 1u, 300u, 80u, 0u, 20u);
    configure_motor(&bridge, 2u, 1u, 400u, 80u, 0u, 20u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 0u);
    bw_zb_snapshot_t snap;
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.active_mask == 0x01u);
    int16_t peaks[BW_SYNTH_VOICES];
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 20000);
    BW_TEST_ASSERT(peaks[1] == 0);
    BW_TEST_ASSERT(peaks[2] == 0);

    /* tdm8_16-style mask 0x07 renders motor 2 as well. */
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    configure_motor(&bridge, 1u, 1u, 300u, 80u, 0u, 20u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 0u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[1] > 20000);
    BW_TEST_PASS("fitted active_mask silences unfitted motors");
}

static void test_watchdog_fail_safe(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    configure_motor(&bridge, 0u, 1u, 200u, 100u, 45u, 20u);
    bw_zb_bridge_process(&bridge, 0u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 1000u);
    int16_t peaks[BW_SYNTH_VOICES];
    render_ms(&bridge, 200u, peaks);
    BW_TEST_ASSERT(peaks[0] > 30000);
    bw_zb_snapshot_t snap;
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.live_run == 1u && snap.mode == BW_ZB_MODE_LIVE);

    /* Just before the 30 s deadline it is still live. */
    bw_zb_bridge_process(&bridge, 1000u + BW_ZB_WATCHDOG_TIMEOUT_MS - 1u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_LIVE && snap.live_run == 1u);

    /* A valid write refreshes the watchdog deadline. */
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 100u);
    uint32_t refreshed_at = 20000u;
    bw_zb_bridge_process(&bridge, refreshed_at);
    bw_zb_bridge_process(&bridge,
                         refreshed_at + BW_ZB_WATCHDOG_TIMEOUT_MS - 1u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_LIVE && snap.live_run == 1u);

    /* No writes for 30 s: stop, latch STOPPED and failsafe. */
    bw_zb_bridge_process(&bridge,
                         refreshed_at + BW_ZB_WATCHDOG_TIMEOUT_MS);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED);
    BW_TEST_ASSERT(snap.live_run == 0u && snap.failsafe == 1u);
    BW_TEST_ASSERT(snap.motor[0].amplitude_pct == 100u);
    assert_silent_after_stop(&bridge);

    /* A stored-target write stays silent and does not restart output. */
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 100u);
    bw_zb_bridge_process(&bridge, refreshed_at + 40000u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u);
    assert_silent_after_stop(&bridge);

    /* Only a new explicit live_run=1 starts output again. */
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, refreshed_at + 40010u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_LIVE && snap.live_run == 1u);
    BW_TEST_ASSERT(snap.failsafe == 0u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 30000);
    BW_TEST_PASS("30 s watchdog stops output and latches until explicit command");
}

static void test_network_loss_fail_safe(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    configure_motor(&bridge, 0u, 1u, 200u, 100u, 0u, 20u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 0u);
    int16_t peaks[BW_SYNTH_VOICES];
    render_ms(&bridge, 200u, peaks);
    BW_TEST_ASSERT(peaks[0] > 30000);
    bw_zb_snapshot_t snap;
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_LIVE);

    /* Network loss + stale queued commands: loss wins and flushes the
     * mailbox so the stale commands never take effect. */
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 10u);
    post_write(&bridge, motor_attr(0u, BW_ZB_MOTOR_OFF_WAVEFORM), 0u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DURATION_MAX_S, 5u);
    bw_zb_bridge_post_network_lost(&bridge);
    bw_zb_bridge_process(&bridge, 10u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u);
    BW_TEST_ASSERT(snap.failsafe == 1u);
    BW_TEST_ASSERT(snap.master_amplitude_pct == 100u);
    BW_TEST_ASSERT(snap.motor[0].waveform == 1u);
    BW_TEST_ASSERT(snap.random_bounds.duration_min_s == 1u &&
                   snap.random_bounds.duration_max_s == 30u);
    assert_silent_after_stop(&bridge);

    /* Remains stopped across time and stored-target writes. The discarded
     * stale duration_max=5 must not constrain a new valid write. */
    post_write(&bridge, BW_ZB_ATTR_MUTE, 0u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DURATION_MIN_S, 10u);
    bw_zb_bridge_process(&bridge, 35000u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u);
    BW_TEST_ASSERT(snap.random_bounds.duration_min_s == 10u &&
                   snap.random_bounds.duration_max_s == 30u);
    assert_silent_after_stop(&bridge);

    /* Explicit live_run=1 after the link is back restarts with a ramp. */
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 35010u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_LIVE && snap.live_run == 1u);
    BW_TEST_ASSERT(snap.failsafe == 0u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 30000);
    BW_TEST_PASS("network loss fail-safe, stale write flush and explicit restart");
}

static void test_h5_limiter(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    configure_motor(&bridge, 0u, 1u, 200u, 100u, 45u, 20u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 0u);
    int16_t peaks[7];
    int16_t block_peaks[BW_SYNTH_VOICES];
    for (unsigned sec = 0u; sec < 7u; sec++) {
        peaks[sec] = 0;
        for (unsigned tenth = 0u; tenth < 10u; tenth++) {
            render_ms(&bridge, 100u, block_peaks);
            if (block_peaks[0] > peaks[sec]) {
                peaks[sec] = block_peaks[0];
            }
        }
    }
    int16_t expected50 = (int16_t)((BW_SYNTH_PCM_MAX * 50 + 50) / 100);
    int16_t expected75 = (int16_t)((BW_SYNTH_PCM_MAX * 75 + 50) / 100);
    BW_TEST_ASSERT(peaks[1] > expected75 + 100);
    BW_TEST_ASSERT(peaks[3] <= expected75 + 40);
    BW_TEST_ASSERT(peaks[3] >= expected75 - 100);
    BW_TEST_ASSERT(peaks[6] <= expected50 + 40);
    BW_TEST_ASSERT(peaks[6] >= expected50 - 100);
    bw_zb_snapshot_t snap;
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.motor[0].amplitude_pct == 100u);
    BW_TEST_PASS("H5 per-motor limiter applies through the Zigbee path");
}

typedef struct {
    bw_zb_bridge_t *bridge;
    atomic_bool done;
} producer_ctx_t;

static void *mailbox_producer(void *arg)
{
    producer_ctx_t *ctx = (producer_ctx_t *)arg;
    for (uint32_t i = 0u; i < 200000u; i++) {
        uint32_t master = i % 101u;
        (void)bw_zb_bridge_post_write(
            ctx->bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, master);
        (void)bw_zb_bridge_post_write(
            ctx->bridge,
            motor_attr((uint8_t)(i % 3u), BW_ZB_MOTOR_OFF_AMPLITUDE_PCT),
            i % 101u);
    }
    atomic_store_explicit(&ctx->done, true, memory_order_release);
    return NULL;
}

static void test_no_blocking_handoff(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    bw_zb_snapshot_t snap;

    /* Producer only writes the mailbox: engine/snapshot stay unchanged until
     * the render task calls process, and latest-wins coalesces per attr. */
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 20u);
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 80u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.master_amplitude_pct == 100u);
    bw_zb_bridge_process(&bridge, 0u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.master_amplitude_pct == 80u);
    int16_t peaks[BW_SYNTH_VOICES];
    render_ms(&bridge, 100u, peaks);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(peaks[v] == 0);
    }

    /* Concurrent producer/consumer run without locks or torn snapshots. */
    producer_ctx_t ctx = {.bridge = &bridge};
    atomic_init(&ctx.done, false);
    pthread_t thread;
    BW_TEST_ASSERT(pthread_create(&thread, NULL, mailbox_producer, &ctx) == 0);
    unsigned iterations = 0u;
    while (!atomic_load_explicit(&ctx.done, memory_order_acquire) ||
           iterations < 1000u) {
        bw_zb_bridge_process(&bridge, iterations * 10u);
        BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
        BW_TEST_ASSERT(snap.active_mask == 0x07u);
        BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_IDLE);
        BW_TEST_ASSERT(snap.master_amplitude_pct <= 100u);
        for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
            BW_TEST_ASSERT(snap.motor[v].amplitude_pct <= 100u);
            BW_TEST_ASSERT(snap.motor[v].waveform <= 3u);
        }
        iterations++;
    }
    BW_TEST_ASSERT(pthread_join(thread, NULL) == 0);
    bw_zb_bridge_process(&bridge, iterations * 10u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.master_amplitude_pct <= 100u);
    BW_TEST_PASS("lock-free hand-off never touches engine from callbacks");
}

static void test_no_dynamic_allocation(void)
{
#ifdef BW_TEST_WRAP_ALLOC
    bw_zb_bridge_t bridge;
    g_alloc_guard = 1;
    g_alloc_calls = 0u;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    configure_motor(&bridge, 0u, 1u, 200u, 100u, 45u, 20u);
    bw_zb_bridge_process(&bridge, 0u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 10u);
    int16_t peaks[BW_SYNTH_VOICES];
    render_ms(&bridge, 100u, peaks);
    post_write(&bridge, BW_ZB_ATTR_ALL_STOP, 1u);
    bw_zb_bridge_process(&bridge, 20u);
    render_ms(&bridge, 100u, peaks);
    bw_zb_snapshot_t snap;
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
    BW_TEST_PASS("no dynamic allocation in bridge hand-off or render");
#else
    BW_TEST_PASS("no dynamic allocation (wrapper unavailable)");
#endif
}


static void test_pattern_preset_table_and_random_defaults(void)
{
    static const struct {
        uint8_t id;
        uint8_t kind;
        uint8_t waveform;
        uint16_t fa;
        uint16_t fb;
        uint16_t rate;
        uint8_t env;
        uint8_t duty;
        uint8_t depth;
        uint16_t attack;
        uint16_t sustain;
        uint16_t decay;
        uint8_t flags;
    } expected[] = {
        {1u, BW_PATTERN_KIND_SWELL, 3u, 65u, 0u, 2000u, BW_PATTERN_ENV_SINE,
         0u, 0u, 0u, 0u, 0u, 0u},
        {2u, BW_PATTERN_KIND_BEAT, 3u, 48u, 54u, 0u, 0u, 0u, 0u, 0u, 0u,
         0u, 0u},
        {3u, BW_PATTERN_KIND_PING, 3u, 70u, 0u, 2500u, 0u, 0u, 0u, 2u, 20u,
         3u, 0u},
        {4u, BW_PATTERN_KIND_GATE, 3u, 40u, 0u, 4000u, 0u, 50u, 0u, 4u, 0u,
         0u, 0u},
        {5u, BW_PATTERN_KIND_GATE, 2u, 55u, 0u, 1500u, 0u, 35u, 0u, 8u, 0u,
         0u, 0u},
        {6u, BW_PATTERN_KIND_SWELL, 3u, 65u, 0u, 1200u,
         BW_PATTERN_ENV_TRIANGLE, 0u, 90u, 0u, 0u, 0u, 0u},
        {7u, BW_PATTERN_KIND_PING, 3u, 45u, 0u, 1333u, 0u, 0u, 0u, 5u, 70u,
         10u, BW_PATTERN_FLAG_DOUBLE_TAP},
        {8u, BW_PATTERN_KIND_SWELL, 2u, 28u, 0u, 1000u,
         BW_PATTERN_ENV_SINE, 0u, 0u, 0u, 0u, 0u, 0u},
        {9u, BW_PATTERN_KIND_GATE, 3u, 90u, 0u, 10000u, 0u, 20u, 0u, 2u, 0u,
         0u, 0u},
    };
    for (size_t i = 0u; i < sizeof(expected) / sizeof(expected[0]); i++) {
        bw_pattern_params_t params;
        BW_TEST_ASSERT(bw_zb_quick_pattern_params(expected[i].id, 0x07u,
                                                  &params));
        BW_TEST_ASSERT(params.kind == expected[i].kind);
        BW_TEST_ASSERT(params.motor_mask == 0x07u);
        BW_TEST_ASSERT(params.waveform == expected[i].waveform);
        BW_TEST_ASSERT(params.frequency_a_hz == expected[i].fa);
        BW_TEST_ASSERT(params.frequency_b_hz == expected[i].fb);
        BW_TEST_ASSERT(params.rate_mhz == expected[i].rate);
        BW_TEST_ASSERT(params.envelope_shape == expected[i].env);
        BW_TEST_ASSERT(params.duty_pct == expected[i].duty);
        BW_TEST_ASSERT(params.depth_pct == expected[i].depth);
        BW_TEST_ASSERT(params.amplitude_pct == 50u);
        BW_TEST_ASSERT(params.attack_ms == expected[i].attack);
        BW_TEST_ASSERT(params.sustain_ms == expected[i].sustain);
        BW_TEST_ASSERT(params.decay_ms == expected[i].decay);
        BW_TEST_ASSERT(params.flags == expected[i].flags);
        BW_TEST_ASSERT(params.phase_deg == 0u);
        BW_TEST_ASSERT(params.phase_spread_deg == 0u);
        BW_TEST_ASSERT(params.ramp_ms == 50u);
        bw_pattern_params_t copy = params;
        BW_TEST_ASSERT(bw_pattern_normalize_params(&copy));
        BW_TEST_ASSERT(memcmp(&copy, &params, sizeof(params)) == 0);

        BW_TEST_ASSERT(bw_zb_quick_pattern_params(expected[i].id, 0x01u,
                                                  &params));
        BW_TEST_ASSERT(params.motor_mask == 0x01u);
    }
    bw_pattern_params_t p;
    BW_TEST_ASSERT(!bw_zb_quick_pattern_params(0u, 0x07u, &p));
    BW_TEST_ASSERT(!bw_zb_quick_pattern_params(10u, 0x07u, &p));
    BW_TEST_ASSERT(!bw_zb_quick_pattern_params(1u, 0u, &p));
    BW_TEST_ASSERT(!bw_zb_quick_pattern_params(1u, 0x08u, &p));

    bw_zb_random_bounds_t r;
    bw_zb_random_bounds_defaults(&r);
    BW_TEST_ASSERT(r.duration_min_s == 1u && r.duration_max_s == 30u);
    BW_TEST_ASSERT(r.frequency_min_10hz == 2u && r.frequency_max_10hz == 25u);
    BW_TEST_ASSERT(r.rate_min_half_hz == 1u && r.rate_max_half_hz == 16u);
    BW_TEST_ASSERT(r.duty_min_pct == 20u && r.duty_max_pct == 70u);
    BW_TEST_ASSERT(r.depth_min_pct == 30u && r.depth_max_pct == 100u);
    BW_TEST_ASSERT(r.amplitude_min_pct == 10u && r.amplitude_max_pct == 50u);
    BW_TEST_ASSERT(r.kind_mask == 0x0Fu && r.waveform_mask == 0x07u &&
                   r.envelope_mask == 0x07u);
    BW_TEST_ASSERT(bw_zb_random_bounds_validate(&r, 0x07u));
    BW_TEST_ASSERT(bw_zb_random_bounds_validate(&r, 0x01u));
    BW_TEST_ASSERT(!bw_zb_random_bounds_validate(&r, 0u));
    bw_random_params_t rp;
    BW_TEST_ASSERT(bw_zb_random_bounds_to_params(&r, 0x07u, &rp));
    BW_TEST_ASSERT(rp.kind == BW_PATTERN_KIND_RANDOM);
    BW_TEST_ASSERT(rp.motor_mask == 0x07u);
    BW_TEST_ASSERT(rp.rate_max_half_hz == 16u);
    BW_TEST_ASSERT(bw_random_normalize_params(&rp));
    for (uint8_t off = 0u; off < BW_ZB_RANDOM_ATTR_COUNT; off++) {
        uint8_t v = 0u;
        BW_TEST_ASSERT(bw_zb_random_bounds_get(&r, off, &v));
        bw_zb_attr_info_t info;
        BW_TEST_ASSERT(bw_zb_attr_info(
            (uint16_t)(BW_ZB_ATTR_RANDOM_BASE + off), &info));
        BW_TEST_ASSERT(info.default_value == v);
    }
    BW_TEST_PASS("quick preset table exact fields and Random defaults");
}

static void test_pattern_attrs_validation_and_random_bounds(void)
{
    bw_zb_attr_info_t info;
    BW_TEST_ASSERT(bw_zb_attr_info(BW_ZB_ATTR_PATTERN_ID, &info));
    BW_TEST_ASSERT(info.type == BW_ZB_TYPE_UINT8 && info.min == 0u &&
                   info.max == 10u && info.default_value == 0u);
    BW_TEST_ASSERT((info.access & BW_ZB_ACCESS_WRITE) != 0u);
    BW_TEST_ASSERT(bw_zb_attr_info(BW_ZB_ATTR_PATTERN_ACTIVE, &info));
    BW_TEST_ASSERT(info.type == BW_ZB_TYPE_BOOL);
    BW_TEST_ASSERT((info.access & BW_ZB_ACCESS_WRITE) == 0u);

    bw_zb_bridge_t bridge;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    bw_zb_snapshot_t snap;
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    bw_zb_random_bounds_t defaults;
    bw_zb_random_bounds_defaults(&defaults);
    BW_TEST_ASSERT(memcmp(&snap.random_bounds, &defaults, sizeof(defaults)) ==
                   0);
    BW_TEST_ASSERT(snap.pattern_id == 0u && snap.pattern_active == 0u);

    BW_TEST_ASSERT(!bw_zb_bridge_post_write(&bridge,
                                            BW_ZB_ATTR_PATTERN_ID, 11u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(&bridge,
                                            BW_ZB_ATTR_PATTERN_ACTIVE, 1u));
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_PATTERN_ACTIVE,
                                        BW_ZB_TYPE_BOOL, 1u) ==
                   BW_ZB_VALIDATE_READ_ONLY);
    BW_TEST_ASSERT(bw_zb_validate_write(BW_ZB_ATTR_PATTERN_ID,
                                        BW_ZB_TYPE_UINT16, 1u) ==
                   BW_ZB_VALIDATE_WRONG_TYPE);

    /* Inactive bounds writes validate and store without starting output. */
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DURATION_MIN_S, 5u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DURATION_MAX_S, 10u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DURATION_MIN_S, 11u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DURATION_MAX_S, 31u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_FREQUENCY_MIN_10HZ, 5u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_FREQUENCY_MAX_10HZ, 10u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_FREQUENCY_MAX_10HZ, 5u)); /* BEAT span */
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_FREQUENCY_MIN_10HZ, 11u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_RATE_MAX_HALF_HZ, 1u)); /* GATE needs >=2 */
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_RATE_MIN_HALF_HZ, 3u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_RATE_MAX_HALF_HZ, 6u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DUTY_MIN_PCT, 10u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DUTY_MAX_PCT, 40u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DUTY_MIN_PCT, 7u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DUTY_MIN_PCT, 45u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DEPTH_MIN_PCT, 10u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DEPTH_MAX_PCT, 60u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DEPTH_MAX_PCT, 63u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MIN_PCT, 5u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MAX_PCT, 45u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MIN_PCT, 3u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_KIND_MASK, 0u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_KIND_MASK, 0x10u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_WAVEFORM_MASK, 0u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_WAVEFORM_MASK, 0x08u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_WAVEFORM_MASK, 0x05u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_ENVELOPE_MASK, 0u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_ENVELOPE_MASK, 0x08u));
    BW_TEST_ASSERT(bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_ENVELOPE_MASK, 0x03u));

    bw_zb_bridge_process(&bridge, 0u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.random_bounds.duration_min_s == 5u &&
                   snap.random_bounds.duration_max_s == 10u);
    BW_TEST_ASSERT(snap.random_bounds.frequency_min_10hz == 5u &&
                   snap.random_bounds.frequency_max_10hz == 10u);
    BW_TEST_ASSERT(snap.random_bounds.rate_min_half_hz == 3u &&
                   snap.random_bounds.rate_max_half_hz == 6u);
    BW_TEST_ASSERT(snap.random_bounds.duty_min_pct == 10u &&
                   snap.random_bounds.duty_max_pct == 40u);
    BW_TEST_ASSERT(snap.random_bounds.depth_min_pct == 10u &&
                   snap.random_bounds.depth_max_pct == 60u);
    BW_TEST_ASSERT(snap.random_bounds.amplitude_min_pct == 5u &&
                   snap.random_bounds.amplitude_max_pct == 45u);
    BW_TEST_ASSERT(snap.random_bounds.waveform_mask == 0x05u &&
                   snap.random_bounds.envelope_mask == 0x03u);
    BW_TEST_ASSERT(snap.pattern_id == 0u && snap.pattern_active == 0u &&
                   snap.mode == BW_ZB_MODE_IDLE && snap.live_run == 0u);
    int16_t peaks[BW_SYNTH_VOICES];
    render_ms(&bridge, 200u, peaks);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(peaks[v] == 0);
    }

    /* Rejected writes leave every stored bounds byte unchanged. */
    bw_zb_snapshot_t before = snap;
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DURATION_MIN_S, 20u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_FREQUENCY_MIN_10HZ, 10u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(
        &bridge, BW_ZB_ATTR_RANDOM_DUTY_MAX_PCT, 5u));
    bw_zb_bridge_process(&bridge, 10u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(memcmp(&snap.random_bounds, &before.random_bounds,
                          sizeof(before.random_bounds)) == 0);
    BW_TEST_PASS("pattern attrs, Random bounds validation and no-change reject");
}

static void test_pattern_lifecycle_precedence_and_controls(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_snapshot_t snap;
    int16_t peaks[BW_SYNTH_VOICES];

    /* Start a Quick pattern: live_run=false, autonomous output, fitted mask. */
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    configure_motor(&bridge, 0u, 1u, 200u, 80u, 0u, 20u);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 1u);
    bw_zb_bridge_process(&bridge, 100u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 1u && snap.pattern_active == 1u);
    BW_TEST_ASSERT(snap.live_run == 0u && snap.mode == BW_ZB_MODE_LIVE);
    BW_TEST_ASSERT(snap.motor[0].waveform == 1u &&
                   snap.motor[0].amplitude_pct == 80u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 10000 && peaks[1] > 10000 && peaks[2] > 10000);
    int16_t pattern_peak = peaks[0];

    /* Mute and master apply to the active pattern without stopping it. */
    post_write(&bridge, BW_ZB_ATTR_MUTE, 1u);
    bw_zb_bridge_process(&bridge, 110u);
    render_ms(&bridge, 400u, peaks);
    render_ms(&bridge, 100u, peaks);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(peaks[v] == 0);
    }
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 1u && snap.pattern_active == 1u);
    post_write(&bridge, BW_ZB_ATTR_MUTE, 0u);
    bw_zb_bridge_process(&bridge, 120u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > pattern_peak - 1800);
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 50u);
    bw_zb_bridge_process(&bridge, 130u);
    render_ms(&bridge, 300u, peaks);
    render_ms(&bridge, 100u, peaks);
    BW_TEST_ASSERT(peaks[0] > pattern_peak / 2 - 1500 &&
                   peaks[0] < pattern_peak / 2 + 1500);

    /* Restore full master, then live_run=true stops the pattern and
     * resumes the stored targets. */
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 100u);
    bw_zb_bridge_process(&bridge, 140u);
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 200u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 0u && snap.pattern_active == 0u);
    BW_TEST_ASSERT(snap.live_run == 1u && snap.mode == BW_ZB_MODE_LIVE);
    BW_TEST_ASSERT(snap.motor[0].amplitude_pct == 80u);
    render_ms(&bridge, 200u, peaks);
    render_ms(&bridge, 200u, peaks);
    BW_TEST_ASSERT(peaks[0] > 18000);
    BW_TEST_ASSERT(peaks[1] == 0 && peaks[2] == 0);

    /* Writing a pattern while live output is running preempts live, clears
     * live_run and disarms the live watchdog while output continues. */
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.live_run == 1u && snap.pattern_active == 0u);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 4u);
    bw_zb_bridge_process(&bridge, 210u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 4u && snap.pattern_active == 1u);
    BW_TEST_ASSERT(snap.live_run == 0u && snap.mode == BW_ZB_MODE_LIVE);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 2000 && peaks[1] > 2000 && peaks[2] > 2000);
    bw_zb_bridge_process(&bridge,
                         210u + BW_ZB_WATCHDOG_TIMEOUT_MS + 1000u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 4u && snap.pattern_active == 1u &&
                   snap.live_run == 0u && snap.mode == BW_ZB_MODE_LIVE &&
                   snap.failsafe == 0u);

    /* pattern_id=0 stops an active pattern with a silence ramp to IDLE. */
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 2u);
    bw_zb_bridge_process(&bridge, 0u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 5000);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 0u);
    bw_zb_bridge_process(&bridge, 10u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 0u && snap.pattern_active == 0u);
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_IDLE && snap.live_run == 0u);
    assert_silent_after_stop(&bridge);

    /* all_stop stops an active pattern and latches STOPPED. */
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 3u);
    bw_zb_bridge_process(&bridge, 0u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 5000);
    post_write(&bridge, BW_ZB_ATTR_ALL_STOP, 1u);
    bw_zb_bridge_process(&bridge, 10u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u &&
                   snap.pattern_id == 0u && snap.pattern_active == 0u);
    assert_silent_after_stop(&bridge);

    /* Switching Quick patterns crossfades and reports the new id. */
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    for (uint8_t id = 1u; id <= 9u; id++) {
        post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, id);
        bw_zb_bridge_process(&bridge, (uint32_t)id * 10u);
        BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
        BW_TEST_ASSERT(snap.pattern_id == id && snap.pattern_active == 1u);
        BW_TEST_ASSERT(snap.live_run == 0u && snap.mode == BW_ZB_MODE_LIVE);
    }
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 2000);
    BW_TEST_PASS("pattern start/stop/preemption, mute/master and all_stop");
}

static void test_random_pattern_active_apply_fitted_and_limiter(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_snapshot_t snap;
    int16_t peaks[BW_SYNTH_VOICES];

    /* Deterministic Random config: SWELL pulse 100 Hz, depth 0, amp 50 %. */
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_KIND_MASK, 0x04u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_WAVEFORM_MASK, 0x04u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_ENVELOPE_MASK, 0x01u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DURATION_MIN_S, 1u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DURATION_MAX_S, 1u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_FREQUENCY_MIN_10HZ, 10u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_FREQUENCY_MAX_10HZ, 10u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_RATE_MIN_HALF_HZ, 4u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_RATE_MAX_HALF_HZ, 4u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DUTY_MIN_PCT, 50u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DUTY_MAX_PCT, 50u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DEPTH_MIN_PCT, 0u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DEPTH_MAX_PCT, 0u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MIN_PCT, 50u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MAX_PCT, 50u);
    bw_zb_bridge_process(&bridge, 0u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 0u && snap.pattern_active == 0u);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 10u);
    bw_zb_bridge_process(&bridge, 10u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 10u && snap.pattern_active == 1u);
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_LIVE && snap.live_run == 0u);
    render_ms(&bridge, 400u, peaks);
    BW_TEST_ASSERT(peaks[0] > 8000 && peaks[1] > 8000 && peaks[2] > 8000);
    int16_t p50 = peaks[0];

    /* Bounds write while Random is active updates and restarts with new amp. */
    post_write(&bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MIN_PCT, 40u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MAX_PCT, 40u);
    bw_zb_bridge_process(&bridge, 20u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 10u && snap.pattern_active == 1u);
    BW_TEST_ASSERT(snap.random_bounds.amplitude_min_pct == 40u &&
                   snap.random_bounds.amplitude_max_pct == 40u);
    render_ms(&bridge, 400u, peaks);
    render_ms(&bridge, 200u, peaks);
    BW_TEST_ASSERT(peaks[0] > 10000 && peaks[0] < 15000 &&
                   peaks[0] < p50);

    /* Fitted mask 0x01 keeps Random Sequence on motor 1 only. */
    bw_zb_bridge_init(&bridge, 0x01u, 0u, 1u, 0u);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 10u);
    bw_zb_bridge_process(&bridge, 0u);
    render_ms(&bridge, 500u, peaks);
    BW_TEST_ASSERT(peaks[0] > 2000);
    BW_TEST_ASSERT(peaks[1] == 0 && peaks[2] == 0);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.active_mask == 0x01u && snap.pattern_id == 10u);

    /* Continuous 100 % Random SWELL crosses the H5 75 %/50 % limits. */
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_KIND_MASK, 0x04u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_WAVEFORM_MASK, 0x04u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DURATION_MIN_S, 1u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DURATION_MAX_S, 1u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_FREQUENCY_MIN_10HZ, 10u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_FREQUENCY_MAX_10HZ, 10u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_RATE_MIN_HALF_HZ, 4u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_RATE_MAX_HALF_HZ, 4u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DEPTH_MIN_PCT, 0u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DEPTH_MAX_PCT, 0u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MAX_PCT, 100u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MIN_PCT, 100u);
    bw_zb_bridge_process(&bridge, 0u);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 10u);
    bw_zb_bridge_process(&bridge, 10u);
    int16_t sec_peaks[7];
    int16_t block_peaks[BW_SYNTH_VOICES];
    for (unsigned sec = 0u; sec < 7u; sec++) {
        sec_peaks[sec] = 0;
        for (unsigned tenth = 0u; tenth < 10u; tenth++) {
            render_ms(&bridge, 100u, block_peaks);
            if (block_peaks[0] > sec_peaks[sec]) {
                sec_peaks[sec] = block_peaks[0];
            }
        }
    }
    int16_t expected50 = (int16_t)((BW_SYNTH_PCM_MAX * 50 + 50) / 100);
    int16_t expected75 = (int16_t)((BW_SYNTH_PCM_MAX * 75 + 50) / 100);
    BW_TEST_ASSERT(sec_peaks[1] > expected75 + 100);
    BW_TEST_ASSERT(sec_peaks[3] <= expected75 + 40);
    BW_TEST_ASSERT(sec_peaks[3] >= expected75 - 100);
    BW_TEST_ASSERT(sec_peaks[6] <= expected50 + 40);
    BW_TEST_ASSERT(sec_peaks[6] >= expected50 - 100);
    BW_TEST_PASS("Random active apply, fitted mask and H5 limiter bounds");
}

static void test_pattern_watchdog_and_network_loss(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_snapshot_t snap;
    int16_t peaks[BW_SYNTH_VOICES];

    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    configure_motor(&bridge, 0u, 1u, 200u, 60u, 0u, 20u);
    bw_zb_bridge_process(&bridge, 0u);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 1u);
    bw_zb_bridge_process(&bridge, 1000u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 10000);

    /* Patterns run autonomously: >30 s with no writes does not trip the
     * live_run watchdog (live_run=false, no HA heartbeat required). */
    bw_zb_bridge_process(&bridge, 1000u + BW_ZB_WATCHDOG_TIMEOUT_MS + 5000u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 1u && snap.pattern_active == 1u &&
                   snap.live_run == 0u && snap.mode == BW_ZB_MODE_LIVE);
    render_ms(&bridge, 100u, peaks);
    BW_TEST_ASSERT(peaks[0] > 10000);

    /* Network loss stops the pattern, latches STOPPED and silences. */
    bw_zb_bridge_post_network_lost(&bridge);
    bw_zb_bridge_process(&bridge, 1000u + BW_ZB_WATCHDOG_TIMEOUT_MS + 5010u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u &&
                   snap.pattern_id == 0u && snap.pattern_active == 0u);
    BW_TEST_ASSERT(snap.failsafe == 1u);
    assert_silent_after_stop(&bridge);

    /* Explicit restart works after network loss. */
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 2u);
    bw_zb_bridge_process(&bridge, 1000u + BW_ZB_WATCHDOG_TIMEOUT_MS + 5020u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 2u && snap.pattern_active == 1u &&
                   snap.mode == BW_ZB_MODE_LIVE && snap.failsafe == 0u);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 3000);

    /* live_run=true preempts the pattern and arms the 30 s watchdog; its
     * expiry stops both live and any pattern id. */
    post_write(&bridge, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&bridge, 2000u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.live_run == 1u && snap.pattern_id == 0u &&
                   snap.pattern_active == 0u && snap.mode == BW_ZB_MODE_LIVE);
    render_ms(&bridge, 300u, peaks);
    BW_TEST_ASSERT(peaks[0] > 10000);
    bw_zb_bridge_process(&bridge, 2000u + BW_ZB_WATCHDOG_TIMEOUT_MS);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u &&
                   snap.pattern_id == 0u && snap.failsafe == 1u);
    assert_silent_after_stop(&bridge);
    BW_TEST_PASS("pattern watchdog independence, network loss and fail-safe");
}

typedef struct {
    bw_zb_local_guard_t *guard;
    uintptr_t task_token;
} guard_probe_ctx_t;

static void *guard_remote_probe(void *arg)
{
    guard_probe_ctx_t *ctx = (guard_probe_ctx_t *)arg;
    /* A callback on any other task never matches the sync task's guard. */
    BW_TEST_ASSERT(!bw_zb_local_guard_is_local(ctx->guard,
                                               ctx->task_token));
    BW_TEST_ASSERT(!bw_zb_local_guard_enter(ctx->guard, ctx->task_token));
    return NULL;
}

static void test_local_guard_isolates_tasks(void)
{
    bw_zb_local_guard_t guard;
    bw_zb_local_guard_init(&guard);
    const uintptr_t sync_task = (uintptr_t)&guard + 1u;
    const uintptr_t radio_task = (uintptr_t)&guard + 2u;

    BW_TEST_ASSERT(!bw_zb_local_guard_is_local(&guard, sync_task));
    BW_TEST_ASSERT(!bw_zb_local_guard_is_local(&guard, radio_task));
    BW_TEST_ASSERT(!bw_zb_local_guard_is_local(NULL, sync_task));
    BW_TEST_ASSERT(!bw_zb_local_guard_enter(&guard, 0u));
    BW_TEST_ASSERT(!bw_zb_local_guard_enter(NULL, sync_task));

    BW_TEST_ASSERT(bw_zb_local_guard_enter(&guard, sync_task));
    BW_TEST_ASSERT(bw_zb_local_guard_is_local(&guard, sync_task));
    BW_TEST_ASSERT(!bw_zb_local_guard_is_local(&guard, radio_task));
    BW_TEST_ASSERT(!bw_zb_local_guard_enter(&guard, radio_task));

    guard_probe_ctx_t probe = {
        .guard = &guard,
        .task_token = radio_task,
    };
    pthread_t thread;
    BW_TEST_ASSERT(pthread_create(&thread, NULL, guard_remote_probe, &probe) ==
                   0);
    BW_TEST_ASSERT(pthread_join(thread, NULL) == 0);

    /* Simulate the adapter's write_attr_cb gate: local sync updates are
     * ignored before post_write; remote valid writes still reach the bridge
     * while the guard is held; genuine invalid/read-only writes stay
     * rejected by the pure validation path. */
    bw_zb_bridge_t bridge;
    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    bw_zb_snapshot_t snap;
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 0u && snap.pattern_active == 0u &&
                   snap.mode == BW_ZB_MODE_IDLE);

    if (!bw_zb_local_guard_is_local(&guard, sync_task)) {
        post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 1u);
    }
    bw_zb_bridge_process(&bridge, 0u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 0u && snap.pattern_active == 0u &&
                   snap.mode == BW_ZB_MODE_IDLE);

    BW_TEST_ASSERT(bw_zb_bridge_check_write(
                       &bridge, BW_ZB_ATTR_PATTERN_ACTIVE, BW_ZB_TYPE_BOOL,
                       1u) == BW_ZB_VALIDATE_READ_ONLY);
    BW_TEST_ASSERT(bw_zb_bridge_check_write(
                       &bridge, BW_ZB_ATTR_PATTERN_ID, BW_ZB_TYPE_UINT8,
                       11u) == BW_ZB_VALIDATE_INVALID_VALUE);
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(&bridge,
                                            BW_ZB_ATTR_PATTERN_ACTIVE, 1u));
    BW_TEST_ASSERT(!bw_zb_bridge_post_write(&bridge,
                                            BW_ZB_ATTR_PATTERN_ID, 11u));
    if (!bw_zb_local_guard_is_local(&guard, radio_task)) {
        post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 1u);
    }
    bw_zb_bridge_process(&bridge, 10u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 1u && snap.pattern_active == 1u &&
                   snap.mode == BW_ZB_MODE_LIVE);

    /* Another task's leave cannot clear the sync task's guard; its own
     * leave does, and zero/NULL tokens are ignored. */
    bw_zb_local_guard_leave(&guard, radio_task);
    BW_TEST_ASSERT(bw_zb_local_guard_is_local(&guard, sync_task));
    bw_zb_local_guard_leave(&guard, sync_task);
    BW_TEST_ASSERT(!bw_zb_local_guard_is_local(&guard, sync_task));
    bw_zb_local_guard_leave(NULL, sync_task);
    bw_zb_local_guard_leave(&guard, 0u);
    BW_TEST_PASS("local sync guard updates descriptor only for owner task");
}

static void test_persistence_encode_restore_and_corruption(void)
{
    bw_zb_bridge_t bridge;
    bw_zb_snapshot_t snap;
    int16_t peaks[BW_SYNTH_VOICES];

    bw_zb_bridge_init(&bridge, 0x07u, 0u, 1u, 0u);
    configure_motor(&bridge, 0u, 1u, 123u, 45u, 90u, 30u);
    configure_motor(&bridge, 1u, 2u, 300u, 25u, 180u, 50u);
    configure_motor(&bridge, 2u, 3u, 80u, 10u, 0u, 40u);
    post_write(&bridge, BW_ZB_ATTR_MASTER_AMPLITUDE, 60u);
    post_write(&bridge, BW_ZB_ATTR_MUTE, 1u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DURATION_MIN_S, 2u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_DURATION_MAX_S, 8u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_KIND_MASK, 0x03u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_WAVEFORM_MASK, 0x05u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MIN_PCT, 15u);
    post_write(&bridge, BW_ZB_ATTR_RANDOM_AMPLITUDE_MAX_PCT, 40u);
    post_write(&bridge, BW_ZB_ATTR_PATTERN_ID, 3u);
    bw_zb_bridge_process(&bridge, 100u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 3u && snap.master_amplitude_pct == 60u &&
                   snap.mute == 1u);

    bw_zb_persist_t record;
    BW_TEST_ASSERT(bw_zb_persist_from_snapshot(&snap, &record));
    uint8_t blob[BW_ZB_PERSIST_LEN];
    size_t blob_len = 0u;
    BW_TEST_ASSERT(bw_zb_persist_encode(&record, blob, sizeof(blob),
                                        &blob_len));
    BW_TEST_ASSERT(blob_len == BW_ZB_PERSIST_LEN);
    BW_TEST_ASSERT(blob[0] == 'B' && blob[1] == 'W' && blob[2] == 'Z' &&
                   blob[3] == 'B');
    BW_TEST_ASSERT(blob[4] == 1u && blob[5] == 0u);
    BW_TEST_ASSERT(blob[6] == 60u && blob[7] == 1u && blob[8] == 3u);
    BW_TEST_ASSERT(blob[9] == 1u);
    BW_TEST_ASSERT(blob[33] == 2u && blob[34] == 8u);
    BW_TEST_ASSERT(blob[45] == 0x03u && blob[46] == 0x05u);

    /* Restore into a new bridge: targets/globals/bounds restored, silent
     * IDLE boot, active pattern/pattern_id never auto-resumed. */
    bw_zb_bridge_t restored;
    bw_zb_bridge_init(&restored, 0x07u, 0u, 1u, 0u);
    BW_TEST_ASSERT(bw_zb_bridge_load_persist(&restored, blob, blob_len));
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&restored, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_IDLE && snap.live_run == 0u);
    BW_TEST_ASSERT(snap.pattern_id == 0u && snap.pattern_active == 0u);
    BW_TEST_ASSERT(snap.master_amplitude_pct == 60u && snap.mute == 1u);
    BW_TEST_ASSERT(snap.motor[0].waveform == 1u &&
                   snap.motor[0].frequency_hz == 123u &&
                   snap.motor[0].amplitude_pct == 45u &&
                   snap.motor[0].phase_deg == 90u &&
                   snap.motor[0].ramp_ms == 30u);
    BW_TEST_ASSERT(snap.motor[1].waveform == 2u &&
                   snap.motor[1].frequency_hz == 300u &&
                   snap.motor[2].waveform == 3u &&
                   snap.motor[2].frequency_hz == 80u);
    BW_TEST_ASSERT(snap.random_bounds.duration_min_s == 2u &&
                   snap.random_bounds.duration_max_s == 8u);
    BW_TEST_ASSERT(snap.random_bounds.kind_mask == 0x03u &&
                   snap.random_bounds.amplitude_max_pct == 40u);
    render_ms(&restored, 400u, peaks);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(peaks[v] == 0); /* boot silent even with stored targets */
    }
    post_write(&restored, BW_ZB_ATTR_MUTE, 0u);
    post_write(&restored, BW_ZB_ATTR_LIVE_RUN, 1u);
    bw_zb_bridge_process(&restored, 0u);
    render_ms(&restored, 400u, peaks);
    /* 45 % motor * 60 % master = 27 % of full scale. */
    BW_TEST_ASSERT(peaks[0] > 6000 && peaks[0] < 12000);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&restored, &snap));
    BW_TEST_ASSERT(snap.pattern_id == 0u && snap.live_run == 1u);

    /* Corrupt blobs reject all-or-nothing leaving boot defaults. */
    bw_zb_bridge_t bad;
    bw_zb_bridge_init(&bad, 0x07u, 0u, 1u, 0u);
    uint8_t corrupted[BW_ZB_PERSIST_LEN];
    memcpy(corrupted, blob, sizeof(corrupted));
    corrupted[20] ^= 0xFFu;
    BW_TEST_ASSERT(!bw_zb_bridge_load_persist(&bad, corrupted,
                                              sizeof(corrupted)));
    BW_TEST_ASSERT(!bw_zb_bridge_load_persist(&bad, blob, blob_len - 1u));
    BW_TEST_ASSERT(!bw_zb_bridge_load_persist(&bad, NULL, blob_len));
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bad, &snap));
    BW_TEST_ASSERT(snap.master_amplitude_pct == 100u && snap.mute == 0u &&
                   snap.motor[0].waveform == 0u &&
                   snap.random_bounds.duration_min_s == 1u &&
                   snap.random_bounds.duration_max_s == 30u);
    bw_zb_persist_t invalid = record;
    invalid.master_amplitude_pct = 101u;
    BW_TEST_ASSERT(!bw_zb_persist_encode(&invalid, blob, sizeof(blob),
                                         &blob_len));
    invalid = record;
    invalid.random_bounds.kind_mask = 0u;
    BW_TEST_ASSERT(!bw_zb_persist_encode(&invalid, blob, sizeof(blob),
                                         &blob_len));
    BW_TEST_PASS("persistence codec, boot-silent restore and corrupt reject");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"zigbee_attr_table_and_validation", test_attr_table_and_validation},
    {"zigbee_boot_state_and_silent_target_writes",
     test_boot_state_and_silent_target_writes},
    {"zigbee_live_controls_mute_master_all_stop",
     test_live_controls_mute_master_all_stop},
    {"zigbee_precedence_and_phase_normalisation",
     test_precedence_and_phase_normalisation},
    {"zigbee_fitted_mask", test_fitted_mask},
    {"zigbee_watchdog_fail_safe", test_watchdog_fail_safe},
    {"zigbee_network_loss_fail_safe", test_network_loss_fail_safe},
    {"zigbee_h5_limiter", test_h5_limiter},
    {"zigbee_no_blocking_handoff", test_no_blocking_handoff},
    {"zigbee_no_dynamic_allocation", test_no_dynamic_allocation},
    {"zigbee_pattern_preset_table_and_random_defaults",
     test_pattern_preset_table_and_random_defaults},
    {"zigbee_pattern_attrs_validation_and_random_bounds",
     test_pattern_attrs_validation_and_random_bounds},
    {"zigbee_pattern_lifecycle_precedence_and_controls",
     test_pattern_lifecycle_precedence_and_controls},
    {"zigbee_random_pattern_active_apply_fitted_and_limiter",
     test_random_pattern_active_apply_fitted_and_limiter},
    {"zigbee_pattern_watchdog_and_network_loss",
     test_pattern_watchdog_and_network_loss},
    {"zigbee_persistence_encode_restore_and_corruption",
     test_persistence_encode_restore_and_corruption},
    {"zigbee_local_guard_isolates_tasks",
     test_local_guard_isolates_tasks},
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
