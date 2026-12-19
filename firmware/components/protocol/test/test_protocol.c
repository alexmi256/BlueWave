#include "bw_test.h"
#include "protocol.h"
#include "safety_limits.h"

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

static uint16_t read_le16(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static bw_proto_motor_params_t motor_params(uint8_t waveform, uint16_t freq,
                                            uint8_t amp, uint16_t phase,
                                            uint16_t ramp)
{
    bw_proto_motor_params_t p = {
        .waveform = waveform,
        .frequency_hz = freq,
        .amplitude_pct = amp,
        .phase_deg = phase,
        .ramp_ms = ramp,
    };
    return p;
}

static bw_proto_device_info_t fixture_device_info(void)
{
    bw_proto_device_info_t info;
    memset(&info, 0, sizeof(info));
    info.protocol_version = 1;
    info.fw_major = 0;
    info.fw_minor = 1;
    info.fw_patch = 0;
    memcpy(info.name, "BlueWave", 8);
    info.sample_rate_hz = 16000u;
    info.active_mask = 0x07;
    info.max_amplitude_pct = 10;
    info.min_frequency_hz = 20;
    info.max_frequency_hz = 1000;
    info.min_ramp_ms = 20;
    info.max_ramp_ms = 5000;
    info.max_sequence_steps = 128;
    info.max_presets = 16;
    info.max_preset_name_len = 24;
    info.lease_timeout_ms = 3000;
    info.silence_ramp_ms = 300;
    return info;
}

static bw_proto_status_t fixture_status_boot(void)
{
    bw_proto_status_t s;
    memset(&s, 0, sizeof(s));
    s.mode = BW_MODE_IDLE;
    s.flags = BW_STATUS_FLAG_RUN_LATCH | BW_STATUS_FLAG_LEASE_ACTIVE;
    s.active_mask = 0x07;
    s.master_amplitude_pct = 100;
    s.error_code = BW_ERR_OK;
    s.seq_loop_mode = BW_LOOP_ONCE;
    s.seq_current_step = 0xFFFF;
    s.lease_remaining_ms = 3000;
    for (uint8_t i = 0; i < BW_PROTO_MOTOR_COUNT; i++) {
        s.motors[i] = bw_proto_default_motor_params();
    }
    return s;
}

static bool decode_fixture_command(const char *hex, bw_proto_frame_t *frame,
                                   bw_proto_command_t *cmd, uint8_t *error)
{
    uint8_t raw[BW_MAX_FRAME_LEN];
    size_t len = hex_to_bytes(hex, raw, sizeof(raw));
    bw_proto_frame_error_t ferr;
    if (!bw_proto_decode_command_frame(raw, (uint16_t)len, frame, &ferr)) {
        *error = ferr.error_code;
        return false;
    }
    if (!bw_proto_command_length_ok(frame->payload, frame->payload_len,
                                    error)) {
        return false;
    }
    return bw_proto_decode_command(frame->payload, frame->payload_len, cmd,
                                   error);
}

static void test_crc_and_frames(void)
{
    const uint8_t check[] = "123456789";
    BW_TEST_ASSERT(bw_proto_crc16(check, 9u) == 0x29B1u);

    uint8_t frame[BW_MAX_FRAME_LEN];
    uint16_t frame_len = 0;
    const uint8_t ping_payload[] = {BW_OP_PING};
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 1u,
                                         ping_payload, 1u, frame,
                                         sizeof(frame), &frame_len));
    assert_bytes_hex(frame, frame_len, "01 01 01 00 01 00 01 4f 81");

    bw_proto_frame_t decoded;
    bw_proto_frame_error_t ferr;
    BW_TEST_ASSERT(bw_proto_decode_command_frame(frame, frame_len, &decoded,
                                                 &ferr));
    BW_TEST_ASSERT(decoded.type == BW_PROTO_FRAME_COMMAND);
    BW_TEST_ASSERT(decoded.seq == 1u);
    BW_TEST_ASSERT(decoded.payload_len == 1u);
    BW_TEST_ASSERT(decoded.payload[0] == BW_OP_PING);

    uint8_t resp[BW_MAX_FRAME_LEN];
    uint16_t resp_len = 0;
    const uint8_t uptime[] = {0x40, 0xe2, 0x01, 0x00};
    BW_TEST_ASSERT(bw_proto_encode_response(1u, BW_OP_PING, BW_ERR_OK,
                                            uptime, sizeof(uptime), resp,
                                            sizeof(resp), &resp_len));
    assert_bytes_hex(resp, resp_len,
                     "01 02 01 00 06 00 01 00 40 e2 01 00 ed 1e");

    bw_proto_device_info_t info = fixture_device_info();
    uint8_t info_bytes[BW_PROTO_DEVICE_INFO_LEN];
    BW_TEST_ASSERT(bw_proto_encode_device_info(&info, info_bytes));
    assert_bytes_hex(
        info_bytes, sizeof(info_bytes),
        "01 00 01 00 42 6c 75 65 57 61 76 65 00 00 00 00 00 00 00 00 "
        "80 3e 00 00 07 0a 14 00 e8 03 14 00 88 13 80 00 10 18 b8 0b "
        "2c 01");
    BW_TEST_ASSERT(bw_proto_encode_response(
        2u, BW_OP_INFO, BW_ERR_OK, info_bytes, sizeof(info_bytes), resp,
        sizeof(resp), &resp_len));
    assert_bytes_hex(
        resp, resp_len,
        "01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61 76 65 "
        "00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00 e8 03 14 00 "
        "88 13 80 00 10 18 b8 0b 2c 01 8a 5e");

    bw_proto_status_t status = fixture_status_boot();
    uint8_t status_bytes[BW_PROTO_STATUS_LEN];
    BW_TEST_ASSERT(bw_proto_encode_status(&status, status_bytes));
    assert_bytes_hex(
        status_bytes, sizeof(status_bytes),
        "00 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 "
        "00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 "
        "00 00 32 00");
    BW_TEST_ASSERT(bw_proto_encode_response(
        3u, BW_OP_GET_STATUS, BW_ERR_OK, status_bytes, sizeof(status_bytes),
        resp, sizeof(resp), &resp_len));
    assert_bytes_hex(
        resp, resp_len,
        "01 02 03 00 2e 00 03 00 00 09 07 64 00 00 00 00 00 00 ff ff "
        "00 00 00 00 b8 0b 00 00 00 c8 00 00 00 00 32 00 00 c8 00 00 "
        "00 00 32 00 00 c8 00 00 00 00 32 00 79 69");

    BW_TEST_ASSERT(bw_proto_encode_response(4u, BW_OP_SET_MOTOR, BW_ERR_OK,
                                            NULL, 0u, resp, sizeof(resp),
                                            &resp_len));
    assert_bytes_hex(resp, resp_len, "01 02 04 00 02 00 10 00 b4 fe");

    /* Bad CRC (fixture F19): rejected with seq/opcode echo. */
    uint8_t raw[BW_MAX_FRAME_LEN];
    size_t raw_len = hex_to_bytes(
        "01 01 13 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 de eb", raw,
        sizeof(raw));
    BW_TEST_ASSERT(!bw_proto_decode_command_frame(raw, (uint16_t)raw_len,
                                                  &decoded, &ferr));
    BW_TEST_ASSERT(ferr.error_code == BW_ERR_BAD_FRAME);
    BW_TEST_ASSERT(ferr.has_seq && ferr.seq == 19u);
    BW_TEST_ASSERT(ferr.has_opcode && ferr.opcode == 0x10u);
    BW_TEST_ASSERT(bw_proto_encode_response(ferr.seq, ferr.opcode,
                                            ferr.error_code, NULL, 0u, resp,
                                            sizeof(resp), &resp_len));
    assert_bytes_hex(resp, resp_len,
                     "01 02 13 00 02 00 10 01 50 3c");

    /* Unsupported version (fixture F22). */
    raw_len = hex_to_bytes("02 01 16 00 01 00 01 43 3a", raw, sizeof(raw));
    BW_TEST_ASSERT(!bw_proto_decode_command_frame(raw, (uint16_t)raw_len,
                                                  &decoded, &ferr));
    BW_TEST_ASSERT(ferr.error_code == BW_ERR_UNSUPPORTED_VERSION);
    BW_TEST_ASSERT(ferr.has_seq && ferr.seq == 22u);
    BW_TEST_ASSERT(ferr.has_opcode && ferr.opcode == 0x01u);
    BW_TEST_ASSERT(bw_proto_encode_response(ferr.seq, ferr.opcode,
                                            ferr.error_code, NULL, 0u, resp,
                                            sizeof(resp), &resp_len));
    assert_bytes_hex(resp, resp_len,
                     "01 02 16 00 02 00 01 02 70 7f");

    /* A RESPONSE frame is not a command on RX. */
    raw_len = hex_to_bytes("01 02 01 00 06 00 01 00 40 e2 01 00 ed 1e", raw,
                           sizeof(raw));
    BW_TEST_ASSERT(!bw_proto_decode_command_frame(raw, (uint16_t)raw_len,
                                                  &decoded, &ferr));
    BW_TEST_ASSERT(ferr.error_code == BW_ERR_BAD_FRAME);

    /* Generic decoder accepts a response frame. */
    BW_TEST_ASSERT(bw_proto_decode_frame(raw, (uint16_t)raw_len, &decoded,
                                         &ferr));
    BW_TEST_ASSERT(decoded.type == BW_PROTO_FRAME_RESPONSE);

    /* Error responses never carry data even if a buffer is supplied. */
    uint8_t junk[] = {0xAA, 0xBB};
    BW_TEST_ASSERT(bw_proto_encode_response(9u, 0x10u, BW_ERR_OUT_OF_RANGE,
                                            junk, sizeof(junk), resp,
                                            sizeof(resp), &resp_len));
    BW_TEST_ASSERT(resp_len == 10u);
    BW_TEST_ASSERT(read_le16(resp + 4) == 2u);
    BW_TEST_ASSERT(resp[7] == BW_ERR_OUT_OF_RANGE);

    BW_TEST_PASS("CRC-16 and frame encode/decode match protocol fixtures");
}

