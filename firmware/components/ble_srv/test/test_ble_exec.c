#include "ble_exec.h"
#include "bw_fake_presets.h"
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

static bw_motor_params_t ble_motor(uint8_t waveform, uint16_t frequency_hz,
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

static bw_motor_params_t ble_off(uint16_t ramp_ms)
{
    return ble_motor(BW_WAVEFORM_OFF, 0u, 0u, 0u, ramp_ms);
}

static bw_sequencer_step_t ble_step(uint16_t duration_ms,
                                    bw_motor_params_t m0,
                                    bw_motor_params_t m1,
                                    bw_motor_params_t m2)
{
    bw_sequencer_step_t step = {
        .duration_ms = duration_ms,
        .motor = {m0, m1, m2},
    };
    return step;
}

static uint8_t decode_payload_command(const uint8_t *payload,
                                      uint16_t payload_len,
                                      bw_proto_command_t *cmd)
{
    uint8_t frame[BW_MAX_FRAME_LEN];
    uint16_t frame_len = 0u;
    if (!bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 1u, payload,
                               payload_len, frame, (uint16_t)sizeof(frame),
                               &frame_len)) {
        return (uint8_t)BW_ERR_BAD_FRAME;
    }
    bw_proto_frame_t pf;
    bw_proto_frame_error_t ferr;
    if (!bw_proto_decode_command_frame(frame, frame_len, &pf, &ferr)) {
        return ferr.error_code;
    }
    uint8_t err = 0u;
    if (!bw_proto_command_length_ok(pf.payload, pf.payload_len, &err)) {
        return err;
    }
    if (!bw_proto_decode_command(pf.payload, pf.payload_len, cmd, &err)) {
        return err;
    }
    return (uint8_t)BW_ERR_OK;
}

static bw_exec_result_t run_payload(bw_exec_t *exec, const uint8_t *payload,
                                    uint16_t payload_len)
{
    bw_proto_command_t cmd;
    uint8_t err = decode_payload_command(payload, payload_len, &cmd);
    if (err != (uint8_t)BW_ERR_OK) {
        bw_exec_result_t bad;
        memset(&bad, 0, sizeof(bad));
        bad.result = err;
        return bad;
    }
    bw_exec_result_t result;
    BW_TEST_ASSERT(bw_exec_handle_command(exec, &cmd, 123456u, true, 3000u,
                                          &result));
    return result;
}

static bw_exec_result_t run_simple(bw_exec_t *exec, uint8_t opcode)
{
    uint8_t payload[1] = {opcode};
    return run_payload(exec, payload, 1u);
}

static bw_exec_result_t run_append(bw_exec_t *exec, uint8_t start_index,
                                   uint8_t step_count,
                                   const bw_sequencer_step_t *steps)
{
    BW_TEST_ASSERT(step_count >= 1u &&
                   step_count <= BW_MAX_STEPS_PER_APPEND);
    uint8_t payload[3u + BW_MAX_STEPS_PER_APPEND *
                              BW_SEQUENCER_WIRE_STEP_SIZE];
    payload[0] = (uint8_t)BW_OP_SEQ_APPEND;
    payload[1] = start_index;
    payload[2] = step_count;
    for (uint8_t i = 0u; i < step_count; i++) {
        bw_sequencer_step_to_wire(
            &steps[i], payload + 3u + (size_t)i * BW_SEQUENCER_WIRE_STEP_SIZE);
    }
    uint16_t len = (uint16_t)(3u + (uint16_t)step_count *
                                        BW_SEQUENCER_WIRE_STEP_SIZE);
    return run_payload(exec, payload, len);
}

static bw_exec_result_t run_commit(bw_exec_t *exec, uint8_t loop_mode,
                                   uint16_t loop_count)
{
    uint8_t payload[4] = {
        (uint8_t)BW_OP_SEQ_COMMIT,
        loop_mode,
        (uint8_t)(loop_count & 0xFFu),
        (uint8_t)((loop_count >> 8) & 0xFFu),
    };
    return run_payload(exec, payload, 4u);
}

static bw_exec_result_t run_set_motor(bw_exec_t *exec, uint8_t motor_index,
                                      bw_motor_params_t params)
{
    uint8_t payload[10] = {
        (uint8_t)BW_OP_SET_MOTOR,
        motor_index,
        params.waveform,
        (uint8_t)(params.frequency_hz & 0xFFu),
        (uint8_t)((params.frequency_hz >> 8) & 0xFFu),
        params.amplitude_pct,
        (uint8_t)(params.phase_deg & 0xFFu),
        (uint8_t)((params.phase_deg >> 8) & 0xFFu),
        (uint8_t)(params.ramp_ms & 0xFFu),
        (uint8_t)((params.ramp_ms >> 8) & 0xFFu),
    };
    return run_payload(exec, payload, 10u);
}

static bw_exec_result_t run_set_run(bw_exec_t *exec, uint8_t run,
                                    uint16_t ramp_ms)
{
    uint8_t payload[4] = {
        (uint8_t)BW_OP_SET_RUN,
        run,
        (uint8_t)(ramp_ms & 0xFFu),
        (uint8_t)((ramp_ms >> 8) & 0xFFu),
    };
    return run_payload(exec, payload, 4u);
}

static bw_exec_result_t run_set_global(bw_exec_t *exec, uint8_t master,
                                       uint8_t mute, uint16_t ramp_ms)
{
    uint8_t payload[5] = {
        (uint8_t)BW_OP_SET_GLOBAL,
        master,
        mute,
        (uint8_t)(ramp_ms & 0xFFu),
        (uint8_t)((ramp_ms >> 8) & 0xFFu),
    };
    return run_payload(exec, payload, 5u);
}

static bw_exec_result_t run_all_stop(bw_exec_t *exec, uint16_t ramp_ms)
{
    uint8_t payload[3] = {
        (uint8_t)BW_OP_ALL_STOP,
        (uint8_t)(ramp_ms & 0xFFu),
        (uint8_t)((ramp_ms >> 8) & 0xFFu),
    };
    return run_payload(exec, payload, 3u);
}

static bw_proto_pattern_params_t exec_pattern_gate(void)
{
    bw_proto_pattern_params_t p = {
        .kind = BW_PROTO_PATTERN_KIND_GATE,
        .motor_mask = 0x07,
        .waveform = BW_WAVE_SINE,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 200u,
        .frequency_b_hz = 0u,
        .rate_mhz = 5000u,
        .envelope_shape = 0u,
        .duty_pct = 50u,
        .depth_pct = 0u,
        .amplitude_pct = 10u,
        .attack_ms = 5u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 100u,
    };
    return p;
}

static bw_proto_pattern_params_t exec_pattern_beat(void)
{
    bw_proto_pattern_params_t p = {
        .kind = BW_PROTO_PATTERN_KIND_BEAT,
        .motor_mask = 0x07,
        .waveform = BW_WAVE_SINE,
        .flags = 0u,
        .phase_deg = 0u,
        .phase_spread_deg = 0u,
        .frequency_a_hz = 200u,
        .frequency_b_hz = 210u,
        .rate_mhz = 0u,
        .envelope_shape = 0u,
        .duty_pct = 0u,
        .depth_pct = 0u,
        .amplitude_pct = 10u,
        .attack_ms = 0u,
        .sustain_ms = 0u,
        .decay_ms = 0u,
        .ramp_ms = 100u,
    };
    return p;
}

