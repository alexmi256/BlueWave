#include "presets.h"

#include <string.h>

#include "synth.h"

_Static_assert(BW_PRESET_BLOB_MAX_LEN == 3366u,
               "docs/protocol.md section 7.4.6 max preset blob is 3366 B");
_Static_assert(BW_PRESET_BLOB_HEADER_LEN == 36u,
               "preset header layout changed; update docs/protocol.md 7.4.6");

static uint16_t rd_u16_le(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | (uint16_t)((uint16_t)p[1] << 8));
}

static void wr_u16_le(uint8_t *p, uint16_t value)
{
    p[0] = (uint8_t)(value & 0xFFu);
    p[1] = (uint8_t)((value >> 8) & 0xFFu);
}

uint16_t bw_preset_crc16(const uint8_t *data, size_t len)
{
    uint16_t crc = 0xFFFFu;
    if (data == NULL) {
        return crc;
    }
    for (size_t i = 0; i < len; i++) {
        crc ^= (uint16_t)((uint16_t)data[i] << 8);
        for (unsigned bit = 0; bit < 8u; bit++) {
            if ((crc & 0x8000u) != 0u) {
                crc = (uint16_t)((crc << 1) ^ 0x1021u);
            } else {
                crc = (uint16_t)(crc << 1);
            }
        }
    }
    return crc;
}

bool bw_preset_name_valid(const char *name, uint8_t name_len)
{
    if (name == NULL || name_len < 1u ||
        name_len > BW_MAX_PRESET_NAME_LEN) {
        return false;
    }
    for (uint8_t i = 0u; i < name_len; i++) {
        uint8_t c = (uint8_t)name[i];
        if (c < 0x20u || c > 0x7Eu) {
            return false;
        }
    }
    return true;
}

uint16_t bw_preset_blob_length(uint16_t step_count)
{
    if (step_count < 1u || step_count > BW_MAX_SEQUENCE_STEPS) {
        return 0u;
    }
    return (uint16_t)(BW_PRESET_BLOB_OVERHEAD +
                      (uint32_t)step_count * BW_SEQUENCER_WIRE_STEP_SIZE);
}

static bool loop_metadata_valid(uint8_t loop_mode, uint16_t loop_count)
{
    if (loop_mode > (uint8_t)BW_SEQ_LOOP_FOREVER) {
        return false;
    }
    if (loop_mode == (uint8_t)BW_SEQ_LOOP_REPEAT) {
        return loop_count >= 1u;
    }
    return loop_count == 0u;
}

static bool motor_equal(const bw_motor_params_t *a,
                        const bw_motor_params_t *b)
{
    return a->waveform == b->waveform &&
           a->frequency_hz == b->frequency_hz &&
           a->amplitude_pct == b->amplitude_pct &&
           a->phase_deg == b->phase_deg && a->ramp_ms == b->ramp_ms;
}

static bool table_valid(const bw_seq_table_t *table)
{
    if (table == NULL || table->step_count < 1u ||
        table->step_count > BW_MAX_SEQUENCE_STEPS) {
        return false;
    }
    if (!loop_metadata_valid(table->loop_mode, table->loop_count)) {
        return false;
    }
    for (uint16_t i = 0u; i < table->step_count; i++) {
        const bw_sequencer_step_t *step = &table->steps[i];
        if (step->duration_ms < BW_STEP_MIN_MS) {
            return false;
        }
        for (uint8_t v = 0u; v < BW_SYNTH_VOICES; v++) {
            bw_motor_params_t normalized = step->motor[v];
            if (!bw_synth_normalize_motor_params(&normalized) ||
                !motor_equal(&normalized, &step->motor[v])) {
                return false;
            }
        }
    }
    return true;
}