static void test_reassembly_and_chunks(void)
{
    uint8_t f9_frame[BW_MAX_FRAME_LEN];
    size_t f9_len = hex_to_bytes(
        "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
        "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd",
        f9_frame, sizeof(f9_frame));
    BW_TEST_ASSERT(f9_len == 37u);
    BW_TEST_ASSERT(bw_proto_chunk_count((uint16_t)f9_len) == 3u);

    uint8_t chunk[BW_ATT_SAFE_PAYLOAD];
    uint16_t chunk_len = 0;
    BW_TEST_ASSERT(bw_proto_make_chunk(f9_frame, (uint16_t)f9_len, 0u, chunk,
                                       &chunk_len));
    assert_bytes_hex(
        chunk, chunk_len,
        "00 00 01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32");
    BW_TEST_ASSERT(bw_proto_make_chunk(f9_frame, (uint16_t)f9_len, 1u, chunk,
                                       &chunk_len));
    assert_bytes_hex(
        chunk, chunk_len,
        "12 00 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2");
    BW_TEST_ASSERT(bw_proto_make_chunk(f9_frame, (uint16_t)f9_len, 2u, chunk,
                                       &chunk_len));
    assert_bytes_hex(chunk, chunk_len, "24 00 cd");
    BW_TEST_ASSERT(!bw_proto_make_chunk(f9_frame, (uint16_t)f9_len, 3u, chunk,
                                        &chunk_len));

    bw_proto_reassembler_t reasm;
    bw_proto_reassembler_reset(&reasm);
    uint8_t out[BW_MAX_FRAME_LEN];
    uint16_t out_len = 0;
    uint8_t chunks[3][BW_ATT_SAFE_PAYLOAD];
    uint16_t chunk_lens[3];
    for (uint16_t i = 0; i < 3u; i++) {
        BW_TEST_ASSERT(bw_proto_make_chunk(f9_frame, (uint16_t)f9_len, i,
                                           chunks[i], &chunk_lens[i]));
    }

    bw_proto_feed_result_t res =
        bw_proto_reassembler_feed(&reasm, chunks[0], chunk_lens[0], 0u, out,
                                  sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_NEED_MORE);
    /* Duplicate retransmit of the immediately preceding chunk is ignored. */
    res = bw_proto_reassembler_feed(&reasm, chunks[0], chunk_lens[0], 5u,
                                    out, sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_NEED_MORE);
    BW_TEST_ASSERT(reasm.length == 18u);
    res = bw_proto_reassembler_feed(&reasm, chunks[1], chunk_lens[1], 10u,
                                    out, sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_NEED_MORE);

    res = bw_proto_reassembler_feed(&reasm, chunks[1], chunk_lens[1], 12u,
                                    out, sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_NEED_MORE);
    res = bw_proto_reassembler_feed(&reasm, chunks[2], chunk_lens[2], 15u,
                                    out, sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_COMPLETE);
    BW_TEST_ASSERT(out_len == f9_len);
    BW_TEST_ASSERT(memcmp(out, f9_frame, f9_len) == 0);
    BW_TEST_ASSERT(reasm.length == 0u);

    /* Arbitrary chunk sizes (1..18 accepted), offset 0 starts fresh. */
    uint8_t f1[BW_MAX_FRAME_LEN];
    size_t f1_len = hex_to_bytes("01 01 01 00 01 00 01 4f 81", f1,
                                 sizeof(f1));
    uint8_t small_chunks[BW_MAX_FRAME_LEN][BW_ATT_SAFE_PAYLOAD];
    uint16_t small_lens[BW_MAX_FRAME_LEN];
    uint16_t count = 0;
    uint16_t offset = 0;
    const uint16_t sizes[] = {1u, 2u, 1u, 5u};
    size_t si = 0;
    while (offset < f1_len) {
        uint16_t n = sizes[si++ % (sizeof(sizes) / sizeof(sizes[0]))];
        if ((size_t)offset + n > f1_len) {
            n = (uint16_t)(f1_len - offset);
        }
        small_chunks[count][0] = (uint8_t)(offset & 0xFFu);
        small_chunks[count][1] = (uint8_t)(offset >> 8);
        memcpy(small_chunks[count] + 2, f1 + offset, n);
        small_lens[count] = (uint16_t)(2u + n);
        offset = (uint16_t)(offset + n);
        count++;
    }
    bw_proto_reassembler_reset(&reasm);
    for (uint16_t i = 0; i < count; i++) {
        res = bw_proto_reassembler_feed(&reasm, small_chunks[i],
                                        small_lens[i], 100u + i, out,
                                        sizeof(out), &out_len);
        if (i + 1u < count) {
            BW_TEST_ASSERT(res.status == BW_PROTO_FEED_NEED_MORE);
        } else {
            BW_TEST_ASSERT(res.status == BW_PROTO_FEED_COMPLETE);
        }
    }
    BW_TEST_ASSERT(out_len == f1_len);
    BW_TEST_ASSERT(memcmp(out, f1, f1_len) == 0);

    /* Partial frame aborted by a new offset=0 chunk. */
    bw_proto_reassembler_reset(&reasm);
    (void)bw_proto_reassembler_feed(&reasm, chunks[0], chunk_lens[0], 0u, out,
                                    sizeof(out), &out_len);
    for (uint16_t i = 0; i < count; i++) {
        res = bw_proto_reassembler_feed(&reasm, small_chunks[i],
                                        small_lens[i], 200u + i, out,
                                        sizeof(out), &out_len);
    }
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_COMPLETE);
    BW_TEST_ASSERT(out_len == f1_len);
    BW_TEST_ASSERT(memcmp(out, f1, f1_len) == 0);

    /* 1000 ms inactivity is still accepted; 1001 ms drops the partial. */
    bw_proto_reassembler_reset(&reasm);
    (void)bw_proto_reassembler_feed(&reasm, chunks[0], chunk_lens[0], 0u,
                                    out, sizeof(out), &out_len);
    res = bw_proto_reassembler_feed(&reasm, chunks[1], chunk_lens[1], 1000u,
                                    out, sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_NEED_MORE);
    res = bw_proto_reassembler_feed(&reasm, chunks[2], chunk_lens[2], 1999u,
                                    out, sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_COMPLETE);
    BW_TEST_ASSERT(memcmp(out, f9_frame, f9_len) == 0);

    bw_proto_reassembler_reset(&reasm);
    (void)bw_proto_reassembler_feed(&reasm, chunks[0], chunk_lens[0], 0u,
                                    out, sizeof(out), &out_len);
    res = bw_proto_reassembler_feed(&reasm, chunks[1], chunk_lens[1], 1001u,
                                    out, sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(res.error_code == BW_ERR_CHUNK_ORDER);
    BW_TEST_ASSERT(!res.has_seq && !res.has_opcode);

    /* TX chunk split matches docs fixtures (F2 INFO 20+20+18). */
    uint8_t fixture_resp[BW_MAX_FRAME_LEN];
    size_t fixture_len = hex_to_bytes(
        "01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61 76 65 "
        "00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00 e8 03 14 00 "
        "88 13 80 00 10 18 b8 0b 2c 01 8a 5e",
        fixture_resp, sizeof(fixture_resp));
    BW_TEST_ASSERT(fixture_len == 52u);
    BW_TEST_ASSERT(bw_proto_chunk_count((uint16_t)fixture_len) == 3u);
    BW_TEST_ASSERT(bw_proto_make_chunk(fixture_resp, (uint16_t)fixture_len, 0u,
                                       chunk, &chunk_len));
    assert_bytes_hex(
        chunk, chunk_len,
        "00 00 01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61");
    BW_TEST_ASSERT(bw_proto_make_chunk(fixture_resp, (uint16_t)fixture_len, 1u,
                                       chunk, &chunk_len));
    assert_bytes_hex(
        chunk, chunk_len,
        "12 00 76 65 00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00");
    BW_TEST_ASSERT(bw_proto_make_chunk(fixture_resp, (uint16_t)fixture_len, 2u,
                                       chunk, &chunk_len));
    assert_bytes_hex(
        chunk, chunk_len,
        "24 00 e8 03 14 00 88 13 80 00 10 18 b8 0b 2c 01 8a 5e");

    /* STATUS notification frame (fixture N1) and its 20+20+19 chunks. */
    bw_proto_status_t live = fixture_status_boot();
    live.mode = BW_MODE_LIVE;
    live.motors[0] = motor_params(BW_WAVE_SINE, 200u, 20u, 90u, 50u);
    uint8_t live_bytes[BW_PROTO_STATUS_LEN];
    BW_TEST_ASSERT(bw_proto_encode_status(&live, live_bytes));
    assert_bytes_hex(
        live_bytes, sizeof(live_bytes),
        "01 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 "
        "01 c8 00 14 5a 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 "
        "00 00 32 00");
    uint8_t notify[BW_MAX_FRAME_LEN];
    uint16_t notify_len = 0;
    BW_TEST_ASSERT(bw_proto_encode_notification(
        0u, BW_PROTO_STATUS_NOTIFY_OPCODE, live_bytes, sizeof(live_bytes),
        notify, sizeof(notify), &notify_len));
    BW_TEST_ASSERT(notify_len == 53u);
    assert_bytes_hex(
        notify, notify_len,
        "01 03 00 00 2d 00 70 01 09 07 64 00 00 00 00 00 00 ff ff 00 "
        "00 00 00 b8 0b 00 00 01 c8 00 14 5a 00 32 00 00 c8 00 00 00 "
        "00 32 00 00 c8 00 00 00 00 32 00 09 19");
    BW_TEST_ASSERT(bw_proto_make_chunk(notify, notify_len, 0u, chunk,
                                       &chunk_len));
    assert_bytes_hex(
        chunk, chunk_len,
        "00 00 01 03 00 00 2d 00 70 01 09 07 64 00 00 00 00 00 00 ff");
    BW_TEST_ASSERT(bw_proto_make_chunk(notify, notify_len, 2u, chunk,
                                       &chunk_len));
    assert_bytes_hex(
        chunk, chunk_len,
        "24 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 09 19");

    BW_TEST_PASS("chunk reassembly and TX chunking match docs fixtures");
}