static bw_proto_random_params_t exec_pattern_random(void)
{
    bw_proto_random_params_t p = {
        .kind = BW_PROTO_PATTERN_KIND_RANDOM,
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

static bw_exec_result_t run_set_pattern_random(
    bw_exec_t *exec, const bw_proto_random_params_t *p)
{
    uint8_t payload[1u + BW_PROTO_RANDOM_PARAMS_LEN];
    payload[0] = (uint8_t)BW_OP_SET_PATTERN;
    bw_proto_random_params_t copy = *p;
    BW_TEST_ASSERT(bw_proto_normalize_random_params(&copy));
    bw_proto_encode_random_params(&copy, payload + 1u);
    return run_payload(exec, payload, (uint16_t)sizeof(payload));
}

static bw_exec_result_t run_get_features(bw_exec_t *exec)
{
    return run_simple(exec, (uint8_t)BW_OP_GET_FEATURES);
}

static bw_exec_result_t run_set_pattern_raw(bw_exec_t *exec,
                                            const bw_proto_pattern_params_t *p)
{
    uint8_t payload[1u + BW_PROTO_PATTERN_PARAMS_LEN];
    payload[0] = (uint8_t)BW_OP_SET_PATTERN;
    bw_proto_pattern_params_t copy = *p;
    BW_TEST_ASSERT(bw_proto_normalize_pattern_params(&copy));
    bw_proto_encode_pattern_params(&copy, payload + 1u);
    return run_payload(exec, payload, (uint16_t)sizeof(payload));
}

static bw_exec_result_t run_pattern_off(bw_exec_t *exec, uint16_t ramp_ms)
{
    uint8_t payload[3] = {
        (uint8_t)BW_OP_PATTERN_OFF,
        (uint8_t)(ramp_ms & 0xFFu),
        (uint8_t)((ramp_ms >> 8) & 0xFFu),
    };
    return run_payload(exec, payload, 3u);
}

static bw_exec_result_t run_get_pattern(bw_exec_t *exec)
{
    return run_simple(exec, (uint8_t)BW_OP_GET_PATTERN);
}

static bw_exec_result_t run_preset_name(bw_exec_t *exec, uint8_t opcode,
                                       const char *name)
{
    uint8_t payload[2u + BW_MAX_PRESET_NAME_LEN];
    uint8_t len = (uint8_t)strlen(name);
    payload[0] = opcode;
    payload[1] = len;
    memcpy(payload + 2, name, len);
    return run_payload(exec, payload, (uint16_t)(2u + len));
}

static bw_exec_result_t run_set_autoplay(bw_exec_t *exec, uint8_t enabled,
                                         const char *name)
{
    uint8_t payload[3u + BW_MAX_PRESET_NAME_LEN];
    uint8_t len = enabled ? (uint8_t)strlen(name) : 0u;
    payload[0] = (uint8_t)BW_OP_SET_AUTOPLAY;
    payload[1] = enabled;
    payload[2] = len;
    if (len > 0u) {
        memcpy(payload + 3, name, len);
    }
    return run_payload(exec, payload, (uint16_t)(3u + len));
}

static bool render_exec(bw_exec_t *exec, size_t frames)
{
    int16_t *out[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    return bw_exec_render(exec, out, frames);
}

static bool render_at(bw_exec_t *exec, size_t offset, size_t frames)
{
    int16_t *out[BW_SYNTH_VOICES] = {g_ch[0] + offset, g_ch[1] + offset,
                                     g_ch[2] + offset};
    return bw_exec_render(exec, out, frames);
}

static bool motor_fields_eq(const bw_motor_params_t *m, uint8_t waveform,
                            uint16_t frequency_hz, uint8_t amplitude_pct,
                            uint16_t phase_deg, uint16_t ramp_ms)
{
    return m != NULL && m->waveform == waveform &&
           m->frequency_hz == frequency_hz &&
           m->amplitude_pct == amplitude_pct &&
           m->phase_deg == phase_deg && m->ramp_ms == ramp_ms;
}

static bool proto_motor_fields_eq(const bw_proto_motor_params_t *m,
                                  uint8_t waveform, uint16_t frequency_hz,
                                  uint8_t amplitude_pct, uint16_t phase_deg,
                                  uint16_t ramp_ms)
{
    return m != NULL && m->waveform == waveform &&
           m->frequency_hz == frequency_hz &&
           m->amplitude_pct == amplitude_pct &&
           m->phase_deg == phase_deg && m->ramp_ms == ramp_ms;
}

static uint16_t rd_le16(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t rd_le32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static void load_playing_sequence(bw_exec_t *exec,
                                  const bw_sequencer_step_t *steps,
                                  uint8_t count, uint8_t loop_mode,
                                  uint16_t loop_count)
{
    bw_exec_result_t result;
    result = run_simple(exec, (uint8_t)BW_OP_SEQ_CLEAR);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    result = run_append(exec, 0u, count, steps);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    result = run_commit(exec, loop_mode, loop_count);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    result = run_simple(exec, (uint8_t)BW_OP_SEQ_START);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(exec) == BW_MODE_SEQUENCE);
}

static void setup_live_targets(bw_exec_t *exec)
{
    BW_TEST_ASSERT(run_set_motor(exec, 1u,
                                 ble_motor(BW_WAVEFORM_SINE, 200u, 20u, 90u, 50u)).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(run_set_motor(exec, 2u,
                                 ble_motor(BW_WAVEFORM_TRIANGLE, 300u, 15u, 0u, 60u)).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(run_set_motor(exec, 3u,
                                 ble_motor(BW_WAVEFORM_SINE, 400u, 5u, 180u, 100u)).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(exec) == BW_MODE_LIVE);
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
        "80 3e 00 00 07 64 14 00 e8 03 14 00 88 13 80 00 10 18 b8 0b "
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
    BW_TEST_ASSERT(playing_peak >= 6450 && playing_peak <= 6554);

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
    render_into_global(&exec, 1600u);
    /* Motor target 20% * master 80% = 16% effective (ceiling is 100%). */
    playing_peak = peak_abs(&g_ch[0][800], 800u);
    BW_TEST_ASSERT(playing_peak >= 5150 && playing_peak <= 5250);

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

static void test_preset_commands(void)
{
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    cfg.preset_backend = bw_fake_presets_backend(&fake);
    bw_exec_init(&exec, &cfg);

    bw_proto_command_t cmd;
    bw_exec_result_t result;

    /* SAVE_PRESET with no active table -> INVALID_STATE, error latched. */
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 0e 00 06 00 30 04 64 65 6d 6f f7 43", 14u, &cmd));
    BW_TEST_ASSERT(bw_exec_handle_command(&exec, &cmd, 123456u, true,
                                          3000u, &result));
    BW_TEST_ASSERT(result.result == BW_ERR_INVALID_STATE);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_INVALID_STATE);
    bw_proto_status_t status;
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.error_code == BW_ERR_INVALID_STATE);

    /* Empty LIST_PRESETS matches fixture F17 response data. */
    result = run_simple(&exec, (uint8_t)BW_OP_LIST_PRESETS);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.data_len == 3u);
    BW_TEST_ASSERT(result.data[0] == 0u && result.data[1] == 0u &&
                   result.data[2] == 0u);
    /* LIST does not clear a latched boot/preset error. */
    BW_TEST_ASSERT(exec.error_code == BW_ERR_INVALID_STATE);

    /* Load the fixture sequence F8-F10 into active, then SAVE "demo". */
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_CLEAR);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
        "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd", 9u, &cmd));
    BW_TEST_ASSERT(bw_exec_handle_command(&exec, &cmd, 123456u, true,
                                          3000u, &result));
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 0a 00 04 00 22 02 00 00 c4 46", 10u, &cmd));
    BW_TEST_ASSERT(bw_exec_handle_command(&exec, &cmd, 123456u, true,
                                          3000u, &result));
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_INVALID_STATE);
    result = run_preset_name(&exec, BW_OP_SAVE_PRESET, "demo");
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.state_changed);

    /* LIST reports demo sorted and autoplay disabled. */
    result = run_simple(&exec, (uint8_t)BW_OP_LIST_PRESETS);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.data_len == 8u);
    BW_TEST_ASSERT(result.data[0] == 1u && result.data[1] == 0u &&
                   result.data[2] == 0u && result.data[3] == 4u);
    BW_TEST_ASSERT(memcmp(result.data + 4, "demo", 4u) == 0);

    /* SET_AUTOPLAY fixture F18 enables autoplay and reflects in Status. */
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 12 00 07 00 34 01 04 64 65 6d 6f 55 7d", 18u, &cmd));
    BW_TEST_ASSERT(bw_exec_handle_command(&exec, &cmd, 123456u, true,
                                          3000u, &result));
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(exec.autoplay_enabled == 1u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_AUTOPLAY_ENABLED) != 0u);
    result = run_simple(&exec, (uint8_t)BW_OP_LIST_PRESETS);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.data_len == 12u);
    BW_TEST_ASSERT(result.data[1] == 1u && result.data[2] == 4u);
    BW_TEST_ASSERT(memcmp(result.data + 3, "demo", 4u) == 0);

    /* SET_AUTOPLAY missing name -> NOT_FOUND, previous setting unchanged. */
    result = run_set_autoplay(&exec, 1u, "missing");
    BW_TEST_ASSERT(result.result == BW_ERR_PRESET_NOT_FOUND);
    BW_TEST_ASSERT(exec.autoplay_enabled == 1u);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_PRESET_NOT_FOUND);

    /* LOAD_PRESET is rejected while SEQUENCE plays; table/playback intact. */
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_START);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(exec.mode == BW_MODE_SEQUENCE);
    result = run_preset_name(&exec, BW_OP_LOAD_PRESET, "demo");
    BW_TEST_ASSERT(result.result == BW_ERR_INVALID_STATE);
    BW_TEST_ASSERT(exec.mode == BW_MODE_SEQUENCE);
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_STOP);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(exec.mode == BW_MODE_IDLE);

    /* Change active table, then LOAD restores the saved snapshot and clears
     * staging without starting playback or changing mode. */
    result = run_set_motor(&exec, 1u,
                           ble_motor(BW_WAVEFORM_SINE, 250u, 10u, 0u, 30u));
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(exec.mode == BW_MODE_LIVE);
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_CLEAR);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    bw_sequencer_step_t step = ble_step(
        250u, ble_motor(BW_WAVEFORM_TRIANGLE, 300u, 8u, 0u, 20u),
        ble_off(20u), ble_off(20u));
    BW_TEST_ASSERT(run_append(&exec, 0u, 1u, &step).result == BW_ERR_OK);
    BW_TEST_ASSERT(run_commit(&exec, BW_SEQ_LOOP_ONCE, 0u).result ==
                   BW_ERR_OK);
    bw_sequencer_status_t sq;
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(exec.sequencer.active.step_count == 1u);
    BW_TEST_ASSERT(exec.sequencer.active.steps[0].duration_ms == 250u);
    BW_TEST_ASSERT(exec.sequencer.staging.step_count == 0u);
    /* Stage another step so LOAD must clear staging. */
    BW_TEST_ASSERT(run_append(&exec, 0u, 1u, &step).result == BW_ERR_OK);
    result = run_preset_name(&exec, BW_OP_LOAD_PRESET, "demo");
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_OK);
    BW_TEST_ASSERT(exec.mode == BW_MODE_LIVE); /* unchanged by LOAD */
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(exec.sequencer.active.step_count == 1u);
    BW_TEST_ASSERT(exec.sequencer.active.steps[0].duration_ms == 1000u);
    BW_TEST_ASSERT(exec.sequencer.active.steps[0].motor[0].waveform == BW_WAVEFORM_SINE);
    BW_TEST_ASSERT(exec.sequencer.active.loop_mode == BW_SEQ_LOOP_FOREVER);
    BW_TEST_ASSERT(exec.sequencer.staging.step_count == 0u);
    BW_TEST_ASSERT(sq.state != BW_SEQ_STATE_PLAYING);

    /* Successful mutating command cleared error; now corrupt blob -> INVALID. */
    uint8_t demo_slot = 0u;
    for (uint8_t s = 0u; s < BW_MAX_PRESETS; s++) {
        if (fake.used[s]) {
            demo_slot = s;
        }
    }
    uint16_t saved_len = fake.len[demo_slot];
    fake.data[demo_slot][saved_len - 1u] ^= 0xFFu;
    result = run_preset_name(&exec, BW_OP_LOAD_PRESET, "demo");
    BW_TEST_ASSERT(result.result == BW_ERR_PRESET_INVALID);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_PRESET_INVALID);
    /* Failed LOAD leaves the previous active table untouched. */
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(exec.sequencer.active.steps[0].duration_ms == 1000u);

    /* SAVE overwrite heals the blob and clears the error. */
    result = run_preset_name(&exec, BW_OP_SAVE_PRESET, "demo");
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_OK);
    result = run_preset_name(&exec, BW_OP_LOAD_PRESET, "demo");
    BW_TEST_ASSERT(result.result == BW_ERR_OK);

    /* NVS failure maps to STORAGE_IO and sets error_code. */
    fake.fail_write_slot = BW_FAKE_FAIL_ALL;
    result = run_preset_name(&exec, BW_OP_SAVE_PRESET, "demo");
    BW_TEST_ASSERT(result.result == BW_ERR_STORAGE_IO);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_STORAGE_IO);
    fake.fail_write_slot = -1;

    /* Missing preset load/delete -> PRESET_NOT_FOUND. */
    result = run_preset_name(&exec, BW_OP_LOAD_PRESET, "nope");
    BW_TEST_ASSERT(result.result == BW_ERR_PRESET_NOT_FOUND);
    result = run_preset_name(&exec, BW_OP_DELETE_PRESET, "nope");
    BW_TEST_ASSERT(result.result == BW_ERR_PRESET_NOT_FOUND);

    /* DELETE demo clears autoplay automatically. */
    result = run_preset_name(&exec, BW_OP_DELETE_PRESET, "demo");
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(exec.autoplay_enabled == 0u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_AUTOPLAY_ENABLED) == 0u);
    result = run_simple(&exec, (uint8_t)BW_OP_LIST_PRESETS);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.data_len == 3u && result.data[0] == 0u);

    /* Disabling autoplay is OK and clears the latched error. */
    result = run_set_autoplay(&exec, 0u, "");
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_OK);

    BW_TEST_PASS("preset SAVE/LOAD/DELETE/LIST/SET_AUTOPLAY and errors");
}

