#include "bw_fake_presets.h"
#include "bw_test.h"
#include "control.h"
#include "protocol.h"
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

static int16_t g_ch[BW_SYNTH_VOICES][5120];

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

static void assert_hex(const uint8_t *actual, size_t actual_len,
                       const char *expected_hex)
{
    uint8_t expected[BW_MAX_FRAME_LEN];
    size_t expected_len =
        hex_to_bytes(expected_hex, expected, sizeof(expected));
    BW_TEST_ASSERT(actual_len == expected_len);
    BW_TEST_ASSERT(memcmp(actual, expected, expected_len) == 0);
}

static void send_hex(bw_control_t *ctrl, const char *req_hex, uint32_t now_ms,
                     const char *expected_resp_hex)
{
    uint8_t req[BW_MAX_FRAME_LEN];
    size_t req_len = hex_to_bytes(req_hex, req, sizeof(req));
    uint8_t resp[BW_MAX_FRAME_LEN];
    size_t resp_len = 0;
    BW_TEST_ASSERT(bw_control_process_frame(ctrl, req, req_len, now_ms, resp,
                                            sizeof(resp), &resp_len) ==
                   (uint8_t)BW_ERR_OK);
    assert_hex(resp, resp_len, expected_resp_hex);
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

static bw_proto_motor_params_t motor_wire(uint8_t waveform, uint16_t hz,
                                          uint8_t amp, uint16_t phase,
                                          uint16_t ramp)
{
    bw_proto_motor_params_t p = {
        .waveform = waveform,
        .frequency_hz = hz,
        .amplitude_pct = amp,
        .phase_deg = phase,
        .ramp_ms = ramp,
    };
    return p;
}

static bw_proto_motor_params_t motor_off(uint16_t ramp)
{
    return motor_wire(BW_WAVE_OFF, 0u, 0u, 0u, ramp);
}

static void make_step_wire(uint8_t out[BW_PROTO_STEP_LEN],
                           uint16_t duration_ms,
                           bw_proto_motor_params_t m0,
                           bw_proto_motor_params_t m1,
                           bw_proto_motor_params_t m2)
{
    out[0] = (uint8_t)(duration_ms & 0xFFu);
    out[1] = (uint8_t)((duration_ms >> 8) & 0xFFu);
    bw_proto_motor_params_t motors[3] = {m0, m1, m2};
    for (unsigned i = 0; i < 3u; i++) {
        bw_proto_encode_motor_params(&motors[i],
                                     out + 2u + (size_t)i * 8u);
    }
}

static uint8_t send_payload(bw_control_t *ctrl, uint16_t seq,
                            const uint8_t *payload, uint16_t payload_len,
                            uint32_t now_ms, uint8_t *resp_buf,
                            size_t resp_cap, bw_proto_frame_t *resp,
                            uint16_t *resp_len)
{
    uint8_t req[BW_MAX_FRAME_LEN];
    uint16_t req_len = 0u;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, seq, payload,
                                         payload_len, req,
                                         (uint16_t)sizeof(req), &req_len));
    size_t out_len = 0u;
    BW_TEST_ASSERT(bw_control_process_frame(ctrl, req, req_len, now_ms,
                                            resp_buf, resp_cap, &out_len) ==
                   (uint8_t)BW_ERR_OK);
    bw_proto_frame_error_t ferr;
    BW_TEST_ASSERT(bw_proto_decode_frame(resp_buf, (uint16_t)out_len, resp,
                                         &ferr));
    BW_TEST_ASSERT(resp->type == BW_PROTO_FRAME_RESPONSE);
    BW_TEST_ASSERT(resp->seq == seq);
    BW_TEST_ASSERT(resp->payload_len >= 2u);
    *resp_len = (uint16_t)out_len;
    return resp->payload[1];
}

static uint8_t send_simple(bw_control_t *ctrl, uint16_t seq, uint8_t opcode,
                           uint32_t now_ms, uint8_t *resp_buf,
                           bw_proto_frame_t *resp, uint16_t *resp_len)
{
    uint8_t payload[1] = {opcode};
    return send_payload(ctrl, seq, payload, 1u, now_ms, resp_buf,
                        BW_MAX_FRAME_LEN, resp, resp_len);
}

static uint8_t send_append(
    bw_control_t *ctrl, uint16_t seq, uint8_t start_index, uint8_t step_count,
    const uint8_t steps[][BW_PROTO_STEP_LEN], uint32_t now_ms,
    uint8_t *resp_buf, bw_proto_frame_t *resp, uint16_t *resp_len)
{
    BW_TEST_ASSERT(step_count >= 1u &&
                   step_count <= BW_MAX_STEPS_PER_APPEND);
    uint8_t payload[3u + BW_MAX_STEPS_PER_APPEND * BW_PROTO_STEP_LEN];
    payload[0] = BW_OP_SEQ_APPEND;
    payload[1] = start_index;
    payload[2] = step_count;
    for (uint8_t i = 0u; i < step_count; i++) {
        memcpy(payload + 3u + (size_t)i * BW_PROTO_STEP_LEN, steps[i],
               BW_PROTO_STEP_LEN);
    }
    uint16_t len = (uint16_t)(3u + (uint16_t)step_count * BW_PROTO_STEP_LEN);
    return send_payload(ctrl, seq, payload, len, now_ms, resp_buf,
                        BW_MAX_FRAME_LEN, resp, resp_len);
}

static uint8_t send_commit(bw_control_t *ctrl, uint16_t seq,
                           uint8_t loop_mode, uint16_t loop_count,
                           uint32_t now_ms, uint8_t *resp_buf,
                           bw_proto_frame_t *resp, uint16_t *resp_len)
{
    uint8_t payload[4] = {
        BW_OP_SEQ_COMMIT,
        loop_mode,
        (uint8_t)(loop_count & 0xFFu),
        (uint8_t)((loop_count >> 8) & 0xFFu),
    };
    return send_payload(ctrl, seq, payload, 4u, now_ms, resp_buf,
                        BW_MAX_FRAME_LEN, resp, resp_len);
}

static uint8_t send_set_motor(bw_control_t *ctrl, uint16_t seq,
                              uint8_t motor_index,
                              bw_proto_motor_params_t params,
                              uint32_t now_ms, uint8_t *resp_buf,
                              bw_proto_frame_t *resp, uint16_t *resp_len)
{
    uint8_t payload[10];
    payload[0] = BW_OP_SET_MOTOR;
    payload[1] = motor_index;
    bw_proto_encode_motor_params(&params, payload + 2);
    return send_payload(ctrl, seq, payload, 10u, now_ms, resp_buf,
                        BW_MAX_FRAME_LEN, resp, resp_len);
}

static uint8_t send_set_run(bw_control_t *ctrl, uint16_t seq, uint8_t run,
                            uint16_t ramp_ms, uint32_t now_ms,
                            uint8_t *resp_buf, bw_proto_frame_t *resp,
                            uint16_t *resp_len)
{
    uint8_t payload[4] = {
        BW_OP_SET_RUN,
        run,
        (uint8_t)(ramp_ms & 0xFFu),
        (uint8_t)((ramp_ms >> 8) & 0xFFu),
    };
    return send_payload(ctrl, seq, payload, 4u, now_ms, resp_buf,
                        BW_MAX_FRAME_LEN, resp, resp_len);
}

static uint8_t send_set_global(bw_control_t *ctrl, uint16_t seq,
                               uint8_t master, uint8_t mute, uint16_t ramp_ms,
                               uint32_t now_ms, uint8_t *resp_buf,
                               bw_proto_frame_t *resp, uint16_t *resp_len)
{
    uint8_t payload[5] = {
        BW_OP_SET_GLOBAL,
        master,
        mute,
        (uint8_t)(ramp_ms & 0xFFu),
        (uint8_t)((ramp_ms >> 8) & 0xFFu),
    };
    return send_payload(ctrl, seq, payload, 5u, now_ms, resp_buf,
                        BW_MAX_FRAME_LEN, resp, resp_len);
}

static uint8_t send_all_stop(bw_control_t *ctrl, uint16_t seq,
                             uint16_t ramp_ms, uint32_t now_ms,
                             uint8_t *resp_buf, bw_proto_frame_t *resp,
                             uint16_t *resp_len)
{
    uint8_t payload[3] = {
        BW_OP_ALL_STOP,
        (uint8_t)(ramp_ms & 0xFFu),
        (uint8_t)((ramp_ms >> 8) & 0xFFu),
    };
    return send_payload(ctrl, seq, payload, 3u, now_ms, resp_buf,
                        BW_MAX_FRAME_LEN, resp, resp_len);
}

static bool decode_status_notification(const uint8_t *buf, size_t len,
                                       bw_proto_frame_t *frame)
{
    bw_proto_frame_error_t ferr;
    if (!bw_proto_decode_frame(buf, (uint16_t)len, frame, &ferr)) {
        return false;
    }
    return frame->type == BW_PROTO_FRAME_NOTIFICATION &&
           frame->payload_len == BW_PROTO_STATUS_NOTIFY_BODY_LEN &&
           frame->payload[0] == BW_PROTO_STATUS_NOTIFY_OPCODE;
}

static void init_connected(bw_control_t *ctrl)
{
    bw_control_config_t cfg = {
        .fw_major = 0,
        .fw_minor = 1,
        .fw_patch = 0,
        .active_mask = 0x07,
    };
    bw_control_init(ctrl, &cfg);
    bw_control_connect(ctrl, 0u);
    bw_control_set_notifications(ctrl, true);
}

static void init_connected_presets(bw_control_t *ctrl,
                                   const bw_preset_backend_t *backend)
{
    bw_control_config_t cfg = {
        .fw_major = 0,
        .fw_minor = 1,
        .fw_patch = 0,
        .active_mask = 0x07,
        .preset_backend = backend,
    };
    bw_control_init(ctrl, &cfg);
    bw_control_connect(ctrl, 0u);
    bw_control_set_notifications(ctrl, true);
}