bw_preset_result_t bw_preset_blob_encode(
    const char *name, uint8_t name_len, const bw_seq_table_t *table,
    uint8_t *out, size_t out_cap, size_t *out_len)
{
    if (!bw_preset_name_valid(name, name_len) || table == NULL ||
        out == NULL || out_len == NULL) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    uint16_t expected = bw_preset_blob_length(table->step_count);
    if (expected == 0u || !table_valid(table)) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    if (out_cap < (size_t)expected) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }

    memset(out, 0, (size_t)expected);
    out[0] = BW_PRESET_BLOB_MAGIC_0;
    out[1] = BW_PRESET_BLOB_MAGIC_1;
    out[2] = BW_PRESET_BLOB_MAGIC_2;
    out[3] = BW_PRESET_BLOB_MAGIC_3;
    out[4] = BW_PRESET_BLOB_VERSION;
    out[5] = table->loop_mode;
    wr_u16_le(out + 6, table->loop_count);
    wr_u16_le(out + 8, table->step_count);
    wr_u16_le(out + 10, expected);
    memcpy(out + 12, name, name_len); /* remaining name bytes stay NUL */
    for (uint16_t i = 0u; i < table->step_count; i++) {
        bw_sequencer_step_to_wire(
            &table->steps[i],
            out + BW_PRESET_BLOB_STEPS_OFFSET +
                (size_t)i * BW_SEQUENCER_WIRE_STEP_SIZE);
    }
    size_t crc_offset = (size_t)expected - 2u;
    uint16_t crc = bw_preset_crc16(out, crc_offset);
    wr_u16_le(out + crc_offset, crc);
    *out_len = (size_t)expected;
    return BW_PRESET_OK;
}

/*
 * Extract the fixed-size printable name field from a raw blob without
 * checking magic/CRC. Used to identify entries for list/delete/overwrite and
 * to distinguish PRESET_INVALID from PRESET_NOT_FOUND on load/boot.
 */
static bool blob_extract_name(const uint8_t *blob, size_t blob_len,
                              char out[BW_MAX_PRESET_NAME_LEN + 1u],
                              uint8_t *out_len)
{
    if (blob == NULL || blob_len < BW_PRESET_BLOB_HEADER_LEN) {
        return false;
    }
    const uint8_t *field = blob + 12u;
    uint8_t len = 0u;
    while (len < BW_MAX_PRESET_NAME_LEN && field[len] != 0u) {
        len++;
    }
    if (len < 1u) {
        return false;
    }
    for (uint8_t i = 0u; i < len; i++) {
        if (field[i] < 0x20u || field[i] > 0x7Eu) {
            return false;
        }
    }
    for (uint8_t i = len; i < BW_MAX_PRESET_NAME_LEN; i++) {
        if (field[i] != 0u) {
            return false;
        }
    }
    memcpy(out, field, len);
    out[len] = '\0';
    if (out_len != NULL) {
        *out_len = len;
    }
    return true;
}

static bw_preset_result_t blob_decode_internal(
    const uint8_t *blob, size_t blob_len,
    bw_seq_table_t *table_out, char name_out[BW_MAX_PRESET_NAME_LEN + 1u],
    uint8_t *name_len_out)
{
    if (blob == NULL || blob_len < BW_PRESET_BLOB_OVERHEAD ||
        blob_len > BW_PRESET_BLOB_MAX_LEN) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }
    if (blob[0] != BW_PRESET_BLOB_MAGIC_0 ||
        blob[1] != BW_PRESET_BLOB_MAGIC_1 ||
        blob[2] != BW_PRESET_BLOB_MAGIC_2 ||
        blob[3] != BW_PRESET_BLOB_MAGIC_3) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }
    if (blob[4] != BW_PRESET_BLOB_VERSION) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }

    uint8_t loop_mode = blob[5];
    uint16_t loop_count = rd_u16_le(blob + 6);
    uint16_t step_count = rd_u16_le(blob + 8);
    uint16_t declared_len = rd_u16_le(blob + 10);
    if (!loop_metadata_valid(loop_mode, loop_count)) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }
    uint16_t expected = bw_preset_blob_length(step_count);
    if (expected == 0u || declared_len != expected ||
        blob_len != (size_t)expected) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }
    uint16_t stored_crc = rd_u16_le(blob + blob_len - 2u);
    if (stored_crc != bw_preset_crc16(blob, blob_len - 2u)) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }

    char name[BW_MAX_PRESET_NAME_LEN + 1u];
    uint8_t name_len = 0u;
    if (!blob_extract_name(blob, blob_len, name, &name_len)) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }

    /*
     * Validate every step before writing anything to table_out so the output
     * is never partially applied. Using one step of scratch (not a full
     * bw_seq_table_t local) keeps the render/control task stack small.
     */
    for (uint16_t i = 0u; i < step_count; i++) {
        const uint8_t *wire = blob + BW_PRESET_BLOB_STEPS_OFFSET +
                              (size_t)i * BW_SEQUENCER_WIRE_STEP_SIZE;
        bw_sequencer_step_t check;
        if (!bw_sequencer_step_from_wire(wire, &check)) {
            return BW_PRESET_ERR_PRESET_INVALID;
        }
    }

    if (table_out != NULL) {
        memset(table_out, 0, sizeof(*table_out));
        table_out->loop_mode = loop_mode;
        table_out->loop_count = loop_count;
        table_out->step_count = step_count;
        for (uint16_t i = 0u; i < step_count; i++) {
            const uint8_t *wire = blob + BW_PRESET_BLOB_STEPS_OFFSET +
                                  (size_t)i * BW_SEQUENCER_WIRE_STEP_SIZE;
            (void)bw_sequencer_step_from_wire(wire, &table_out->steps[i]);
        }
    }
    if (name_out != NULL) {
        memcpy(name_out, name, (size_t)name_len + 1u);
    }
    if (name_len_out != NULL) {
        *name_len_out = name_len;
    }
    return BW_PRESET_OK;
}

