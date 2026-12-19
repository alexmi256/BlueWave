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

static bool all_zero(const int16_t *samples, size_t count)
{
    for (size_t i = 0; i < count; i++) {
        if (samples[i] != 0) {
            return false;
        }
    }
    return true;
}

static void test_fixture_matrix(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);

    send_hex(&ctrl, "01 01 01 00 01 00 01 4f 81", 123456u,
             "01 02 01 00 06 00 01 00 40 e2 01 00 ed 1e");
    send_hex(&ctrl, "01 01 02 00 01 00 02 fe 5f", 123456u,
             "01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61 76 65 "
             "00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00 e8 03 14 00 "
             "88 13 80 00 10 18 b8 0b 2c 01 8a 5e");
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

static void test_deferred_and_errors(void)
{
    bw_control_t ctrl;
    init_connected(&ctrl);

    bw_proto_status_t before;
    bw_proto_status_t after;
    bw_exec_build_status(&ctrl.exec, true, 3000u, &before);
    uint8_t before_bytes[BW_PROTO_STATUS_LEN];
    uint8_t after_bytes[BW_PROTO_STATUS_LEN];
    BW_TEST_ASSERT(bw_proto_encode_status(&before, before_bytes));

    const char *deferred[] = {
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
    for (size_t i = 0; i < sizeof(deferred) / sizeof(deferred[0]); i++) {
        uint8_t req[BW_MAX_FRAME_LEN];
        size_t req_len = hex_to_bytes(deferred[i], req, sizeof(req));
        uint8_t resp[BW_MAX_FRAME_LEN];
        size_t resp_len = 0;
        BW_TEST_ASSERT(bw_control_process_frame(&ctrl, req, req_len, 100u,
                                                resp, sizeof(resp),
                                                &resp_len) ==
                       (uint8_t)BW_ERR_OK);
        bw_proto_frame_t rf;
        bw_proto_frame_error_t ferr;
        BW_TEST_ASSERT(bw_proto_decode_frame(resp, (uint16_t)resp_len, &rf,
                                             &ferr));
        BW_TEST_ASSERT(rf.type == BW_PROTO_FRAME_RESPONSE);
        BW_TEST_ASSERT(rf.payload[1] == BW_ERR_NOT_READY);
        bw_exec_build_status(&ctrl.exec, true, 3000u, &after);
        BW_TEST_ASSERT(bw_proto_encode_status(&after, after_bytes));
        BW_TEST_ASSERT(memcmp(before_bytes, after_bytes,
                              sizeof(before_bytes)) == 0);
    }
    uint8_t notify[BW_MAX_FRAME_LEN];
    size_t notify_len = 0;
    BW_TEST_ASSERT(!bw_control_poll_status(&ctrl, 500u, notify,
                                           sizeof(notify), &notify_len));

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

    BW_TEST_PASS("deferred/error responses and lease-refresh classification");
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
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif
    BW_TEST_PASS("control path performs no dynamic allocation");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"control_fixture_matrix", test_fixture_matrix},
    {"control_deferred_and_errors", test_deferred_and_errors},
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