static bw_seq_table_t test_preset_table(void)
{
    bw_seq_table_t table;
    memset(&table, 0, sizeof(table));
    table.step_count = 1u;
    table.loop_mode = (uint8_t)BW_SEQ_LOOP_FOREVER;
    table.loop_count = 0u;
    table.steps[0].duration_ms = 1000u;
    table.steps[0].motor[0] = (bw_motor_params_t){
        .waveform = BW_WAVEFORM_SINE,
        .frequency_hz = 200u,
        .amplitude_pct = 10u,
        .phase_deg = 0u,
        .ramp_ms = 50u,
    };
    for (uint8_t v = 1u; v < BW_SYNTH_VOICES; v++) {
        table.steps[0].motor[v] = (bw_motor_params_t){
            .waveform = BW_WAVEFORM_OFF,
            .frequency_hz = 0u,
            .amplitude_pct = 0u,
            .phase_deg = 0u,
            .ramp_ms = 50u,
        };
    }
    return table;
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

static void test_fixture_matrix(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);

    send_hex(&ctrl, "01 01 01 00 01 00 01 4f 81", 123456u,
             "01 02 01 00 06 00 01 00 40 e2 01 00 ed 1e");
    send_hex(&ctrl, "01 01 02 00 01 00 02 fe 5f", 123456u,
             "01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61 76 65 "
             "00 00 00 00 00 00 00 00 80 3e 00 00 07 64 14 00 e8 03 14 00 "
             "88 13 80 00 10 18 b8 0b 2c 01 d0 ff");
    send_hex(&ctrl, "01 01 03 00 01 00 03 8e e5", 123456u,
             "01 02 03 00 2e 00 03 00 00 09 07 64 00 00 00 00 00 00 ff ff "
             "00 00 00 00 b8 0b 00 00 00 c8 00 00 00 00 32 00 00 c8 00 00 "
             "00 00 32 00 00 c8 00 00 00 00 32 00 79 69");

    send_hex(&ctrl, "01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2",
             123456u, "01 02 04 00 02 00 10 00 b4 fe");

    uint8_t notify[BW_MAX_FRAME_LEN];
    size_t notify_len = 0;
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 123456u, notify,
                                          sizeof(notify), &notify_len));
    assert_hex(notify, notify_len,
               "01 03 00 00 2d 00 70 01 09 07 64 00 00 00 00 00 00 ff ff "
               "00 00 00 00 b8 0b 00 00 01 c8 00 14 5a 00 32 00 00 c8 00 "
               "00 00 00 32 00 00 c8 00 00 00 00 32 00 09 19");
    BW_TEST_ASSERT(ctrl.notify_seq == 1u);

    send_hex(&ctrl, "01 01 05 00 04 00 11 01 64 00 8d b6", 123456u,
             "01 02 05 00 02 00 11 00 25 88");
    send_hex(&ctrl, "01 01 06 00 05 00 12 50 00 64 00 20 b2", 123456u,
             "01 02 06 00 02 00 12 00 96 13");
    send_hex(&ctrl, "01 01 07 00 03 00 13 2c 01 8d 0a", 123456u,
             "01 02 07 00 02 00 13 00 07 65");

    BW_TEST_PASS("control fixture matrix F1-F7 and N1 matches spec bytes");
}

static void test_preset_and_errors(void)
{
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    bw_control_t ctrl;
    init_connected_presets(&ctrl, bw_fake_presets_backend(&fake));

    /* Fixture F17 (empty list) through the control dispatcher. */
    send_hex(&ctrl, "01 01 11 00 01 00 33 04 93", 100u,
             "01 02 11 00 05 00 33 00 00 00 00 8a f1");

    /* Fixtures F8-F10 establish the active one-step FOREVER sequence. */
    send_hex(&ctrl, "01 01 08 00 01 00 20 70 1d", 110u,
             "01 02 08 00 02 00 20 00 c2 f0");
    send_hex(&ctrl,
             "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
             "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd",
             120u, "01 02 09 00 02 00 21 00 53 86");
    send_hex(&ctrl, "01 01 0a 00 04 00 22 02 00 00 c4 46", 130u,
             "01 02 0a 00 02 00 22 00 e0 1d");

    /* Fixtures F14/F15/F18/F16 exact responses. */
    send_hex(&ctrl, "01 01 0e 00 06 00 30 04 64 65 6d 6f f7 43", 140u,
             "01 02 0e 00 02 00 30 00 50 7e");
    send_hex(&ctrl, "01 01 0f 00 06 00 31 04 64 65 6d 6f 12 69", 150u,
             "01 02 0f 00 02 00 31 00 c1 08");
    send_hex(&ctrl, "01 01 12 00 07 00 34 01 04 64 65 6d 6f 55 7d", 160u,
             "01 02 12 00 02 00 34 00 f3 a3");
    send_hex(&ctrl, "01 01 10 00 06 00 32 04 64 65 6d 6f d5 65", 170u,
             "01 02 10 00 02 00 32 00 15 82");

    /* Error path sets Status.error_code; successful mutation clears it. */
    bw_proto_status_t st;
    bw_exec_build_status(&ctrl.exec, true, 3000u, &st);
    BW_TEST_ASSERT(st.error_code == BW_ERR_OK);
    send_hex(&ctrl, "01 01 0f 00 06 00 31 04 6e 6f 70 65 1d 12", 180u,
             "01 02 0f 00 02 00 31 0b aa b9");
    bw_exec_build_status(&ctrl.exec, true, 3000u, &st);
    BW_TEST_ASSERT(st.error_code == BW_ERR_PRESET_NOT_FOUND);
    send_hex(&ctrl,
             "01 01 0e 00 06 00 30 04 64 65 6d 6f f7 43", 190u,
             "01 02 0e 00 02 00 30 00 50 7e");
    bw_exec_build_status(&ctrl.exec, true, 3000u, &st);
    BW_TEST_ASSERT(st.error_code == BW_ERR_OK);

    /* F19 bad CRC: ERR_BAD_FRAME, no lease refresh. */
    bw_control_t lease;
    init_connected(&lease);
    send_hex(&lease,
             "01 01 13 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 de eb", 100u,
             "01 02 13 00 02 00 10 01 50 3c");
    BW_TEST_ASSERT(lease.lease_deadline_ms == 3000u);

    /* F20 out-of-range: semantic error still refreshes lease. */
    send_hex(&lease,
             "01 01 14 00 0a 00 10 01 01 c8 00 96 00 00 32 00 e4 1f", 100u,
             "01 02 14 00 02 00 10 04 b4 a4");
    BW_TEST_ASSERT(lease.lease_deadline_ms == 3100u);

    /* F21 unknown opcode, F22 version, F23 bad arg bytes. */
    send_hex(&lease, "01 01 15 00 01 00 7e 6b 83", 100u,
             "01 02 15 00 02 00 7e 03 d6 b9");
    send_hex(&lease, "02 01 16 00 01 00 01 43 3a", 100u,
             "01 02 16 00 02 00 01 02 70 7f");
    send_hex(&lease,
             "01 01 17 00 0a 00 10 00 01 c8 00 14 5a 00 32 00 a7 02", 100u,
             "01 02 17 00 02 00 10 05 75 7a");

    /* Chunk error echo rules. */
    uint8_t resp[BW_MAX_FRAME_LEN];
    size_t resp_len = 0;
    BW_TEST_ASSERT(bw_control_process_chunk_error(
                       &lease, BW_ERR_CHUNK_ORDER, false, 0u, false, 0u, resp,
                       sizeof(resp), &resp_len) == (uint8_t)BW_ERR_OK);
    assert_hex(resp, resp_len, "01 02 00 00 02 00 00 10 57 e9");

    BW_TEST_PASS("preset fixtures F14-F18, error responses and lease rules");
}

static void test_boot_autoplay_no_ble(void)
{
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    const bw_preset_backend_t *backend = bw_fake_presets_backend(&fake);
    bw_preset_store_t seed;
    bw_preset_store_init(&seed, backend);
    bw_seq_table_t table = test_preset_table();
    BW_TEST_ASSERT(bw_preset_store_save(&seed, "demo", 4u, &table) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&seed, 1u, "demo", 4u) ==
                   BW_PRESET_OK);

    bw_control_t ctrl;
    bw_control_config_t cfg = {
        .fw_major = 0,
        .fw_minor = 1,
        .fw_patch = 0,
        .active_mask = 0x07,
        .preset_backend = backend,
    };
    bw_control_init(&ctrl, &cfg);
    BW_TEST_ASSERT(!ctrl.connected);
    BW_TEST_ASSERT(bw_control_boot(&ctrl));
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(ctrl.exec.error_code == BW_ERR_OK);
    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    bw_control_render(&ctrl, ch, 1600u);
    BW_TEST_ASSERT(peak_abs(&g_ch[0][800], 800u) > 100u);
    BW_TEST_ASSERT(all_zero(g_ch[1], 1600u));
    BW_TEST_ASSERT(all_zero(g_ch[2], 1600u));
    /* Playback continues without BLE and status reports autoplay flag. */
    bw_control_connect(&ctrl, 2000u);
    bw_control_set_notifications(&ctrl, true);
    uint8_t notify[BW_MAX_FRAME_LEN];
    size_t notify_len = 0u;
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 2000u, notify,
                                          sizeof(notify), &notify_len));
    bw_proto_frame_t nf;
    bw_proto_frame_error_t nferr;
    BW_TEST_ASSERT(bw_proto_decode_frame(notify, (uint16_t)notify_len, &nf,
                                         &nferr));
    BW_TEST_ASSERT(nf.payload[0] == BW_PROTO_STATUS_NOTIFY_OPCODE);
    const uint8_t *st = nf.payload + 1u;
    BW_TEST_ASSERT(st[0] == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT((st[1] & BW_STATUS_FLAG_AUTOPLAY_ENABLED) != 0u);
    BW_TEST_ASSERT((st[1] & BW_STATUS_FLAG_LEASE_ACTIVE) != 0u);
    BW_TEST_ASSERT(st[4] == BW_ERR_OK);

    /* Corrupt blob at boot: silent, IDLE, error reported on reconnect. */
    uint8_t slot = 0u;
    for (uint8_t s = 0u; s < BW_MAX_PRESETS; s++) {
        if (fake.used[s]) {
            slot = s;
        }
    }
    fake.data[slot][fake.len[slot] - 1u] ^= 0xFFu;
    bw_control_t bad;
    bw_control_init(&bad, &cfg);
    BW_TEST_ASSERT(bw_control_boot(&bad));
    BW_TEST_ASSERT(bad.exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(bad.exec.error_code == BW_ERR_PRESET_INVALID);
    memset(g_ch, 0, sizeof(g_ch));
    for (unsigned i = 0u; i < 10u; i++) {
        bw_control_render(&bad, ch, 160u);
    }
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));
    BW_TEST_ASSERT(all_zero(g_ch[1], 1600u));
    BW_TEST_ASSERT(all_zero(g_ch[2], 1600u));

    bw_control_connect(&bad, 3000u);
    bw_control_set_notifications(&bad, true);
    BW_TEST_ASSERT(bw_control_poll_status(&bad, 3000u, notify,
                                          sizeof(notify), &notify_len));
    BW_TEST_ASSERT(bw_proto_decode_frame(notify, (uint16_t)notify_len, &nf,
                                         &nferr));
    st = nf.payload + 1u;
    BW_TEST_ASSERT(st[0] == BW_MODE_IDLE);
    BW_TEST_ASSERT((st[1] & BW_STATUS_FLAG_AUTOPLAY_ENABLED) != 0u);
    BW_TEST_ASSERT(st[4] == BW_ERR_PRESET_INVALID);

    /* Reconnect GET_STATUS also carries the latched error. */
    uint8_t rb[BW_MAX_FRAME_LEN];
    bw_proto_frame_t rf;
    uint16_t rl = 0u;
    BW_TEST_ASSERT(send_simple(&bad, 20u, BW_OP_GET_STATUS, 3100u, rb, &rf,
                              &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(rf.payload[0] == BW_OP_GET_STATUS &&
                   rf.payload[1] == BW_ERR_OK);
    BW_TEST_ASSERT(rf.payload[2u + 0u] == BW_MODE_IDLE);
    BW_TEST_ASSERT(rf.payload[2u + 4u] == BW_ERR_PRESET_INVALID);
    BW_TEST_ASSERT((rf.payload[2u + 1u] &
                    BW_STATUS_FLAG_AUTOPLAY_ENABLED) != 0u);

    /* Missing autoplay preset: silent and ERR_PRESET_NOT_FOUND. */
    bw_fake_presets_init(&fake);
    bw_preset_store_init(&seed, bw_fake_presets_backend(&fake));
    BW_TEST_ASSERT(bw_preset_store_save(&seed, "demo", 4u, &table) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&seed, 1u, "demo", 4u) ==
                   BW_PRESET_OK);
    strcpy(fake.autoplay_name, "gone");
    fake.autoplay_name_len = 4u;
    bw_control_t missing;
    bw_control_init(&missing, &cfg);
    (void)bw_control_boot(&missing);
    BW_TEST_ASSERT(missing.exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(missing.exec.error_code == BW_ERR_PRESET_NOT_FOUND);
    memset(g_ch, 0, sizeof(g_ch));
    for (unsigned i = 0u; i < 10u; i++) {
        bw_control_render(&missing, ch, 160u);
    }
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));

    /* No autoplay: silent IDLE, no error. */
    bw_fake_presets_init(&fake);
    bw_preset_store_init(&seed, bw_fake_presets_backend(&fake));
    bw_control_t plain;
    bw_control_init(&plain, &cfg);
    (void)bw_control_boot(&plain);
    BW_TEST_ASSERT(plain.exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(plain.exec.error_code == BW_ERR_OK);
    memset(g_ch, 0, sizeof(g_ch));
    for (unsigned i = 0u; i < 10u; i++) {
        bw_control_render(&plain, ch, 160u);
    }
    BW_TEST_ASSERT(all_zero(g_ch[0], 1600u));

    BW_TEST_PASS("boot autoplay runs without BLE and corrupt data fails "
                 "silent with error status");
}