bw_preset_result_t bw_preset_blob_decode(
    const uint8_t *blob, size_t blob_len, bw_seq_table_t *table_out,
    char name_out[BW_MAX_PRESET_NAME_LEN + 1u], uint8_t *name_len_out)
{
    if (table_out == NULL) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    return blob_decode_internal(blob, blob_len, table_out, name_out,
                                name_len_out);
}

void bw_preset_store_init(bw_preset_store_t *store,
                          const bw_preset_backend_t *backend)
{
    if (store == NULL) {
        return;
    }
    memset(store, 0, sizeof(*store));
    store->backend = backend;
}

static bool store_usable(const bw_preset_store_t *store)
{
    return store != NULL && store->backend != NULL &&
           store->backend->read_slot != NULL &&
           store->backend->write_slot != NULL &&
           store->backend->erase_slot != NULL &&
           store->backend->read_autoplay != NULL &&
           store->backend->write_autoplay != NULL;
}

static bw_preset_result_t read_slot(bw_preset_store_t *store, uint8_t slot,
                                    size_t *len_out)
{
    size_t len = 0u;
    bw_preset_io_result_t io = store->backend->read_slot(
        store->backend->ctx, slot, store->scratch, sizeof(store->scratch),
        &len);
    if (io == BW_PRESET_IO_OK) {
        if (len > sizeof(store->scratch)) {
            return BW_PRESET_ERR_STORAGE_IO;
        }
        *len_out = len;
        return BW_PRESET_OK;
    }
    if (io == BW_PRESET_IO_NOT_FOUND) {
        return BW_PRESET_ERR_PRESET_NOT_FOUND;
    }
    if (io == BW_PRESET_IO_INVALID) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }
    return BW_PRESET_ERR_STORAGE_IO;
}

/*
 * Scan slots for a matching stored name. On match returns OK and sets
 * *slot_out + *len_out (scratch still holds the raw blob). If absent returns
 * PRESET_NOT_FOUND. Also reports the first empty slot via *empty_slot_out
 * (BW_MAX_PRESETS when none) when non-NULL.
 */
