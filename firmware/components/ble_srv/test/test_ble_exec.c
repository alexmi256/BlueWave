#include "ble_exec.h"
#include "bw_test.h"
#include "protocol.h"
#include "safety_limits.h"
#include "synth.h"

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

#define TEST_RENDER_MAX 16000u

static int16_t g_ch[BW_SYNTH_VOICES][TEST_RENDER_MAX];

static int hex_nibble(char c)
{
    if (c >= '0' && c <= '9') {
        return c - '0';
    }
    if (c >= 'a' && c <= 'f') {
        return c - 'a' + 10;
    }
    if (c >= 'A' && c <= 'F') {
        return c - 'A' + 10;
    }
    return -1;
}

static size_t hex_to_bytes(const char *hex, uint8_t *out, size_t cap)
{
    size_t n = 0;
    int hi = -1;
    for (const char *p = hex; *p != '\0'; p++) {
        if (*p == ' ' || *p == '\n' || *p == '\t' || *p == '\r') {
            continue;
        }
        int nibble = hex_nibble(*p);
        BW_TEST_ASSERT(nibble >= 0);
        if (hi < 0) {
            hi = nibble;
        } else {
            BW_TEST_ASSERT(n < cap);
            out[n++] = (uint8_t)((hi << 4) | nibble);
            hi = -1;
        }
    }
    BW_TEST_ASSERT(hi < 0);
    return n;
}

static void assert_bytes_hex(const uint8_t *actual, size_t actual_len,
                             const char *expected_hex)
{
    uint8_t expected[BW_MAX_FRAME_LEN];
    size_t expected_len =
        hex_to_bytes(expected_hex, expected, sizeof(expected));
    if (actual_len != expected_len ||
        memcmp(actual, expected, expected_len) != 0) {
        fprintf(stderr, "expected (%zu B):", expected_len);
        for (size_t i = 0; i < expected_len; i++) {
            fprintf(stderr, " %02x", expected[i]);
        }
        fprintf(stderr, "\nactual   (%zu B):", actual_len);
        for (size_t i = 0; i < actual_len; i++) {
            fprintf(stderr, " %02x", actual[i]);
        }
        fprintf(stderr, "\n");
    }
    BW_TEST_ASSERT(actual_len == expected_len);
    BW_TEST_ASSERT(memcmp(actual, expected, expected_len) == 0);
}

static bool decode_command_hex(const char *hex, uint16_t seq_check,
                               bw_proto_command_t *cmd)
{
    uint8_t raw[BW_MAX_FRAME_LEN];
    size_t len = hex_to_bytes(hex, raw, sizeof(raw));
    bw_proto_frame_t frame;
    bw_proto_frame_error_t ferr;
    if (!bw_proto_decode_command_frame(raw, (uint16_t)len, &frame, &ferr)) {
        return false;
    }
    if (seq_check != 0u && frame.seq != seq_check) {
        return false;
    }
    uint8_t err = 0;
    if (!bw_proto_command_length_ok(frame.payload, frame.payload_len, &err)) {
        return false;
    }
    return bw_proto_decode_command(frame.payload, frame.payload_len, cmd,
                                   &err);
}

static bw_exec_config_t fixture_config(void)
{
    bw_exec_config_t cfg = {
        .active_mask = 0x07,
        .fw_major = 0,
        .fw_minor = 1,
        .fw_patch = 0,
        .autoplay_enabled = 0,
    };
    return cfg;
}

