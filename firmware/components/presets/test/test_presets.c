#include "bw_fake_presets.h"
#include "bw_test.h"
#include "presets.h"
#include "sequencer.h"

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

static bw_motor_params_t motor(uint8_t waveform, uint16_t hz, uint8_t amp,
                               uint16_t phase, uint16_t ramp)
{
    bw_motor_params_t m = {
        .waveform = waveform,
        .frequency_hz = hz,
        .amplitude_pct = amp,
        .phase_deg = phase,
        .ramp_ms = ramp,
    };
    return m;
}

static bw_motor_params_t off_motor(void)
{
    return motor(BW_WAVEFORM_OFF, 0u, 0u, 0u, 50u);
}

static bw_sequencer_step_t demo_step(void)
{
    bw_sequencer_step_t s = {
        .duration_ms = 1000u,
        .motor = {motor(BW_WAVEFORM_SINE, 200u, 20u, 0u, 50u),
                  off_motor(), off_motor()},
    };
    return s;
}

static bw_seq_table_t demo_table(void)
{
    bw_seq_table_t t;
    memset(&t, 0, sizeof(t));
    t.step_count = 1u;
    t.loop_mode = (uint8_t)BW_SEQ_LOOP_FOREVER;
    t.loop_count = 0u;
    t.steps[0] = demo_step();
    return t;
}

static bw_seq_table_t multi_table(uint16_t steps, uint8_t loop_mode,
                                  uint16_t loop_count)
{
    bw_seq_table_t t;
    memset(&t, 0, sizeof(t));
    t.step_count = steps;
    t.loop_mode = loop_mode;
    t.loop_count = loop_count;
    for (uint16_t i = 0u; i < steps; i++) {
        t.steps[i].duration_ms = (uint16_t)(10u + (i % 7u));
        t.steps[i].motor[0] = motor(BW_WAVEFORM_SINE,
                                    (uint16_t)(200u + (i % 5u) * 10u),
                                    (uint8_t)(5u + (i % 4u)), (uint16_t)(i % 360u),
                                    20u);
        t.steps[i].motor[1] = motor(BW_WAVEFORM_TRIANGLE, 300u, 7u, 45u, 30u);
        t.steps[i].motor[2] = off_motor();
    }
    return t;
}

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
    uint8_t expected[BW_PRESET_BLOB_MAX_LEN];
    size_t expected_len =
        hex_to_bytes(expected_hex, expected, sizeof(expected));
    BW_TEST_ASSERT(actual_len == expected_len);
    BW_TEST_ASSERT(memcmp(actual, expected, expected_len) == 0);
}

