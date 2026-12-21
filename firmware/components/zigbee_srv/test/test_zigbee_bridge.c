#include "bw_test.h"
#include "zigbee_bridge.h"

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
    BW_TEST_ASSERT(bw_zb_attr_count() == 21u);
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
    BW_TEST_ASSERT(bw_zb_attr_info(0x0002u, &info) == false);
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
    bw_zb_bridge_post_network_lost(&bridge);
    bw_zb_bridge_process(&bridge, 10u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u);
    BW_TEST_ASSERT(snap.failsafe == 1u);
    BW_TEST_ASSERT(snap.master_amplitude_pct == 100u);
    BW_TEST_ASSERT(snap.motor[0].waveform == 1u);
    assert_silent_after_stop(&bridge);

    /* Remains stopped across time and stored-target writes. */
    post_write(&bridge, BW_ZB_ATTR_MUTE, 0u);
    bw_zb_bridge_process(&bridge, 35000u);
    BW_TEST_ASSERT(bw_zb_bridge_snapshot(&bridge, &snap));
    BW_TEST_ASSERT(snap.mode == BW_ZB_MODE_STOPPED && snap.live_run == 0u);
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