static void render_into_global(bw_exec_t *exec, size_t frames)
{
    int16_t *out[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    bw_exec_render(exec, out, frames);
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

static int16_t peak_abs(const int16_t *samples, size_t count)
{
    int32_t peak = 0;
    for (size_t i = 0; i < count; i++) {
        int32_t v = samples[i] < 0 ? -(int32_t)samples[i] : samples[i];
        if (v > peak) {
            peak = v;
        }
    }
    return (int16_t)peak;
}

static int32_t max_step_from(const int16_t *samples, size_t count,
                             int16_t *prev, bool *has_prev)
{
    int32_t max_step = 0;
    for (size_t i = 0; i < count; i++) {
        int16_t cur = samples[i];
        if (*has_prev) {
            int32_t diff = (int32_t)cur - (int32_t)*prev;
            if (diff < 0) {
                diff = -diff;
            }
            if (diff > max_step) {
                max_step = diff;
            }
        }
        *prev = cur;
        *has_prev = true;
    }
    return max_step;
}

static void execute_ok(bw_exec_t *exec, const bw_proto_command_t *cmd,
                       bool lease_active, uint16_t lease_remaining,
                       bw_exec_result_t *out)
{
    BW_TEST_ASSERT(bw_exec_handle_command(exec, cmd, 123456u, lease_active,
                                          lease_remaining, out));
    BW_TEST_ASSERT(out->result == BW_ERR_OK);
}

static void test_status_info_fixtures(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);

    bw_proto_device_info_t info;
    bw_exec_build_device_info(&exec, &info);
    uint8_t info_bytes[BW_PROTO_DEVICE_INFO_LEN];
    BW_TEST_ASSERT(bw_proto_encode_device_info(&info, info_bytes));
    assert_bytes_hex(
        info_bytes, sizeof(info_bytes),
        "01 00 01 00 42 6c 75 65 57 61 76 65 00 00 00 00 00 00 00 00 "
        "80 3e 00 00 07 0a 14 00 e8 03 14 00 88 13 80 00 10 18 b8 0b "
        "2c 01");

    bw_proto_status_t status;
    bw_exec_build_status(&exec, true, 3000u, &status);
    uint8_t status_bytes[BW_PROTO_STATUS_LEN];
    BW_TEST_ASSERT(bw_proto_encode_status(&status, status_bytes));
    assert_bytes_hex(
        status_bytes, sizeof(status_bytes),
        "00 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 "
        "00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 "
        "00 00 32 00");

    /* Inactive lease reports zero remaining and clears the flag bit. */
    bw_exec_build_status(&exec, false, 1234u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(status.flags == BW_STATUS_FLAG_RUN_LATCH);
    BW_TEST_ASSERT(status.lease_remaining_ms == 0u);

    BW_TEST_PASS("executor DeviceInfo and Status match fixtures F2/F3");
}

static void test_live_commands(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);

    bw_proto_command_t cmd;
    bw_exec_result_t result;

    /* F4 SET_MOTOR motor 1 sine 200 Hz 20% 90 deg ramp 50 ms. */
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2", 4u, &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.data_len == 0u);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);

    uint8_t resp[BW_MAX_FRAME_LEN];
    uint16_t resp_len = 0;
    BW_TEST_ASSERT(bw_proto_encode_response(4u, BW_OP_SET_MOTOR,
                                            result.result, result.data,
                                            result.data_len, resp,
                                            sizeof(resp), &resp_len));
    assert_bytes_hex(resp, resp_len, "01 02 04 00 02 00 10 00 b4 fe");

    bw_proto_status_t status;
    bw_exec_build_status(&exec, true, 3000u, &status);
    uint8_t status_bytes[BW_PROTO_STATUS_LEN];
    BW_TEST_ASSERT(bw_proto_encode_status(&status, status_bytes));
    assert_bytes_hex(
        status_bytes, sizeof(status_bytes),
        "01 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 "
        "01 c8 00 14 5a 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 "
        "00 00 32 00");

    render_into_global(&exec, 1600u);
    int16_t playing_peak = peak_abs(&g_ch[0][800], 800u);
    BW_TEST_ASSERT(playing_peak >= 3200 && playing_peak <= 3277);

    /* F5 SET_RUN(1, 100 ms). */
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 05 00 04 00 11 01 64 00 8d b6", 5u, &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);

    /* F6 SET_GLOBAL master 80%, mute 0, ramp 100 ms. */
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 06 00 05 00 12 50 00 64 00 20 b2", 6u, &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.state_changed);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.master_amplitude_pct == 80u);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_MUTE) == 0u);
    render_into_global(&exec, 1600u);
    /* Motor target 20% * master 80% is still above the 10% safety ceiling. */
    playing_peak = peak_abs(&g_ch[0][800], 800u);
    BW_TEST_ASSERT(playing_peak >= 3200 && playing_peak <= 3277);

    /* F7 ALL_STOP ramp 300 ms latches STOPPED and preserves targets. */
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 07 00 03 00 13 2c 01 8d 0a", 7u, &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_STOPPED);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_RUN_LATCH) == 0u);
    BW_TEST_ASSERT(status.motors[0].waveform == BW_WAVE_SINE);
    BW_TEST_ASSERT(status.motors[0].frequency_hz == 200u);
    BW_TEST_ASSERT(status.motors[0].amplitude_pct == 20u);
    BW_TEST_ASSERT(status.motors[0].phase_deg == 90u);
    BW_TEST_ASSERT(status.motors[0].ramp_ms == 50u);
    render_into_global(&exec, 5120u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][4800], 320u));
    BW_TEST_ASSERT(all_zero(&g_ch[1][0], 5120u));

    /* SET_MOTOR while STOPPED stores only; output stays silent. */
    uint8_t payload[10] = {BW_OP_SET_MOTOR, 1, BW_WAVE_TRIANGLE, 0x2C, 0x01,
                           10, 0, 0, 20, 0};
    uint8_t raw[BW_MAX_FRAME_LEN];
    uint16_t raw_len = 0;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 9u,
                                          payload, sizeof(payload), raw,
                                          sizeof(raw), &raw_len));
    bw_proto_frame_t frame;
    bw_proto_frame_error_t ferr;
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame,
                                                 &ferr));
    uint8_t derr = 0;
    BW_TEST_ASSERT(bw_proto_command_length_ok(frame.payload, frame.payload_len,
                                              &derr));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &derr));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.motors[0].waveform == BW_WAVE_TRIANGLE);
    BW_TEST_ASSERT(status.motors[0].frequency_hz == 300u);
    BW_TEST_ASSERT(status.motors[0].amplitude_pct == 10u);
    render_into_global(&exec, 800u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 800u));

    /* SET_GLOBAL while STOPPED stores only and keeps STOPPED. */
    uint8_t global_payload[5] = {BW_OP_SET_GLOBAL, 50, 1, 100, 0};
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 10u,
                                         global_payload, sizeof(global_payload),
                                         raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &derr));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.master_amplitude_pct == 50u);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_MUTE) != 0u);
    render_into_global(&exec, 800u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 800u));

    /* SET_RUN(1) resumes from STOPPED over its command ramp. */
    uint8_t run_payload[4] = {BW_OP_SET_RUN, 1, 50, 0};
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 11u,
                                         run_payload, sizeof(run_payload), raw,
                                         sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &derr));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    /* Mute is still 1: unmute first through SET_GLOBAL. */
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][800], 800u));
    uint8_t unmute_payload[5] = {BW_OP_SET_GLOBAL, 100, 0, 20, 0};
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 12u,
                                         unmute_payload, sizeof(unmute_payload),
                                         raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &derr));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    render_into_global(&exec, 1600u);
    playing_peak = peak_abs(&g_ch[0][800], 800u);
    BW_TEST_ASSERT(playing_peak >= 3200 && playing_peak <= 3277);

    BW_TEST_PASS("live SET/STOP/global commands and mode transitions");
}