static void test_serialization_roundtrip(void)
{
    /* Fixture blob from docs/protocol.md section 7.4.6: name "demo", loop
     * FOREVER, one 1000 ms step, 64 bytes. */
    const char *fixture =
        "42 57 50 31 01 02 00 00 01 00 40 00 64 65 6d 6f 00 00 00 00 00 "
        "00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 e8 03 01 c8 00 14 "
        "00 00 32 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00 fc 31";
    bw_seq_table_t table = demo_table();
    uint8_t blob[BW_PRESET_BLOB_MAX_LEN];
    size_t blob_len = 0u;
    BW_TEST_ASSERT(bw_preset_blob_encode("demo", 4u, &table, blob,
                                         sizeof(blob), &blob_len) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(blob_len == 64u);
    BW_TEST_ASSERT(bw_preset_blob_length(1u) == 64u);
    BW_TEST_ASSERT(bw_preset_blob_length(128u) == 3366u);
    BW_TEST_ASSERT(bw_preset_blob_length(0u) == 0u);
    BW_TEST_ASSERT(bw_preset_blob_length(129u) == 0u);
    assert_hex(blob, blob_len, fixture);

    bw_seq_table_t decoded;
    memset(&decoded, 0xA5, sizeof(decoded));
    char name[BW_MAX_PRESET_NAME_LEN + 1u];
    uint8_t name_len = 0u;
    BW_TEST_ASSERT(bw_preset_blob_decode(blob, blob_len, &decoded, name,
                                         &name_len) == BW_PRESET_OK);
    BW_TEST_ASSERT(name_len == 4u);
    BW_TEST_ASSERT(strcmp(name, "demo") == 0);
    BW_TEST_ASSERT(memcmp(&decoded, &table, sizeof(table)) == 0);

    /* 128-step round-trip at the maximum blob size. */
    bw_seq_table_t big = multi_table(128u, (uint8_t)BW_SEQ_LOOP_REPEAT, 3u);
    size_t big_len = 0u;
    const char *max_name = "max_128_step_preset_24c";
    BW_TEST_ASSERT(strlen(max_name) == 23u);
    BW_TEST_ASSERT(bw_preset_blob_encode(
                       max_name, 23u, &big, blob, sizeof(blob),
                       &big_len) == BW_PRESET_OK);
    BW_TEST_ASSERT(big_len == BW_PRESET_BLOB_MAX_LEN);
    memset(&decoded, 0, sizeof(decoded));
    BW_TEST_ASSERT(bw_preset_blob_decode(blob, big_len, &decoded, name,
                                         &name_len) == BW_PRESET_OK);
    BW_TEST_ASSERT(name_len == 23u);
    BW_TEST_ASSERT(strcmp(name, "max_128_step_preset_24c") == 0);
    BW_TEST_ASSERT(decoded.step_count == 128u);
    BW_TEST_ASSERT(decoded.loop_mode == (uint8_t)BW_SEQ_LOOP_REPEAT);
    BW_TEST_ASSERT(decoded.loop_count == 3u);
    BW_TEST_ASSERT(memcmp(&decoded, &big, sizeof(big)) == 0);
    BW_TEST_ASSERT(bw_preset_crc16((const uint8_t *)"123456789", 9u) ==
                   0x29B1u);

    BW_TEST_PASS("preset blob round-trip and exact BWP1 fixture");
}

static void test_crc_corruption(void)
{
    bw_seq_table_t table = demo_table();
    uint8_t blob[BW_PRESET_BLOB_MAX_LEN];
    size_t len = 0u;
    BW_TEST_ASSERT(bw_preset_blob_encode("demo", 4u, &table, blob,
                                         sizeof(blob), &len) == BW_PRESET_OK);
    bw_seq_table_t sentinel = multi_table(2u, (uint8_t)BW_SEQ_LOOP_ONCE, 0u);
    bw_seq_table_t out = sentinel;
    char name[BW_MAX_PRESET_NAME_LEN + 1u] = "keep";
    uint8_t name_len = 0xEEu;

    /* Flip one bit in every byte of a valid blob: only untouched decodes. */
    for (size_t i = 0u; i < len; i++) {
        uint8_t bad[BW_PRESET_BLOB_MAX_LEN];
        memcpy(bad, blob, len);
        bad[i] ^= 0x01u;
        out = sentinel;
        bw_preset_result_t r =
            bw_preset_blob_decode(bad, len, &out, name, &name_len);
        BW_TEST_ASSERT(r == BW_PRESET_ERR_PRESET_INVALID);
        BW_TEST_ASSERT(memcmp(&out, &sentinel, sizeof(out)) == 0);
        BW_TEST_ASSERT(strcmp(name, "keep") == 0);
        BW_TEST_ASSERT(name_len == 0xEEu);
    }

    /* Explicit CRC-only corruption. */
    blob[len - 2u] ^= 0xFFu;
    out = sentinel;
    BW_TEST_ASSERT(bw_preset_blob_decode(blob, len, &out, name, &name_len) ==
                   BW_PRESET_ERR_PRESET_INVALID);
    BW_TEST_ASSERT(memcmp(&out, &sentinel, sizeof(out)) == 0);

    BW_TEST_PASS("preset CRC corruption is rejected without partial output");
}

static void test_version_mismatch(void)
{
    bw_seq_table_t table = demo_table();
    uint8_t blob[BW_PRESET_BLOB_MAX_LEN];
    size_t len = 0u;
    BW_TEST_ASSERT(bw_preset_blob_encode("demo", 4u, &table, blob,
                                         sizeof(blob), &len) == BW_PRESET_OK);
    bw_seq_table_t out;
    char name[BW_MAX_PRESET_NAME_LEN + 1u];

    /* Recompute CRC helper after mutating header fields. */
    for (unsigned version = 0u; version <= 3u; version++) {
        if (version == BW_PRESET_BLOB_VERSION) {
            continue;
        }
        uint8_t v[BW_PRESET_BLOB_MAX_LEN];
        memcpy(v, blob, len);
        v[4] = (uint8_t)version;
        uint16_t crc = bw_preset_crc16(v, len - 2u);
        v[len - 2u] = (uint8_t)(crc & 0xFFu);
        v[len - 1u] = (uint8_t)(crc >> 8);
        BW_TEST_ASSERT(bw_preset_blob_decode(v, len, &out, name, NULL) ==
                       BW_PRESET_ERR_PRESET_INVALID);
    }
    for (unsigned i = 0u; i < 4u; i++) {
        uint8_t m[BW_PRESET_BLOB_MAX_LEN];
        memcpy(m, blob, len);
        m[i] ^= 0x20u;
        uint16_t crc = bw_preset_crc16(m, len - 2u);
        m[len - 2u] = (uint8_t)(crc & 0xFFu);
        m[len - 1u] = (uint8_t)(crc >> 8);
        BW_TEST_ASSERT(bw_preset_blob_decode(m, len, &out, name, NULL) ==
                       BW_PRESET_ERR_PRESET_INVALID);
    }
    /* Invalid loop metadata with valid CRC still invalid. */
    const uint8_t bad_modes[] = {3u, 4u, 255u};
    for (size_t i = 0u; i < sizeof(bad_modes); i++) {
        uint8_t v[BW_PRESET_BLOB_MAX_LEN];
        memcpy(v, blob, len);
        v[5] = bad_modes[i];
        uint16_t crc = bw_preset_crc16(v, len - 2u);
        v[len - 2u] = (uint8_t)(crc & 0xFFu);
        v[len - 1u] = (uint8_t)(crc >> 8);
        BW_TEST_ASSERT(bw_preset_blob_decode(v, len, &out, name, NULL) ==
                       BW_PRESET_ERR_PRESET_INVALID);
    }
    BW_TEST_PASS("preset magic and version mismatch is rejected");
}

static void test_truncation_oversize(void)
{
    bw_seq_table_t table = demo_table();
    uint8_t blob[BW_PRESET_BLOB_MAX_LEN + 1u];
    size_t len = 0u;
    BW_TEST_ASSERT(bw_preset_blob_encode("demo", 4u, &table, blob,
                                         sizeof(blob), &len) == BW_PRESET_OK);
    bw_seq_table_t out;
    char name[BW_MAX_PRESET_NAME_LEN + 1u];

    for (size_t n = 0u; n < len; n++) {
        BW_TEST_ASSERT(bw_preset_blob_decode(blob, n, &out, name, NULL) ==
                       BW_PRESET_ERR_PRESET_INVALID);
    }
    /* Extra trailing byte. */
    blob[len] = 0x00u;
    BW_TEST_ASSERT(bw_preset_blob_decode(blob, len + 1u, &out, name, NULL) ==
                   BW_PRESET_ERR_PRESET_INVALID);

    /* Declared blob_len mismatch (CRC valid) and step_count mismatch. */
    uint8_t v[BW_PRESET_BLOB_MAX_LEN];
    memcpy(v, blob, len);
    v[10] = (uint8_t)(v[10] + 1u);
    uint16_t crc = bw_preset_crc16(v, len - 2u);
    v[len - 2u] = (uint8_t)(crc & 0xFFu);
    v[len - 1u] = (uint8_t)(crc >> 8);
    BW_TEST_ASSERT(bw_preset_blob_decode(v, len, &out, name, NULL) ==
                   BW_PRESET_ERR_PRESET_INVALID);

    memcpy(v, blob, len);
    v[8] = 0u;
    v[9] = 0u; /* step_count = 0 */
    crc = bw_preset_crc16(v, len - 2u);
    v[len - 2u] = (uint8_t)(crc & 0xFFu);
    v[len - 1u] = (uint8_t)(crc >> 8);
    BW_TEST_ASSERT(bw_preset_blob_decode(v, len, &out, name, NULL) ==
                   BW_PRESET_ERR_PRESET_INVALID);

    /* Oversized declared blob/step_count > 128. */
    uint8_t over[BW_PRESET_BLOB_MAX_LEN + 40u];
    memset(over, 0, sizeof(over));
    memcpy(over, blob, 36u);
    over[8] = 129u;
    over[9] = 0u;
    uint16_t declared = (uint16_t)(38u + 129u * 26u);
    over[10] = (uint8_t)(declared & 0xFFu);
    over[11] = (uint8_t)(declared >> 8);
    BW_TEST_ASSERT(bw_preset_blob_decode(over, declared, &out, name, NULL) ==
                   BW_PRESET_ERR_PRESET_INVALID);
    BW_TEST_ASSERT(bw_preset_blob_decode(over, BW_PRESET_BLOB_MAX_LEN + 39u,
                                         &out, name, NULL) ==
                   BW_PRESET_ERR_PRESET_INVALID);

    BW_TEST_PASS("preset truncation/oversize and length mismatch rejected");
}

static void test_name_validation(void)
{
    BW_TEST_ASSERT(bw_preset_name_valid("a", 1u));
    BW_TEST_ASSERT(bw_preset_name_valid(" ~", 2u));
    BW_TEST_ASSERT(bw_preset_name_valid("123456789012345678901234", 24u));
    BW_TEST_ASSERT(!bw_preset_name_valid("", 0u));
    BW_TEST_ASSERT(!bw_preset_name_valid("x", 0u));
    BW_TEST_ASSERT(!bw_preset_name_valid("1234567890123456789012345", 25u));
    BW_TEST_ASSERT(!bw_preset_name_valid("a\x1f", 2u));
    BW_TEST_ASSERT(!bw_preset_name_valid("a\x7f", 2u));
    BW_TEST_ASSERT(!bw_preset_name_valid("caf\xc3\xa9", 4u));
    BW_TEST_ASSERT(!bw_preset_name_valid(NULL, 1u));

    bw_seq_table_t table = demo_table();
    uint8_t blob[BW_PRESET_BLOB_MAX_LEN];
    size_t len = 0u;
    BW_TEST_ASSERT(bw_preset_blob_encode("x", 1u, &table, blob,
                                         sizeof(blob), &len) == BW_PRESET_OK);
    /* Non-zero byte after NUL padding in the 24-byte name field. */
    blob[14] = 'Q';
    uint16_t crc = bw_preset_crc16(blob, len - 2u);
    blob[len - 2u] = (uint8_t)(crc & 0xFFu);
    blob[len - 1u] = (uint8_t)(crc >> 8);
    bw_seq_table_t out;
    BW_TEST_ASSERT(bw_preset_blob_decode(blob, len, &out, NULL, NULL) ==
                   BW_PRESET_ERR_PRESET_INVALID);

    /* Encode rejects overlong name, bad table/step, small buffer. */
    BW_TEST_ASSERT(bw_preset_blob_encode(
                       "1234567890123456789012345", 25u, &table, blob,
                       sizeof(blob), &len) == BW_PRESET_ERR_BAD_ARGUMENT);
    bw_seq_table_t bad_table = table;
    bad_table.step_count = 0u;
    BW_TEST_ASSERT(bw_preset_blob_encode("demo", 4u, &bad_table, blob,
                                         sizeof(blob), &len) ==
                   BW_PRESET_ERR_BAD_ARGUMENT);
    bad_table = table;
    bad_table.steps[0].duration_ms = 0u;
    BW_TEST_ASSERT(bw_preset_blob_encode("demo", 4u, &bad_table, blob,
                                         sizeof(blob), &len) ==
                   BW_PRESET_ERR_BAD_ARGUMENT);
    bad_table = table;
    bad_table.steps[0].motor[0].waveform = 4u;
    BW_TEST_ASSERT(bw_preset_blob_encode("demo", 4u, &bad_table, blob,
                                         sizeof(blob), &len) ==
                   BW_PRESET_ERR_BAD_ARGUMENT);
    bad_table = table;
    bad_table.step_count = 129u;
    BW_TEST_ASSERT(bw_preset_blob_encode("demo", 4u, &bad_table, blob,
                                         sizeof(blob), &len) ==
                   BW_PRESET_ERR_BAD_ARGUMENT);
    BW_TEST_ASSERT(bw_preset_blob_encode("demo", 4u, &table, blob, 63u,
                                         &len) == BW_PRESET_ERR_BAD_ARGUMENT);

    BW_TEST_PASS("preset name validation and blob padding rules");
}

static void test_capacity_limits(void)
{
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    bw_preset_store_t store;
    bw_preset_store_init(&store, bw_fake_presets_backend(&fake));
    bw_seq_table_t table = multi_table(3u, (uint8_t)BW_SEQ_LOOP_FOREVER, 0u);

    for (uint8_t i = 0u; i < BW_MAX_PRESETS; i++) {
        char name[8];
        name[0] = 'p';
        name[1] = (char)('0' + (i / 10u));
        name[2] = (char)('0' + (i % 10u));
        name[3] = '\0';
        BW_TEST_ASSERT(bw_preset_store_save(&store, name, 3u, &table) ==
                       BW_PRESET_OK);
    }
    /* 17th new name is rejected; existing names can still be overwritten. */
    BW_TEST_ASSERT(bw_preset_store_save(&store, "extra", 5u, &table) ==
                   BW_PRESET_ERR_STORAGE_FULL);
    bw_seq_table_t bigger = multi_table(128u, (uint8_t)BW_SEQ_LOOP_ONCE, 0u);
    BW_TEST_ASSERT(bw_preset_store_save(&store, "p07", 3u, &bigger) ==
                   BW_PRESET_OK);
    bw_preset_list_t list;
    BW_TEST_ASSERT(bw_preset_store_list(&store, &list) == BW_PRESET_OK);
    BW_TEST_ASSERT(list.count == BW_MAX_PRESETS);
    bw_seq_table_t loaded;
    BW_TEST_ASSERT(bw_preset_store_load(&store, "p07", 3u, &loaded) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(loaded.step_count == 128u);
    BW_TEST_ASSERT(bw_preset_store_load(&store, "extra", 5u, &loaded) ==
                   BW_PRESET_ERR_PRESET_NOT_FOUND);
    /* Invalid save arguments and corrupt stored slot surfaces errors. */
    BW_TEST_ASSERT(bw_preset_store_save(&store, "bad", 3u, NULL) ==
                   BW_PRESET_ERR_BAD_ARGUMENT);
    BW_TEST_ASSERT(bw_preset_store_save(&store, "", 0u, &table) ==
                   BW_PRESET_ERR_BAD_ARGUMENT);
    fake.data[0][5] ^= 0x01u; /* corrupt stored p00 blob */
    BW_TEST_ASSERT(bw_preset_store_load(&store, "p00", 3u, &loaded) ==
                   BW_PRESET_ERR_PRESET_INVALID);
    BW_TEST_ASSERT(bw_preset_store_load(&store, "nope", 4u, &loaded) ==
                   BW_PRESET_ERR_PRESET_NOT_FOUND);

    BW_TEST_PASS("preset capacity 16, overwrite and load errors");
}

static void test_delete_list_logic(void)
{
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    bw_preset_store_t store;
    bw_preset_store_init(&store, bw_fake_presets_backend(&fake));
    bw_seq_table_t table = multi_table(2u, (uint8_t)BW_SEQ_LOOP_REPEAT, 2u);

    /* Empty list matches fixture F17: count=0, autoplay=0, name_len=0. */
    bw_preset_list_t list;
    uint8_t enc[427];
    size_t enc_len = 0u;
    BW_TEST_ASSERT(bw_preset_store_list(&store, &list) == BW_PRESET_OK);
    BW_TEST_ASSERT(list.count == 0u && list.autoplay_enabled == 0u &&
                   list.autoplay_name_len == 0u);
    BW_TEST_ASSERT(bw_preset_list_encode(&list, enc, sizeof(enc), &enc_len));
    assert_hex(enc, enc_len, "00 00 00");

    BW_TEST_ASSERT(bw_preset_store_save(&store, "zebra", 5u, &table) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(bw_preset_store_save(&store, "alpha", 5u, &table) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(bw_preset_store_save(&store, "m", 1u, &table) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(bw_preset_store_save(&store, "A", 1u, &table) ==
                   BW_PRESET_OK);

    BW_TEST_ASSERT(bw_preset_store_list(&store, &list) == BW_PRESET_OK);
    BW_TEST_ASSERT(list.count == 4u);
    const char *sorted[] = {"A", "alpha", "m", "zebra"};
    for (uint8_t i = 0u; i < 4u; i++) {
        BW_TEST_ASSERT(list.name_len[i] == strlen(sorted[i]));
        BW_TEST_ASSERT(strcmp(list.names[i], sorted[i]) == 0);
    }
    BW_TEST_ASSERT(bw_preset_list_encode(&list, enc, sizeof(enc), &enc_len));
    /* count=4; autoplay 0/0; entries A, alpha, m, zebra. */
    BW_TEST_ASSERT(enc_len == (size_t)(3 + (1 + 1) + (5 + 1) + (1 + 1) +
                                        (5 + 1)));
    BW_TEST_ASSERT(enc[0] == 4u && enc[1] == 0u && enc[2] == 0u);

    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&store, 1u, "m", 1u) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(bw_preset_store_list(&store, &list) == BW_PRESET_OK);
    BW_TEST_ASSERT(list.autoplay_enabled == 1u &&
                   list.autoplay_name_len == 1u &&
                   strcmp(list.autoplay_name, "m") == 0);

    uint8_t ap_after = 0u;
    BW_TEST_ASSERT(bw_preset_store_delete(&store, "alpha", 5u, &ap_after) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(ap_after == 1u); /* autoplay untouched */
    BW_TEST_ASSERT(bw_preset_store_delete(&store, "missing", 7u, &ap_after) ==
                   BW_PRESET_ERR_PRESET_NOT_FOUND);
    BW_TEST_ASSERT(bw_preset_store_delete(&store, "m", 1u, &ap_after) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(ap_after == 0u); /* deleting autoplay preset disables it */
    BW_TEST_ASSERT(bw_preset_store_list(&store, &list) == BW_PRESET_OK);
    BW_TEST_ASSERT(list.count == 2u);
    BW_TEST_ASSERT(strcmp(list.names[0], "A") == 0);
    BW_TEST_ASSERT(strcmp(list.names[1], "zebra") == 0);
    BW_TEST_ASSERT(list.autoplay_enabled == 0u &&
                   list.autoplay_name_len == 0u);

    /* Delete a corrupt-but-named entry; list can still expose its name. */
    BW_TEST_ASSERT(bw_preset_store_save(&store, "broken", 6u, &table) ==
                   BW_PRESET_OK);
    for (uint8_t s = 0u; s < BW_MAX_PRESETS; s++) {
        if (fake.used[s]) {
            char nm[BW_MAX_PRESET_NAME_LEN + 1u];
            uint8_t nl = 0u;
            bw_seq_table_t t;
            if (bw_preset_blob_decode(fake.data[s], fake.len[s], &t, nm,
                                      &nl) == BW_PRESET_OK &&
                strcmp(nm, "broken") == 0) {
                fake.data[s][fake.len[s] - 1u] ^= 0xFFu;
            }
        }
    }
    BW_TEST_ASSERT(bw_preset_store_list(&store, &list) == BW_PRESET_OK);
    BW_TEST_ASSERT(list.count == 3u);
    BW_TEST_ASSERT(bw_preset_store_delete(&store, "broken", 6u, &ap_after) ==
                   BW_PRESET_OK);

    /* Max-size list encoding: 16 x 24-byte names + 24-byte autoplay name. */
    bw_fake_presets_init(&fake);
    bw_preset_store_init(&store, bw_fake_presets_backend(&fake));
    for (uint8_t i = 0u; i < BW_MAX_PRESETS; i++) {
        char name[25];
        memset(name, 'A' + i, 24u);
        name[24] = '\0';
        BW_TEST_ASSERT(bw_preset_store_save(&store, name, 24u, &table) ==
                       BW_PRESET_OK);
    }
    char ap24[25];
    memset(ap24, 'A' + (BW_MAX_PRESETS - 1u), 24u);
    ap24[24] = '\0';
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&store, 1u, ap24, 24u) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(bw_preset_store_list(&store, &list) == BW_PRESET_OK);
    BW_TEST_ASSERT(list.count == 16u);
    BW_TEST_ASSERT(bw_preset_list_encode(&list, enc, sizeof(enc), &enc_len));
    BW_TEST_ASSERT(enc_len == 427u);
    BW_TEST_ASSERT(!bw_preset_list_encode(&list, enc, 426u, &enc_len));

    BW_TEST_PASS("preset list sorting, delete logic and autoplay cleanup");
}

static void test_autoplay_boot(void)
{
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    bw_preset_store_t store;
    bw_preset_store_init(&store, bw_fake_presets_backend(&fake));
    bw_seq_table_t saved = multi_table(4u, (uint8_t)BW_SEQ_LOOP_REPEAT, 2u);
    BW_TEST_ASSERT(bw_preset_store_save(&store, "demo", 4u, &saved) ==
                   BW_PRESET_OK);

    bw_seq_table_t table;
    memset(&table, 0xA5, sizeof(table));
    uint8_t flag = 0xEEu;
    /* No autoplay setting: boot OK, disabled, silent/untouched table. */
    BW_TEST_ASSERT(bw_preset_store_boot(&store, &table, &flag) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(flag == 0u);
    bw_seq_table_t untouched;
    memset(&untouched, 0xA5, sizeof(untouched));
    BW_TEST_ASSERT(memcmp(&table, &untouched, sizeof(table)) == 0);

    /* Enabling a missing preset fails; existing works. */
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&store, 1u, "missing", 7u) ==
                   BW_PRESET_ERR_PRESET_NOT_FOUND);
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&store, 1u, "demo", 4u) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&store, 2u, "demo", 4u) ==
                   BW_PRESET_ERR_BAD_ARGUMENT);
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&store, 0u, "x", 1u) ==
                   BW_PRESET_ERR_BAD_ARGUMENT);

    /* Simulate power-cycle: new store object over same persistent backend. */
    bw_preset_store_t boot_store;
    bw_preset_store_init(&boot_store, bw_fake_presets_backend(&fake));
    memset(&table, 0, sizeof(table));
    BW_TEST_ASSERT(bw_preset_store_boot(&boot_store, &table, &flag) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(flag == 1u);
    BW_TEST_ASSERT(memcmp(&table, &saved, sizeof(saved)) == 0);

    /* Corrupt the stored blob: boot must report INVALID, flag stays 1 and
     * the output table remains unchanged (never partially applied). */
    uint8_t corrupt_slot = 0u;
    bool found = false;
    for (uint8_t s = 0u; s < BW_MAX_PRESETS; s++) {
        if (fake.used[s]) {
            bw_seq_table_t t;
            char nm[25];
            if (bw_preset_blob_decode(fake.data[s], fake.len[s], &t, nm,
                                      NULL) == BW_PRESET_OK &&
                strcmp(nm, "demo") == 0) {
                corrupt_slot = s;
                found = true;
            }
        }
    }
    BW_TEST_ASSERT(found);
    uint8_t valid_backup[BW_PRESET_BLOB_MAX_LEN];
    uint16_t valid_len = fake.len[corrupt_slot];
    memcpy(valid_backup, fake.data[corrupt_slot], valid_len);

    fake.data[corrupt_slot][valid_len - 1u] ^= 0xFFu;
    bw_seq_table_t sentinel = multi_table(1u, (uint8_t)BW_SEQ_LOOP_ONCE, 0u);
    table = sentinel;
    flag = 0u;
    BW_TEST_ASSERT(bw_preset_store_boot(&boot_store, &table, &flag) ==
                   BW_PRESET_ERR_PRESET_INVALID);
    BW_TEST_ASSERT(flag == 1u);
    BW_TEST_ASSERT(memcmp(&table, &sentinel, sizeof(sentinel)) == 0);

    /* Wrong version also INVALID. */
    memcpy(fake.data[corrupt_slot], valid_backup, valid_len);
    fake.data[corrupt_slot][4] = 2u;
    {
        uint16_t crc = bw_preset_crc16(fake.data[corrupt_slot], valid_len - 2u);
        fake.data[corrupt_slot][valid_len - 2u] = (uint8_t)(crc & 0xFFu);
        fake.data[corrupt_slot][valid_len - 1u] = (uint8_t)(crc >> 8);
    }
    table = sentinel;
    BW_TEST_ASSERT(bw_preset_store_boot(&boot_store, &table, &flag) ==
                   BW_PRESET_ERR_PRESET_INVALID);
    BW_TEST_ASSERT(flag == 1u);
    BW_TEST_ASSERT(memcmp(&table, &sentinel, sizeof(sentinel)) == 0);

    /* Restore valid, then missing autoplay target -> NOT_FOUND. */
    memcpy(fake.data[corrupt_slot], valid_backup, valid_len);
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&boot_store, 1u, "demo", 4u) ==
                   BW_PRESET_OK);
    fake.fail_write_autoplay = false;
    /* Simulate a stored autoplay name whose preset vanished. */
    strcpy(fake.autoplay_name, "gone");
    fake.autoplay_name_len = 4u;
    table = sentinel;
    BW_TEST_ASSERT(bw_preset_store_boot(&boot_store, &table, &flag) ==
                   BW_PRESET_ERR_PRESET_NOT_FOUND);
    BW_TEST_ASSERT(flag == 1u);
    BW_TEST_ASSERT(memcmp(&table, &sentinel, sizeof(sentinel)) == 0);

    /* Disabled autoplay boots OK regardless of stored preset validity. */
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&boot_store, 0u, "", 0u) ==
                   BW_PRESET_OK);
    fake.data[corrupt_slot][4] = 9u;
    table = sentinel;
    BW_TEST_ASSERT(bw_preset_store_boot(&boot_store, &table, &flag) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(flag == 0u);
    BW_TEST_ASSERT(memcmp(&table, &sentinel, sizeof(sentinel)) == 0);

    BW_TEST_PASS("preset autoplay persistence and fail-safe boot paths");
}