typedef struct {
    bool pending;
    bool ready;
    bw_preset_job_request_t req;
    bw_preset_job_result_t res;
} test_preset_worker_t;

static bool test_preset_submit_cb(void *ctx,
                                  const bw_preset_job_request_t *req)
{
    test_preset_worker_t *w = (test_preset_worker_t *)ctx;
    if (w == NULL || req == NULL || w->pending) {
        return false;
    }
    memcpy(&w->req, req, sizeof(*req));
    w->pending = true;
    w->ready = false;
    return true;
}

static bool test_preset_poll_cb(void *ctx, bw_preset_job_result_t *res)
{
    test_preset_worker_t *w = (test_preset_worker_t *)ctx;
    if (w == NULL || res == NULL || !w->ready) {
        return false;
    }
    memcpy(res, &w->res, sizeof(*res));
    w->ready = false;
    w->pending = false;
    return true;
}

static void test_preset_worker_run(test_preset_worker_t *w,
                                   bw_preset_store_t *store)
{
    BW_TEST_ASSERT(w->pending && !w->ready);
    bw_preset_job_execute(store, &w->req, &w->res);
    w->ready = true;
}

static void send_expect_pending(bw_control_t *ctrl, uint16_t seq,
                                const uint8_t *payload, uint16_t payload_len,
                                uint32_t now_ms, uint8_t *resp,
                                size_t resp_cap, size_t *resp_len)
{
    uint8_t req[BW_MAX_FRAME_LEN];
    uint16_t req_len = 0u;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, seq, payload,
                                         payload_len, req, sizeof(req),
                                         &req_len));
    *resp_len = 0xA5A5u;
    BW_TEST_ASSERT(bw_control_process_frame(ctrl, req, req_len, now_ms, resp,
                                            resp_cap, resp_len) ==
                   (uint8_t)BW_ERR_OK);
    BW_TEST_ASSERT(*resp_len == 0u);
    BW_TEST_ASSERT(bw_control_preset_busy(ctrl));
}

static void assert_ok_response(const uint8_t *resp, size_t resp_len,
                               uint16_t seq, uint8_t opcode,
                               bw_proto_frame_t *rf)
{
    bw_proto_frame_error_t ferr;
    BW_TEST_ASSERT(bw_proto_decode_frame(resp, (uint16_t)resp_len, rf, &ferr));
    BW_TEST_ASSERT(rf->type == BW_PROTO_FRAME_RESPONSE);
    BW_TEST_ASSERT(rf->seq == seq);
    BW_TEST_ASSERT(rf->payload[0] == opcode);
    BW_TEST_ASSERT(rf->payload[1] == BW_ERR_OK);
}

static void test_preset_offload_render_path(void)
{
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    const bw_preset_backend_t *backend = bw_fake_presets_backend(&fake);
    bw_preset_store_t worker_store;
    bw_preset_store_init(&worker_store, backend);
    test_preset_worker_t worker;
    memset(&worker, 0, sizeof(worker));
    bw_control_t ctrl;
    bw_control_config_t cfg = {
        .fw_major = 0,
        .fw_minor = 1,
        .fw_patch = 0,
        .active_mask = 0x07,
        .preset_backend = backend,
        .preset_ctx = &worker,
        .preset_submit = test_preset_submit_cb,
        .preset_poll = test_preset_poll_cb,
    };
    bw_control_init(&ctrl, &cfg);
    bw_control_connect(&ctrl, 100u);
    bw_control_set_notifications(&ctrl, true);

    uint8_t resp[BW_MAX_FRAME_LEN];
    size_t resp_len = 0u;
    bw_proto_frame_t rf;

    /* Immediate precondition failure stays synchronous and touches no NVS. */
    uint8_t save_demo[6] = {BW_OP_SAVE_PRESET, 4u, 'd', 'e', 'm', 'o'};
    uint16_t frame_len = 0u;
    BW_TEST_ASSERT(send_payload(&ctrl, 1u, save_demo, 6u, 150u, resp,
                                sizeof(resp), &rf, &frame_len) ==
                   BW_ERR_INVALID_STATE);
    BW_TEST_ASSERT(!bw_control_preset_busy(&ctrl));
    BW_TEST_ASSERT(fake.read_slot_calls == 0u &&
                   fake.write_slot_calls == 0u &&
                   fake.read_autoplay_calls == 0u &&
                   fake.write_autoplay_calls == 0u);

    /* LIST_PRESETS offloads every backend read to the simulated worker. */
    bw_fake_presets_reset_calls(&fake);
    uint8_t list_payload[1] = {BW_OP_LIST_PRESETS};
    send_expect_pending(&ctrl, 2u, list_payload, 1u, 200u, resp,
                        sizeof(resp), &resp_len);
    BW_TEST_ASSERT(fake.read_slot_calls == 0u &&
                   fake.read_autoplay_calls == 0u);
    BW_TEST_ASSERT(!bw_control_poll_preset_result(&ctrl, resp, sizeof(resp),
                                                  &resp_len));
    test_preset_worker_run(&worker, &worker_store);
    BW_TEST_ASSERT(fake.read_slot_calls > 0u);
    BW_TEST_ASSERT(bw_control_poll_preset_result(&ctrl, resp, sizeof(resp),
                                                 &resp_len));
    BW_TEST_ASSERT(!bw_control_preset_busy(&ctrl));
    assert_ok_response(resp, resp_len, 2u, BW_OP_LIST_PRESETS, &rf);
    BW_TEST_ASSERT(rf.payload_len == 5u && rf.payload[2] == 0u &&
                   rf.payload[3] == 0u && rf.payload[4] == 0u);

    /* Establish an active one-step sequence for SAVE_PRESET. */
    uint8_t steps[1][BW_PROTO_STEP_LEN];
    make_step_wire(steps[0], 1000u,
                   motor_wire(BW_WAVE_SINE, 200u, 10u, 0u, 50u),
                   motor_off(50u), motor_off(50u));
    uint8_t rb[BW_MAX_FRAME_LEN];
    uint16_t rl = 0u;
    BW_TEST_ASSERT(send_simple(&ctrl, 3u, BW_OP_SEQ_CLEAR, 250u, rb, &rf,
                               &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_append(&ctrl, 4u, 0u, 1u, steps, 260u, rb, &rf,
                               &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 5u, BW_LOOP_FOREVER, 0u, 270u, rb, &rf,
                               &rl) == BW_ERR_OK);

    /* SAVE_PRESET: no NVS write until the worker executes the job. */
    bw_fake_presets_reset_calls(&fake);
    send_expect_pending(&ctrl, 6u, save_demo, 6u, 300u, resp, sizeof(resp),
                        &resp_len);
    BW_TEST_ASSERT(fake.read_slot_calls == 0u &&
                   fake.write_slot_calls == 0u);
    test_preset_worker_run(&worker, &worker_store);
    BW_TEST_ASSERT(fake.write_slot_calls == 1u);
    BW_TEST_ASSERT(bw_control_poll_preset_result(&ctrl, resp, sizeof(resp),
                                                 &resp_len));
    assert_ok_response(resp, resp_len, 6u, BW_OP_SAVE_PRESET, &rf);
    BW_TEST_ASSERT(ctrl.exec.error_code == BW_ERR_OK);

    /* LIST now reports demo through the same off-render path. */
    bw_fake_presets_reset_calls(&fake);
    send_expect_pending(&ctrl, 7u, list_payload, 1u, 320u, resp,
                        sizeof(resp), &resp_len);
    BW_TEST_ASSERT(fake.read_slot_calls == 0u);
    test_preset_worker_run(&worker, &worker_store);
    BW_TEST_ASSERT(fake.read_slot_calls > 0u);
    BW_TEST_ASSERT(bw_control_poll_preset_result(&ctrl, resp, sizeof(resp),
                                                 &resp_len));
    assert_ok_response(resp, resp_len, 7u, BW_OP_LIST_PRESETS, &rf);
    BW_TEST_ASSERT(rf.payload_len == 10u && rf.payload[2] == 1u &&
                   rf.payload[3] == 0u && rf.payload[4] == 0u &&
                   rf.payload[5] == 4u &&
                   memcmp(rf.payload + 6, "demo", 4u) == 0);

    /* SET_AUTOPLAY offloaded, updates Status flag only on apply. */
    bw_fake_presets_reset_calls(&fake);
    uint8_t autoplay_demo[7] = {BW_OP_SET_AUTOPLAY, 1u, 4u,
                                'd', 'e', 'm', 'o'};
    send_expect_pending(&ctrl, 8u, autoplay_demo, 7u, 340u, resp,
                        sizeof(resp), &resp_len);
    BW_TEST_ASSERT(fake.write_autoplay_calls == 0u);
    BW_TEST_ASSERT(ctrl.exec.autoplay_enabled == 0u);
    test_preset_worker_run(&worker, &worker_store);
    BW_TEST_ASSERT(fake.write_autoplay_calls == 1u);
    BW_TEST_ASSERT(ctrl.exec.autoplay_enabled == 0u);
    BW_TEST_ASSERT(bw_control_poll_preset_result(&ctrl, resp, sizeof(resp),
                                                 &resp_len));
    assert_ok_response(resp, resp_len, 8u, BW_OP_SET_AUTOPLAY, &rf);
    BW_TEST_ASSERT(ctrl.exec.autoplay_enabled == 1u);

    /* Change the active table, then LOAD offloaded restores demo. */
    make_step_wire(steps[0], 250u,
                   motor_wire(BW_WAVE_TRIANGLE, 300u, 8u, 0u, 20u),
                   motor_off(20u), motor_off(20u));
    BW_TEST_ASSERT(send_simple(&ctrl, 9u, BW_OP_SEQ_CLEAR, 360u, rb, &rf,
                               &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_append(&ctrl, 10u, 0u, 1u, steps, 370u, rb, &rf,
                               &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 11u, BW_LOOP_ONCE, 0u, 380u, rb, &rf,
                               &rl) == BW_ERR_OK);
    bw_fake_presets_reset_calls(&fake);
    uint8_t load_demo[6] = {BW_OP_LOAD_PRESET, 4u, 'd', 'e', 'm', 'o'};
    send_expect_pending(&ctrl, 12u, load_demo, 6u, 400u, resp,
                        sizeof(resp), &resp_len);
    BW_TEST_ASSERT(fake.read_slot_calls == 0u);
    test_preset_worker_run(&worker, &worker_store);
    BW_TEST_ASSERT(fake.read_slot_calls > 0u);
    BW_TEST_ASSERT(bw_control_poll_preset_result(&ctrl, resp, sizeof(resp),
                                                 &resp_len));
    assert_ok_response(resp, resp_len, 12u, BW_OP_LOAD_PRESET, &rf);
    bw_sequencer_status_t sq;
    bw_sequencer_status(&ctrl.exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.active_step_count == 1u);
    BW_TEST_ASSERT(sq.staging_step_count == 0u);
    BW_TEST_ASSERT(ctrl.exec.sequencer.active.steps[0].duration_ms == 1000u);
    BW_TEST_ASSERT(ctrl.exec.sequencer.active.steps[0].motor[0].waveform ==
                   BW_WAVEFORM_SINE);
    BW_TEST_ASSERT(ctrl.exec.sequencer.active.loop_mode ==
                   BW_SEQ_LOOP_FOREVER);

    /* DELETE offloaded clears autoplay and removes the stored blob. */
    bw_fake_presets_reset_calls(&fake);
    uint8_t delete_demo[6] = {BW_OP_DELETE_PRESET, 4u, 'd', 'e', 'm', 'o'};
    send_expect_pending(&ctrl, 13u, delete_demo, 6u, 420u, resp,
                        sizeof(resp), &resp_len);
    BW_TEST_ASSERT(fake.erase_slot_calls == 0u);
    test_preset_worker_run(&worker, &worker_store);
    BW_TEST_ASSERT(fake.erase_slot_calls == 1u);
    BW_TEST_ASSERT(bw_control_poll_preset_result(&ctrl, resp, sizeof(resp),
                                                 &resp_len));
    assert_ok_response(resp, resp_len, 13u, BW_OP_DELETE_PRESET, &rf);
    BW_TEST_ASSERT(ctrl.exec.autoplay_enabled == 0u);
    for (uint8_t s = 0u; s < BW_MAX_PRESETS; s++) {
        BW_TEST_ASSERT(!fake.used[s]);
    }

    BW_TEST_PASS("preset commands offload all NVS I/O until the worker runs");
}

static void test_lease_and_status_throttle(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);

    send_hex(&ctrl, "01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2",
             1000u, "01 02 04 00 02 00 10 00 b4 fe");
    uint8_t notify[BW_MAX_FRAME_LEN];
    size_t notify_len = 0;
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1000u, notify,
                                          sizeof(notify), &notify_len));
    /* Second state change inside 100 ms is coalesced, latest-wins. */
    send_hex(&ctrl, "01 01 06 00 05 00 12 50 00 64 00 20 b2", 1010u,
             "01 02 06 00 02 00 12 00 96 13");
    BW_TEST_ASSERT(!bw_control_poll_status(&ctrl, 1050u, notify,
                                           sizeof(notify), &notify_len));
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1110u, notify,
                                          sizeof(notify), &notify_len));
    bw_proto_frame_t nf;
    bw_proto_frame_error_t ferr;
    BW_TEST_ASSERT(bw_proto_decode_frame(notify, (uint16_t)notify_len, &nf,
                                         &ferr));
    BW_TEST_ASSERT(nf.type == BW_PROTO_FRAME_NOTIFICATION);
    BW_TEST_ASSERT(nf.seq == 1u);
    BW_TEST_ASSERT(nf.payload[0] == BW_PROTO_STATUS_NOTIFY_OPCODE);
    BW_TEST_ASSERT(nf.payload[1 + 3] == 80u); /* master amplitude */

    /* Lease expiry while LIVE ramps to silence, moves to IDLE, notifies. */
    bw_control_tick(&ctrl, 1110u + 3000u);
    BW_TEST_ASSERT(!ctrl.lease_active);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(ctrl.status_dirty);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1110u + 3000u, notify,
                                          sizeof(notify), &notify_len));
    BW_TEST_ASSERT(bw_proto_decode_frame(notify, (uint16_t)notify_len, &nf,
                                         &ferr));
    BW_TEST_ASSERT(nf.payload[1] == BW_MODE_IDLE);
    BW_TEST_ASSERT(nf.payload[2] == BW_STATUS_FLAG_RUN_LATCH);
    BW_TEST_ASSERT(nf.payload[1 + 16] == 0u);

    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    for (unsigned i = 0; i < 32u; i++) {
        bw_control_render(&ctrl, ch, 160u);
    }
    BW_TEST_ASSERT(all_zero(g_ch[0], 160u));

    /* Disconnect while LIVE and reconnect never resumes output. */
    bw_control_t link;
    init_connected(&link);
    send_hex(&link, "01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2",
             100u, "01 02 04 00 02 00 10 00 b4 fe");
    bw_control_disconnect(&link, 200u);
    BW_TEST_ASSERT(link.exec.mode == BW_MODE_IDLE);
    bw_control_connect(&link, 300u);
    BW_TEST_ASSERT(link.exec.mode == BW_MODE_IDLE);
    for (unsigned i = 0; i < 32u; i++) {
        bw_control_render(&link, ch, 160u);
    }
    BW_TEST_ASSERT(all_zero(g_ch[0], 160u));

    BW_TEST_PASS("lease expiry/disconnect safety and status throttling");
}