static void test_deferred_no_state_change(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);

    bw_proto_status_t before;
    bw_proto_status_t after;
    bw_exec_build_status(&exec, true, 3000u, &before);
    uint8_t before_bytes[BW_PROTO_STATUS_LEN];
    uint8_t after_bytes[BW_PROTO_STATUS_LEN];
    BW_TEST_ASSERT(bw_proto_encode_status(&before, before_bytes));

    const char *fixtures[] = {
        "01 01 08 00 01 00 20 70 1d",
        "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
        "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd",
        "01 01 0a 00 04 00 22 02 00 00 c4 46",
        "01 01 0b 00 01 00 23 c1 c3",
        "01 01 0c 00 01 00 24 f2 d4",
        "01 01 0d 00 01 00 25 82 6e",
        "01 01 0e 00 06 00 30 04 64 65 6d 6f f7 43",
        "01 01 0f 00 06 00 31 04 64 65 6d 6f 12 69",
        "01 01 10 00 06 00 32 04 64 65 6d 6f d5 65",
        "01 01 11 00 01 00 33 04 93",
        "01 01 12 00 07 00 34 01 04 64 65 6d 6f 55 7d",
    };
    for (size_t i = 0; i < sizeof(fixtures) / sizeof(fixtures[0]); i++) {
        bw_proto_command_t cmd;
        BW_TEST_ASSERT(decode_command_hex(fixtures[i], 0u, &cmd));
        BW_TEST_ASSERT(cmd.deferred);
        bw_exec_result_t result;
        BW_TEST_ASSERT(bw_exec_handle_command(&exec, &cmd, 123456u, true,
                                              3000u, &result));
        BW_TEST_ASSERT(result.result == BW_ERR_NOT_READY);
        BW_TEST_ASSERT(result.data_len == 0u);
        BW_TEST_ASSERT(!result.state_changed);
        BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);

        bw_exec_build_status(&exec, true, 3000u, &after);
        BW_TEST_ASSERT(bw_proto_encode_status(&after, after_bytes));
        BW_TEST_ASSERT(memcmp(before_bytes, after_bytes,
                              sizeof(before_bytes)) == 0);
    }
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));

    BW_TEST_PASS("sequence/preset opcodes return ERR_NOT_READY with no "
                 "engine state change");
}