static void test_autoplay_boot_fail_safe(void)
{
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    const bw_preset_backend_t *backend = bw_fake_presets_backend(&fake);
    bw_preset_store_t seed;
    bw_preset_store_init(&seed, backend);

    bw_seq_table_t saved;
    memset(&saved, 0, sizeof(saved));
    saved.step_count = 1u;
    saved.loop_mode = (uint8_t)BW_SEQ_LOOP_FOREVER;
    saved.loop_count = 0u;
    saved.steps[0] = ble_step(
        1000u, ble_motor(BW_WAVEFORM_SINE, 200u, 10u, 0u, 50u), ble_off(50u),
        ble_off(50u));
    BW_TEST_ASSERT(bw_preset_store_save(&seed, "demo", 4u, &saved) ==
                   BW_PRESET_OK);

    bw_exec_config_t cfg = fixture_config();
    cfg.preset_backend = backend;

    /* No autoplay setting: boot OK, silent IDLE, no active table loaded. */
    bw_exec_t exec;
    bw_exec_init(&exec, &cfg);
    (void)bw_exec_boot(&exec);
    BW_TEST_ASSERT(exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_OK);
    BW_TEST_ASSERT(exec.autoplay_enabled == 0u);
    BW_TEST_ASSERT(exec.sequencer.active.step_count == 0u);
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));

    /* Enabled valid preset: boot loads+starts SEQUENCE without BLE, with a
     * soft step-0 ramp and other voices silent. */
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&seed, 1u, "demo", 4u) ==
                   BW_PRESET_OK);
    bw_exec_init(&exec, &cfg);
    BW_TEST_ASSERT(bw_exec_boot(&exec));
    BW_TEST_ASSERT(exec.mode == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_OK);
    BW_TEST_ASSERT(exec.autoplay_enabled == 1u);
    bw_proto_status_t status;
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_AUTOPLAY_ENABLED) != 0u);
    BW_TEST_ASSERT(status.seq_step_count == 1u);
    BW_TEST_ASSERT(status.seq_current_step == 0u);
    BW_TEST_ASSERT(exec.sequencer.active.steps[0].motor[0].amplitude_pct ==
                   10u);
    /* First sample is at the start of the 50 ms ramp, not a hard step. */
    render_exec(&exec, 1u);
    BW_TEST_ASSERT(g_ch[0][0] >= -100 && g_ch[0][0] <= 100);
    render_exec(&exec, 1599u);
    BW_TEST_ASSERT(peak_abs(&g_ch[0][800], 800u) > 500);
    BW_TEST_ASSERT(all_zero(g_ch[1], 1600u));
    BW_TEST_ASSERT(all_zero(g_ch[2], 1600u));

    /* Missing autoplay preset: silent IDLE, error PRESET_NOT_FOUND, stored
     * flag still reported in Status.flags. */
    strcpy(fake.autoplay_name, "gone");
    fake.autoplay_name_len = 4u;
    bw_exec_init(&exec, &cfg);
    BW_TEST_ASSERT(bw_exec_boot(&exec));
    BW_TEST_ASSERT(exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_PRESET_NOT_FOUND);
    BW_TEST_ASSERT(exec.autoplay_enabled == 1u);
    BW_TEST_ASSERT(exec.sequencer.active.step_count == 0u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_AUTOPLAY_ENABLED) != 0u);
    BW_TEST_ASSERT(status.error_code == BW_ERR_PRESET_NOT_FOUND);
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));

    /* Corrupt blob (CRC) and wrong version: silent, error PRESET_INVALID,
     * never partially applied. */
    bw_preset_store_set_autoplay(&seed, 1u, "demo", 4u);
    uint8_t demo_slot = 0u;
    for (uint8_t s = 0u; s < BW_MAX_PRESETS; s++) {
        if (fake.used[s]) {
            demo_slot = s;
        }
    }
    uint8_t backup[BW_PRESET_BLOB_MAX_LEN];
    uint16_t backup_len = fake.len[demo_slot];
    memcpy(backup, fake.data[demo_slot], backup_len);
    fake.data[demo_slot][backup_len - 1u] ^= 0xFFu;
    bw_exec_init(&exec, &cfg);
    (void)bw_exec_boot(&exec);
    BW_TEST_ASSERT(exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_PRESET_INVALID);
    BW_TEST_ASSERT(exec.autoplay_enabled == 1u);
    BW_TEST_ASSERT(exec.sequencer.active.step_count == 0u);
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));

    memcpy(fake.data[demo_slot], backup, backup_len);
    fake.data[demo_slot][4] = 2u;
    {
        uint16_t crc = bw_preset_crc16(fake.data[demo_slot], backup_len - 2u);
        fake.data[demo_slot][backup_len - 2u] = (uint8_t)(crc & 0xFFu);
        fake.data[demo_slot][backup_len - 1u] = (uint8_t)(crc >> 8);
    }
    bw_exec_init(&exec, &cfg);
    (void)bw_exec_boot(&exec);
    BW_TEST_ASSERT(exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_PRESET_INVALID);
    BW_TEST_ASSERT(exec.autoplay_enabled == 1u);
    BW_TEST_ASSERT(exec.sequencer.active.step_count == 0u);
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));

    /* Storage read failure: silent, error STORAGE_IO. */
    memcpy(fake.data[demo_slot], backup, backup_len);
    fake.fail_read_slot = BW_FAKE_FAIL_ALL;
    bw_exec_init(&exec, &cfg);
    (void)bw_exec_boot(&exec);
    BW_TEST_ASSERT(exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(exec.error_code == BW_ERR_STORAGE_IO);
    BW_TEST_ASSERT(exec.sequencer.active.step_count == 0u);
    render_into_global(&exec, 1600u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));
    fake.fail_read_slot = -1;

    BW_TEST_PASS("boot autoplay validates before fade-in and fails silent");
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
    BW_TEST_ASSERT(max_step <= 600);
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

    /* Sequence upload/start/status/stop/preempt paths allocate nothing. */
    bw_proto_command_t seq_cmd;
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 08 00 01 00 20 70 1d", 0u, &seq_cmd));
    (void)bw_exec_handle_command(&exec, &seq_cmd, 2u, true, 3000u, &result);
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
        "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd", 0u, &seq_cmd));
    (void)bw_exec_handle_command(&exec, &seq_cmd, 3u, true, 3000u, &result);
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 0a 00 04 00 22 02 00 00 c4 46", 0u, &seq_cmd));
    (void)bw_exec_handle_command(&exec, &seq_cmd, 4u, true, 3000u, &result);
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 0b 00 01 00 23 c1 c3", 0u, &seq_cmd));
    (void)bw_exec_handle_command(&exec, &seq_cmd, 5u, true, 3000u, &result);
    for (unsigned i = 0u; i < 4u; i++) {
        render_into_global(&exec, 160u);
    }
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 0d 00 01 00 25 82 6e", 0u, &seq_cmd));
    (void)bw_exec_handle_command(&exec, &seq_cmd, 6u, true, 3000u, &result);
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 0c 00 01 00 24 f2 d4", 0u, &seq_cmd));
    (void)bw_exec_handle_command(&exec, &seq_cmd, 7u, true, 3000u, &result);
    for (unsigned i = 0u; i < 8u; i++) {
        render_into_global(&exec, 160u);
    }
    (void)bw_exec_update_link(&exec, false, false);

#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif
    BW_TEST_PASS("executor performs no dynamic allocation");
}