static bw_preset_result_t find_name(bw_preset_store_t *store,
                                    const char *name, uint8_t name_len,
                                    uint8_t *slot_out, size_t *len_out,
                                    uint8_t *empty_slot_out)
{
    uint8_t empty = (uint8_t)BW_MAX_PRESETS;
    for (uint8_t slot = 0u; slot < BW_MAX_PRESETS; slot++) {
        size_t len = 0u;
        bw_preset_result_t r = read_slot(store, slot, &len);
        if (r == BW_PRESET_ERR_PRESET_NOT_FOUND) {
            if (empty == (uint8_t)BW_MAX_PRESETS) {
                empty = slot;
            }
            continue;
        }
        if (r != BW_PRESET_OK) {
            if (empty_slot_out != NULL) {
                *empty_slot_out = empty;
            }
            return r;
        }
        char stored_name[BW_MAX_PRESET_NAME_LEN + 1u];
        uint8_t stored_len = 0u;
        if (blob_extract_name(store->scratch, len, stored_name, &stored_len) &&
            stored_len == name_len &&
            memcmp(stored_name, name, name_len) == 0) {
            *slot_out = slot;
            *len_out = len;
            if (empty_slot_out != NULL) {
                *empty_slot_out = empty;
            }
            return BW_PRESET_OK;
        }
    }
    if (empty_slot_out != NULL) {
        *empty_slot_out = empty;
    }
    return BW_PRESET_ERR_PRESET_NOT_FOUND;
}

bw_preset_result_t bw_preset_store_save(
    bw_preset_store_t *store, const char *name, uint8_t name_len,
    const bw_seq_table_t *table)
{
    if (!store_usable(store) || !bw_preset_name_valid(name, name_len) ||
        table == NULL) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    if (!table_valid(table)) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }

    uint8_t slot = 0u;
    size_t existing_len = 0u;
    uint8_t empty = (uint8_t)BW_MAX_PRESETS;
    bw_preset_result_t found = find_name(store, name, name_len, &slot,
                                         &existing_len, &empty);
    if (found == BW_PRESET_OK) {
        /* Overwrite existing slot. */
    } else if (found == BW_PRESET_ERR_PRESET_NOT_FOUND) {
        if (empty >= (uint8_t)BW_MAX_PRESETS) {
            return BW_PRESET_ERR_STORAGE_FULL;
        }
        slot = empty;
    } else {
        return found;
    }

    size_t blob_len = 0u;
    bw_preset_result_t enc = bw_preset_blob_encode(
        name, name_len, table, store->scratch, sizeof(store->scratch),
        &blob_len);
    if (enc != BW_PRESET_OK) {
        return enc;
    }
    bw_preset_io_result_t io = store->backend->write_slot(
        store->backend->ctx, slot, store->scratch, blob_len);
    if (io != BW_PRESET_IO_OK) {
        return BW_PRESET_ERR_STORAGE_IO;
    }
    return BW_PRESET_OK;
}

bw_preset_result_t bw_preset_store_load(
    bw_preset_store_t *store, const char *name, uint8_t name_len,
    bw_seq_table_t *table_out)
{
    if (!store_usable(store) || !bw_preset_name_valid(name, name_len) ||
        table_out == NULL) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    uint8_t slot = 0u;
    size_t len = 0u;
    bw_preset_result_t found =
        find_name(store, name, name_len, &slot, &len, NULL);
    if (found != BW_PRESET_OK) {
        return found;
    }
    return blob_decode_internal(store->scratch, len, table_out, NULL, NULL);
}