static void test_reassembly_errors(void)
{
    bw_proto_reassembler_t reasm;
    uint8_t out[BW_MAX_FRAME_LEN];
    uint16_t out_len = 0;
    uint8_t chunk[24];

    /* Invalid chunk envelope length. */
    bw_proto_reassembler_reset(&reasm);
    bw_proto_feed_result_t res =
        bw_proto_reassembler_feed(&reasm, chunk, 2u, 0u, out, sizeof(out),
                                  &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(res.error_code == BW_ERR_BAD_FRAME);
    res = bw_proto_reassembler_feed(&reasm, chunk, 21u, 0u, out, sizeof(out),
                                    &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(res.error_code == BW_ERR_BAD_FRAME);
    res = bw_proto_reassembler_feed(&reasm, NULL, 5u, 0u, out, sizeof(out),
                                    &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(res.error_code == BW_ERR_BAD_FRAME);

    /* Out-of-order offset gap echoes partial header seq/opcode. */
    uint8_t f9[BW_MAX_FRAME_LEN];
    size_t f9_len = hex_to_bytes(
        "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
        "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd",
        f9, sizeof(f9));
    (void)f9_len;
    bw_proto_reassembler_reset(&reasm);
    uint16_t chunk_len = 0;
    BW_TEST_ASSERT(bw_proto_make_chunk(f9, 37u, 0u, chunk, &chunk_len));
    res = bw_proto_reassembler_feed(&reasm, chunk, chunk_len, 0u, out,
                                    sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_NEED_MORE);
    BW_TEST_ASSERT(bw_proto_make_chunk(f9, 37u, 2u, chunk, &chunk_len));
    res = bw_proto_reassembler_feed(&reasm, chunk, chunk_len, 1u, out,
                                    sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(res.error_code == BW_ERR_CHUNK_ORDER);
    BW_TEST_ASSERT(res.has_seq && res.seq == 9u);
    BW_TEST_ASSERT(res.has_opcode && res.opcode == BW_OP_SEQ_APPEND);
    BW_TEST_ASSERT(reasm.length == 0u);

    /* Duplicate offset with different bytes is an overlap error. */
    uint8_t chunk1[BW_ATT_SAFE_PAYLOAD];
    uint16_t chunk1_len = 0;
    BW_TEST_ASSERT(bw_proto_make_chunk(f9, 37u, 1u, chunk1, &chunk1_len));
    BW_TEST_ASSERT(bw_proto_make_chunk(f9, 37u, 0u, chunk, &chunk_len));
    (void)bw_proto_reassembler_feed(&reasm, chunk, chunk_len, 0u, out,
                                    sizeof(out), &out_len);
    (void)bw_proto_reassembler_feed(&reasm, chunk1, chunk1_len, 1u, out,
                                    sizeof(out), &out_len);
    uint8_t mutated[BW_ATT_SAFE_PAYLOAD];
    memcpy(mutated, chunk1, chunk1_len);
    mutated[chunk1_len - 1u] ^= 0xFFu;
    res = bw_proto_reassembler_feed(&reasm, mutated, chunk1_len, 2u, out,
                                    sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(res.error_code == BW_ERR_CHUNK_ORDER);

    /* Truncated frame: declares 18 bytes but only 12 arrive -> partial. */
    uint8_t truncated[12];
    memset(truncated, 0, sizeof(truncated));
    truncated[0] = 1;
    truncated[1] = BW_PROTO_FRAME_COMMAND;
    truncated[4] = 10; /* payload_len 10 -> 18-byte frame */
    uint8_t tchunk[BW_ATT_SAFE_PAYLOAD];
    tchunk[0] = 0;
    tchunk[1] = 0;
    memcpy(tchunk + 2, truncated, sizeof(truncated));
    res = bw_proto_reassembler_feed(&reasm, tchunk, 14u, 0u, out, sizeof(out),
                                    &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_NEED_MORE);
    BW_TEST_ASSERT(reasm.length == 12u);

    /* Header declares payload_len 505 > 504. */
    uint8_t oversize_hdr[8] = {1, 1, 0x2A, 0, 0xF9, 0x01, 0x10, 0x00};
    uint8_t ochunk[10];
    ochunk[0] = 0;
    ochunk[1] = 0;
    memcpy(ochunk + 2, oversize_hdr, sizeof(oversize_hdr));
    res = bw_proto_reassembler_feed(&reasm, ochunk, 10u, 0u, out, sizeof(out),
                                    &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(res.error_code == BW_ERR_FRAME_TOO_LARGE);
    BW_TEST_ASSERT(res.has_seq && res.seq == 0x002Au);
    BW_TEST_ASSERT(res.has_opcode && res.opcode == 0x10u);

    /* Chunk data exceeds declared frame length. */
    uint8_t short_hdr[8] = {1, 1, 7, 0, 1, 0, 0x01, 0};
    uint8_t schunk[BW_ATT_SAFE_PAYLOAD];
    memset(schunk, 0, sizeof(schunk));
    schunk[0] = 0;
    schunk[1] = 0;
    memcpy(schunk + 2, short_hdr, sizeof(short_hdr));
    for (size_t i = 10; i < sizeof(schunk); i++) {
        schunk[i] = 0xAA;
    }
    res = bw_proto_reassembler_feed(&reasm, schunk, sizeof(schunk), 0u, out,
                                    sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(res.error_code == BW_ERR_BAD_FRAME);

    /* 512-byte frame succeeds; a chunk extending past 512 is rejected. */
    uint8_t big[BW_MAX_FRAME_LEN];
    memset(big, 0, sizeof(big));
    big[0] = 1;
    big[1] = BW_PROTO_FRAME_COMMAND;
    big[2] = 0x34;
    big[3] = 0;
    big[4] = 0xF8; /* payload_len 504 -> 512-byte frame */
    big[5] = 0x01;
    bw_proto_reassembler_reset(&reasm);
    uint16_t total = 0;
    bw_proto_feed_result_t last = {0};
    for (uint16_t i = 0; i < bw_proto_chunk_count(512u); i++) {
        BW_TEST_ASSERT(bw_proto_make_chunk(big, 512u, i, chunk, &chunk_len));
        last = bw_proto_reassembler_feed(&reasm, chunk, chunk_len, i, out,
                                         sizeof(out), &out_len);
        total = (uint16_t)(total + (chunk_len - 2u));
        if (i + 1u < bw_proto_chunk_count(512u)) {
            BW_TEST_ASSERT(last.status == BW_PROTO_FEED_NEED_MORE);
        }
    }
    BW_TEST_ASSERT(total == 512u);
    BW_TEST_ASSERT(last.status == BW_PROTO_FEED_COMPLETE);
    BW_TEST_ASSERT(out_len == 512u);

    /* Same 512-byte header but an extra chunk pushes past the limit. */
    bw_proto_reassembler_reset(&reasm);
    for (uint16_t i = 0; i < 28u; i++) {
        BW_TEST_ASSERT(bw_proto_make_chunk(big, 512u, i, chunk, &chunk_len));
        last = bw_proto_reassembler_feed(&reasm, chunk, chunk_len, i, out,
                                         sizeof(out), &out_len);
        BW_TEST_ASSERT(last.status == BW_PROTO_FEED_NEED_MORE);
    }
    uint8_t extra[20];
    extra[0] = 0xF8; /* offset 504 */
    extra[1] = 0x01;
    memset(extra + 2, 0x55, 18);
    last = bw_proto_reassembler_feed(&reasm, extra, 20u, 99u, out,
                                     sizeof(out), &out_len);
    BW_TEST_ASSERT(last.status == BW_PROTO_FEED_ERROR);
    BW_TEST_ASSERT(last.error_code == BW_ERR_FRAME_TOO_LARGE);

    /* Bad CRC survives reassembly and is rejected at frame decode. */
    uint8_t bad_crc[18];
    size_t bad_len = hex_to_bytes(
        "01 01 13 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 de eb", bad_crc,
        sizeof(bad_crc));
    uint8_t bchunk[BW_ATT_SAFE_PAYLOAD];
    bchunk[0] = 0;
    bchunk[1] = 0;
    memcpy(bchunk + 2, bad_crc, bad_len);
    bw_proto_reassembler_reset(&reasm);
    res = bw_proto_reassembler_feed(&reasm, bchunk, (uint16_t)(2u + bad_len),
                                    0u, out, sizeof(out), &out_len);
    BW_TEST_ASSERT(res.status == BW_PROTO_FEED_COMPLETE);
    bw_proto_frame_t frame;
    bw_proto_frame_error_t ferr;
    BW_TEST_ASSERT(!bw_proto_decode_command_frame(out, out_len, &frame,
                                                  &ferr));
    BW_TEST_ASSERT(ferr.error_code == BW_ERR_BAD_FRAME);

    BW_TEST_PASS("malformed/out-of-order/oversized chunks rejected safely");
}

static void test_parameter_ranges(void)
{
    bw_proto_motor_params_t defaults = bw_proto_default_motor_params();
    BW_TEST_ASSERT(defaults.waveform == BW_WAVE_OFF);
    BW_TEST_ASSERT(defaults.frequency_hz == 200u);
    BW_TEST_ASSERT(defaults.amplitude_pct == 0u);
    BW_TEST_ASSERT(defaults.phase_deg == 0u);
    BW_TEST_ASSERT(defaults.ramp_ms == 50u);

    bw_proto_motor_params_t p =
        motor_params(BW_WAVE_SINE, 200u, 10u, 360u, 0u);
    BW_TEST_ASSERT(bw_proto_normalize_motor_params(&p));
    BW_TEST_ASSERT(p.phase_deg == 0u);
    BW_TEST_ASSERT(p.ramp_ms == BW_RAMP_MIN_MS);

    p = motor_params(BW_WAVE_PULSE, 0u, 50u, 90u, 75u);
    BW_TEST_ASSERT(bw_proto_normalize_motor_params(&p));
    BW_TEST_ASSERT(p.waveform == BW_WAVE_OFF);
    BW_TEST_ASSERT(p.frequency_hz == 0u);
    BW_TEST_ASSERT(p.amplitude_pct == 50u);
    BW_TEST_ASSERT(p.phase_deg == 90u);
    BW_TEST_ASSERT(p.ramp_ms == 75u);

    p = motor_params(BW_WAVE_TRIANGLE, 20u, 100u, 0u, 5000u);
    BW_TEST_ASSERT(bw_proto_normalize_motor_params(&p));
    p = motor_params(BW_WAVE_TRIANGLE, 1000u, 0u, 359u, 20u);
    BW_TEST_ASSERT(bw_proto_normalize_motor_params(&p));

    bw_proto_motor_params_t bad[] = {
        motor_params(4u, 200u, 10u, 0u, 50u),
        motor_params(BW_WAVE_SINE, 1u, 10u, 0u, 50u),
        motor_params(BW_WAVE_SINE, 19u, 10u, 0u, 50u),
        motor_params(BW_WAVE_SINE, 1001u, 10u, 0u, 50u),
        motor_params(BW_WAVE_SINE, 200u, 101u, 0u, 50u),
        motor_params(BW_WAVE_SINE, 200u, 10u, 361u, 50u),
        motor_params(BW_WAVE_SINE, 200u, 10u, 0u, 5001u),
    };
    for (size_t i = 0; i < sizeof(bad) / sizeof(bad[0]); i++) {
        bw_proto_motor_params_t before = bad[i];
        bw_proto_motor_params_t candidate = before;
        BW_TEST_ASSERT(!bw_proto_normalize_motor_params(&candidate));
        BW_TEST_ASSERT(memcmp(&before, &candidate, sizeof(before)) == 0);
    }
    BW_TEST_ASSERT(!bw_proto_normalize_motor_params(NULL));
    BW_TEST_ASSERT(!bw_proto_decode_motor_params(
        (const uint8_t[8]){1, 0xC8, 0x00, 0x65, 0, 0, 50, 0}, &p));

    bw_proto_frame_t frame;
    bw_proto_command_t cmd;
    uint8_t err = 0;

    /* F4 SET_MOTOR decodes to the normalised live target. */
    BW_TEST_ASSERT(decode_fixture_command(
        "01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2", &frame,
        &cmd, &err));
    BW_TEST_ASSERT(cmd.opcode == BW_OP_SET_MOTOR);
    BW_TEST_ASSERT(cmd.args.set_motor.motor_index == 1u);
    BW_TEST_ASSERT(cmd.args.set_motor.params.waveform == BW_WAVE_SINE);
    BW_TEST_ASSERT(cmd.args.set_motor.params.frequency_hz == 200u);
    BW_TEST_ASSERT(cmd.args.set_motor.params.amplitude_pct == 20u);
    BW_TEST_ASSERT(cmd.args.set_motor.params.phase_deg == 90u);
    BW_TEST_ASSERT(cmd.args.set_motor.params.ramp_ms == 50u);

    /* F20 amplitude 150% -> ERR_OUT_OF_RANGE. */
    BW_TEST_ASSERT(!decode_fixture_command(
        "01 01 14 00 0a 00 10 01 01 c8 00 96 00 00 32 00 e4 1f", &frame,
        &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);

    /* F23 motor_index 0 -> ERR_BAD_ARGUMENT. */
    BW_TEST_ASSERT(!decode_fixture_command(
        "01 01 17 00 0a 00 10 00 01 c8 00 14 5a 00 32 00 a7 02", &frame,
        &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);

    /* Build synthetic command frames for the remaining range checks. */
    uint8_t payload[16];
    uint8_t raw[BW_MAX_FRAME_LEN];
    uint16_t raw_len = 0;
    bw_proto_frame_error_t ferr;

    /* SET_MOTOR with invalid params. */
    payload[0] = BW_OP_SET_MOTOR;
    payload[1] = 2; /* motor 2 */
    uint8_t base_motor[8] = {BW_WAVE_SINE, 200, 0, 10, 0, 0, 50, 0};
    for (uint8_t which = 0; which < 7u; which++) {
        memcpy(payload + 2, base_motor, 8);
        switch (which) {
        case 0:
            payload[2] = 4;
            break;
        case 1:
            payload[3] = 1;
            payload[4] = 0;
            break;
        case 2:
            payload[3] = 19;
            payload[4] = 0;
            break;
        case 3:
            payload[3] = 0xE9;
            payload[4] = 0x03;
            break;
        case 4:
            payload[5] = 101;
            break;
        case 5:
            payload[6] = 0x69;
            payload[7] = 0x01;
            break;
        case 6:
            payload[8] = 0x89;
            payload[9] = 0x13;
            break;
        default:
            break;
        }
        BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 10u,
                                             payload, 10u, raw, sizeof(raw),
                                             &raw_len));
        BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame,
                                                     &ferr));
        BW_TEST_ASSERT(bw_proto_command_length_ok(
            frame.payload, frame.payload_len, &err));
        BW_TEST_ASSERT(!bw_proto_decode_command(frame.payload, frame.payload_len,
                                                &cmd, &err));
        BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    }
    /* Valid SET_MOTOR for motor 2, phase 360 normalised. */
    memcpy(payload + 2, base_motor, 8);
    payload[6] = 0x68;
    payload[7] = 0x01; /* 360 */
    payload[8] = 0;
    payload[9] = 0; /* ramp 0 -> 20 */
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 11u, payload,
                                         10u, raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &err));
    BW_TEST_ASSERT(cmd.args.set_motor.motor_index == 2u);
    BW_TEST_ASSERT(cmd.args.set_motor.params.phase_deg == 0u);
    BW_TEST_ASSERT(cmd.args.set_motor.params.ramp_ms == BW_RAMP_MIN_MS);
    BW_TEST_ASSERT(cmd.args.set_motor.params.amplitude_pct == 10u);

    /* SET_RUN: run 2 and ramp 5001 rejected; ramp 0 clamps to 20. */
    payload[0] = BW_OP_SET_RUN;
    payload[1] = 2;
    payload[2] = 0x64;
    payload[3] = 0;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 12u, payload,
                                         4u, raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(!bw_proto_decode_command(frame.payload, frame.payload_len,
                                            &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    payload[1] = 1;
    payload[2] = 0x89;
    payload[3] = 0x13; /* 5001 */
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 13u, payload,
                                         4u, raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(!bw_proto_decode_command(frame.payload, frame.payload_len,
                                            &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    payload[2] = 0;
    payload[3] = 0;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 14u, payload,
                                         4u, raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &err));
    BW_TEST_ASSERT(cmd.args.set_run.run == 1u);
    BW_TEST_ASSERT(cmd.args.set_run.ramp_ms == BW_RAMP_MIN_MS);

    /* SET_GLOBAL: master 101, mute 2, ramp 5001. */
    payload[0] = BW_OP_SET_GLOBAL;
    payload[1] = 101;
    payload[2] = 0;
    payload[3] = 0x64;
    payload[4] = 0;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 15u, payload,
                                         5u, raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(!bw_proto_decode_command(frame.payload, frame.payload_len,
                                            &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    payload[1] = 80;
    payload[2] = 2;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 16u, payload,
                                         5u, raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(!bw_proto_decode_command(frame.payload, frame.payload_len,
                                            &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    payload[2] = 1;
    payload[3] = 0x89;
    payload[4] = 0x13;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 17u, payload,
                                         5u, raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(!bw_proto_decode_command(frame.payload, frame.payload_len,
                                            &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    payload[3] = 0x00;
    payload[4] = 0x00;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 18u, payload,
                                         5u, raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &err));
    BW_TEST_ASSERT(cmd.args.set_global.master_amplitude_pct == 80u);
    BW_TEST_ASSERT(cmd.args.set_global.mute == 1u);
    BW_TEST_ASSERT(cmd.args.set_global.ramp_ms == BW_RAMP_MIN_MS);

    /* ALL_STOP ramp 5001 rejected; F7 valid decodes ramp 300. */
    payload[0] = BW_OP_ALL_STOP;
    payload[1] = 0x89;
    payload[2] = 0x13;
    BW_TEST_ASSERT(bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 19u, payload,
                                         3u, raw, sizeof(raw), &raw_len));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, raw_len, &frame, &ferr));
    BW_TEST_ASSERT(!bw_proto_decode_command(frame.payload, frame.payload_len,
                                            &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    BW_TEST_ASSERT(decode_fixture_command(
        "01 01 07 00 03 00 13 2c 01 8d 0a", &frame, &cmd, &err));
    BW_TEST_ASSERT(cmd.opcode == BW_OP_ALL_STOP);
    BW_TEST_ASSERT(cmd.args.all_stop.ramp_ms == 300u);

    BW_TEST_PASS("parameter ranges and normalisation match protocol");
}

static void test_lengths_and_commands(void)
{
    bw_proto_frame_t frame;
    bw_proto_command_t cmd;
    uint8_t err = 0;

    /* Unknown/reserved opcodes, including STATUS notify opcode on RX. */
    const uint8_t unknown_ops[] = {0x00, 0x04, 0x0F, 0x18, 0x1F,
                                   0x26, 0x2F, 0x35, 0x6F, 0x70,
                                   0x71, 0xFF};
    for (size_t i = 0; i < sizeof(unknown_ops); i++) {
        uint8_t payload[1] = {unknown_ops[i]};
        BW_TEST_ASSERT(
            !bw_proto_command_length_ok(payload, 1u, &err));
        BW_TEST_ASSERT(err == BW_ERR_UNKNOWN_OPCODE);
    }
    uint8_t payload[32] = {0};
    BW_TEST_ASSERT(!bw_proto_command_length_ok(payload, 0u, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_FRAME);
    BW_TEST_ASSERT(!bw_proto_command_length_ok(NULL, 0u, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_FRAME);

    /* Wrong payload length for every fixed-length opcode. */
    struct {
        uint8_t op;
        uint8_t good_len;
    } fixed[] = {
        {BW_OP_PING, 1},        {BW_OP_INFO, 1},
        {BW_OP_GET_STATUS, 1},  {BW_OP_SET_MOTOR, 10},
        {BW_OP_SET_RUN, 4},     {BW_OP_SET_GLOBAL, 5},
        {BW_OP_ALL_STOP, 3},    {BW_OP_SEQ_CLEAR, 1},
        {BW_OP_SEQ_COMMIT, 4},  {BW_OP_SEQ_START, 1},
        {BW_OP_SEQ_STOP, 1},    {BW_OP_SEQ_STATUS, 1},
        {BW_OP_LIST_PRESETS, 1}, {BW_OP_SET_PATTERN, 27},
        {BW_OP_PATTERN_OFF, 3}, {BW_OP_GET_PATTERN, 1},
        {BW_OP_GET_FEATURES, 1},
    };
    for (size_t i = 0; i < sizeof(fixed) / sizeof(fixed[0]); i++) {
        memset(payload, 0, sizeof(payload));
        payload[0] = fixed[i].op;
        BW_TEST_ASSERT(bw_proto_command_length_ok(payload, fixed[i].good_len,
                                                   &err));
        BW_TEST_ASSERT(err == BW_ERR_OK);
        BW_TEST_ASSERT(!bw_proto_command_length_ok(
            payload, (uint16_t)(fixed[i].good_len - 1u), &err));
        BW_TEST_ASSERT(err == (fixed[i].good_len == 1u
                                   ? BW_ERR_BAD_FRAME
                                   : BW_ERR_BAD_ARGUMENT));
        if (fixed[i].good_len < sizeof(payload)) {
            BW_TEST_ASSERT(!bw_proto_command_length_ok(
                payload, (uint16_t)(fixed[i].good_len + 1u), &err));
            BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);
        }
    }

    /* SEQ_APPEND derived length/step_count rules. */
    uint8_t append[3 + 8 * BW_PROTO_STEP_LEN];
    memset(append, 0, sizeof(append));
    append[0] = BW_OP_SEQ_APPEND;
    append[1] = 0;
    append[2] = 1;
    /* The codec checks only the structure/derived length of the step
     * records; the executor validates the index, capacity and fields in
     * docs/protocol.md section 7.3.3 order. */
    BW_TEST_ASSERT(bw_proto_command_length_ok(append, 3u + BW_PROTO_STEP_LEN,
                                              &err));
    BW_TEST_ASSERT(bw_proto_decode_command(append, 3u + BW_PROTO_STEP_LEN,
                                           &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OK);
    BW_TEST_ASSERT(cmd.args.seq_append.start_index == 0u);
    BW_TEST_ASSERT(cmd.args.seq_append.step_count == 1u);
    append[2] = 0;
    BW_TEST_ASSERT(!bw_proto_command_length_ok(append, 3u, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);
    append[2] = 9;
    BW_TEST_ASSERT(!bw_proto_command_length_ok(append, 3u, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);
    append[2] = 1;
    BW_TEST_ASSERT(!bw_proto_command_length_ok(append, 3u, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);
    /* duration 1, motors zero-frequency valid; start+count > 128. */
    append[3] = 1;
    append[4] = 0;
    append[1] = 128;
    append[2] = 1;
    BW_TEST_ASSERT(bw_proto_command_length_ok(append, 3u + BW_PROTO_STEP_LEN,
                                              &err));
    BW_TEST_ASSERT(bw_proto_decode_command(append, 3u + BW_PROTO_STEP_LEN,
                                           &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OK);
    BW_TEST_ASSERT(cmd.args.seq_append.start_index == 128u);
    BW_TEST_ASSERT(cmd.args.seq_append.step_count == 1u);
    BW_TEST_ASSERT(cmd.args.seq_append.steps[0][0] == 1u);
    BW_TEST_ASSERT(cmd.args.seq_append.steps[0][1] == 0u);

    /* Preset name length rules: derived length passes, name range fails. */
    uint8_t preset[32];
    preset[0] = BW_OP_SAVE_PRESET;
    preset[1] = 0;
    BW_TEST_ASSERT(bw_proto_command_length_ok(preset, 2u, &err));
    BW_TEST_ASSERT(!bw_proto_decode_command(preset, 2u, &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);
    preset[1] = 25;
    BW_TEST_ASSERT(bw_proto_command_length_ok(preset, 27u, &err));
    BW_TEST_ASSERT(!bw_proto_decode_command(preset, 27u, &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);
    preset[1] = 3;
    memcpy(preset + 2, "a\x01" "b", 3);
    BW_TEST_ASSERT(bw_proto_command_length_ok(preset, 5u, &err));
    BW_TEST_ASSERT(!bw_proto_decode_command(preset, 5u, &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);
    BW_TEST_ASSERT(!bw_proto_command_length_ok(preset, 4u, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);

    /* SET_AUTOPLAY structural rules + enabled range. */
    uint8_t autoplay[32];
    autoplay[0] = BW_OP_SET_AUTOPLAY;
    autoplay[1] = 0;
    autoplay[2] = 0;
    BW_TEST_ASSERT(bw_proto_command_length_ok(autoplay, 3u, &err));
    autoplay[1] = 2;
    BW_TEST_ASSERT(bw_proto_command_length_ok(autoplay, 3u, &err));
    BW_TEST_ASSERT(!bw_proto_decode_command(autoplay, 3u, &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    autoplay[1] = 0;
    autoplay[2] = 1;
    BW_TEST_ASSERT(!bw_proto_command_length_ok(autoplay, 3u, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);
    autoplay[1] = 1;
    autoplay[2] = 4;
    memcpy(autoplay + 3, "demo", 4);
    BW_TEST_ASSERT(bw_proto_command_length_ok(autoplay, 7u, &err));
    BW_TEST_ASSERT(bw_proto_decode_command(autoplay, 7u, &cmd, &err));
    BW_TEST_ASSERT(cmd.opcode == BW_OP_SET_AUTOPLAY);
    BW_TEST_ASSERT(cmd.args.set_autoplay.enabled == 1u);
    BW_TEST_ASSERT(cmd.args.set_autoplay.name_len == 4u);
    BW_TEST_ASSERT(strcmp(cmd.args.set_autoplay.name, "demo") == 0);
    BW_TEST_ASSERT(!bw_proto_command_length_ok(autoplay, 6u, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);

    /* SEQ_COMMIT loop field rules. */
    uint8_t commit[4] = {BW_OP_SEQ_COMMIT, 3, 0, 0};
    BW_TEST_ASSERT(!bw_proto_decode_command(commit, 4u, &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    commit[1] = BW_LOOP_REPEAT;
    commit[2] = 0;
    commit[3] = 0;
    BW_TEST_ASSERT(!bw_proto_decode_command(commit, 4u, &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    commit[1] = BW_LOOP_ONCE;
    commit[2] = 1;
    BW_TEST_ASSERT(!bw_proto_decode_command(commit, 4u, &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    commit[1] = BW_LOOP_REPEAT;
    commit[2] = 2;
    commit[3] = 0;
    BW_TEST_ASSERT(bw_proto_decode_command(commit, 4u, &cmd, &err));
    BW_TEST_ASSERT(cmd.opcode == BW_OP_SEQ_COMMIT);
    BW_TEST_ASSERT(cmd.args.seq_commit.loop_mode == BW_LOOP_REPEAT);
    BW_TEST_ASSERT(cmd.args.seq_commit.loop_count == 2u);

    /* Sequence and preset commands decode for execution. */
    const char *sequence_fixtures[] = {
        "01 01 08 00 01 00 20 70 1d",
        "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
        "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd",
        "01 01 0a 00 04 00 22 02 00 00 c4 46",
        "01 01 0b 00 01 00 23 c1 c3",
        "01 01 0c 00 01 00 24 f2 d4",
        "01 01 0d 00 01 00 25 82 6e",
    };
    const uint8_t sequence_ops[] = {
        BW_OP_SEQ_CLEAR, BW_OP_SEQ_APPEND, BW_OP_SEQ_COMMIT,
        BW_OP_SEQ_START, BW_OP_SEQ_STOP,   BW_OP_SEQ_STATUS,
    };
    for (size_t i = 0;
         i < sizeof(sequence_fixtures) / sizeof(sequence_fixtures[0]);
         i++) {
        BW_TEST_ASSERT(decode_fixture_command(sequence_fixtures[i], &frame,
                                              &cmd, &err));
        BW_TEST_ASSERT(cmd.opcode == sequence_ops[i]);
    }

    /* F9 append carries one normalised step and its index. */
    BW_TEST_ASSERT(decode_fixture_command(sequence_fixtures[1], &frame,
                                          &cmd, &err));
    BW_TEST_ASSERT(cmd.args.seq_append.start_index == 0u);
    BW_TEST_ASSERT(cmd.args.seq_append.step_count == 1u);
    {
        const uint8_t *step = cmd.args.seq_append.steps[0];
        BW_TEST_ASSERT(step[0] == 0xe8u && step[1] == 0x03u); /* 1000 ms */
        BW_TEST_ASSERT(step[2] == BW_WAVE_SINE);
        BW_TEST_ASSERT(step[3] == 0xc8u && step[4] == 0u); /* 200 Hz */
        BW_TEST_ASSERT(step[5] == 20u);                    /* amplitude */
        BW_TEST_ASSERT(step[8] == 0x32u && step[9] == 0u); /* 50 ms ramp */
        BW_TEST_ASSERT(step[18] == BW_WAVE_OFF);           /* motor 3 */
    }

    const char *preset_fixtures[] = {
        "01 01 0e 00 06 00 30 04 64 65 6d 6f f7 43",
        "01 01 0f 00 06 00 31 04 64 65 6d 6f 12 69",
        "01 01 10 00 06 00 32 04 64 65 6d 6f d5 65",
        "01 01 11 00 01 00 33 04 93",
        "01 01 12 00 07 00 34 01 04 64 65 6d 6f 55 7d",
    };
    const uint8_t expected_ops[] = {
        BW_OP_SAVE_PRESET, BW_OP_LOAD_PRESET, BW_OP_DELETE_PRESET,
        BW_OP_LIST_PRESETS, BW_OP_SET_AUTOPLAY,
    };
    for (size_t i = 0;
         i < sizeof(preset_fixtures) / sizeof(preset_fixtures[0]); i++) {
        BW_TEST_ASSERT(
            decode_fixture_command(preset_fixtures[i], &frame, &cmd, &err));
        BW_TEST_ASSERT(cmd.opcode == expected_ops[i]);
        if (i < 3u) {
            BW_TEST_ASSERT(cmd.args.preset.name_len == 4u);
            BW_TEST_ASSERT(strcmp(cmd.args.preset.name, "demo") == 0);
        }
    }
    BW_TEST_ASSERT(decode_fixture_command(preset_fixtures[4], &frame, &cmd,
                                          &err));
    BW_TEST_ASSERT(cmd.args.set_autoplay.enabled == 1u);
    BW_TEST_ASSERT(cmd.args.set_autoplay.name_len == 4u);
    BW_TEST_ASSERT(strcmp(cmd.args.set_autoplay.name, "demo") == 0);

    /* F21 unknown opcode frame. */
    BW_TEST_ASSERT(!decode_fixture_command(
        "01 01 15 00 01 00 7e 6b 83", &frame, &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_UNKNOWN_OPCODE);

    BW_TEST_PASS("command lengths, range errors and preset opcodes");
}

static void test_pattern_commands_and_fixtures(void)
{
    bw_proto_frame_t frame;
    bw_proto_frame_error_t ferr;
    bw_proto_command_t cmd;
    uint8_t err = 0;

    /* F24 SET_PATTERN gate request + response. */
    const char *set_pattern_req =
        "01 01 18 00 1b 00 14 01 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 "
        "32 00 0a 05 00 00 00 00 00 64 00 e2 cb";
    uint8_t raw[BW_MAX_FRAME_LEN];
    size_t len = hex_to_bytes(set_pattern_req, raw, sizeof(raw));
    BW_TEST_ASSERT(len == 35u);
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, (uint16_t)len, &frame,
                                                 &ferr));
    BW_TEST_ASSERT(bw_proto_command_length_ok(frame.payload, frame.payload_len,
                                              &err));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &err));
    BW_TEST_ASSERT(cmd.opcode == BW_OP_SET_PATTERN);
    const bw_proto_pattern_params_t *gp = &cmd.args.set_pattern.params;
    bw_proto_pattern_params_t gate = *gp;
    BW_TEST_ASSERT(gp->kind == BW_PROTO_PATTERN_KIND_GATE);
    BW_TEST_ASSERT(gp->motor_mask == 0x07u);
    BW_TEST_ASSERT(gp->waveform == BW_WAVE_SINE);
    BW_TEST_ASSERT(gp->frequency_a_hz == 200u);
    BW_TEST_ASSERT(gp->frequency_b_hz == 0u);
    BW_TEST_ASSERT(gp->rate_mhz == 5000u);
    BW_TEST_ASSERT(gp->duty_pct == 50u);
    BW_TEST_ASSERT(gp->amplitude_pct == 10u);
    BW_TEST_ASSERT(gp->attack_ms == 5u);
    BW_TEST_ASSERT(gp->ramp_ms == 100u);
    uint8_t set_resp[BW_MAX_FRAME_LEN];
    uint16_t set_resp_len = 0;
    BW_TEST_ASSERT(bw_proto_encode_response(24u, BW_OP_SET_PATTERN, BW_ERR_OK,
                                            NULL, 0u, set_resp,
                                            (uint16_t)sizeof(set_resp),
                                            &set_resp_len));
    assert_bytes_hex(set_resp, set_resp_len, "01 02 18 00 02 00 14 00 17 23");

    /* F25 GET_PATTERN active response (status data + frame). */
    bw_proto_pattern_status_t active;
    memset(&active, 0, sizeof(active));
    active.active = 1u;
    active.mode = BW_MODE_LIVE;
    active.params = gate;
    uint8_t status_data[BW_PROTO_PATTERN_STATUS_LEN];
    BW_TEST_ASSERT(bw_proto_encode_pattern_status(&active, status_data));
    assert_bytes_hex(
        status_data, sizeof(status_data),
        "01 01 01 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 32 00 0a 05 00 "
        "00 00 00 00 64 00");
    uint8_t get_resp[BW_MAX_FRAME_LEN];
    uint16_t get_resp_len = 0;
    BW_TEST_ASSERT(bw_proto_encode_response(
        25u, BW_OP_GET_PATTERN, BW_ERR_OK, status_data,
        BW_PROTO_PATTERN_STATUS_LEN, get_resp, (uint16_t)sizeof(get_resp),
        &get_resp_len));
    assert_bytes_hex(
        get_resp, get_resp_len,
        "01 02 19 00 1e 00 16 00 01 01 01 07 01 00 00 00 00 00 c8 00 00 00 "
        "88 13 00 32 00 0a 05 00 00 00 00 00 64 00 34 93");

    /* F26 PATTERN_OFF ramp 100 ms. */
    uint8_t off_frame[BW_MAX_FRAME_LEN];
    size_t off_len =
        hex_to_bytes("01 01 1a 00 03 00 15 64 00 18 f1", off_frame,
                     sizeof(off_frame));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(off_frame, (uint16_t)off_len,
                                                 &frame, &ferr));
    BW_TEST_ASSERT(bw_proto_command_length_ok(frame.payload, frame.payload_len,
                                              &err));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &err));
    BW_TEST_ASSERT(cmd.args.pattern_off.ramp_ms == 100u);
    uint8_t off_resp[BW_MAX_FRAME_LEN];
    uint16_t off_resp_len = 0;
    BW_TEST_ASSERT(bw_proto_encode_response(26u, BW_OP_PATTERN_OFF, BW_ERR_OK,
                                            NULL, 0u, off_resp,
                                            (uint16_t)sizeof(off_resp),
                                            &off_resp_len));
    assert_bytes_hex(off_resp, off_resp_len, "01 02 1a 00 02 00 15 00 66 9b");

    /* F27 invalid kind -> ERR_OUT_OF_RANGE. */
    const char *bad_req =
        "01 01 1b 00 1b 00 14 09 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 "
        "32 00 0a 05 00 00 00 00 00 64 00 15 7a";
    len = hex_to_bytes(bad_req, raw, sizeof(raw));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, (uint16_t)len, &frame,
                                                 &ferr));
    BW_TEST_ASSERT(bw_proto_command_length_ok(frame.payload, frame.payload_len,
                                              &err));
    BW_TEST_ASSERT(!bw_proto_decode_command(frame.payload, frame.payload_len,
                                            &cmd, &err));
    BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
    uint8_t bad_resp[BW_MAX_FRAME_LEN];
    uint16_t bad_resp_len = 0;
    BW_TEST_ASSERT(bw_proto_encode_response(27u, BW_OP_SET_PATTERN,
                                            BW_ERR_OUT_OF_RANGE, NULL, 0u,
                                            bad_resp, (uint16_t)sizeof(bad_resp),
                                            &bad_resp_len));
    assert_bytes_hex(bad_resp, bad_resp_len, "01 02 1b 00 02 00 14 04 73 ad");

    /* F28 GET_PATTERN inactive: all parameter bytes zero. */
    bw_proto_pattern_status_t inactive;
    memset(&inactive, 0, sizeof(inactive));
    inactive.active = 0u;
    inactive.mode = BW_MODE_IDLE;
    BW_TEST_ASSERT(bw_proto_encode_pattern_status(&inactive, status_data));
    assert_bytes_hex(
        status_data, sizeof(status_data),
        "00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 "
        "00 00 00 00 00 00");

    /* Kind-specific validation errors. */
    bw_proto_pattern_params_t p = gate;
    p.kind = BW_PROTO_PATTERN_KIND_BEAT;
    p.frequency_b_hz = 200u;
    BW_TEST_ASSERT(!bw_proto_normalize_pattern_params(&p)); /* equal tones */
    p = gate;
    p.flags = BW_PROTO_PATTERN_FLAG_DOUBLE_TAP;
    BW_TEST_ASSERT(!bw_proto_normalize_pattern_params(&p)); /* PING only */
    p = gate;
    p.duty_pct = 4u;
    BW_TEST_ASSERT(!bw_proto_normalize_pattern_params(&p));
    p = gate;
    p.phase_deg = 360u;
    p.phase_spread_deg = 360u;
    p.ramp_ms = 0u;
    BW_TEST_ASSERT(bw_proto_normalize_pattern_params(&p));
    BW_TEST_ASSERT(p.phase_deg == 0u && p.phase_spread_deg == 0u &&
                   p.ramp_ms == BW_RAMP_MIN_MS);

    /* PatternStatus rejects active pattern outside LIVE and nonzero inactive
     * payload. */
    active.mode = BW_MODE_IDLE;
    BW_TEST_ASSERT(!bw_proto_encode_pattern_status(&active, status_data));
    active.active = 0u;
    active.params.amplitude_pct = 5u;
    BW_TEST_ASSERT(bw_proto_encode_pattern_status(&active, status_data));
    BW_TEST_ASSERT(status_data[2] == 0u && status_data[27] == 0u);
    BW_TEST_ASSERT(!bw_proto_encode_pattern_status(NULL, status_data));

    /* GET_PATTERN frame decodes with no args. */
    uint8_t get_req[BW_MAX_FRAME_LEN];
    len = hex_to_bytes("01 01 19 00 01 00 16 ee e5", get_req,
                       sizeof(get_req));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(get_req, (uint16_t)len, &frame,
                                                 &ferr));
    BW_TEST_ASSERT(bw_proto_command_length_ok(frame.payload, frame.payload_len,
                                              &err));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &err));
    BW_TEST_ASSERT(cmd.opcode == BW_OP_GET_PATTERN);

    BW_TEST_PASS("pattern commands, validation and F24-F28 fixtures");
}

static void test_random_pattern_and_features(void)
{
    bw_proto_frame_t frame;
    bw_proto_frame_error_t ferr;
    bw_proto_command_t cmd;
    uint8_t err = 0;
    uint8_t raw[BW_MAX_FRAME_LEN];
    uint8_t resp[BW_MAX_FRAME_LEN];
    uint16_t resp_len = 0;

    const uint8_t random_bytes[BW_PROTO_RANDOM_PARAMS_LEN] = {
        0x05, 0x07, 0x0F, 0x07, 0x07, 0x01, 0x1E, 0x02, 0x19, 0x01, 0x14,
        0x05, 0x5F, 0x00, 0x64, 0x05, 0x64, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00,
    };
    bw_proto_random_params_t random_params;
    BW_TEST_ASSERT(bw_proto_decode_random_params(random_bytes, &random_params));
    BW_TEST_ASSERT(random_params.kind == BW_PROTO_PATTERN_KIND_RANDOM);
    BW_TEST_ASSERT(random_params.motor_mask == 0x07u);
    BW_TEST_ASSERT(random_params.kind_mask == 0x0Fu);
    BW_TEST_ASSERT(random_params.duration_max_s == 30u);
    BW_TEST_ASSERT(random_params.frequency_max_10hz == 25u);
    BW_TEST_ASSERT(random_params.rate_max_half_hz == 20u);
    BW_TEST_ASSERT(random_params.duty_max_pct == 95u);
    BW_TEST_ASSERT(random_params.amplitude_max_pct == 100u);
    uint8_t encoded_random[BW_PROTO_RANDOM_PARAMS_LEN];
    bw_proto_encode_random_params(&random_params, encoded_random);
    BW_TEST_ASSERT(memcmp(encoded_random, random_bytes,
                          sizeof(random_bytes)) == 0);

    /* F29 SET_PATTERN kind 5 request + response. */
    size_t len = hex_to_bytes(
        "01 01 1d 00 1b 00 14 05 07 0f 07 07 01 1e 02 19 01 14 05 5f 00 64 "
        "05 64 00 00 00 00 00 00 00 00 00 77 9b",
        raw, sizeof(raw));
    BW_TEST_ASSERT(len == 35u);
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, (uint16_t)len, &frame,
                                                 &ferr));
    BW_TEST_ASSERT(bw_proto_command_length_ok(frame.payload, frame.payload_len,
                                              &err));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &err));
    BW_TEST_ASSERT(cmd.opcode == BW_OP_SET_PATTERN);
    BW_TEST_ASSERT(cmd.args.set_pattern.params.kind ==
                   BW_PROTO_PATTERN_KIND_RANDOM);
    BW_TEST_ASSERT(cmd.args.set_pattern.random_params.kind_mask == 0x0Fu);
    BW_TEST_ASSERT(cmd.args.set_pattern.random_params.duration_min_s == 1u);
    BW_TEST_ASSERT(bw_proto_encode_response(29u, BW_OP_SET_PATTERN, BW_ERR_OK,
                                            NULL, 0u, resp,
                                            (uint16_t)sizeof(resp),
                                            &resp_len));
    assert_bytes_hex(resp, resp_len, "01 02 1d 00 02 00 14 00 16 60");

    /* F30 GET_PATTERN active kind 5 status + response. */
    bw_proto_pattern_status_t active;
    memset(&active, 0, sizeof(active));
    active.active = 1u;
    active.mode = BW_MODE_LIVE;
    active.params.kind = BW_PROTO_PATTERN_KIND_RANDOM;
    active.random_params = random_params;
    uint8_t status_data[BW_PROTO_PATTERN_STATUS_LEN];
    BW_TEST_ASSERT(bw_proto_encode_pattern_status(&active, status_data));
    assert_bytes_hex(
        status_data, sizeof(status_data),
        "01 01 05 07 0f 07 07 01 1e 02 19 01 14 05 5f 00 64 05 64 00 00 00 "
        "00 00 00 00 00 00");
    BW_TEST_ASSERT(bw_proto_encode_response(
        30u, BW_OP_GET_PATTERN, BW_ERR_OK, status_data,
        BW_PROTO_PATTERN_STATUS_LEN, resp, (uint16_t)sizeof(resp),
        &resp_len));
    assert_bytes_hex(
        resp, resp_len,
        "01 02 1e 00 1e 00 16 00 01 01 05 07 0f 07 07 01 1e 02 19 01 14 05 "
        "5f 00 64 05 64 00 00 00 00 00 00 00 00 00 f6 b1");
    len = hex_to_bytes("01 01 1e 00 01 00 16 3a 82", raw, sizeof(raw));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, (uint16_t)len, &frame,
                                                 &ferr));
    BW_TEST_ASSERT(bw_proto_command_length_ok(frame.payload, frame.payload_len,
                                              &err));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &err));
    BW_TEST_ASSERT(cmd.opcode == BW_OP_GET_PATTERN);
    active.mode = BW_MODE_IDLE;
    BW_TEST_ASSERT(!bw_proto_encode_pattern_status(&active, status_data));

    /* F31 GET_FEATURES request + feature_flags response. */
    len = hex_to_bytes("01 01 1f 00 01 00 17 4a 38", raw, sizeof(raw));
    BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, (uint16_t)len, &frame,
                                                 &ferr));
    BW_TEST_ASSERT(bw_proto_command_length_ok(frame.payload, frame.payload_len,
                                              &err));
    BW_TEST_ASSERT(bw_proto_decode_command(frame.payload, frame.payload_len,
                                           &cmd, &err));
    BW_TEST_ASSERT(cmd.opcode == BW_OP_GET_FEATURES);
    const uint8_t features[BW_PROTO_FEATURES_LEN] = {0x01, 0x00, 0x00, 0x00};
    BW_TEST_ASSERT(bw_proto_encode_response(31u, BW_OP_GET_FEATURES, BW_ERR_OK,
                                            features, sizeof(features), resp,
                                            (uint16_t)sizeof(resp),
                                            &resp_len));
    assert_bytes_hex(resp, resp_len, "01 02 1f 00 06 00 17 00 01 00 00 00 a2 c1");

    /* F32 BEAT single 10 Hz tone, F33 GATE rate < 1 Hz, F34 reserved nonzero. */
    const struct {
        const char *request;
        uint16_t seq;
        const char *response;
    } invalid[] = {
        {
            "01 01 20 00 1b 00 14 05 07 08 07 07 01 1e 0a 0a 01 14 05 5f 00 64 "
            "05 64 00 00 00 00 00 00 00 00 00 66 7f",
            32u,
            "01 02 20 00 02 00 14 04 5d 41",
        },
        {
            "01 01 21 00 1b 00 14 05 07 01 07 07 01 1e 02 19 01 01 05 5f 00 64 "
            "05 64 00 00 00 00 00 00 00 00 00 3a 07",
            33u,
            "01 02 21 00 02 00 14 04 fd 04",
        },
        {
            "01 01 22 00 1b 00 14 05 07 0f 07 07 01 1e 02 19 01 14 05 5f 00 64 "
            "05 64 01 00 00 00 00 00 00 00 00 8c 7f",
            34u,
            "01 02 22 00 02 00 14 04 1d ca",
        },
    };
    for (size_t i = 0; i < sizeof(invalid) / sizeof(invalid[0]); i++) {
        len = hex_to_bytes(invalid[i].request, raw, sizeof(raw));
        BW_TEST_ASSERT(bw_proto_decode_command_frame(raw, (uint16_t)len, &frame,
                                                     &ferr));
        BW_TEST_ASSERT(bw_proto_command_length_ok(frame.payload,
                                                  frame.payload_len, &err));
        BW_TEST_ASSERT(!bw_proto_decode_command(frame.payload,
                                                frame.payload_len, &cmd, &err));
        BW_TEST_ASSERT(err == BW_ERR_OUT_OF_RANGE);
        BW_TEST_ASSERT(bw_proto_encode_response(
            invalid[i].seq, BW_OP_SET_PATTERN, BW_ERR_OUT_OF_RANGE, NULL, 0u,
            resp, (uint16_t)sizeof(resp), &resp_len));
        assert_bytes_hex(resp, resp_len, invalid[i].response);
    }

    /* RandomParams validation edges (all-or-nothing). */
    bw_proto_random_params_t bad = random_params;
    bad.kind_mask = 0u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    bad = random_params;
    bad.waveform_mask = 0x08u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    bad = random_params;
    bad.envelope_mask = 0u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    bad = random_params;
    bad.duration_min_s = 0u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    bad = random_params;
    bad.duration_min_s = 10u;
    bad.duration_max_s = 9u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    bad = random_params;
    bad.frequency_max_10hz = 1u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    bad = random_params;
    bad.rate_min_half_hz = 21u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    bad = random_params;
    bad.duty_min_pct = 6u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    bad = random_params;
    bad.depth_max_pct = 101u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    bad = random_params;
    bad.amplitude_min_pct = 3u;
    BW_TEST_ASSERT(!bw_proto_normalize_random_params(&bad));
    uint8_t reserved_bad[BW_PROTO_RANDOM_PARAMS_LEN];
    memcpy(reserved_bad, random_bytes, sizeof(reserved_bad));
    reserved_bad[25] = 1u;
    BW_TEST_ASSERT(!bw_proto_decode_random_params(reserved_bad, &bad));

    BW_TEST_PASS("random pattern kind 5, RandomParams validation and F29-F34 fixtures");
}

static void test_sequence_status_encoding(void)
{
    /* Fixture F13 SequenceStatus data (docs/protocol.md section 7.3.7). */
    bw_proto_sequence_status_t status = {
        .play_state = 0u,
        .loop_mode = BW_LOOP_FOREVER,
        .loop_count = 0u,
        .staging_step_count = 0u,
        .active_step_count = 1u,
        .current_step = 0xFFFFu,
        .step_elapsed_ms = 0u,
        .loops_completed = 0u,
    };
    uint8_t out[BW_PROTO_SEQUENCE_STATUS_LEN];
    BW_TEST_ASSERT(bw_proto_encode_sequence_status(&status, out));
    assert_bytes_hex(out, sizeof(out),
                     "00 02 00 00 00 00 01 00 ff ff 00 00 00 00 00 00");

    /* Playing state and loop metadata round through the layout. */
    status.play_state = 1u;
    status.loop_mode = BW_LOOP_REPEAT;
    status.loop_count = 3u;
    status.staging_step_count = 2u;
    status.active_step_count = 4u;
    status.current_step = 1u;
    status.step_elapsed_ms = 250u;
    status.loops_completed = 7u;
    BW_TEST_ASSERT(bw_proto_encode_sequence_status(&status, out));
    assert_bytes_hex(out, sizeof(out),
                     "01 01 03 00 02 00 04 00 01 00 fa 00 07 00 00 00");

    /* Invalid/reserved combinations reject without writing bad bytes. */
    status.play_state = 2u;
    BW_TEST_ASSERT(!bw_proto_encode_sequence_status(&status, out));
    status.play_state = 0u;
    status.current_step = 0u; /* stopped must report 0xFFFF */
    BW_TEST_ASSERT(!bw_proto_encode_sequence_status(&status, out));
    status.current_step = 0xFFFFu;
    status.loop_count = 0u; /* REPEAT requires count >= 1 */
    BW_TEST_ASSERT(!bw_proto_encode_sequence_status(&status, out));

    BW_TEST_PASS("SequenceStatus encoding matches F13 and rejects reserved");
}

/*
 * Fuzzed-length cases (deterministic, no external corpus):
 *  - envelope lengths: 0,1,2,3,4,5,17,18,19,20,21,22,32
 *  - structured frame lengths: 0,1,2,6,7,8,9,17,18,19,20,21,36,37,38,
 *    511,512,513 with chunk data sizes 1,2,5,17,18
 *  - declared payload_len values: 0,1,503,504,505,65535
 *  - 4096 LCG iterations (seed 0x12345679) feeding random chunk lengths
 *    from the envelope set and random bytes at advancing timestamps.
 * Guards around the reassembler prove no write past its bounds; accepted
 * partial length never exceeds 512 and last_data_len never exceeds 18.
 */
static void test_fuzz_lengths(void)
{
    typedef struct {
        uint32_t guard_before;
        bw_proto_reassembler_t reasm;
        uint32_t guard_after;
    } guarded_reassembler_t;

    guarded_reassembler_t g;
    uint32_t rng = 0x12345679u;
    uint8_t out[BW_MAX_FRAME_LEN];
    uint16_t out_len = 0;
    const uint16_t lens[] = {0u,  1u,  2u,  3u,  4u,  5u,  17u,
                             18u, 19u, 20u, 21u, 22u, 32u};
    const uint16_t structured[] = {0u,  1u,  2u,  6u,  7u,  8u,  9u,
                                   17u, 18u, 19u, 20u, 21u, 36u, 37u,
                                   38u, 511u, 512u, 513u};
    const uint32_t declared[] = {0u, 1u, 503u, 504u, 505u, 65535u};

    for (unsigned iter = 0; iter < 4096u; iter++) {
        g.guard_before = 0xA5A55A5Au;
        g.guard_after = 0x5A5AA5A5u;
        bw_proto_reassembler_reset(&g.reasm);
        for (unsigned step = 0; step < 6u; step++) {
            rng = rng * 1103515245u + 12345u;
            uint16_t len = lens[(rng >> 16) % (sizeof(lens) / sizeof(lens[0]))];
            uint8_t chunk[32];
            for (uint16_t i = 0; i < len && i < sizeof(chunk); i++) {
                rng = rng * 1103515245u + 12345u;
                chunk[i] = (uint8_t)(rng >> 24);
            }
            bw_proto_feed_result_t res = bw_proto_reassembler_feed(
                &g.reasm, chunk, len, iter * 7u + step, out, sizeof(out),
                &out_len);
            BW_TEST_ASSERT(g.guard_before == 0xA5A55A5Au);
            BW_TEST_ASSERT(g.guard_after == 0x5A5AA5A5u);
            BW_TEST_ASSERT(g.reasm.length <= BW_MAX_FRAME_LEN);
            BW_TEST_ASSERT(g.reasm.last_data_len <= BW_CHUNK_DATA_MAX);
            if (res.status == BW_PROTO_FEED_COMPLETE) {
                bw_proto_frame_t frame;
                bw_proto_frame_error_t ferr;
                (void)bw_proto_decode_frame(out, out_len, &frame, &ferr);
                bw_proto_reassembler_reset(&g.reasm);
            }
        }
    }

    for (size_t li = 0; li < sizeof(structured) / sizeof(structured[0]); li++) {
        uint16_t frame_len = structured[li];
        for (size_t di = 0; di < sizeof(declared) / sizeof(declared[0]); di++) {
            uint8_t frame[BW_MAX_FRAME_LEN];
            memset(frame, 0xA5, sizeof(frame));
            uint16_t fill = frame_len > sizeof(frame) ? (uint16_t)sizeof(frame)
                                                      : frame_len;
            if (fill >= 6u) {
                frame[0] = 1;
                frame[1] = BW_PROTO_FRAME_COMMAND;
                frame[2] = 0x77;
                frame[3] = 0;
                frame[4] = (uint8_t)(declared[di] & 0xFFu);
                frame[5] = (uint8_t)((declared[di] >> 8) & 0xFFu);
            }
            g.guard_before = 0xA5A55A5Au;
            g.guard_after = 0x5A5AA5A5u;
            bw_proto_reassembler_reset(&g.reasm);
            uint16_t off = 0;
            uint16_t data_sizes[] = {1u, 2u, 5u, 17u, 18u};
            size_t s = 0;
            while (off < fill) {
                uint16_t n = data_sizes[s++ % 5u];
                if (off + n > fill) {
                    n = (uint16_t)(fill - off);
                }
                uint8_t chunk[BW_PROTO_CHUNK_MAX_LEN];
                chunk[0] = (uint8_t)(off & 0xFFu);
                chunk[1] = (uint8_t)(off >> 8);
                memcpy(chunk + 2, frame + off, n);
                (void)bw_proto_reassembler_feed(
                    &g.reasm, chunk, (uint16_t)(2u + n), 0u, out, sizeof(out),
                    &out_len);
                BW_TEST_ASSERT(g.guard_before == 0xA5A55A5Au);
                BW_TEST_ASSERT(g.guard_after == 0x5A5AA5A5u);
                BW_TEST_ASSERT(g.reasm.length <= BW_MAX_FRAME_LEN);
                off = (uint16_t)(off + n);
            }
        }
    }

    /* Deferred command structural fuzz values that need no large buffer. */
    uint8_t payload[3] = {BW_OP_SEQ_APPEND, 0xFF, 0xFF};
    uint8_t err = 0;
    BW_TEST_ASSERT(!bw_proto_command_length_ok(payload, 3u, &err));
    BW_TEST_ASSERT(err == BW_ERR_BAD_ARGUMENT);

    BW_TEST_PASS("fuzzed lengths recorded and bounds guards intact");
}

static void test_no_dynamic_allocation(void)
{
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 1;
    g_alloc_calls = 0;
#endif
    bw_proto_reassembler_t reasm;
    bw_proto_reassembler_reset(&reasm);
    uint8_t frame[BW_MAX_FRAME_LEN];
    uint16_t frame_len = 0;
    uint8_t payload[] = {BW_OP_SET_MOTOR, 1, 1, 0xC8, 0, 20, 90, 0, 50, 0};
    (void)bw_proto_encode_frame(BW_PROTO_FRAME_COMMAND, 1u, payload,
                                sizeof(payload), frame, sizeof(frame),
                                &frame_len);
    uint8_t chunk[BW_ATT_SAFE_PAYLOAD];
    uint16_t chunk_len = 0;
    (void)bw_proto_make_chunk(frame, frame_len, 0u, chunk, &chunk_len);
    uint8_t out[BW_MAX_FRAME_LEN];
    uint16_t out_len = 0;
    (void)bw_proto_reassembler_feed(&reasm, chunk, chunk_len, 0u, out,
                                    sizeof(out), &out_len);
    bw_proto_frame_t decoded;
    bw_proto_frame_error_t ferr;
    (void)bw_proto_decode_frame(out, out_len, &decoded, &ferr);
    bw_proto_command_t cmd;
    uint8_t err = 0;
    (void)bw_proto_command_length_ok(decoded.payload, decoded.payload_len,
                                     &err);
    (void)bw_proto_decode_command(decoded.payload, decoded.payload_len, &cmd,
                                  &err);
    uint8_t status_bytes[BW_PROTO_STATUS_LEN];
    bw_proto_status_t status = fixture_status_boot();
    (void)bw_proto_encode_status(&status, status_bytes);
    bw_proto_sequence_status_t seq_status = {
        .play_state = 0u,
        .loop_mode = BW_LOOP_ONCE,
        .loop_count = 0u,
        .staging_step_count = 0u,
        .active_step_count = 0u,
        .current_step = 0xFFFFu,
        .step_elapsed_ms = 0u,
        .loops_completed = 0u,
    };
    uint8_t seq_status_bytes[BW_PROTO_SEQUENCE_STATUS_LEN];
    (void)bw_proto_encode_sequence_status(&seq_status, seq_status_bytes);
    bw_proto_frame_t sframe;
    bw_proto_command_t scmd;
    uint8_t serr = 0u;
    (void)decode_fixture_command(
        "01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 "
        "00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd", &sframe, &scmd,
        &serr);
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif
    BW_TEST_PASS("protocol codec/reassembler perform no dynamic allocation");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"protocol_crc_and_frames", test_crc_and_frames},
    {"protocol_reassembly_and_chunks", test_reassembly_and_chunks},
    {"protocol_reassembly_errors", test_reassembly_errors},
    {"protocol_parameter_ranges", test_parameter_ranges},
    {"protocol_lengths_and_commands", test_lengths_and_commands},
    {"protocol_sequence_status_encoding", test_sequence_status_encoding},
    {"protocol_pattern_commands_and_fixtures", test_pattern_commands_and_fixtures},
    {"protocol_random_pattern_and_features", test_random_pattern_and_features},
    {"protocol_fuzz_lengths", test_fuzz_lengths},
    {"protocol_no_dynamic_allocation", test_no_dynamic_allocation},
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