static void test_sync_link_epoch(void)
{
    bw_control_t ctrl;
    bw_control_config_t cfg = {
        .fw_major = 0,
        .fw_minor = 1,
        .fw_patch = 0,
        .active_mask = 0x07,
    };
    bw_control_init(&ctrl, &cfg);
    bw_control_sync_link(&ctrl, true, true, 1u, 0u);
    BW_TEST_ASSERT(ctrl.connected && ctrl.lease_active &&
                   ctrl.notifications_enabled);
    send_hex(&ctrl, "01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2",
             100u, "01 02 04 00 02 00 10 00 b4 fe");
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);

    /* Disconnect+reconnect between polls bumps the epoch twice but leaves
     * connected=true: the old link must still be disconnected first so live
     * output ramps out and never resumes on the new link. */
    bw_control_sync_link(&ctrl, true, true, 3u, 200u);
    BW_TEST_ASSERT(ctrl.connected && ctrl.lease_active &&
                   ctrl.notifications_enabled);
    BW_TEST_ASSERT(ctrl.lease_deadline_ms == 200u + BW_LEASE_TIMEOUT_MS);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_IDLE);
    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    for (unsigned i = 0; i < 32u; i++) {
        bw_control_render(&ctrl, ch, 160u);
    }
    BW_TEST_ASSERT(all_zero(g_ch[0], 160u));

    send_hex(&ctrl, "01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2",
             300u, "01 02 04 00 02 00 10 00 b4 fe");
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);
    bw_control_sync_link(&ctrl, false, false, 4u, 400u);
    BW_TEST_ASSERT(!ctrl.connected && !ctrl.lease_active &&
                   !ctrl.notifications_enabled);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_IDLE);
    for (unsigned i = 0; i < 32u; i++) {
        bw_control_render(&ctrl, ch, 160u);
    }
    BW_TEST_ASSERT(all_zero(g_ch[0], 160u));
    BW_TEST_PASS("epoch-based link sync handles missed/rapid link events");
}

static void test_no_dynamic_allocation(void)
{
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 1;
    g_alloc_calls = 0;
#endif
    bw_control_t ctrl;
    init_connected(&ctrl);
    uint8_t req[BW_MAX_FRAME_LEN];
    size_t req_len = hex_to_bytes(
        "01 01 07 00 03 00 13 2c 01 8d 0a", req, sizeof(req));
    uint8_t resp[BW_MAX_FRAME_LEN];
    size_t resp_len = 0;
    (void)bw_control_process_frame(&ctrl, req, req_len, 100u, resp,
                                   sizeof(resp), &resp_len);
    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    bw_control_render(&ctrl, ch, 160u);
    uint8_t notify[128];
    size_t notify_len = 0;
    (void)bw_control_poll_status(&ctrl, 500u, notify, sizeof(notify),
                                 &notify_len);
    bw_control_sync_link(&ctrl, true, true, 1u, 600u);

    /* Sequence command/status/render/preempt paths allocate nothing. */
    static const char *seq_frames[] = {
        "01 01 08 00 01 00 20 70 1d",
        "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
        "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd",
        "01 01 0a 00 04 00 22 02 00 00 c4 46",
        "01 01 0b 00 01 00 23 c1 c3",
        "01 01 0d 00 01 00 25 82 6e",
        "01 01 0c 00 01 00 24 f2 d4",
    };
    for (size_t i = 0u; i < sizeof(seq_frames) / sizeof(seq_frames[0]); i++) {
        uint8_t seqreq[BW_MAX_FRAME_LEN];
        size_t seqreq_len = hex_to_bytes(seq_frames[i], seqreq, sizeof(seqreq));
        (void)bw_control_process_frame(&ctrl, seqreq, seqreq_len,
                                       700u + (uint32_t)i * 10u, resp,
                                       sizeof(resp), &resp_len);
        if (i == 3u) {
            for (unsigned j = 0u; j < 4u; j++) {
                bw_control_render(&ctrl, ch, 160u);
            }
            (void)bw_control_poll_status(&ctrl, 800u, notify,
                                         sizeof(notify), &notify_len);
        }
    }
    for (unsigned j = 0u; j < 8u; j++) {
        bw_control_render(&ctrl, ch, 160u);
    }
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif
    BW_TEST_PASS("control path performs no dynamic allocation");
}