static void test_sequence_executor_state_machine(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);
    bw_exec_result_t result;
    bw_proto_command_t cmd;

    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_START);
    BW_TEST_ASSERT(result.result == BW_ERR_INVALID_STATE);
    BW_TEST_ASSERT(!result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);

    /* F8 SEQ_CLEAR is idempotent and changes staging only. */
    BW_TEST_ASSERT(decode_command_hex("01 01 08 00 01 00 20 70 1d", 8u,
                                      &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.state_changed);
    bw_sequencer_status_t sq;
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.staging_step_count == 0u);
    BW_TEST_ASSERT(sq.active_step_count == 0u);

    /* F9 append -> staging only; F10 commit -> active table. */
    BW_TEST_ASSERT(decode_command_hex(
        "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
        "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd", 9u, &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.state_changed);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.staging_step_count == 1u);
    BW_TEST_ASSERT(sq.active_step_count == 0u);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);

    BW_TEST_ASSERT(decode_command_hex("01 01 0a 00 04 00 22 02 00 00 c4 46",
                                      10u, &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.state_changed);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.active_step_count == 1u);
    BW_TEST_ASSERT(sq.staging_step_count == 0u);
    BW_TEST_ASSERT(sq.loop_mode == BW_SEQ_LOOP_FOREVER);
    BW_TEST_ASSERT(sq.loop_count == 0u);

    /* SEQ_STATUS matches fixture F13 data bytes before playback. */
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_STATUS);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.data_len == BW_PROTO_SEQUENCE_STATUS_LEN);
    BW_TEST_ASSERT(!result.state_changed);
    {
        static const uint8_t f13[BW_PROTO_SEQUENCE_STATUS_LEN] = {
            0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00,
            0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        };
        BW_TEST_ASSERT(memcmp(result.data, f13, sizeof(f13)) == 0);
    }

    bw_proto_status_t status;
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(status.seq_loop_mode == BW_LOOP_FOREVER);
    BW_TEST_ASSERT(status.seq_step_count == 1u);
    BW_TEST_ASSERT(status.seq_current_step == 0xFFFFu);
    BW_TEST_ASSERT(status.seq_loops_completed == 0u);
    BW_TEST_ASSERT(proto_motor_fields_eq(&status.motors[0], BW_WAVE_OFF, 200u, 0u,
                                   0u, 50u));

    /* F11 start -> SEQUENCE, run latch open, stored live targets untouched. */
    BW_TEST_ASSERT(decode_command_hex("01 01 0b 00 01 00 23 c1 c3", 11u,
                                      &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(bw_synth_global_params(&exec.synth)->run_latch == 1u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(status.seq_current_step == 0u);
    BW_TEST_ASSERT(status.motors[0].waveform == BW_WAVE_OFF); /* live target */

    /* One 1000 ms step = 16000 samples; renders the full pass and loops. */
    BW_TEST_ASSERT(!render_exec(&exec, 16000u));
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(status.seq_current_step == 0u);
    BW_TEST_ASSERT(status.seq_loops_completed == 1u);
    BW_TEST_ASSERT(peak_abs(g_ch[0], 16000u) > 3000);
    BW_TEST_ASSERT(all_zero(g_ch[1], 16000u));
    BW_TEST_ASSERT(all_zero(g_ch[2], 16000u));

    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_STATUS);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.data_len == 16u);
    BW_TEST_ASSERT(result.data[0] == 1u); /* play_state */
    BW_TEST_ASSERT(result.data[1] == BW_LOOP_FOREVER);
    BW_TEST_ASSERT(rd_le16(result.data + 4) == 0u);
    BW_TEST_ASSERT(rd_le16(result.data + 6) == 1u);
    BW_TEST_ASSERT(rd_le16(result.data + 8) == 0u);
    BW_TEST_ASSERT(rd_le16(result.data + 10) == 0u);
    BW_TEST_ASSERT(rd_le32(result.data + 12) == 1u);

    /* F12 stop -> IDLE, table/loops preserved, 300 ms smooth fade. */
    BW_TEST_ASSERT(decode_command_hex("01 01 0c 00 01 00 24 f2 d4", 12u,
                                      &cmd));
    execute_ok(&exec, &cmd, true, 3000u, &result);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_STOPPED);
    BW_TEST_ASSERT(sq.active_step_count == 1u);
    BW_TEST_ASSERT(sq.loop_mode == BW_SEQ_LOOP_FOREVER);
    BW_TEST_ASSERT(sq.current_step == 0xFFFFu);
    BW_TEST_ASSERT(sq.loops_completed == 1u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_RUN_LATCH) != 0u);
    BW_TEST_ASSERT(status.seq_step_count == 1u);
    BW_TEST_ASSERT(status.seq_current_step == 0xFFFFu);
    BW_TEST_ASSERT(status.seq_loops_completed == 1u);

    bool have_prev = false;
    int16_t prev = 0;
    int32_t max_step = 0;
    int16_t fade_peak = 0;
    for (unsigned block = 0u; block < 30u; block++) {
        BW_TEST_ASSERT(!render_exec(&exec, 160u));
        int32_t step = max_step_from(g_ch[0], 160u, &prev, &have_prev);
        if (step > max_step) {
            max_step = step;
        }
        int16_t peak = peak_abs(g_ch[0], 160u);
        if (peak > fade_peak) {
            fade_peak = peak;
        }
    }
    BW_TEST_ASSERT(max_step <= 800);
    BW_TEST_ASSERT(fade_peak > 1000);
    render_exec(&exec, 64u);
    BW_TEST_ASSERT(all_zero(g_ch[0], 64u));

    /* Stop in IDLE is an OK no-op without state change. */
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_STOP);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(!result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);

    /* Restart from IDLE resets loop counter and preserves the table. */
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_START);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.current_step == 0u);
    BW_TEST_ASSERT(sq.loops_completed == 0u);
    BW_TEST_ASSERT(sq.active_step_count == 1u);
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_STOP);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);

    /* Commit while SEQUENCE is rejected; active table stays intact. */
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_START);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_CLEAR);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    bw_sequencer_step_t staged = ble_step(
        5u, ble_motor(BW_WAVEFORM_SINE, 500u, 10u, 0u, 20u),
        ble_off(20u), ble_off(20u));
    BW_TEST_ASSERT(run_append(&exec, 0u, 1u, &staged).result == BW_ERR_OK);
    result = run_commit(&exec, BW_SEQ_LOOP_ONCE, 0u);
    BW_TEST_ASSERT(result.result == BW_ERR_INVALID_STATE);
    BW_TEST_ASSERT(!result.state_changed);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.active_step_count == 1u);
    BW_TEST_ASSERT(sq.loop_mode == BW_SEQ_LOOP_FOREVER);
    BW_TEST_ASSERT(sq.staging_step_count == 1u);
    BW_TEST_ASSERT(!render_exec(&exec, 16000u));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);

    BW_TEST_PASS("sequence executor state machine and fixtures F8-F13");
}

static void test_sequence_capacity_and_atomic_commit(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);

    bw_exec_result_t result = run_commit(&exec, BW_SEQ_LOOP_ONCE, 0u);
    BW_TEST_ASSERT(result.result == BW_ERR_SEQUENCE_INVALID);
    BW_TEST_ASSERT(!result.state_changed);

    bw_sequencer_step_t batch[BW_MAX_STEPS_PER_APPEND];
    for (uint8_t i = 0u; i < BW_MAX_STEPS_PER_APPEND; i++) {
        batch[i] = ble_step(1u,
                            ble_motor(BW_WAVEFORM_SINE,
                                      (uint16_t)(200u + i), 10u, 0u, 20u),
                            ble_off(20u), ble_off(20u));
    }
    BW_TEST_ASSERT(run_simple(&exec, (uint8_t)BW_OP_SEQ_CLEAR).result ==
                   BW_ERR_OK);
    for (uint16_t base = 0u; base < BW_SEQUENCER_MAX_STEPS;
         base = (uint16_t)(base + BW_MAX_STEPS_PER_APPEND)) {
        result = run_append(&exec, (uint8_t)base, BW_MAX_STEPS_PER_APPEND,
                            batch);
        BW_TEST_ASSERT(result.result == BW_ERR_OK);
        BW_TEST_ASSERT(result.state_changed);
    }
    bw_sequencer_status_t sq;
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.staging_step_count == BW_SEQUENCER_MAX_STEPS);
    BW_TEST_ASSERT(sq.active_step_count == 0u);

    /* 129th append is rejected; staging and active are unchanged. */
    bw_sequencer_step_t extra = ble_step(
        1u, ble_motor(BW_WAVEFORM_SINE, 250u, 10u, 0u, 20u), ble_off(20u),
        ble_off(20u));
    result = run_append(&exec, 128u, 1u, &extra);
    BW_TEST_ASSERT(result.result == BW_ERR_SEQUENCE_TOO_LARGE);
    BW_TEST_ASSERT(!result.state_changed);
    result = run_append(&exec, 0u, 1u, &extra);
    BW_TEST_ASSERT(result.result == BW_ERR_SEQUENCE_CHUNK);
    result = run_append(&exec, 127u, 2u, batch);
    BW_TEST_ASSERT(result.result == BW_ERR_SEQUENCE_CHUNK);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.staging_step_count == BW_SEQUENCER_MAX_STEPS);
    BW_TEST_ASSERT(sq.active_step_count == 0u);

    /* Commit 128 steps and play through once (128 x 16 samples = 2048). */
    result = run_commit(&exec, BW_SEQ_LOOP_ONCE, 0u);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.active_step_count == BW_SEQUENCER_MAX_STEPS);
    BW_TEST_ASSERT(sq.staging_step_count == 0u);
    BW_TEST_ASSERT(run_simple(&exec, (uint8_t)BW_OP_SEQ_START).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(!render_exec(&exec, 2047u));
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.current_step == 127u);
    BW_TEST_ASSERT(render_exec(&exec, 1u)); /* natural end */
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.loops_completed == 1u);
    BW_TEST_ASSERT(sq.active_step_count == BW_SEQUENCER_MAX_STEPS);

    /* Failed commit leaves active table untouched even after a new upload. */
    bw_seq_table_t active_before = exec.sequencer.active;
    BW_TEST_ASSERT(run_simple(&exec, (uint8_t)BW_OP_SEQ_CLEAR).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(run_append(&exec, 0u, 1u, &extra).result == BW_ERR_OK);
    result = run_commit(&exec, 3u, 0u);
    BW_TEST_ASSERT(result.result == BW_ERR_OUT_OF_RANGE);
    result = run_commit(&exec, BW_SEQ_LOOP_REPEAT, 0u);
    BW_TEST_ASSERT(result.result == BW_ERR_OUT_OF_RANGE);
    result = run_commit(&exec, BW_SEQ_LOOP_ONCE, 1u);
    BW_TEST_ASSERT(result.result == BW_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(memcmp(&exec.sequencer.active, &active_before,
                          sizeof(active_before)) == 0);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.staging_step_count == 1u);
    BW_TEST_ASSERT(sq.active_step_count == BW_SEQUENCER_MAX_STEPS);

    /* Atomic commit replacement clears staging only on success. */
    result = run_commit(&exec, BW_SEQ_LOOP_REPEAT, 2u);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.state_changed);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.active_step_count == 1u);
    BW_TEST_ASSERT(sq.staging_step_count == 0u);
    BW_TEST_ASSERT(sq.loop_mode == BW_SEQ_LOOP_REPEAT);
    BW_TEST_ASSERT(sq.loop_count == 2u);

    BW_TEST_PASS("128-step capacity, append errors and atomic commit");
}