static void test_lease_and_disconnect(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = {.active_mask = 0x01, .fw_major = 1};
    bw_exec_init(&exec, &cfg);

    bw_proto_command_t cmd;
    bw_exec_result_t result;
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2", 4u, &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(peak_abs(&g_ch[0][800], 800u) > 3000);

    /* Heartbeat/lease expiry while still connected: ramp to silence, IDLE. */
    BW_TEST_ASSERT(bw_exec_update_link(&exec, true, false));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_exec_update_link(&exec, true, false));

    bool have_prev = false;
    int16_t prev = 0;
    int32_t max_step = 0;
    /* 300 ms = 4800 samples at 16 kHz; render in blocks across the ramp. */
    for (size_t block = 0; block < 31u; block++) {
        render_into_global(&exec, 160u);
        int32_t step = max_step_from(g_ch[0], 160u, &prev, &have_prev);
        if (step > max_step) {
            max_step = step;
        }
    }
    BW_TEST_ASSERT(max_step <= 500);
    BW_TEST_ASSERT(all_zero(g_ch[0], 160u));

    bw_proto_status_t status;
    bw_exec_build_status(&exec, false, 0u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(status.flags == BW_STATUS_FLAG_RUN_LATCH);
    BW_TEST_ASSERT(status.lease_remaining_ms == 0u);
    BW_TEST_ASSERT(status.motors[0].waveform == BW_WAVE_SINE);
    BW_TEST_ASSERT(status.motors[0].frequency_hz == 200u);
    BW_TEST_ASSERT(status.motors[0].amplitude_pct == 20u);
    BW_TEST_ASSERT(status.motors[0].phase_deg == 90u);
    BW_TEST_ASSERT(status.motors[0].ramp_ms == 50u);

    /* Reconnect: lease active again, but live output does not resume. */
    BW_TEST_ASSERT(!bw_exec_update_link(&exec, true, true));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));

    /* Explicit live command drives again. */
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(peak_abs(&g_ch[0][800], 800u) > 3000);

    /* Disconnect while LIVE: same silence ramp to IDLE, idempotent. */
    BW_TEST_ASSERT(bw_exec_update_link(&exec, false, false));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_exec_update_link(&exec, false, false));
    render_into_global(&exec, 5120u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][4800], 320u));
    BW_TEST_ASSERT(all_zero(g_ch[0], 5120u) == false);

    /* Disconnect while STOPPED leaves it latched. */
    bw_exec_init(&exec, &cfg);
    uint8_t payload[3] = {BW_OP_ALL_STOP, 50, 0};
    uint8_t raw[BW_MAX_FRAME_LEN];
    uint16_t raw_len = 0;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 20u,
                                         payload, sizeof(payload), raw,
                                         sizeof(raw), &raw_len));
    bw_proto_frame_t frame;
    bw_proto_frame_error_t ferr;
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame,
                                                 &ferr));
    uint8_t derr = 0;
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &derr));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    BW_TEST_ASSERT(!bw_exec_update_link(&exec, false, false));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);

    BW_TEST_PASS("lease expiry/disconnect ramp to silence and reconnect");
}

static void test_no_dynamic_allocation(void)
{
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 1;
    g_alloc_calls = 0;
#endif
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);
    bw_proto_command_t cmd;
    bw_exec_result_t result;
    (void)decode_command_hex(
        "01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2", 4u, &cmd);
    (void)bw_exec_handle_command(&exec, &cmd, 1u, true, 3000u, &result);
    for (unsigned i = 0; i < 8u; i++) {
        render_into_global(&exec, 160u);
    }
    (void)bw_exec_update_link(&exec, false, false);
    for (unsigned i = 0; i < 8u; i++) {
        render_into_global(&exec, 160u);
    }
    bw_proto_status_t status;
    bw_exec_build_status(&exec, false, 0u, &status);
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif
    BW_TEST_PASS("executor performs no dynamic allocation");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"ble_exec_status_info_fixtures", test_status_info_fixtures},
    {"ble_exec_live_commands", test_live_commands},
    {"ble_exec_deferred_no_state_change", test_deferred_no_state_change},
    {"ble_exec_lease_and_disconnect", test_lease_and_disconnect},
    {"ble_exec_no_dynamic_allocation", test_no_dynamic_allocation},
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