static void test_sequence_command_fixtures(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);
    uint8_t rb[BW_MAX_FRAME_LEN];
    bw_proto_frame_t rf;
    uint16_t rl = 0u;

    /* F8-F13 exact response frames through the control dispatcher. */
    send_hex(&ctrl, "01 01 08 00 01 00 20 70 1d", 123456u,
             "01 02 08 00 02 00 20 00 c2 f0");
    send_hex(&ctrl,
             "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
             "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd",
             123456u, "01 02 09 00 02 00 21 00 53 86");
    send_hex(&ctrl, "01 01 0a 00 04 00 22 02 00 00 c4 46", 123456u,
             "01 02 0a 00 02 00 22 00 e0 1d");
    send_hex(&ctrl, "01 01 0d 00 01 00 25 82 6e", 123456u,
             "01 02 0d 00 12 00 25 00 00 02 00 00 00 00 01 00 ff ff 00 00 "
             "00 00 00 00 7b 60");
    send_hex(&ctrl, "01 01 0b 00 01 00 23 c1 c3", 123456u,
             "01 02 0b 00 02 00 23 00 71 6b");

    BW_TEST_ASSERT(send_simple(&ctrl, 20u, BW_OP_SEQ_STATUS, 123456u, rb,
                              &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(rf.payload_len == 2u + BW_PROTO_SEQUENCE_STATUS_LEN);
    {
        const uint8_t *d = rf.payload + 2u;
        BW_TEST_ASSERT(d[0] == 1u);  /* play_state */
        BW_TEST_ASSERT(d[1] == BW_LOOP_FOREVER);
        BW_TEST_ASSERT(rd_le16(d + 2) == 0u);
        BW_TEST_ASSERT(rd_le16(d + 4) == 0u);
        BW_TEST_ASSERT(rd_le16(d + 6) == 1u);
        BW_TEST_ASSERT(rd_le16(d + 8) == 0u);
        BW_TEST_ASSERT(rd_le16(d + 10) == 0u);
        BW_TEST_ASSERT(rd_le32(d + 12) == 0u);
    }

    send_hex(&ctrl, "01 01 0c 00 01 00 24 f2 d4", 123456u,
             "01 02 0c 00 02 00 24 00 a7 3a");
    /* SEQ_STOP in IDLE is an OK no-op. */
    BW_TEST_ASSERT(send_simple(&ctrl, 13u, BW_OP_SEQ_STOP, 123456u, rb,
                               &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(rf.payload[0] == BW_OP_SEQ_STOP);
    /* Active table is preserved after stop; status matches F13 fields. */
    BW_TEST_ASSERT(send_simple(&ctrl, 14u, BW_OP_SEQ_STATUS, 123456u, rb,
                               &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(rf.payload_len == 2u + BW_PROTO_SEQUENCE_STATUS_LEN);
    {
        const uint8_t *d = rf.payload + 2u;
        BW_TEST_ASSERT(d[0] == 0u);
        BW_TEST_ASSERT(d[1] == BW_LOOP_FOREVER);
        BW_TEST_ASSERT(rd_le16(d + 2) == 0u);
        BW_TEST_ASSERT(rd_le16(d + 4) == 0u);
        BW_TEST_ASSERT(rd_le16(d + 6) == 1u);
        BW_TEST_ASSERT(rd_le16(d + 8) == 0xFFFFu);
        BW_TEST_ASSERT(rd_le16(d + 10) == 0u);
        BW_TEST_ASSERT(rd_le32(d + 12) == 0u);
    }

    /* Start without an active table and commit with empty staging fail. */
    bw_control_t fresh;
    init_connected(&fresh);
    BW_TEST_ASSERT(send_simple(&fresh, 30u, BW_OP_SEQ_START, 100u, rb, &rf,
                              &rl) == BW_ERR_INVALID_STATE);
    BW_TEST_ASSERT(rf.payload[0] == BW_OP_SEQ_START);
    BW_TEST_ASSERT(send_commit(&fresh, 31u, BW_LOOP_ONCE, 0u, 100u, rb, &rf,
                               &rl) == BW_ERR_SEQUENCE_INVALID);
    BW_TEST_ASSERT(send_simple(&fresh, 32u, BW_OP_SEQ_STATUS, 100u, rb, &rf,
                              &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(rd_le16(rf.payload + 2u + 6u) == 0u);

    BW_TEST_PASS("sequence command fixtures F8-F13 and state errors");
}

static void test_sequence_upload_errors_and_atomic_commit(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);
    uint8_t rb[BW_MAX_FRAME_LEN];
    bw_proto_frame_t rf;
    uint16_t rl = 0u;

    uint8_t steps_a[2][BW_PROTO_STEP_LEN];
    make_step_wire(steps_a[0], 100u, motor_wire(BW_WAVE_SINE, 200u, 10u, 0u, 20u),
                   motor_off(20u), motor_off(20u));
    make_step_wire(steps_a[1], 100u, motor_wire(BW_WAVE_TRIANGLE, 300u, 8u, 0u, 20u),
                   motor_off(20u), motor_off(20u));
    uint8_t step_b[1][BW_PROTO_STEP_LEN];
    make_step_wire(step_b[0], 50u, motor_wire(BW_WAVE_SINE, 400u, 5u, 0u, 20u),
                   motor_off(20u), motor_off(20u));
    uint8_t bad_step[1][BW_PROTO_STEP_LEN];
    make_step_wire(bad_step[0], 0u, motor_wire(BW_WAVE_SINE, 400u, 5u, 0u, 20u),
                   motor_off(20u), motor_off(20u));

    /* Establish active A (2 steps, FOREVER). */
    BW_TEST_ASSERT(send_simple(&ctrl, 1u, BW_OP_SEQ_CLEAR, 100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_append(&ctrl, 2u, 0u, 2u, steps_a, 100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 3u, BW_LOOP_FOREVER, 0u, 100u, rb, &rf, &rl) == BW_ERR_OK);

    bw_proto_status_t before;
    bw_proto_status_t after;
    bw_exec_build_status(&ctrl.exec, true, 3000u, &before);
    BW_TEST_ASSERT(before.seq_step_count == 2u);
    BW_TEST_ASSERT(before.seq_loop_mode == BW_LOOP_FOREVER);
    BW_TEST_ASSERT(before.seq_current_step == 0xFFFFu);

    /* Wrong index / duplicate / gap append all fail without mutation. */
    BW_TEST_ASSERT(send_simple(&ctrl, 4u, BW_OP_SEQ_CLEAR, 110u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_append(&ctrl, 5u, 1u, 1u, step_b, 110u, rb, &rf, &rl) == BW_ERR_SEQUENCE_CHUNK);
    BW_TEST_ASSERT(send_append(&ctrl, 6u, 0u, 1u, step_b, 110u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_append(&ctrl, 7u, 0u, 1u, step_b, 110u, rb, &rf, &rl) == BW_ERR_SEQUENCE_CHUNK);
    BW_TEST_ASSERT(send_append(&ctrl, 8u, 2u, 1u, step_b, 110u, rb, &rf, &rl) == BW_ERR_SEQUENCE_CHUNK);
    BW_TEST_ASSERT(send_append(&ctrl, 9u, 1u, 1u, bad_step, 110u, rb, &rf, &rl) == BW_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(send_append(&ctrl, 10u, 1u, 1u, step_b, 110u, rb, &rf, &rl) == BW_ERR_OK);
    /* Wrong index wins over invalid step fields and over capacity. */
    BW_TEST_ASSERT(send_append(&ctrl, 11u, 0u, 1u, bad_step, 110u, rb, &rf, &rl) == BW_ERR_SEQUENCE_CHUNK);
    BW_TEST_ASSERT(send_append(&ctrl, 12u, 128u, 1u, step_b, 110u, rb, &rf, &rl) == BW_ERR_SEQUENCE_CHUNK);

    /* Unsupported count / payload length errors leave staging at 2. */
    uint8_t short_append[3] = {BW_OP_SEQ_APPEND, 2u, 0u};
    BW_TEST_ASSERT(send_payload(&ctrl, 12u, short_append, 3u, 110u, rb,
                                sizeof(rb), &rf, &rl) == BW_ERR_BAD_ARGUMENT);
    BW_TEST_ASSERT(send_simple(&ctrl, 13u, BW_OP_SEQ_STATUS, 110u, rb, &rf, &rl) == BW_ERR_OK);
    {
        const uint8_t *d = rf.payload + 2u;
        BW_TEST_ASSERT(rd_le16(d + 4) == 2u); /* staging count */
    }

    /* Failed commits: empty staging, invalid loop fields. Active A stays. */
    bw_proto_status_t st;
    bw_exec_build_status(&ctrl.exec, true, 3000u, &st);
    BW_TEST_ASSERT(st.seq_step_count == 2u);
    BW_TEST_ASSERT(st.seq_loop_mode == BW_LOOP_FOREVER);
    BW_TEST_ASSERT(send_simple(&ctrl, 14u, BW_OP_SEQ_CLEAR, 120u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 15u, BW_LOOP_ONCE, 0u, 120u, rb, &rf, &rl) == BW_ERR_SEQUENCE_INVALID);
    BW_TEST_ASSERT(send_commit(&ctrl, 16u, 3u, 0u, 120u, rb, &rf, &rl) == BW_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(send_commit(&ctrl, 17u, BW_LOOP_REPEAT, 0u, 120u, rb, &rf, &rl) == BW_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(send_commit(&ctrl, 18u, BW_LOOP_ONCE, 1u, 120u, rb, &rf, &rl) == BW_ERR_OUT_OF_RANGE);
    bw_exec_build_status(&ctrl.exec, true, 3000u, &after);
    BW_TEST_ASSERT(after.seq_step_count == 2u);
    BW_TEST_ASSERT(after.seq_loop_mode == BW_LOOP_FOREVER);
    BW_TEST_ASSERT(memcmp(&before.motors, &after.motors, sizeof(before.motors)) == 0);

    /* Commit while SEQUENCE -> INVALID_STATE; playback continues old table. */
    BW_TEST_ASSERT(send_simple(&ctrl, 19u, BW_OP_SEQ_START, 130u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_simple(&ctrl, 20u, BW_OP_SEQ_APPEND, 130u, rb, &rf, &rl) == BW_ERR_BAD_ARGUMENT); /* wrong length */
    BW_TEST_ASSERT(send_append(&ctrl, 21u, 0u, 1u, step_b, 130u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 22u, BW_LOOP_ONCE, 0u, 130u, rb, &rf, &rl) == BW_ERR_INVALID_STATE);
    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    /* A step 0 lasts 100 ms = 1600 samples. */
    for (unsigned i = 0u; i < 10u; i++) {
        bw_control_render(&ctrl, ch, 160u);
    }
    bw_sequencer_status_t sq;
    bw_sequencer_status(&ctrl.exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.current_step == 1u);
    BW_TEST_ASSERT(sq.active_step_count == 2u);
    BW_TEST_ASSERT(sq.staging_step_count == 1u);
    BW_TEST_ASSERT(sq.loop_mode == BW_SEQ_LOOP_FOREVER);
    BW_TEST_ASSERT(peak_abs(&g_ch[0][0], 160u) > 100u);

    /* Stop, then a valid commit atomically replaces active with staging B. */
    BW_TEST_ASSERT(send_simple(&ctrl, 23u, BW_OP_SEQ_STOP, 140u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 24u, BW_LOOP_ONCE, 0u, 140u, rb, &rf, &rl) == BW_ERR_OK);
    bw_exec_build_status(&ctrl.exec, true, 3000u, &after);
    BW_TEST_ASSERT(after.seq_step_count == 1u);
    BW_TEST_ASSERT(after.seq_loop_mode == BW_LOOP_ONCE);
    BW_TEST_ASSERT(after.seq_loop_count == 0u);
    BW_TEST_ASSERT(after.seq_current_step == 0xFFFFu);
    BW_TEST_ASSERT(send_simple(&ctrl, 25u, BW_OP_SEQ_STATUS, 140u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(rd_le16(rf.payload + 2u + 4u) == 0u); /* staging cleared */
    BW_TEST_ASSERT(rd_le16(rf.payload + 2u + 6u) == 1u);

    /* Fill staging to 128; a matching start_index that overflows capacity is
     * rejected with ERR_SEQUENCE_TOO_LARGE and leaves active/staging intact. */
    uint8_t batch[BW_MAX_STEPS_PER_APPEND][BW_PROTO_STEP_LEN];
    for (uint8_t i = 0u; i < BW_MAX_STEPS_PER_APPEND; i++) {
        memcpy(batch[i], step_b[0], BW_PROTO_STEP_LEN);
    }
    for (uint16_t base = 0u; base < BW_MAX_SEQUENCE_STEPS;
         base = (uint16_t)(base + BW_MAX_STEPS_PER_APPEND)) {
        BW_TEST_ASSERT(send_append(&ctrl, (uint16_t)(40u + base), (uint8_t)base,
                                   BW_MAX_STEPS_PER_APPEND, batch, 150u, rb,
                                   &rf, &rl) == BW_ERR_OK);
    }
    BW_TEST_ASSERT(send_append(&ctrl, 200u, 128u, 1u, step_b, 150u, rb, &rf,
                               &rl) == BW_ERR_SEQUENCE_TOO_LARGE);
    bw_exec_build_status(&ctrl.exec, true, 3000u, &after);
    BW_TEST_ASSERT(after.seq_step_count == 1u);
    BW_TEST_ASSERT(send_simple(&ctrl, 201u, BW_OP_SEQ_STATUS, 150u, rb, &rf,
                               &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(rd_le16(rf.payload + 2u + 4u) == 128u);
    BW_TEST_ASSERT(rd_le16(rf.payload + 2u + 6u) == 1u);

    BW_TEST_PASS("append chunk errors and atomic commit semantics");
}

static void test_sequence_chunk_transport_errors(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);
    uint8_t rb[BW_MAX_FRAME_LEN];
    bw_proto_frame_t rf;
    uint16_t rl = 0u;

    uint8_t step_a[1][BW_PROTO_STEP_LEN];
    make_step_wire(step_a[0], 100u, motor_wire(BW_WAVE_SINE, 200u, 10u, 0u, 20u),
                   motor_off(20u), motor_off(20u));
    BW_TEST_ASSERT(send_simple(&ctrl, 1u, BW_OP_SEQ_CLEAR, 10u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_append(&ctrl, 2u, 0u, 1u, step_a, 10u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 3u, BW_LOOP_FOREVER, 0u, 10u, rb, &rf, &rl) == BW_ERR_OK);

    /* Build a multi-chunk SEQ_APPEND frame for a new step. */
    uint8_t step_b[1][BW_PROTO_STEP_LEN];
    make_step_wire(step_b[0], 200u, motor_wire(BW_WAVE_TRIANGLE, 250u, 6u, 0u, 50u),
                   motor_off(50u), motor_off(50u));
    uint8_t append_payload[3 + BW_PROTO_STEP_LEN];
    append_payload[0] = BW_OP_SEQ_APPEND;
    append_payload[1] = 0u;
    append_payload[2] = 1u;
    memcpy(append_payload + 3, step_b[0], BW_PROTO_STEP_LEN);
    uint8_t frame[BW_MAX_FRAME_LEN];
    uint16_t frame_len = 0u;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 40u,
                                         append_payload, sizeof(append_payload),
                                         frame, (uint16_t)sizeof(frame), &frame_len));
    BW_TEST_ASSERT(bw_proto_chunk_count(frame_len) >= 2u);
    uint8_t chunks[8][BW_ATT_SAFE_PAYLOAD];
    uint16_t chunk_lens[8];
    uint16_t nchunks = bw_proto_chunk_count(frame_len);
    BW_TEST_ASSERT(nchunks >= 2u && nchunks <= 8u);
    for (uint16_t i = 0u; i < nchunks; i++) {
        BW_TEST_ASSERT(bw_proto_make_chunk(frame, frame_len, i, chunks[i],
                                           &chunk_lens[i]));
    }

    bw_proto_reassembler_t reasm;
    bw_proto_reassembler_reset(&reasm);
    uint8_t out[BW_MAX_FRAME_LEN];
    uint16_t out_len = 0u;
    bw_proto_feed_result_t fr = bw_proto_reassembler_feed(
        &reasm, chunks[0], chunk_lens[0], 100u, out, (uint16_t)sizeof(out),
        &out_len);
    BW_TEST_ASSERT(fr.status == BW_PROTO_FEED_NEED_MORE);
    {
        bw_sequencer_status_t sq;
        bw_sequencer_status(&ctrl.exec.sequencer, &sq);
        BW_TEST_ASSERT(sq.staging_step_count == 0u);
        BW_TEST_ASSERT(sq.active_step_count == 1u);
    }

    /* Out-of-order chunk: ERR_CHUNK_ORDER response, no frame applied. */
    fr = bw_proto_reassembler_feed(&reasm, chunks[nchunks - 1u],
                                   chunk_lens[nchunks - 1u], 105u, out,
                                   (uint16_t)sizeof(out), &out_len);
    BW_TEST_ASSERT(fr.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(fr.error_code == BW_ERR_CHUNK_ORDER);
    BW_TEST_ASSERT(fr.has_seq && fr.seq == 40u);
    BW_TEST_ASSERT(fr.has_opcode && fr.opcode == BW_OP_SEQ_APPEND);
    uint8_t eresp[BW_MAX_FRAME_LEN];
    size_t eresp_len = 0u;
    BW_TEST_ASSERT(bw_control_process_chunk_error(
                       &ctrl, fr.error_code, fr.has_seq, fr.seq,
                       fr.has_opcode, fr.opcode, eresp, sizeof(eresp),
                       &eresp_len) == (uint8_t)BW_ERR_OK);
    bw_proto_frame_t ef;
    bw_proto_frame_error_t eferr;
    BW_TEST_ASSERT(bw_proto_decode_frame(eresp, (uint16_t)eresp_len, &ef, &eferr));
    BW_TEST_ASSERT(ef.seq == 40u && ef.payload[0] == BW_OP_SEQ_APPEND &&
                   ef.payload[1] == BW_ERR_CHUNK_ORDER);
    {
        bw_sequencer_status_t sq;
        bw_sequencer_status(&ctrl.exec.sequencer, &sq);
        BW_TEST_ASSERT(sq.staging_step_count == 0u);
        BW_TEST_ASSERT(sq.active_step_count == 1u);
    }

    /* Corrupt CRC frame delivered complete: ERR_BAD_FRAME, state unchanged. */
    uint8_t bad_frame[BW_MAX_FRAME_LEN];
    memcpy(bad_frame, frame, frame_len);
    bad_frame[frame_len - 1u] ^= 0xFFu;
    bw_proto_reassembler_reset(&reasm);
    for (uint16_t i = 0u; i < nchunks; i++) {
        uint8_t cbuf[BW_ATT_SAFE_PAYLOAD];
        uint16_t clen = 0u;
        BW_TEST_ASSERT(bw_proto_make_chunk(bad_frame, frame_len, i, cbuf, &clen));
        fr = bw_proto_reassembler_feed(&reasm, cbuf, clen, 200u + i, out,
                                       (uint16_t)sizeof(out), &out_len);
        if (i + 1u < nchunks) {
            BW_TEST_ASSERT(fr.status == BW_PROTO_FEED_NEED_MORE);
        } else {
            BW_TEST_ASSERT(fr.status == BW_PROTO_FEED_COMPLETE);
        }
    }
    size_t rlen = 0u;
    BW_TEST_ASSERT(bw_control_process_frame(&ctrl, out, out_len, 210u, rb,
                                            sizeof(rb), &rlen) == (uint8_t)BW_ERR_OK);
    BW_TEST_ASSERT(bw_proto_decode_frame(rb, (uint16_t)rlen, &rf, &eferr));
    BW_TEST_ASSERT(rf.seq == 40u && rf.payload[0] == BW_OP_SEQ_APPEND &&
                   rf.payload[1] == BW_ERR_BAD_FRAME);
    {
        bw_sequencer_status_t sq;
        bw_sequencer_status(&ctrl.exec.sequencer, &sq);
        BW_TEST_ASSERT(sq.staging_step_count == 0u);
        BW_TEST_ASSERT(sq.active_step_count == 1u);
    }

    /* Valid chunked reassembly is applied and staging changes only. */
    bw_proto_reassembler_reset(&reasm);
    for (uint16_t i = 0u; i < nchunks; i++) {
        fr = bw_proto_reassembler_feed(&reasm, chunks[i], chunk_lens[i],
                                       300u + i, out, (uint16_t)sizeof(out),
                                       &out_len);
        if (i + 1u < nchunks) {
            BW_TEST_ASSERT(fr.status == BW_PROTO_FEED_NEED_MORE);
        } else {
            BW_TEST_ASSERT(fr.status == BW_PROTO_FEED_COMPLETE);
        }
    }
    BW_TEST_ASSERT(bw_control_process_frame(&ctrl, out, out_len, 310u, rb,
                                            sizeof(rb), &rlen) == (uint8_t)BW_ERR_OK);
    BW_TEST_ASSERT(bw_proto_decode_frame(rb, (uint16_t)rlen, &rf, &eferr));
    BW_TEST_ASSERT(rf.payload[0] == BW_OP_SEQ_APPEND && rf.payload[1] == BW_ERR_OK);
    {
        bw_sequencer_status_t sq;
        bw_sequencer_status(&ctrl.exec.sequencer, &sq);
        BW_TEST_ASSERT(sq.staging_step_count == 1u);
        BW_TEST_ASSERT(sq.active_step_count == 1u);
        BW_TEST_ASSERT(sq.loop_mode == BW_SEQ_LOOP_FOREVER);
    }

    BW_TEST_PASS("chunked sequence upload error paths preserve active table");
}

static void test_sequence_notifications_and_lease_exemption(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);
    uint8_t rb[BW_MAX_FRAME_LEN];
    bw_proto_frame_t rf;
    uint16_t rl = 0u;
    uint8_t notify[BW_MAX_FRAME_LEN];
    size_t notify_len = 0u;

    uint8_t step[1][BW_PROTO_STEP_LEN];
    make_step_wire(step[0], 100u, motor_wire(BW_WAVE_SINE, 200u, 10u, 0u, 20u),
                   motor_off(20u), motor_off(20u));
    BW_TEST_ASSERT(send_simple(&ctrl, 1u, BW_OP_SEQ_CLEAR, 1000u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_append(&ctrl, 2u, 0u, 1u, step, 1000u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 3u, BW_LOOP_FOREVER, 0u, 1000u, rb, &rf, &rl) == BW_ERR_OK);
    /* Drain the coalesced command status; CTest time starts at 1000 ms. */
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1000u, notify, sizeof(notify), &notify_len));
    BW_TEST_ASSERT(decode_status_notification(notify, notify_len, &rf));
    BW_TEST_ASSERT(rf.seq == 0u);
    {
        const uint8_t *st = rf.payload + 1u;
        BW_TEST_ASSERT(st[0] == BW_MODE_IDLE);
        BW_TEST_ASSERT(st[5] == BW_LOOP_FOREVER);
        BW_TEST_ASSERT(rd_le16(st + 8) == 1u);
        BW_TEST_ASSERT(rd_le16(st + 10) == 0xFFFFu);
    }

    BW_TEST_ASSERT(send_simple(&ctrl, 4u, BW_OP_SEQ_START, 1100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1100u, notify, sizeof(notify), &notify_len));
    BW_TEST_ASSERT(decode_status_notification(notify, notify_len, &rf));
    BW_TEST_ASSERT(rf.seq == 1u);
    {
        const uint8_t *st = rf.payload + 1u;
        BW_TEST_ASSERT(st[0] == BW_MODE_SEQUENCE);
        BW_TEST_ASSERT(st[1] == (BW_STATUS_FLAG_RUN_LATCH | BW_STATUS_FLAG_LEASE_ACTIVE));
        BW_TEST_ASSERT(st[5] == BW_LOOP_FOREVER);
        BW_TEST_ASSERT(rd_le16(st + 8) == 1u);
        BW_TEST_ASSERT(rd_le16(st + 10) == 0u);
        BW_TEST_ASSERT(rd_le32(st + 12) == 0u);
        BW_TEST_ASSERT(rd_le16(st + 16) == 3000u);
    }

    /* Render one 100 ms step (1600 samples) in 10 ms blocks: wraps once. */
    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    for (unsigned i = 0u; i < 10u; i++) {
        bw_control_render(&ctrl, ch, 160u);
    }
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1599u, notify, sizeof(notify), &notify_len) == false);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1600u, notify, sizeof(notify), &notify_len));
    BW_TEST_ASSERT(decode_status_notification(notify, notify_len, &rf));
    BW_TEST_ASSERT(rf.seq == 2u);
    {
        const uint8_t *st = rf.payload + 1u;
        BW_TEST_ASSERT(st[0] == BW_MODE_SEQUENCE);
        BW_TEST_ASSERT(rd_le32(st + 12) == 1u);
        BW_TEST_ASSERT(rd_le16(st + 10) == 0u);
    }
    /* Progress throttled to 500 ms: no notification at 1700/2099, yes at 2100. */
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1700u, notify, sizeof(notify), &notify_len) == false);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 2099u, notify, sizeof(notify), &notify_len) == false);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 2100u, notify, sizeof(notify), &notify_len));
    BW_TEST_ASSERT(decode_status_notification(notify, notify_len, &rf));
    BW_TEST_ASSERT(rf.seq == 3u);

    /* Lease expiry while SEQUENCE: no silence, playback continues, status
     * reports lease inactive. Lease was last refreshed at 1100 -> 4100. */
    bw_control_tick(&ctrl, 4099u);
    BW_TEST_ASSERT(ctrl.lease_active);
    bw_control_tick(&ctrl, 4100u);
    BW_TEST_ASSERT(!ctrl.lease_active);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_SEQUENCE);
    for (unsigned i = 0u; i < 10u; i++) {
        bw_control_render(&ctrl, ch, 160u);
    }
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_SEQUENCE);
    bw_sequencer_status_t sq;
    bw_sequencer_status(&ctrl.exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.loops_completed == 2u);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 4100u, notify, sizeof(notify), &notify_len));
    BW_TEST_ASSERT(decode_status_notification(notify, notify_len, &rf));
    {
        const uint8_t *st = rf.payload + 1u;
        BW_TEST_ASSERT(st[0] == BW_MODE_SEQUENCE);
        BW_TEST_ASSERT(st[1] == BW_STATUS_FLAG_RUN_LATCH);
        BW_TEST_ASSERT(rd_le16(st + 16) == 0u);
        BW_TEST_ASSERT(rd_le32(st + 12) == 2u);
    }

    /* Disconnect while SEQUENCE: playback continues and loops. */
    bw_control_disconnect(&ctrl, 4200u);
    BW_TEST_ASSERT(!ctrl.connected);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_SEQUENCE);
    for (unsigned i = 0u; i < 10u; i++) {
        bw_control_render(&ctrl, ch, 160u);
    }
    bw_sequencer_status(&ctrl.exec.sequencer, &sq);
    BW_TEST_ASSERT(sq.state == BW_SEQ_STATE_PLAYING);
    BW_TEST_ASSERT(sq.loops_completed == 3u);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 4300u, notify, sizeof(notify), &notify_len) == false);

    /* Reconnect: sequence is still playing, status reports it; GET_STATUS
     * returns mode=SEQUENCE with preserved step/loop counts. */
    bw_control_connect(&ctrl, 5000u);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_SEQUENCE);
    bw_control_set_notifications(&ctrl, true);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 5000u, notify, sizeof(notify), &notify_len));
    BW_TEST_ASSERT(decode_status_notification(notify, notify_len, &rf));
    BW_TEST_ASSERT(rf.seq == 5u);
    {
        const uint8_t *st = rf.payload + 1u;
        BW_TEST_ASSERT(st[0] == BW_MODE_SEQUENCE);
        BW_TEST_ASSERT(rd_le32(st + 12) == 3u);
        BW_TEST_ASSERT(rd_le16(st + 16) == 3000u);
    }
    BW_TEST_ASSERT(send_simple(&ctrl, 5u, BW_OP_GET_STATUS, 5000u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(rf.payload[0] == BW_OP_GET_STATUS && rf.payload[1] == BW_ERR_OK);
    BW_TEST_ASSERT(rf.payload_len == 2u + BW_PROTO_STATUS_LEN);
    {
        const uint8_t *st = rf.payload + 2u;
        BW_TEST_ASSERT(st[0] == BW_MODE_SEQUENCE);
        BW_TEST_ASSERT(st[5] == BW_LOOP_FOREVER);
        BW_TEST_ASSERT(rd_le16(st + 8) == 1u);
        BW_TEST_ASSERT(rd_le16(st + 10) == 0u);
    }

    /* Later live preemption command refreshes the lease and leaves SEQUENCE. */
    BW_TEST_ASSERT(send_set_run(&ctrl, 6u, 1u, 50u, 5100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);
    bw_control_tick(&ctrl, 8100u);
    BW_TEST_ASSERT(!ctrl.lease_active);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_IDLE);

    BW_TEST_PASS("sequence notification throttling, lease exemption and reconnect");
}

static void test_sequence_natural_end_notification(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);
    uint8_t rb[BW_MAX_FRAME_LEN];
    bw_proto_frame_t rf;
    uint16_t rl = 0u;
    uint8_t notify[BW_MAX_FRAME_LEN];
    size_t notify_len = 0u;
    uint8_t step[1][BW_PROTO_STEP_LEN];
    make_step_wire(step[0], 10u, motor_wire(BW_WAVE_SINE, 200u, 10u, 0u, 20u),
                   motor_off(20u), motor_off(20u));
    BW_TEST_ASSERT(send_simple(&ctrl, 1u, BW_OP_SEQ_CLEAR, 100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_append(&ctrl, 2u, 0u, 1u, step, 100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 3u, BW_LOOP_ONCE, 0u, 100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_simple(&ctrl, 4u, BW_OP_SEQ_START, 100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 100u, notify, sizeof(notify), &notify_len));
    BW_TEST_ASSERT(decode_status_notification(notify, notify_len, &rf));
    BW_TEST_ASSERT(rf.payload[1] == BW_MODE_SEQUENCE);

    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    for (unsigned i = 0u; i < 40u; i++) {
        bw_control_render(&ctrl, ch, 160u); /* 6400 samples > 160 step + fade */
    }
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(ctrl.status_dirty);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 200u, notify, sizeof(notify), &notify_len));
    BW_TEST_ASSERT(decode_status_notification(notify, notify_len, &rf));
    {
        const uint8_t *st = rf.payload + 1u;
        BW_TEST_ASSERT(st[0] == BW_MODE_IDLE);
        BW_TEST_ASSERT(rd_le16(st + 8) == 1u);   /* active table preserved */
        BW_TEST_ASSERT(rd_le16(st + 10) == 0xFFFFu);
        BW_TEST_ASSERT(rd_le32(st + 12) == 1u);
    }
    BW_TEST_ASSERT(all_zero(&g_ch[0][0], 160u));

    BW_TEST_PASS("natural sequence end transitions to IDLE and notifies");
}