static void test_storage_failures(void)
{
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    bw_preset_store_t store;
    bw_preset_store_init(&store, bw_fake_presets_backend(&fake));
    bw_seq_table_t old_table = multi_table(1u, (uint8_t)BW_SEQ_LOOP_ONCE, 0u);
    bw_seq_table_t new_table = multi_table(3u, (uint8_t)BW_SEQ_LOOP_FOREVER, 0u);
    BW_TEST_ASSERT(bw_preset_store_save(&store, "demo", 4u, &old_table) ==
                   BW_PRESET_OK);

    /* Failed overwrite returns STORAGE_IO and leaves old blob intact. */
    uint8_t slot = 0u;
    for (uint8_t s = 0u; s < BW_MAX_PRESETS; s++) {
        if (fake.used[s]) {
            slot = s;
        }
    }
    fake.fail_write_slot = slot;
    BW_TEST_ASSERT(bw_preset_store_save(&store, "demo", 4u, &new_table) ==
                   BW_PRESET_ERR_STORAGE_IO);
    bw_seq_table_t loaded;
    BW_TEST_ASSERT(bw_preset_store_load(&store, "demo", 4u, &loaded) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(memcmp(&loaded, &old_table, sizeof(old_table)) == 0);
    fake.fail_write_slot = -1;

    /* Failed new save leaves capacity/list unchanged. */
    fake.fail_write_slot = BW_FAKE_FAIL_ALL;
    BW_TEST_ASSERT(bw_preset_store_save(&store, "new", 3u, &new_table) ==
                   BW_PRESET_ERR_STORAGE_IO);
    fake.fail_write_slot = -1;
    BW_TEST_ASSERT(bw_preset_store_load(&store, "new", 3u, &loaded) ==
                   BW_PRESET_ERR_PRESET_NOT_FOUND);

    /* Failed erase leaves preset present. */
    fake.fail_erase_slot = slot;
    uint8_t ap_after = 1u;
    BW_TEST_ASSERT(bw_preset_store_delete(&store, "demo", 4u, &ap_after) ==
                   BW_PRESET_ERR_STORAGE_IO);
    fake.fail_erase_slot = -1;
    BW_TEST_ASSERT(bw_preset_store_load(&store, "demo", 4u, &loaded) ==
                   BW_PRESET_OK);

    /* Failed autoplay disabled/write leaves previous setting intact. */
    fake.fail_write_autoplay = true;
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&store, 1u, "demo", 4u) ==
                   BW_PRESET_ERR_STORAGE_IO);
    fake.fail_write_autoplay = false;
    uint8_t enabled = 7u;
    uint8_t nlen = 0u;
    char aname[BW_MAX_PRESET_NAME_LEN + 1u];
    BW_TEST_ASSERT(bw_preset_store_get_autoplay(&store, &enabled, aname,
                                                &nlen) == BW_PRESET_OK);
    BW_TEST_ASSERT(enabled == 0u && nlen == 0u);

    /* Delete autoplay preset where autoplay clear write fails must roll the
     * erased blob back so both preset and setting remain. */
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&store, 1u, "demo", 4u) ==
                   BW_PRESET_OK);
    fake.fail_write_autoplay = true;
    BW_TEST_ASSERT(bw_preset_store_delete(&store, "demo", 4u, &ap_after) ==
                   BW_PRESET_ERR_STORAGE_IO);
    fake.fail_write_autoplay = false;
    BW_TEST_ASSERT(bw_preset_store_load(&store, "demo", 4u, &loaded) ==
                   BW_PRESET_OK);
    BW_TEST_ASSERT(memcmp(&loaded, &old_table, sizeof(old_table)) == 0);
    BW_TEST_ASSERT(bw_preset_store_get_autoplay(&store, &enabled, aname,
                                                &nlen) == BW_PRESET_OK);
    BW_TEST_ASSERT(enabled == 1u && nlen == 4u && strcmp(aname, "demo") == 0);

    /* Read failures map to STORAGE_IO without mutating outputs. */
    fake.fail_read_slot = BW_FAKE_FAIL_ALL;
    BW_TEST_ASSERT(bw_preset_store_load(&store, "demo", 4u, &loaded) ==
                   BW_PRESET_ERR_STORAGE_IO);
    BW_TEST_ASSERT(bw_preset_store_set_autoplay(&store, 1u, "demo", 4u) ==
                   BW_PRESET_ERR_STORAGE_IO);
    BW_TEST_ASSERT(bw_preset_store_delete(&store, "demo", 4u, &ap_after) ==
                   BW_PRESET_ERR_STORAGE_IO);
    bw_preset_list_t list;
    BW_TEST_ASSERT(bw_preset_store_list(&store, &list) ==
                   BW_PRESET_ERR_STORAGE_IO);
    fake.fail_read_slot = -1;

    fake.fail_read_autoplay = true;
    uint8_t flag = 0u;
    bw_seq_table_t boot_table;
    BW_TEST_ASSERT(bw_preset_store_boot(&store, &boot_table, &flag) ==
                   BW_PRESET_ERR_STORAGE_IO);
    BW_TEST_ASSERT(flag == 0u);
    fake.fail_read_autoplay = false;

    /* NULL backend -> STORAGE_IO, not a crash. */
    bw_preset_store_t none;
    bw_preset_store_init(&none, NULL);
    BW_TEST_ASSERT(bw_preset_store_load(&none, "demo", 4u, &loaded) ==
                   BW_PRESET_ERR_BAD_ARGUMENT);
    BW_TEST_ASSERT(bw_preset_store_boot(&none, &boot_table, &flag) ==
                   BW_PRESET_ERR_STORAGE_IO);

    BW_TEST_PASS("preset storage failures leave previous state intact");
}