bw_preset_result_t bw_preset_store_delete(
    bw_preset_store_t *store, const char *name, uint8_t name_len,
    uint8_t *autoplay_enabled_after)
{
    if (!store_usable(store) || !bw_preset_name_valid(name, name_len)) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }

    uint8_t slot = 0u;
    size_t len = 0u;
    bw_preset_result_t found =
        find_name(store, name, name_len, &slot, &len, NULL);
    if (found != BW_PRESET_OK) {
        return found;
    }

    /* Read the autoplay flag before mutating anything. */
    uint8_t autoplay_enabled = 0u;
    char autoplay_name[BW_MAX_PRESET_NAME_LEN + 1u];
    uint8_t autoplay_len = 0u;
    bw_preset_io_result_t aio = store->backend->read_autoplay(
        store->backend->ctx, &autoplay_enabled, autoplay_name,
        &autoplay_len);
    if (aio == BW_PRESET_IO_NOT_FOUND) {
        autoplay_enabled = 0u;
        autoplay_len = 0u;
        autoplay_name[0] = '\0';
    } else if (aio == BW_PRESET_IO_INVALID) {
        return BW_PRESET_ERR_PRESET_INVALID;
    } else if (aio != BW_PRESET_IO_OK) {
        return BW_PRESET_ERR_STORAGE_IO;
    }
    bool clears_autoplay =
        autoplay_enabled == 1u && autoplay_len == name_len &&
        memcmp(autoplay_name, name, name_len) == 0;

    /* Keep the raw blob in scratch for rollback if the metadata update fails. */
    bw_preset_io_result_t eio =
        store->backend->erase_slot(store->backend->ctx, slot);
    if (eio != BW_PRESET_IO_OK && eio != BW_PRESET_IO_NOT_FOUND) {
        return BW_PRESET_ERR_STORAGE_IO;
    }
    if (clears_autoplay) {
        bw_preset_io_result_t wio = store->backend->write_autoplay(
            store->backend->ctx, 0u, "", 0u);
        if (wio != BW_PRESET_IO_OK) {
            /* Restore the deleted blob so the operation is all-or-nothing. */
            (void)store->backend->write_slot(
                store->backend->ctx, slot, store->scratch, len);
            return BW_PRESET_ERR_STORAGE_IO;
        }
        autoplay_enabled = 0u;
    }
    if (autoplay_enabled_after != NULL) {
        *autoplay_enabled_after = autoplay_enabled;
    }
    return BW_PRESET_OK;
}

bw_preset_result_t bw_preset_store_get_autoplay(
    bw_preset_store_t *store, uint8_t *enabled,
    char name[BW_MAX_PRESET_NAME_LEN + 1u], uint8_t *name_len)
{
    if (!store_usable(store) || enabled == NULL) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    char local_name[BW_MAX_PRESET_NAME_LEN + 1u];
    uint8_t local_len = 0u;
    bw_preset_io_result_t io = store->backend->read_autoplay(
        store->backend->ctx, enabled, local_name, &local_len);
    if (io == BW_PRESET_IO_NOT_FOUND) {
        *enabled = 0u;
        local_len = 0u;
        local_name[0] = '\0';
    } else if (io == BW_PRESET_IO_INVALID) {
        return BW_PRESET_ERR_PRESET_INVALID;
    } else if (io != BW_PRESET_IO_OK) {
        return BW_PRESET_ERR_STORAGE_IO;
    }
    if (*enabled > 1u) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }
    if (*enabled == 1u && !bw_preset_name_valid(local_name, local_len)) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }
    if (*enabled == 0u && local_len != 0u) {
        return BW_PRESET_ERR_PRESET_INVALID;
    }
    if (name != NULL) {
        memcpy(name, local_name, (size_t)local_len + 1u);
    }
    if (name_len != NULL) {
        *name_len = local_len;
    }
    return BW_PRESET_OK;
}

bw_preset_result_t bw_preset_store_set_autoplay(
    bw_preset_store_t *store, uint8_t enabled, const char *name,
    uint8_t name_len)
{
    if (!store_usable(store)) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    if (enabled == 0u) {
        if (name_len != 0u) {
            return BW_PRESET_ERR_BAD_ARGUMENT;
        }
        bw_preset_io_result_t io = store->backend->write_autoplay(
            store->backend->ctx, 0u, "", 0u);
        return io == BW_PRESET_IO_OK ? BW_PRESET_OK
                                     : BW_PRESET_ERR_STORAGE_IO;
    }
    if (enabled != 1u || !bw_preset_name_valid(name, name_len)) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    uint8_t slot = 0u;
    size_t len = 0u;
    bw_preset_result_t found =
        find_name(store, name, name_len, &slot, &len, NULL);
    if (found != BW_PRESET_OK) {
        return found;
    }
    bw_preset_io_result_t io = store->backend->write_autoplay(
        store->backend->ctx, 1u, name, name_len);
    return io == BW_PRESET_IO_OK ? BW_PRESET_OK
                                 : BW_PRESET_ERR_STORAGE_IO;
}