static void test_sequence_preemption_transitions(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);
    uint8_t rb[BW_MAX_FRAME_LEN];
    bw_proto_frame_t rf;
    uint16_t rl = 0u;

    uint8_t step[1][BW_PROTO_STEP_LEN];
    make_step_wire(step[0], 1000u,
                   motor_wire(BW_WAVE_SINE, 400u, 10u, 0u, 20u),
                   motor_wire(BW_WAVE_TRIANGLE, 250u, 8u, 0u, 20u),
                   motor_off(20u));
    BW_TEST_ASSERT(send_simple(&ctrl, 1u, BW_OP_SEQ_CLEAR, 100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_append(&ctrl, 2u, 0u, 1u, step, 100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_commit(&ctrl, 3u, BW_LOOP_FOREVER, 0u, 100u, rb, &rf, &rl) == BW_ERR_OK);

    /* Live targets before sequence. */
    BW_TEST_ASSERT(send_set_motor(&ctrl, 4u, 1u,
                                  motor_wire(BW_WAVE_SINE, 200u, 20u, 90u, 50u),
                                  100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(send_set_motor(&ctrl, 5u, 2u,
                                  motor_wire(BW_WAVE_TRIANGLE, 300u, 15u, 0u, 60u),
                                  100u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);

    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    for (unsigned cycle = 0u; cycle < 5u; cycle++) {
        /* Live -> sequence on each iteration. */
        BW_TEST_ASSERT(send_simple(&ctrl, 10u + cycle, BW_OP_SEQ_START, 200u,
                                   rb, &rf, &rl) == BW_ERR_OK);
        BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_SEQUENCE);
        for (unsigned i = 0u; i < 4u; i++) {
            bw_control_render(&ctrl, ch, 160u); /* 640 samples into step */
        }
        if (cycle == 0u) {
            /* Preempt via SET_MOTOR: updated motor uses command ramp,
             * others keep stored live targets; table preserved. */
            BW_TEST_ASSERT(send_set_motor(&ctrl, 20u, 1u,
                                          motor_wire(BW_WAVE_SINE, 220u, 18u, 0u, 100u),
                                          300u, rb, &rf, &rl) == BW_ERR_OK);
            BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);
            bw_proto_status_t st;
            bw_exec_build_status(&ctrl.exec, true, 3000u, &st);
            BW_TEST_ASSERT(st.motors[0].frequency_hz == 220u);
            BW_TEST_ASSERT(st.motors[0].ramp_ms == 100u);
            BW_TEST_ASSERT(st.motors[1].frequency_hz == 300u);
            BW_TEST_ASSERT(st.seq_step_count == 1u);
            BW_TEST_ASSERT(st.seq_loop_mode == BW_LOOP_FOREVER);
            BW_TEST_ASSERT(st.seq_current_step == 0xFFFFu);
        } else if (cycle == 1u) {
            BW_TEST_ASSERT(send_set_global(&ctrl, 21u, 80u, 0u, 100u, 300u,
                                           rb, &rf, &rl) == BW_ERR_OK);
            BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);
            bw_proto_status_t st;
            bw_exec_build_status(&ctrl.exec, true, 3000u, &st);
            BW_TEST_ASSERT(st.master_amplitude_pct == 80u);
            BW_TEST_ASSERT(st.seq_step_count == 1u);
        } else if (cycle == 2u) {
            BW_TEST_ASSERT(send_set_run(&ctrl, 22u, 1u, 100u, 300u, rb, &rf,
                                        &rl) == BW_ERR_OK);
            BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);
        } else if (cycle == 3u) {
            BW_TEST_ASSERT(send_set_run(&ctrl, 23u, 0u, 100u, 300u, rb, &rf,
                                        &rl) == BW_ERR_OK);
            BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_STOPPED);
            bw_proto_status_t st;
            bw_exec_build_status(&ctrl.exec, true, 3000u, &st);
            BW_TEST_ASSERT((st.flags & BW_STATUS_FLAG_RUN_LATCH) == 0u);
            BW_TEST_ASSERT(st.seq_step_count == 1u);
        } else {
            BW_TEST_ASSERT(send_all_stop(&ctrl, 24u, 200u, 300u, rb, &rf,
                                         &rl) == BW_ERR_OK);
            BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_STOPPED);
        }
        bw_sequencer_status_t sq;
        bw_sequencer_status(&ctrl.exec.sequencer, &sq);
        BW_TEST_ASSERT(sq.state != BW_SEQ_STATE_PLAYING);
        BW_TEST_ASSERT(sq.active_step_count == 1u);
        BW_TEST_ASSERT(sq.loop_mode == BW_SEQ_LOOP_FOREVER);
        const bw_motor_params_t *m0 =
            bw_synth_motor_params(&ctrl.exec.synth, 0u);
        BW_TEST_ASSERT(m0 != NULL);
        BW_TEST_ASSERT(m0->waveform != BW_WAVEFORM_OFF);
    }

    /* From SEQUENCE, SEQ_STOP returns to IDLE and preserves table. */
    BW_TEST_ASSERT(send_simple(&ctrl, 30u, BW_OP_SEQ_START, 400u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_SEQUENCE);
    BW_TEST_ASSERT(send_simple(&ctrl, 31u, BW_OP_SEQ_STOP, 400u, rb, &rf, &rl) == BW_ERR_OK);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_IDLE);
    bw_proto_status_t st;
    bw_exec_build_status(&ctrl.exec, true, 3000u, &st);
    BW_TEST_ASSERT((st.flags & BW_STATUS_FLAG_RUN_LATCH) != 0u);
    BW_TEST_ASSERT(st.seq_step_count == 1u);
    BW_TEST_ASSERT(st.seq_current_step == 0xFFFFu);

    BW_TEST_PASS("live/sequence preemption transitions match protocol");
}