static void test_no_dynamic_allocation(void)
{
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 1;
    g_alloc_calls = 0;
#endif
    bw_fake_presets_t fake;
    bw_fake_presets_init(&fake);
    bw_preset_store_t store;
    bw_preset_store_init(&store, bw_fake_presets_backend(&fake));
    bw_seq_table_t table = multi_table(8u, (uint8_t)BW_SEQ_LOOP_FOREVER, 0u);
    (void)bw_preset_store_save(&store, "demo", 4u, &table);
    (void)bw_preset_store_set_autoplay(&store, 1u, "demo", 4u);
    bw_seq_table_t loaded;
    (void)bw_preset_store_load(&store, "demo", 4u, &loaded);
    bw_preset_list_t list;
    (void)bw_preset_store_list(&store, &list);
    uint8_t enc[427];
    size_t enc_len = 0u;
    (void)bw_preset_list_encode(&list, enc, sizeof(enc), &enc_len);
    uint8_t ap_after = 0u;
    (void)bw_preset_store_delete(&store, "demo", 4u, &ap_after);
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif
    BW_TEST_PASS("preset serialization/store perform no dynamic allocation");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"presets_serialization_roundtrip", test_serialization_roundtrip},
    {"presets_crc_corruption", test_crc_corruption},
    {"presets_version_mismatch", test_version_mismatch},
    {"presets_truncation_oversize", test_truncation_oversize},
    {"presets_name_validation", test_name_validation},
    {"presets_capacity_limits", test_capacity_limits},
    {"presets_delete_list_logic", test_delete_list_logic},
    {"presets_autoplay_boot", test_autoplay_boot},
    {"presets_storage_failures", test_storage_failures},
    {"presets_no_dynamic_allocation", test_no_dynamic_allocation},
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