static int name_compare(const char *a, uint8_t a_len, const char *b,
                        uint8_t b_len)
{
    uint8_t min_len = a_len < b_len ? a_len : b_len;
    int cmp = memcmp(a, b, min_len);
    if (cmp != 0) {
        return cmp;
    }
    if (a_len < b_len) {
        return -1;
    }
    if (a_len > b_len) {
        return 1;
    }
    return 0;
}

bw_preset_result_t bw_preset_store_list(
    bw_preset_store_t *store, bw_preset_list_t *out)
{
    if (!store_usable(store) || out == NULL) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    memset(out, 0, sizeof(*out));

    for (uint8_t slot = 0u; slot < BW_MAX_PRESETS; slot++) {
        size_t len = 0u;
        bw_preset_result_t r = read_slot(store, slot, &len);
        if (r == BW_PRESET_ERR_PRESET_NOT_FOUND) {
            continue;
        }
        if (r != BW_PRESET_OK) {
            return r;
        }
        char name[BW_MAX_PRESET_NAME_LEN + 1u];
        uint8_t name_len = 0u;
        if (!blob_extract_name(store->scratch, len, name, &name_len)) {
            continue; /* not an identifiable preset entry */
        }
        bool duplicate = false;
        for (uint8_t i = 0u; i < out->count; i++) {
            if (out->name_len[i] == name_len &&
                memcmp(out->names[i], name, name_len) == 0) {
                duplicate = true;
                break;
            }
        }
        if (duplicate) {
            continue;
        }
        if (out->count >= BW_MAX_PRESETS) {
            break;
        }
        uint8_t idx = out->count;
        out->name_len[idx] = name_len;
        memcpy(out->names[idx], name, (size_t)name_len + 1u);
        out->count = (uint8_t)(idx + 1u);
    }

    /* Insertion sort ascending by raw ASCII bytes (<= 16 entries). */
    for (uint8_t i = 1u; i < out->count; i++) {
        uint8_t j = i;
        while (j > 0u &&
               name_compare(out->names[j - 1u], out->name_len[j - 1u],
                            out->names[j], out->name_len[j]) > 0) {
            char tmp_name[BW_MAX_PRESET_NAME_LEN + 1u];
            memcpy(tmp_name, out->names[j - 1u], sizeof(tmp_name));
            uint8_t tmp_len = out->name_len[j - 1u];
            memcpy(out->names[j - 1u], out->names[j], sizeof(tmp_name));
            out->name_len[j - 1u] = out->name_len[j];
            memcpy(out->names[j], tmp_name, sizeof(tmp_name));
            out->name_len[j] = tmp_len;
            j--;
        }
    }

    uint8_t enabled = 0u;
    char ap_name[BW_MAX_PRESET_NAME_LEN + 1u];
    uint8_t ap_len = 0u;
    bw_preset_result_t ar =
        bw_preset_store_get_autoplay(store, &enabled, ap_name, &ap_len);
    if (ar != BW_PRESET_OK) {
        return ar;
    }
    out->autoplay_enabled = enabled;
    out->autoplay_name_len = ap_len;
    memcpy(out->autoplay_name, ap_name, (size_t)ap_len + 1u);
    return BW_PRESET_OK;
}

bool bw_preset_list_encode(const bw_preset_list_t *list, uint8_t *out,
                           size_t out_cap, size_t *out_len)
{
    if (list == NULL || out == NULL || out_len == NULL ||
        list->count > BW_MAX_PRESETS ||
        list->autoplay_enabled > 1u ||
        list->autoplay_name_len > BW_MAX_PRESET_NAME_LEN) {
        return false;
    }
    if (list->autoplay_enabled == 1u &&
        !bw_preset_name_valid(list->autoplay_name,
                              list->autoplay_name_len)) {
        return false;
    }
    if (list->autoplay_enabled == 0u && list->autoplay_name_len != 0u) {
        return false;
    }
    size_t needed =
        3u + (size_t)list->autoplay_name_len;
    for (uint8_t i = 0u; i < list->count; i++) {
        if (!bw_preset_name_valid(list->names[i], list->name_len[i])) {
            return false;
        }
        if (i > 0u &&
            name_compare(list->names[i - 1u], list->name_len[i - 1u],
                         list->names[i], list->name_len[i]) >= 0) {
            return false; /* must be strictly ascending */
        }
        needed += 1u + (size_t)list->name_len[i];
    }
    if (needed > 427u || out_cap < needed) {
        return false;
    }
    size_t off = 0u;
    out[off++] = list->count;
    out[off++] = list->autoplay_enabled;
    out[off++] = list->autoplay_name_len;
    if (list->autoplay_name_len > 0u) {
        memcpy(out + off, list->autoplay_name, list->autoplay_name_len);
        off += list->autoplay_name_len;
    }
    for (uint8_t i = 0u; i < list->count; i++) {
        out[off++] = list->name_len[i];
        memcpy(out + off, list->names[i], list->name_len[i]);
        off += list->name_len[i];
    }
    *out_len = off;
    return true;
}