static void test_sequence_render_timing_and_natural_end(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);
    bw_sequencer_step_t steps[2] = {
        ble_step(10u,
                 ble_motor(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u),
                 ble_motor(BW_WAVEFORM_TRIANGLE, 250u, 8u, 0u, 20u),
                 ble_off(20u)),
        ble_step(20u,
                 ble_motor(BW_WAVEFORM_SINE, 300u, 8u, 0u, 100u),
                 ble_motor(BW_WAVEFORM_SINE, 350u, 10u, 0u, 50u),
                 ble_motor(BW_WAVEFORM_TRIANGLE, 450u, 5u, 0u, 20u)),
    };
    load_playing_sequence(&exec, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);

    /* Step 0 lasts exactly 160 samples. */
    BW_TEST_ASSERT(!render_at(&exec, 0u, 159u));
    bw_sequencer_status_t sq;
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.current_step == 0u);
    BW_TEST_ASSERT(sq.step_elapsed_ms == 9u);
    BW_TEST_ASSERT(sq.loops_completed == 0u);

    BW_TEST_ASSERT(!render_at(&exec, 159u, 1u));
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.current_step == 1u);
    BW_TEST_ASSERT(sq.step_elapsed_ms == 0u);
    /* Step 1 per-motor ramps applied at the exact boundary. */
    BW_TEST_ASSERT(exec.synth.voices[0].freq_q16.total == 100u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[1].freq_q16.total == 50u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[2].freq_q16.total == 20u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[0].amp_q16.total == 100u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[1].amp_q16.total == 50u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[2].amp_q16.total == 20u * 16u);

    /* Step 1 lasts 320 samples; 479 total is still step 1, 480 wraps. */
    BW_TEST_ASSERT(!render_at(&exec, 160u, 319u));
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.current_step == 1u);
    BW_TEST_ASSERT(sq.step_elapsed_ms == 19u);
    BW_TEST_ASSERT(!render_at(&exec, 479u, 1u));
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.current_step == 0u);
    BW_TEST_ASSERT(sq.loops_completed == 1u);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);

    /* Render a second pass; loop seam is continuous and bounded. */
    BW_TEST_ASSERT(!render_at(&exec, 480u, 480u));
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.loops_completed == 2u);
    BW_TEST_ASSERT(sq.current_step == 0u);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        int16_t prev = 0;
        bool have_prev = false;
        int32_t max_step = 0;
        for (size_t off = 0u; off < 960u; off += 160u) {
            int32_t step = max_step_from(&g_ch[v][off], 160u, &prev,
                                         &have_prev);
            if (step > max_step) {
                max_step = step;
            }
        }
        BW_TEST_ASSERT(max_step <= 1000);
    }
    BW_TEST_ASSERT(peak_abs(g_ch[0], 960u) > 1500);

    /* Start/stop timing: stop fades over 300 ms (4800 samples) smoothly. */
    BW_TEST_ASSERT(!render_at(&exec, 960u, 800u)); /* settle output */
    bw_exec_result_t result = run_simple(&exec, (uint8_t)BW_OP_SEQ_STOP);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    BW_TEST_ASSERT(!render_at(&exec, 1760u, 4800u));
    BW_TEST_ASSERT(peak_abs(&g_ch[0][1760u], 320u) > 1000);
    size_t fade_end = 1760u + 4800u;
    int16_t prev = 0;
    bool have_prev = false;
    int32_t max_step =
        max_step_from(&g_ch[0][1760u], 4800u, &prev, &have_prev);
    BW_TEST_ASSERT(max_step <= 1000);
    BW_TEST_ASSERT(!render_at(&exec, fade_end, 64u));
    BW_TEST_ASSERT(all_zero(&g_ch[0][fade_end], 64u));

    /* Natural end of an ONCE sequence transitions SEQUENCE -> IDLE, fades
     * 300 ms, counts one loop and preserves the active table. */
    bw_exec_t once;
    bw_exec_init(&once, &cfg);
    bw_sequencer_step_t once_steps[2] = {
        ble_step(10u, ble_motor(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u),
                 ble_off(20u), ble_off(20u)),
        ble_step(10u, ble_motor(BW_WAVEFORM_TRIANGLE, 300u, 8u, 0u, 20u),
                 ble_off(20u), ble_off(20u)),
    };
    load_playing_sequence(&once, once_steps, 2u, BW_SEQ_LOOP_ONCE, 0u);
    BW_TEST_ASSERT(!render_at(&once, 0u, 319u));
    bw_sequencer_status(&once.sequencer, &sq);
    BW_TEST_ASSERT(sq.current_step == 1u);
    BW_TEST_ASSERT(render_at(&once, 319u, 1u));
    BW_TEST_ASSERT(bw_exec_mode(&once) == BW_MODE_IDLE);
    bw_sequencer_status(&once.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_IDLE);
    BW_TEST_ASSERT(sq.current_step == 0xFFFFu);
    BW_TEST_ASSERT(sq.loops_completed == 1u);
    BW_TEST_ASSERT(sq.active_step_count == 2u);
    bw_proto_status_t st;
    bw_exec_build_status(&once, true, 3000u, &st);
    BW_TEST_ASSERT(st.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(st.seq_step_count == 2u);
    BW_TEST_ASSERT(st.seq_current_step == 0xFFFFu);
    BW_TEST_ASSERT(st.seq_loops_completed == 1u);
    BW_TEST_ASSERT(!render_at(&once, 320u, 4800u + 64u));
    BW_TEST_ASSERT(peak_abs(&g_ch[0][320u], 320u) > 500);
    BW_TEST_ASSERT(all_zero(&g_ch[0][320u + 4800u], 64u));
    BW_TEST_ASSERT(all_zero(g_ch[1], 320u + 4800u + 64u));

    BW_TEST_PASS("sequence block-boundary stepping, ramps, natural end and "
                 "stop fade");
}