static void test_pattern_dispatch_and_notifications(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);
    ctrl.last_status_ms = 0u;

    /* F24 SET_PATTERN single command: response, lease refresh, status notify. */
    send_hex(&ctrl,
             "01 01 18 00 1b 00 14 01 07 01 00 00 00 00 00 c8 00 00 00 88 13 "
             "00 32 00 0a 05 00 00 00 00 00 64 00 e2 cb",
             1000u, "01 02 18 00 02 00 14 00 17 23");
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);
    BW_TEST_ASSERT(bw_synth_pattern_active(&ctrl.exec.synth));
    BW_TEST_ASSERT(ctrl.lease_deadline_ms == 4000u);
    BW_TEST_ASSERT(ctrl.status_dirty);

    uint8_t notify[BW_MAX_FRAME_LEN];
    size_t notify_len = 0u;
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1000u, notify,
                                          sizeof(notify), &notify_len));
    bw_proto_frame_t nf;
    bw_proto_frame_error_t ferr;
    BW_TEST_ASSERT(bw_proto_decode_frame(notify, (uint16_t)notify_len, &nf,
                                         &ferr));
    BW_TEST_ASSERT(nf.type == BW_PROTO_FRAME_NOTIFICATION);
    BW_TEST_ASSERT(nf.payload[1] == BW_MODE_LIVE);
    BW_TEST_ASSERT((nf.payload[2] & BW_STATUS_FLAG_LEASE_ACTIVE) != 0u);
    BW_TEST_ASSERT(nf.payload[3] == 0x07u);

    /* F25 GET_PATTERN returns active pattern and normalized params. */
    send_hex(&ctrl, "01 01 19 00 01 00 16 ee e5", 1050u,
             "01 02 19 00 1e 00 16 00 01 01 01 07 01 00 00 00 00 00 c8 00 00 "
             "00 88 13 00 32 00 0a 05 00 00 00 00 00 64 00 34 93");
    BW_TEST_ASSERT(ctrl.lease_deadline_ms == 4050u);

    /* F27 invalid kind -> ERR_OUT_OF_RANGE; valid frame/length still refreshes
     * the lease, and engine state is unchanged. */
    send_hex(&ctrl,
             "01 01 1b 00 1b 00 14 09 07 01 00 00 00 00 00 c8 00 00 00 88 13 "
             "00 32 00 0a 05 00 00 00 00 00 64 00 15 7a",
             1100u, "01 02 1b 00 02 00 14 04 73 ad");
    BW_TEST_ASSERT(ctrl.lease_deadline_ms == 4100u);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);
    BW_TEST_ASSERT(bw_synth_pattern_active(&ctrl.exec.synth));

    /* Wrong payload length for a known opcode is rejected without refreshing
     * the lease or touching state. */
    uint8_t bad_payload[1] = {BW_OP_SET_PATTERN};
    uint8_t rb[BW_MAX_FRAME_LEN];
    bw_proto_frame_t rf;
    uint16_t rl = 0u;
    BW_TEST_ASSERT(send_payload(&ctrl, 28u, bad_payload, 1u, 1150u, rb,
                                sizeof(rb), &rf, &rl) == BW_ERR_BAD_ARGUMENT);
    BW_TEST_ASSERT(ctrl.lease_deadline_ms == 4100u);
    BW_TEST_ASSERT(bw_synth_pattern_active(&ctrl.exec.synth));

    /* Render pattern output through the control task path. */
    int16_t *ch[BW_SYNTH_VOICES] = {g_ch[0], g_ch[1], g_ch[2]};
    bw_control_render(&ctrl, ch, 5120u);
    BW_TEST_ASSERT(peak_abs(g_ch[0], 5120u) > 0);
    BW_TEST_ASSERT(peak_abs(g_ch[0], 5120u) <= 3277);

    /* F26 PATTERN_OFF returns IDLE and notifies mode IDLE. */
    send_hex(&ctrl, "01 01 1a 00 03 00 15 64 00 18 f1", 1200u,
             "01 02 1a 00 02 00 15 00 66 9b");
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&ctrl.exec.synth));
    BW_TEST_ASSERT(ctrl.status_dirty);
    BW_TEST_ASSERT(bw_control_poll_status(&ctrl, 1200u, notify,
                                          sizeof(notify), &notify_len));
    BW_TEST_ASSERT(bw_proto_decode_frame(notify, (uint16_t)notify_len, &nf,
                                         &ferr));
    BW_TEST_ASSERT(nf.payload[1] == BW_MODE_IDLE);

    /* F31 GET_FEATURES reports RANDOM_PATTERN support through the dispatcher. */
    send_hex(&ctrl, "01 01 1f 00 01 00 17 4a 38", 1210u,
             "01 02 1f 00 06 00 17 00 01 00 00 00 a2 c1");

    /* F29/F30 Random Sequence kind 5 dispatches, stays leased and reports the
     * unchanged config via GET_PATTERN. */
    send_hex(&ctrl,
             "01 01 1d 00 1b 00 14 05 07 0f 07 07 01 1e 02 19 01 14 05 5f 00 "
             "64 05 64 00 00 00 00 00 00 00 00 00 77 9b",
             1220u, "01 02 1d 00 02 00 14 00 16 60");
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_LIVE);
    BW_TEST_ASSERT(bw_synth_pattern_active(&ctrl.exec.synth));
    BW_TEST_ASSERT(bw_synth_pattern_is_random(&ctrl.exec.synth));
    send_hex(&ctrl, "01 01 1e 00 01 00 16 3a 82", 1230u,
             "01 02 1e 00 1e 00 16 00 01 01 05 07 0f 07 07 01 1e 02 19 01 14 "
             "05 5f 00 64 05 64 00 00 00 00 00 00 00 00 00 f6 b1");
    send_hex(&ctrl, "01 01 1a 00 03 00 15 64 00 18 f1", 1240u,
             "01 02 1a 00 02 00 15 00 66 9b");
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&ctrl.exec.synth));

    /* Disconnect while a pattern is active silences it (leased LIVE output). */
    send_hex(&ctrl,
             "01 01 18 00 1b 00 14 01 07 01 00 00 00 00 00 c8 00 00 00 88 13 "
             "00 32 00 0a 05 00 00 00 00 00 64 00 e2 cb",
             1300u, "01 02 18 00 02 00 14 00 17 23");
    BW_TEST_ASSERT(bw_synth_pattern_active(&ctrl.exec.synth));
    bw_control_disconnect(&ctrl, 1400u);
    BW_TEST_ASSERT(ctrl.exec.mode == BW_MODE_IDLE);
    BW_TEST_ASSERT(!bw_synth_pattern_active(&ctrl.exec.synth));
    bw_control_render(&ctrl, ch, 5120u);
    BW_TEST_ASSERT(all_zero(&g_ch[0][5120u - 320u], 320u));

    BW_TEST_PASS("pattern dispatcher, notifications, lease and disconnect");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"control_fixture_matrix", test_fixture_matrix},
    {"control_preset_and_errors", test_preset_and_errors},
    {"control_preset_offload_render_path", test_preset_offload_render_path},
    {"control_boot_autoplay_no_ble", test_boot_autoplay_no_ble},
    {"control_sequence_command_fixtures", test_sequence_command_fixtures},
    {"control_sequence_upload_errors_and_atomic_commit",
     test_sequence_upload_errors_and_atomic_commit},
    {"control_sequence_chunk_transport_errors",
     test_sequence_chunk_transport_errors},
    {"control_sequence_notifications_and_lease_exemption",
     test_sequence_notifications_and_lease_exemption},
    {"control_sequence_natural_end_notification",
     test_sequence_natural_end_notification},
    {"control_sequence_preemption_transitions",
     test_sequence_preemption_transitions},
    {"control_pattern_dispatch_and_notifications",
     test_pattern_dispatch_and_notifications},
    {"control_lease_and_throttle", test_lease_and_status_throttle},
    {"control_sync_link_epoch", test_sync_link_epoch},
    {"control_no_dynamic_allocation", test_no_dynamic_allocation},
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