void bw_preset_job_execute(bw_preset_store_t *store,
                           const bw_preset_job_request_t *request,
                           bw_preset_job_result_t *result)
{
    if (result == NULL) {
        return;
    }
    memset(result, 0, sizeof(*result));
    result->result = BW_PRESET_ERR_BAD_ARGUMENT;
    if (store == NULL || request == NULL) {
        return;
    }

    switch (request->kind) {
    case BW_PRESET_JOB_SAVE:
        result->result = bw_preset_store_save(
            store, request->name, request->name_len, &request->table);
        break;

    case BW_PRESET_JOB_LOAD:
        result->result = bw_preset_store_load(
            store, request->name, request->name_len, &result->payload.table);
        if (result->result == BW_PRESET_OK) {
            result->has_table = 1u;
        }
        break;

    case BW_PRESET_JOB_DELETE: {
        uint8_t autoplay_after = 0u;
        result->result = bw_preset_store_delete(
            store, request->name, request->name_len, &autoplay_after);
        if (result->result == BW_PRESET_OK) {
            result->autoplay_enabled = autoplay_after != 0u ? 1u : 0u;
        }
        break;
    }

    case BW_PRESET_JOB_LIST: {
        bw_preset_list_t list;
        result->result = bw_preset_store_list(store, &list);
        if (result->result == BW_PRESET_OK) {
            size_t len = 0u;
            if (!bw_preset_list_encode(&list, result->payload.data,
                                       sizeof(result->payload.data), &len)) {
                result->result = BW_PRESET_ERR_BAD_FRAME;
                result->data_len = 0u;
            } else {
                result->data_len = (uint16_t)len;
            }
        }
        break;
    }

    case BW_PRESET_JOB_SET_AUTOPLAY:
        result->result = bw_preset_store_set_autoplay(
            store, request->enabled, request->name, request->name_len);
        if (result->result == BW_PRESET_OK) {
            result->autoplay_enabled =
                request->enabled != 0u ? 1u : 0u;
        }
        break;

    default:
        result->result = BW_PRESET_ERR_BAD_ARGUMENT;
        break;
    }
}

bw_preset_result_t bw_preset_store_boot(
    bw_preset_store_t *store, bw_seq_table_t *table_out,
    uint8_t *autoplay_enabled_out)
{
    if (!store_usable(store)) {
        if (autoplay_enabled_out != NULL) {
            *autoplay_enabled_out = 0u;
        }
        return BW_PRESET_ERR_STORAGE_IO;
    }
    uint8_t enabled = 0u;
    char name[BW_MAX_PRESET_NAME_LEN + 1u];
    uint8_t name_len = 0u;
    bw_preset_result_t r =
        bw_preset_store_get_autoplay(store, &enabled, name, &name_len);
    if (r != BW_PRESET_OK) {
        if (autoplay_enabled_out != NULL) {
            *autoplay_enabled_out = 0u;
        }
        return r;
    }
    if (autoplay_enabled_out != NULL) {
        *autoplay_enabled_out = enabled;
    }
    if (enabled == 0u) {
        return BW_PRESET_OK;
    }
    if (table_out == NULL) {
        return BW_PRESET_ERR_BAD_ARGUMENT;
    }
    /* Decode straight into the caller's table after full validation; on any
     * error the output table is left untouched. */
    return bw_preset_store_load(store, name, name_len, table_out);
}