static void test_sequence_preemption_executor(void)
{
    bw_exec_config_t cfg = fixture_config();
    bw_exec_result_t result;
    bw_sequencer_status_t sq;
    bw_proto_status_t status;
    bw_sequencer_step_t steps[2] = {
        ble_step(10u,
                 ble_motor(BW_WAVEFORM_SINE, 400u, 10u, 0u, 20u),
                 ble_motor(BW_WAVEFORM_TRIANGLE, 250u, 8u, 0u, 20u),
                 ble_off(20u)),
        ble_step(10u,
                 ble_motor(BW_WAVEFORM_SINE, 500u, 9u, 45u, 20u),
                 ble_motor(BW_WAVEFORM_PULSE, 300u, 7u, 0u, 20u),
                 ble_motor(BW_WAVEFORM_TRIANGLE, 450u, 6u, 0u, 20u)),
    };

    /* Case 1: SET_MOTOR preempts sequence; updated motor uses its new
     * ramp_ms, other motors glide to stored live targets over their stored
     * ramps. */
    bw_exec_t exec;
    bw_exec_init(&exec, &cfg);
    setup_live_targets(&exec);
    load_playing_sequence(&exec, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(!render_exec(&exec, 100u));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    /* Stored live targets survive sequence playback. */
    BW_TEST_ASSERT(motor_fields_eq(bw_synth_motor_params(&exec.synth, 0u),
                                   BW_WAVEFORM_SINE, 200u, 20u, 90u, 50u));
    BW_TEST_ASSERT(motor_fields_eq(bw_synth_motor_params(&exec.synth, 1u),
                                   BW_WAVEFORM_TRIANGLE, 300u, 15u, 0u, 60u));
    BW_TEST_ASSERT(motor_fields_eq(bw_synth_motor_params(&exec.synth, 2u),
                                   BW_WAVEFORM_SINE, 400u, 5u, 180u, 100u));
    result = run_set_motor(&exec, 1u,
                           ble_motor(BW_WAVEFORM_SINE, 220u, 18u, 0u, 120u));
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state != BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.active_step_count == 2u);
    BW_TEST_ASSERT(sq.loop_mode == BW_SEQ_LOOP_FOREVER);
    BW_TEST_ASSERT(sq.loops_completed == 0u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.seq_step_count == 2u);
    BW_TEST_ASSERT(status.seq_current_step == 0xFFFFu);
    BW_TEST_ASSERT(proto_motor_fields_eq(&status.motors[0], BW_WAVEFORM_SINE, 220u,
                                   18u, 0u, 120u));
    BW_TEST_ASSERT(proto_motor_fields_eq(&status.motors[1], BW_WAVEFORM_TRIANGLE,
                                   300u, 15u, 0u, 60u));
    BW_TEST_ASSERT(proto_motor_fields_eq(&status.motors[2], BW_WAVEFORM_SINE, 400u,
                                   5u, 180u, 100u));
    BW_TEST_ASSERT(exec.synth.voices[0].freq_q16.total == 120u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[1].freq_q16.total == 60u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[2].freq_q16.total == 100u * 16u);
    BW_TEST_ASSERT(!render_exec(&exec, 400u));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);

    /* Case 2: SET_GLOBAL preempts, master glides over command ramp, motors
     * glide to stored live targets over stored ramps. */
    bw_exec_init(&exec, &cfg);
    setup_live_targets(&exec);
    load_playing_sequence(&exec, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(!render_exec(&exec, 100u));
    result = run_set_global(&exec, 80u, 0u, 100u);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state != BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.active_step_count == 2u);
    BW_TEST_ASSERT(exec.synth.global.master_amplitude_pct == 80u);
    BW_TEST_ASSERT(exec.synth.master_gain_q16.total == 100u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[0].freq_q16.total == 50u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[1].freq_q16.total == 60u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[2].freq_q16.total == 100u * 16u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.master_amplitude_pct == 80u);
    BW_TEST_ASSERT(status.seq_step_count == 2u);
    BW_TEST_ASSERT(status.motors[0].frequency_hz == 200u);

    /* Case 3: SET_RUN(1) preempts over the command ramp without mutating
     * stored live targets. */
    bw_exec_init(&exec, &cfg);
    setup_live_targets(&exec);
    load_playing_sequence(&exec, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(!render_exec(&exec, 100u));
    result = run_set_run(&exec, 1u, 100u);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state != BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.active_step_count == 2u);
    BW_TEST_ASSERT(exec.synth.global.run_latch == 1u);
    for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
        BW_TEST_ASSERT(exec.synth.voices[v].freq_q16.total == 100u * 16u);
    }
    BW_TEST_ASSERT(motor_fields_eq(bw_synth_motor_params(&exec.synth, 0u),
                                   BW_WAVEFORM_SINE, 200u, 20u, 90u, 50u));
    BW_TEST_ASSERT(motor_fields_eq(bw_synth_motor_params(&exec.synth, 1u),
                                   BW_WAVEFORM_TRIANGLE, 300u, 15u, 0u, 60u));

    /* Case 4: SET_RUN(0) preempts to STOPPED, gate ramps to silence over
     * command ramp, table and stored targets preserved. */
    bw_exec_init(&exec, &cfg);
    setup_live_targets(&exec);
    load_playing_sequence(&exec, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(!render_exec(&exec, 100u));
    result = run_set_run(&exec, 0u, 100u);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    BW_TEST_ASSERT(exec.synth.global.run_latch == 0u);
    BW_TEST_ASSERT(exec.synth.output_gate_q16.total == 100u * 16u);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state != BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.active_step_count == 2u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_RUN_LATCH) == 0u);
    BW_TEST_ASSERT(proto_motor_fields_eq(&status.motors[0], BW_WAVEFORM_SINE, 200u,
                                   20u, 90u, 50u));
    BW_TEST_ASSERT(!render_exec(&exec, 1600u + 320u));
    BW_TEST_ASSERT(all_zero(&g_ch[0][1600u], 320u));

    /* Case 5: ALL_STOP preempts to STOPPED with its own ramp. */
    bw_exec_init(&exec, &cfg);
    setup_live_targets(&exec);
    load_playing_sequence(&exec, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(!render_exec(&exec, 100u));
    result = run_all_stop(&exec, 200u);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    BW_TEST_ASSERT(exec.synth.global.run_latch == 0u);
    BW_TEST_ASSERT(exec.synth.output_gate_q16.total == 200u * 16u);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state != BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.active_step_count == 2u);
    BW_TEST_ASSERT(!render_exec(&exec, 3200u + 320u));
    BW_TEST_ASSERT(all_zero(&g_ch[0][3200u], 320u));

    /* Case 6: SEQ_STOP ramps to silence over SILENCE_RAMP_MS, mode IDLE,
     * active table and loops preserved. */
    bw_exec_init(&exec, &cfg);
    setup_live_targets(&exec);
    load_playing_sequence(&exec, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(!render_exec(&exec, 480u)); /* one full pass */
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.loops_completed == 1u);
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_STOP);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(result.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state != BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.current_step == 0xFFFFu);
    BW_TEST_ASSERT(sq.active_step_count == 2u);
    BW_TEST_ASSERT(sq.loop_mode == BW_SEQ_LOOP_FOREVER);
    BW_TEST_ASSERT(sq.loops_completed == 1u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT((status.flags & BW_STATUS_FLAG_RUN_LATCH) != 0u);
    BW_TEST_ASSERT(status.seq_current_step == 0xFFFFu);
    BW_TEST_ASSERT(status.seq_loops_completed == 1u);
    BW_TEST_ASSERT(motor_fields_eq(bw_synth_motor_params(&exec.synth, 0u),
                                   BW_WAVEFORM_SINE, 200u, 20u, 90u, 50u));
    BW_TEST_ASSERT(!render_exec(&exec, 4800u + 64u));
    BW_TEST_ASSERT(peak_abs(g_ch[0], 320u) > 1000);
    BW_TEST_ASSERT(all_zero(&g_ch[0][4800u], 64u));
    int16_t prev = 0;
    bool have_prev = false;
    BW_TEST_ASSERT(max_step_from(g_ch[0], 4800u, &prev, &have_prev) <= 1000);

    /* Case 7: live -> sequence and stopped -> sequence override. */
    bw_exec_init(&exec, &cfg);
    setup_live_targets(&exec);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    bw_sequencer_step_t starts[1] = {
        ble_step(10u,
                 ble_motor(BW_WAVEFORM_SINE, 450u, 9u, 0u, 30u),
                 ble_motor(BW_WAVEFORM_TRIANGLE, 260u, 7u, 0u, 20u),
                 ble_motor(BW_WAVEFORM_SINE, 380u, 4u, 0u, 40u)),
    };
    load_playing_sequence(&exec, starts, 1u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(exec.synth.global.run_latch == 1u);
    BW_TEST_ASSERT(exec.synth.voices[0].freq_q16.total == 30u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[1].freq_q16.total == 20u * 16u);
    BW_TEST_ASSERT(exec.synth.voices[2].freq_q16.total == 40u * 16u);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(proto_motor_fields_eq(&status.motors[0], BW_WAVEFORM_SINE, 200u,
                                   20u, 90u, 50u));
    /* Leave to IDLE then latch STOPPED; SEQ_START overrides stop latch. */
    BW_TEST_ASSERT(run_simple(&exec, (uint8_t)BW_OP_SEQ_STOP).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(run_simple(&exec, (uint8_t)BW_OP_SEQ_START).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(run_simple(&exec, (uint8_t)BW_OP_SEQ_STOP).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(run_all_stop(&exec, 50u).result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    BW_TEST_ASSERT(exec.synth.global.run_latch == 0u);
    result = run_simple(&exec, (uint8_t)BW_OP_SEQ_START);
    BW_TEST_ASSERT(result.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(exec.synth.global.run_latch == 1u);
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.current_step == 0u);
    BW_TEST_ASSERT(sq.active_step_count == 1u);

    BW_TEST_PASS("preemption via SET_MOTOR/SET_GLOBAL/SET_RUN/ALL_STOP/"
                 "SEQ_STOP and live->sequence");
}

static void test_sequence_lease_exemption_executor(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);

    bw_sequencer_step_t steps[2] = {
        ble_step(10u, ble_motor(BW_WAVEFORM_SINE, 200u, 10u, 0u, 20u),
                 ble_off(20u), ble_off(20u)),
        ble_step(10u, ble_motor(BW_WAVEFORM_SINE, 300u, 8u, 0u, 20u),
                 ble_off(20u), ble_off(20u)),
    };
    load_playing_sequence(&exec, steps, 2u, BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(!render_exec(&exec, 100u));

    /* Lease expiry and disconnect while SEQUENCE do not stop playback. */
    BW_TEST_ASSERT(!bw_exec_update_link(&exec, true, false));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(!render_exec(&exec, 320u));
    bw_sequencer_status_t sq;
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.active_step_count == 2u);
    BW_TEST_ASSERT(sq.loops_completed >= 1u);

    BW_TEST_ASSERT(!bw_exec_update_link(&exec, false, false));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    uint32_t loops_before = sq.loops_completed;
    BW_TEST_ASSERT(!render_exec(&exec, 480u));
    bw_sequencer_status(&exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.loops_completed == loops_before + 1u);

    BW_TEST_ASSERT(!bw_exec_update_link(&exec, true, true));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    bw_proto_status_t status;
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.mode == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(status.seq_step_count == 2u);
    BW_TEST_ASSERT(status.seq_loop_mode == BW_LOOP_FOREVER);
    BW_TEST_ASSERT(peak_abs(g_ch[0], 480u) > 1000);

    BW_TEST_PASS("sequence playback exempt from lease expiry and disconnect");
}

static void test_pattern_commands_and_lease(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);

    /* Inactive boot status: active=0, mode=IDLE, all parameter bytes zero. */
    bw_exec_result_t r = run_get_pattern(&exec);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(r.data_len == BW_PROTO_PATTERN_STATUS_LEN);
    BW_TEST_ASSERT(r.data[0] == 0u && r.data[1] == BW_MODE_IDLE);
    for (uint16_t i = 2u; i < BW_PROTO_PATTERN_STATUS_LEN; i++) {
        BW_TEST_ASSERT(r.data[i] == 0u);
    }

    /* Invalid kind rejected atomically before state changes. */
    uint8_t raw_payload[1u + BW_PROTO_PATTERN_PARAMS_LEN];
    bw_proto_pattern_params_t valid = exec_pattern_gate();
    raw_payload[0] = (uint8_t)BW_OP_SET_PATTERN;
    bw_proto_encode_pattern_params(&valid, raw_payload + 1u);
    raw_payload[1] = 9u;
    r = run_payload(&exec, raw_payload, (uint16_t)sizeof(raw_payload));
    BW_TEST_ASSERT(r.result == BW_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));

    /* One command starts the pattern with no sequence upload. */
    bw_proto_pattern_params_t gate = exec_pattern_gate();
    gate.phase_deg = 360u; /* normalizes to 0 */
    gate.ramp_ms = 0u;     /* normalizes to 20 */
    r = run_set_pattern_raw(&exec, &gate);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(r.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(bw_synth_pattern_active(&exec.synth));
    gate.phase_deg = 0u;
    gate.ramp_ms = BW_RAMP_MIN_MS;

    r = run_get_pattern(&exec);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(r.data[0] == 1u && r.data[1] == BW_MODE_LIVE);
    bw_proto_pattern_params_t decoded;
    BW_TEST_ASSERT(bw_proto_decode_pattern_params(r.data + 2u, &decoded));
    BW_TEST_ASSERT(decoded.kind == BW_PROTO_PATTERN_KIND_GATE);
    BW_TEST_ASSERT(decoded.phase_deg == 0u);
    BW_TEST_ASSERT(decoded.ramp_ms == BW_RAMP_MIN_MS);
    /* Stored live targets are preserved unchanged. */
    for (uint8_t v = 0; v < BW_SYNTH_VOICES; v++) {
        const bw_motor_params_t *m = bw_synth_motor_params(&exec.synth, v);
        BW_TEST_ASSERT(m->waveform == BW_WAVEFORM_OFF &&
                       m->amplitude_pct == 0u);
    }

    render_into_global(&exec, TEST_RENDER_MAX);
    int16_t peak = peak_abs(&g_ch[0][2000], TEST_RENDER_MAX - 2000u);
    BW_TEST_ASSERT(peak > 0 && peak <= 3277);
    BW_TEST_ASSERT(peak_abs(&g_ch[2][2000], TEST_RENDER_MAX - 2000u) > 0);

    /* Raise lease then let it expire: mode LIVE is leased and goes silent. */
    BW_TEST_ASSERT(bw_exec_update_link(&exec, true, true) == false);
    BW_TEST_ASSERT(bw_exec_update_link(&exec, false, false) == true);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    render_into_global(&exec, TEST_RENDER_MAX);
    BW_TEST_ASSERT(all_zero(&g_ch[0][BW_SILENCE_RAMP_MS * 16u],
                            TEST_RENDER_MAX - BW_SILENCE_RAMP_MS * 16u));

    /* PATTERN_OFF on an inactive engine is an OK no-op. */
    r = run_pattern_off(&exec, 100u);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(!r.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);

    /* PATTERN_OFF while active returns to IDLE with a silence ramp. */
    r = run_set_pattern_raw(&exec, &gate);
    BW_TEST_ASSERT(r.result == BW_ERR_OK && r.state_changed);
    render_into_global(&exec, 4000u);
    r = run_pattern_off(&exec, 100u);
    BW_TEST_ASSERT(r.result == BW_ERR_OK && r.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    r = run_get_pattern(&exec);
    BW_TEST_ASSERT(r.data[0] == 0u && r.data[1] == BW_MODE_IDLE);
    render_into_global(&exec, 4000u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][2000], 2000u));

    /* Pattern start overrides STOPPED; ALL_STOP clears and latches again. */
    r = run_all_stop(&exec, 20u);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    r = run_set_pattern_raw(&exec, &gate);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(bw_synth_pattern_active(&exec.synth));
    r = run_all_stop(&exec, 20u);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    render_into_global(&exec, 2000u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][1000], 1000u));

    /* Beat parameters travel through GET_PATTERN as well. */
    bw_proto_pattern_params_t beat = exec_pattern_beat();
    r = run_set_pattern_raw(&exec, &beat);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    r = run_get_pattern(&exec);
    BW_TEST_ASSERT(bw_proto_decode_pattern_params(r.data + 2u, &decoded));
    BW_TEST_ASSERT(decoded.kind == BW_PROTO_PATTERN_KIND_BEAT);
    BW_TEST_ASSERT(decoded.frequency_b_hz == 210u);

    BW_TEST_PASS("pattern command, GET_PATTERN, PATTERN_OFF and lease safety");
}

