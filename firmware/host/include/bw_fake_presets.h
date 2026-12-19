#ifndef BLUEWAVE_FAKE_PRESETS_H
#define BLUEWAVE_FAKE_PRESETS_H

/* In-memory preset backend for host tests (no ESP-IDF / NVS). */

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "presets.h"

#define BW_FAKE_FAIL_ALL 99

typedef struct {
    bool used[BW_MAX_PRESETS];
    uint8_t data[BW_MAX_PRESETS][BW_PRESET_BLOB_MAX_LEN];
    uint16_t len[BW_MAX_PRESETS];
    bool autoplay_present;
    uint8_t autoplay_enabled;
    uint8_t autoplay_name_len;
    char autoplay_name[BW_MAX_PRESET_NAME_LEN + 1u];
    int fail_read_slot;  /* -1 none, slot index or BW_FAKE_FAIL_ALL */
    int fail_write_slot;
    int fail_erase_slot;
    bool fail_read_autoplay;
    bool fail_write_autoplay;
    unsigned read_slot_calls;
    unsigned write_slot_calls;
    unsigned erase_slot_calls;
    unsigned read_autoplay_calls;
    unsigned write_autoplay_calls;
    bw_preset_backend_t backend;
} bw_fake_presets_t;

static inline void bw_fake_presets_reset_calls(bw_fake_presets_t *f)
{
    f->read_slot_calls = 0u;
    f->write_slot_calls = 0u;
    f->erase_slot_calls = 0u;
    f->read_autoplay_calls = 0u;
    f->write_autoplay_calls = 0u;
}

static inline void bw_fake_presets_init(bw_fake_presets_t *f)
{
    memset(f, 0, sizeof(*f));
    f->fail_read_slot = -1;
    f->fail_write_slot = -1;
    f->fail_erase_slot = -1;
    f->backend.ctx = f;
}

static inline bw_preset_io_result_t bw_fake_read_slot(
    void *ctx, uint8_t slot, uint8_t *out, size_t out_cap, size_t *out_len)
{
    bw_fake_presets_t *f = (bw_fake_presets_t *)ctx;
    if (f == NULL || slot >= BW_MAX_PRESETS || out == NULL ||
        out_len == NULL) {
        return BW_PRESET_IO_ERROR;
    }
    f->read_slot_calls++;
    if (f->fail_read_slot == (int)slot ||
        f->fail_read_slot == BW_FAKE_FAIL_ALL) {
        return BW_PRESET_IO_ERROR;
    }
    if (!f->used[slot]) {
        return BW_PRESET_IO_NOT_FOUND;
    }
    if (f->len[slot] > out_cap) {
        return BW_PRESET_IO_ERROR;
    }
    memcpy(out, f->data[slot], f->len[slot]);
    *out_len = f->len[slot];
    return BW_PRESET_IO_OK;
}

static inline bw_preset_io_result_t bw_fake_write_slot(
    void *ctx, uint8_t slot, const uint8_t *data, size_t len)
{
    bw_fake_presets_t *f = (bw_fake_presets_t *)ctx;
    if (f == NULL || slot >= BW_MAX_PRESETS || data == NULL || len == 0u ||
        len > BW_PRESET_BLOB_MAX_LEN) {
        return BW_PRESET_IO_ERROR;
    }
    f->write_slot_calls++;
    if (f->fail_write_slot == (int)slot ||
        f->fail_write_slot == BW_FAKE_FAIL_ALL) {
        return BW_PRESET_IO_ERROR;
    }
    memcpy(f->data[slot], data, len);
    f->len[slot] = (uint16_t)len;
    f->used[slot] = true;
    return BW_PRESET_IO_OK;
}

static inline bw_preset_io_result_t bw_fake_erase_slot(void *ctx,
                                                       uint8_t slot)
{
    bw_fake_presets_t *f = (bw_fake_presets_t *)ctx;
    if (f == NULL || slot >= BW_MAX_PRESETS) {
        return BW_PRESET_IO_ERROR;
    }
    f->erase_slot_calls++;
    if (f->fail_erase_slot == (int)slot ||
        f->fail_erase_slot == BW_FAKE_FAIL_ALL) {
        return BW_PRESET_IO_ERROR;
    }
    if (!f->used[slot]) {
        return BW_PRESET_IO_NOT_FOUND;
    }
    f->used[slot] = false;
    f->len[slot] = 0u;
    return BW_PRESET_IO_OK;
}

static inline bw_preset_io_result_t bw_fake_read_autoplay(
    void *ctx, uint8_t *enabled, char name[BW_MAX_PRESET_NAME_LEN + 1u],
    uint8_t *name_len)
{
    bw_fake_presets_t *f = (bw_fake_presets_t *)ctx;
    if (f == NULL || enabled == NULL || name == NULL || name_len == NULL) {
        return BW_PRESET_IO_ERROR;
    }
    f->read_autoplay_calls++;
    if (f->fail_read_autoplay) {
        return BW_PRESET_IO_ERROR;
    }
    if (!f->autoplay_present) {
        return BW_PRESET_IO_NOT_FOUND;
    }
    *enabled = f->autoplay_enabled;
    *name_len = f->autoplay_name_len;
    memcpy(name, f->autoplay_name, (size_t)f->autoplay_name_len + 1u);
    return BW_PRESET_IO_OK;
}

static inline bw_preset_io_result_t bw_fake_write_autoplay(
    void *ctx, uint8_t enabled, const char *name, uint8_t name_len)
{
    bw_fake_presets_t *f = (bw_fake_presets_t *)ctx;
    if (f == NULL || enabled > 1u || name_len > BW_MAX_PRESET_NAME_LEN) {
        return BW_PRESET_IO_ERROR;
    }
    f->write_autoplay_calls++;
    if (f->fail_write_autoplay) {
        return BW_PRESET_IO_ERROR;
    }
    f->autoplay_present = true;
    f->autoplay_enabled = enabled;
    f->autoplay_name_len = name_len;
    if (name_len > 0u && name != NULL) {
        memcpy(f->autoplay_name, name, name_len);
    }
    f->autoplay_name[name_len] = '\0';
    return BW_PRESET_IO_OK;
}

static inline const bw_preset_backend_t *bw_fake_presets_backend(
    bw_fake_presets_t *f)
{
    f->backend.read_slot = bw_fake_read_slot;
    f->backend.write_slot = bw_fake_write_slot;
    f->backend.erase_slot = bw_fake_erase_slot;
    f->backend.read_autoplay = bw_fake_read_autoplay;
    f->backend.write_autoplay = bw_fake_write_autoplay;
    return &f->backend;
}

#endif /* BLUEWAVE_FAKE_PRESETS_H */