static void test_random_pattern_and_features(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);

    /* GET_FEATURES reports bit0 RANDOM_PATTERN, reserved bits zero. */
    bw_exec_result_t r = run_get_features(&exec);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(r.data_len == BW_PROTO_FEATURES_LEN);
    BW_TEST_ASSERT(rd_le32(r.data) == BW_PROTO_FEATURE_RANDOM_PATTERN);
    BW_TEST_ASSERT(r.data[0] == 0x01u && r.data[1] == 0u &&
                   r.data[2] == 0u && r.data[3] == 0u);

    bw_proto_random_params_t random = exec_pattern_random();
    bw_proto_random_params_t normalized = random;
    BW_TEST_ASSERT(bw_proto_normalize_random_params(&normalized));

    setup_live_targets(&exec);
    bw_proto_status_t before_status;
    bw_exec_build_status(&exec, true, 3000u, &before_status);

    r = run_set_pattern_random(&exec, &random);
    BW_TEST_ASSERT(r.result == BW_ERR_OK && r.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(bw_synth_pattern_active(&exec.synth));
    BW_TEST_ASSERT(bw_synth_pattern_is_random(&exec.synth));
    const bw_random_params_t *stored = bw_synth_random_params(&exec.synth);
    BW_TEST_ASSERT(stored != NULL);
    BW_TEST_ASSERT(stored->kind_mask == random.kind_mask &&
                   stored->duration_min_s == 1u &&
                   stored->frequency_max_10hz == 25u);

    r = run_get_pattern(&exec);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(r.data_len == BW_PROTO_PATTERN_STATUS_LEN);
    BW_TEST_ASSERT(r.data[0] == 1u && r.data[1] == BW_MODE_LIVE);
    bw_proto_random_params_t got_random;
    BW_TEST_ASSERT(bw_proto_decode_random_params(r.data + 2u, &got_random));
    BW_TEST_ASSERT(got_random.kind_mask == normalized.kind_mask &&
                   got_random.motor_mask == normalized.motor_mask &&
                   got_random.duration_max_s == normalized.duration_max_s &&
                   got_random.frequency_min_10hz ==
                       normalized.frequency_min_10hz &&
                   got_random.rate_max_half_hz ==
                       normalized.rate_max_half_hz &&
                   got_random.duty_max_pct == normalized.duty_max_pct &&
                   got_random.depth_max_pct == normalized.depth_max_pct &&
                   got_random.amplitude_max_pct ==
                       normalized.amplitude_max_pct);

    /* Stored live targets are preserved and segment rotation needs no BLE
     * traffic; GET_PATTERN keeps reporting the RandomParams config. */
    bw_proto_status_t after_status;
    bw_exec_build_status(&exec, true, 3000u, &after_status);
    for (uint8_t v = 0; v < BW_PROTO_MOTOR_COUNT; v++) {
        BW_TEST_ASSERT(proto_motor_fields_eq(
            &after_status.motors[v], before_status.motors[v].waveform,
            before_status.motors[v].frequency_hz,
            before_status.motors[v].amplitude_pct,
            before_status.motors[v].phase_deg,
            before_status.motors[v].ramp_ms));
    }
    bw_pattern_params_t segment_before = exec.synth.pattern_cur.params;
    render_into_global(&exec, TEST_RENDER_MAX); /* exactly 1 s */
    BW_TEST_ASSERT(exec.synth.random_segment_remaining == 0u);
    render_into_global(&exec, 1u);
    BW_TEST_ASSERT(!(exec.synth.pattern_cur.params.kind == segment_before.kind &&
                     exec.synth.pattern_cur.params.frequency_a_hz ==
                         segment_before.frequency_a_hz));
    r = run_get_pattern(&exec);
    BW_TEST_ASSERT(r.data[0] == 1u && r.data[1] == BW_MODE_LIVE);
    BW_TEST_ASSERT(bw_proto_decode_random_params(r.data + 2u, &got_random));
    BW_TEST_ASSERT(got_random.kind_mask == normalized.kind_mask &&
                   got_random.duration_max_s == normalized.duration_max_s);
    BW_TEST_ASSERT(rd_le32(r.data + 2u + 17u) == 0u);

    /* Preemption by a normal SET_PATTERN replaces kind 5 cleanly. */
    bw_proto_pattern_params_t gate = exec_pattern_gate();
    r = run_set_pattern_raw(&exec, &gate);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(!bw_synth_pattern_is_random(&exec.synth));
    r = run_get_pattern(&exec);
    bw_proto_pattern_params_t decoded_pattern;
    BW_TEST_ASSERT(bw_proto_decode_pattern_params(r.data + 2u,
                                                  &decoded_pattern));
    BW_TEST_ASSERT(decoded_pattern.kind == BW_PROTO_PATTERN_KIND_GATE);

    /* PATTERN_OFF clears Random Sequence to IDLE with zero params. */
    BW_TEST_ASSERT(run_set_pattern_random(&exec, &random).result == BW_ERR_OK);
    r = run_pattern_off(&exec, 100u);
    BW_TEST_ASSERT(r.result == BW_ERR_OK && r.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    BW_TEST_ASSERT(bw_synth_random_params(&exec.synth) == NULL);
    r = run_get_pattern(&exec);
    BW_TEST_ASSERT(r.data[0] == 0u && r.data[1] == BW_MODE_IDLE);
    for (uint16_t i = 2u; i < BW_PROTO_PATTERN_STATUS_LEN; i++) {
        BW_TEST_ASSERT(r.data[i] == 0u);
    }

    /* Live commands preempt Random Sequence and drop the random slot. */
    BW_TEST_ASSERT(run_set_pattern_random(&exec, &random).result == BW_ERR_OK);
    BW_TEST_ASSERT(run_set_motor(&exec, 1u,
                                 ble_motor(BW_WAVEFORM_SINE, 210u, 12u, 0u, 40u))
                       .result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    BW_TEST_ASSERT(bw_synth_random_params(&exec.synth) == NULL);

    BW_TEST_ASSERT(run_set_pattern_random(&exec, &random).result == BW_ERR_OK);
    BW_TEST_ASSERT(run_set_global(&exec, 70u, 0u, 40u).result == BW_ERR_OK);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    BW_TEST_ASSERT(bw_synth_random_params(&exec.synth) == NULL);

    BW_TEST_ASSERT(run_set_pattern_random(&exec, &random).result == BW_ERR_OK);
    BW_TEST_ASSERT(run_set_run(&exec, 1u, 40u).result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));

    BW_TEST_ASSERT(run_set_pattern_random(&exec, &random).result == BW_ERR_OK);
    BW_TEST_ASSERT(run_set_run(&exec, 0u, 40u).result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    BW_TEST_ASSERT(bw_synth_random_params(&exec.synth) == NULL);

    BW_TEST_ASSERT(run_set_pattern_random(&exec, &random).result == BW_ERR_OK);
    BW_TEST_ASSERT(run_all_stop(&exec, 40u).result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    BW_TEST_ASSERT(bw_synth_random_params(&exec.synth) == NULL);

    /* Sequence playback <-> Random Sequence preemption both ways. */
    bw_sequencer_step_t steps[2] = {
        ble_step(100u, ble_motor(BW_WAVEFORM_SINE, 180u, 10u, 0u, 20u),
                 ble_off(20u), ble_off(20u)),
        ble_step(100u, ble_motor(BW_WAVEFORM_SINE, 220u, 10u, 0u, 20u),
                 ble_off(20u), ble_off(20u)),
    };
    load_playing_sequence(&exec, steps, 2u, BW_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(run_set_pattern_random(&exec, &random).result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(bw_synth_pattern_is_random(&exec.synth));
    BW_TEST_ASSERT(run_simple(&exec, (uint8_t)BW_OP_SEQ_START).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    BW_TEST_ASSERT(bw_synth_random_params(&exec.synth) == NULL);
    r = run_get_pattern(&exec);
    BW_TEST_ASSERT(r.data[0] == 0u && r.data[1] == BW_MODE_SEQUENCE);

    /* Lease expiry and disconnect clear and silence an active kind 5. */
    BW_TEST_ASSERT(run_simple(&exec, (uint8_t)BW_OP_SEQ_STOP).result ==
                   BW_ERR_OK);
    BW_TEST_ASSERT(run_set_pattern_random(&exec, &random).result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_update_link(&exec, true, false));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    BW_TEST_ASSERT(bw_synth_random_params(&exec.synth) == NULL);

    BW_TEST_ASSERT(run_set_pattern_random(&exec, &random).result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_update_link(&exec, false, false));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    r = run_get_pattern(&exec);
    BW_TEST_ASSERT(r.data[0] == 0u && r.data[1] == BW_MODE_IDLE);

    BW_TEST_PASS("Random Sequence lifecycle, GET_PATTERN config, GET_FEATURES and preemption");
}

static void test_pattern_preemption_state_machine(void)
{
    bw_exec_t exec;
    bw_exec_config_t cfg = fixture_config();
    bw_exec_init(&exec, &cfg);
    bw_proto_pattern_params_t gate = exec_pattern_gate();
    bw_proto_pattern_params_t beat = exec_pattern_beat();

    /* Playing sequence -> SET_PATTERN preempts sequence to LIVE pattern. */
    bw_sequencer_step_t steps[2] = {
        ble_step(100u, ble_motor(BW_WAVEFORM_SINE, 180u, 10u, 0u, 20u),
                 ble_off(20u), ble_off(20u)),
        ble_step(100u, ble_motor(BW_WAVEFORM_SINE, 220u, 10u, 0u, 20u),
                 ble_off(20u), ble_off(20u)),
    };
    load_playing_sequence(&exec, steps, 2u, BW_LOOP_FOREVER, 0u);
    bw_exec_result_t r = run_set_pattern_raw(&exec, &gate);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(bw_synth_pattern_active(&exec.synth));
    bw_sequencer_status_t ss;
    bw_sequencer_status(&exec.sequencer, &ss);
    BW_TEST_ASSERT(ss.play_state == 0u);

    /* SEQ_START preempts pattern back to SEQUENCE. */
    r = run_simple(&exec, (uint8_t)BW_OP_SEQ_START);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));
    r = run_get_pattern(&exec);
    BW_TEST_ASSERT(r.data[0] == 0u && r.data[1] == BW_MODE_SEQUENCE);
    /* PATTERN_OFF is a no-op while a sequence is playing. */
    r = run_pattern_off(&exec, 100u);
    BW_TEST_ASSERT(r.result == BW_ERR_OK && !r.state_changed);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    bw_sequencer_status(&exec.sequencer, &ss);
    BW_TEST_ASSERT(ss.play_state == 1u);

    /* Live commands preempt pattern to LIVE and clear pattern state. */
    r = run_set_pattern_raw(&exec, &gate);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    r = run_set_motor(&exec, 1u, ble_motor(BW_WAVEFORM_SINE, 200u, 10u, 0u, 50u));
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));

    r = run_set_pattern_raw(&exec, &beat);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    r = run_set_global(&exec, 80u, 0u, 50u);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));

    r = run_set_pattern_raw(&exec, &gate);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    r = run_set_run(&exec, 1u, 50u);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_LIVE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));

    r = run_set_pattern_raw(&exec, &gate);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    r = run_set_run(&exec, 0u, 50u);
    BW_TEST_ASSERT(r.result == BW_ERR_OK);
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_STOPPED);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&exec.synth));

    BW_TEST_PASS("pattern preemption by SEQ_START/live commands/ALL_STOP");
}


static void render_one_second_peak(bw_exec_t *exec, int16_t *peak_out)
{
    memset(g_ch, 0, sizeof(g_ch));
    render_into_global(exec, TEST_RENDER_MAX);
    *peak_out = peak_abs(g_ch[0], TEST_RENDER_MAX);
}

static void assert_limiter_peaks(const int16_t peaks[8])
{
    int16_t expected50 = (int16_t)((BW_SYNTH_PCM_MAX * 50 + 50) / 100);
    int16_t expected75 = (int16_t)((BW_SYNTH_PCM_MAX * 75 + 50) / 100);
    /* 1-2 s above 75%, 3-4 s capped to 75%, 6-7 s capped to 50%. */
    BW_TEST_ASSERT(peaks[1] > expected75 + 100);
    BW_TEST_ASSERT(peaks[3] <= expected75 + 40);
    BW_TEST_ASSERT(peaks[3] >= expected75 - 100);
    BW_TEST_ASSERT(peaks[6] <= expected50 + 40);
    BW_TEST_ASSERT(peaks[6] >= expected50 - 100);
}

static void test_limiter_live_sequence_pattern_autoplay(void)
{
    bw_exec_config_t cfg = fixture_config();
    bw_exec_t exec;
    int16_t peaks[8];

    /* Live path: 100% requests the full ceiling then eases to 75%/50%. */
    bw_exec_init(&exec, &cfg);
    BW_TEST_ASSERT(run_set_motor(&exec, 1u,
                                 ble_motor(BW_WAVEFORM_SINE, 200u, 100u, 45u,
                                           20u)).result == BW_ERR_OK);
    for (unsigned i = 0u; i < 7u; i++) {
        render_one_second_peak(&exec, &peaks[i]);
    }
    assert_limiter_peaks(peaks);
    bw_proto_status_t status;
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.motors[0].amplitude_pct == 100u);

    /* Sequence path: a 7 s 100% step is limited on the sample clock. */
    bw_exec_init(&exec, &cfg);
    bw_sequencer_step_t step = ble_step(
        7000u, ble_motor(BW_WAVEFORM_SINE, 200u, 100u, 45u, 20u),
        ble_off(20u), ble_off(20u));
    load_playing_sequence(&exec, &step, 1u, BW_SEQ_LOOP_FOREVER, 0u);
    for (unsigned i = 0u; i < 7u; i++) {
        render_one_second_peak(&exec, &peaks[i]);
    }
    assert_limiter_peaks(peaks);
    bw_exec_build_status(&exec, true, 3000u, &status);
    BW_TEST_ASSERT(status.motors[0].amplitude_pct == 0u);

    /* Firmware pattern path: continuous 100% SWELL depth 0. */
    bw_exec_init(&exec, &cfg);
    bw_proto_pattern_params_t swell;
    memset(&swell, 0, sizeof(swell));
    swell.kind = BW_PROTO_PATTERN_KIND_SWELL;
    swell.motor_mask = 0x07u;
    swell.waveform = BW_WAVE_SINE;
    swell.frequency_a_hz = 200u;
    swell.rate_mhz = 1000u;
    swell.envelope_shape = BW_PROTO_PATTERN_ENV_SINE;
    swell.depth_pct = 0u;
    swell.amplitude_pct = 100u;
    swell.ramp_ms = 20u;
    BW_TEST_ASSERT(run_set_pattern_raw(&exec, &swell).result == BW_ERR_OK);
    for (unsigned i = 0u; i < 7u; i++) {
        render_one_second_peak(&exec, &peaks[i]);
    }
    assert_limiter_peaks(peaks);

    /* Boot autoplay path: same sequence limiter applies without BLE. */
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    const bw_preset_backend_t *backend = bw_fake_presets_backend(&fake);
    bw_preset_store_t seed;
    bw_preset_store_init(&seed, backend);
    bw_seq_table_t table;
    memset(&table, 0, sizeof(table));
    table.step_count = 1u;
    table.loop_mode = (uint8_t)BW_SEQ_LOOP_FOREVER;
    table.loop_count = 0u;
    table.steps[0] = step;
    BW_TEST_ASSERT(bw_preset_store_save(&seed, "hot", 3u, &table) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&seed, 1u, "hot", 3u) ==
                   BW_PRESET_OK);
    cfg.preset_backend = backend;
    bw_exec_init(&exec, &cfg);
    BW_TEST_ASSERT(bw_exec_boot(&exec));
    BW_TEST_ASSERT(bw_exec_mode(&exec) == BW_MODE_SEQUENCE);
    for (unsigned i = 0u; i < 7u; i++) {
        render_one_second_peak(&exec, &peaks[i]);
    }
    assert_limiter_peaks(peaks);

    BW_TEST_PASS("limiter applies uniformly to live/sequence/pattern/autoplay");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"ble_exec_status_info_fixtures", test_status_info_fixtures},
    {"ble_exec_live_commands", test_live_commands},
    {"ble_exec_preset_commands", test_preset_commands},
    {"ble_exec_autoplay_boot_fail_safe", test_autoplay_boot_fail_safe},
    {"ble_exec_sequence_executor_state_machine",
     test_sequence_executor_state_machine},
    {"ble_exec_sequence_capacity_and_atomic_commit",
     test_sequence_capacity_and_atomic_commit},
    {"ble_exec_sequence_render_timing_and_natural_end",
     test_sequence_render_timing_and_natural_end},
    {"ble_exec_sequence_preemption_executor",
     test_sequence_preemption_executor},
    {"ble_exec_sequence_lease_exemption_executor",
     test_sequence_lease_exemption_executor},
    {"ble_exec_pattern_commands_and_lease",
     test_pattern_commands_and_lease},
    {"ble_exec_pattern_preemption_state_machine",
     test_pattern_preemption_state_machine},
    {"ble_exec_random_pattern_and_features",
     test_random_pattern_and_features},
    {"ble_exec_lease_and_disconnect", test_lease_and_disconnect},
    {"ble_exec_no_dynamic_allocation", test_no_dynamic_allocation},
    {"ble_exec_limiter_live_sequence_pattern_autoplay",
     test_limiter_live_sequence_pattern_autoplay},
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
