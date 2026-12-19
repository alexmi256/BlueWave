#include "presets_nvs.h"

#include <stdio.h>
#include <string.h>

#define AUTOPLAY_META_MAGIC_0 0x42u /* 'B' */
#define AUTOPLAY_META_MAGIC_1 0x57u /* 'W' */
#define AUTOPLAY_META_MAGIC_2 0x41u /* 'A' */
#define AUTOPLAY_META_MAGIC_3 0x31u /* '1' */
#define AUTOPLAY_META_VERSION 1u
#define AUTOPLAY_META_HEADER_LEN 7u
#define AUTOPLAY_META_OVERHEAD 9u /* header 7 + CRC 2 */
#define AUTOPLAY_META_MAX_LEN \
    (AUTOPLAY_META_OVERHEAD + BW_MAX_PRESET_NAME_LEN)

static uint16_t rd_u16_le(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | (uint16_t)((uint16_t)p[1] << 8));
}

static void wr_u16_le(uint8_t *p, uint16_t value)
{
    p[0] = (uint8_t)(value & 0xFFu);
    p[1] = (uint8_t)((value >> 8) & 0xFFu);
}

static void slot_key(uint8_t slot, char key[8])
{
    (void)snprintf(key, 8u, "slot%02u", (unsigned)slot);
}

static bool adapter_ready(void *ctx)
{
    const bw_presets_nvs_t *nvs = (const bw_presets_nvs_t *)ctx;
    return nvs != NULL && nvs->ready;
}

static bw_preset_io_result_t nvs_read_slot(
    void *ctx, uint8_t slot, uint8_t *out, size_t out_cap, size_t *out_len)
{
    if (!adapter_ready(ctx) || out == NULL || out_len == NULL ||
        slot >= BW_MAX_PRESETS) {
        return BW_PRESET_IO_ERROR;
    }
    const bw_presets_nvs_t *nvs = (const bw_presets_nvs_t *)ctx;
    char key[8];
    slot_key(slot, key);
    size_t length = 0u;
    esp_err_t err = nvs_get_blob(nvs->handle, key, NULL, &length);
    if (err == ESP_ERR_NVS_NOT_FOUND) {
        return BW_PRESET_IO_NOT_FOUND;
    }
    if (err != ESP_OK) {
        return BW_PRESET_IO_ERROR;
    }
    if (length > out_cap) {
        return BW_PRESET_IO_INVALID;
    }
    if (length == 0u) {
        return BW_PRESET_IO_INVALID;
    }
    err = nvs_get_blob(nvs->handle, key, out, &length);
    if (err != ESP_OK) {
        return BW_PRESET_IO_ERROR;
    }
    if (length > out_cap) {
        return BW_PRESET_IO_ERROR;
    }
#ifdef BW_TEST_CORRUPT_AUTOPLAY_BLOB
    /* Test build hook (issue #18): flip the stored CRC so boot/LOAD must
     * reject the blob as ERR_PRESET_INVALID and never drive a motor. */
    if (length >= BW_PRESET_BLOB_OVERHEAD) {
        out[length - 1u] ^= 0xFFu;
    }
#endif
    *out_len = length;
    return BW_PRESET_IO_OK;
}

static bw_preset_io_result_t nvs_write_slot(
    void *ctx, uint8_t slot, const uint8_t *data, size_t len)
{
    if (!adapter_ready(ctx) || data == NULL || len == 0u ||
        len > BW_PRESET_BLOB_MAX_LEN || slot >= BW_MAX_PRESETS) {
        return BW_PRESET_IO_ERROR;
    }
    const bw_presets_nvs_t *nvs = (const bw_presets_nvs_t *)ctx;
    char key[8];
    slot_key(slot, key);
    esp_err_t err = nvs_set_blob(nvs->handle, key, data, len);
    if (err != ESP_OK) {
        return BW_PRESET_IO_ERROR;
    }
    err = nvs_commit(nvs->handle);
    return err == ESP_OK ? BW_PRESET_IO_OK : BW_PRESET_IO_ERROR;
}

static bw_preset_io_result_t nvs_erase_slot(void *ctx, uint8_t slot)
{
    if (!adapter_ready(ctx) || slot >= BW_MAX_PRESETS) {
        return BW_PRESET_IO_ERROR;
    }
    const bw_presets_nvs_t *nvs = (const bw_presets_nvs_t *)ctx;
    char key[8];
    slot_key(slot, key);
    esp_err_t err = nvs_erase_key(nvs->handle, key);
    if (err == ESP_ERR_NVS_NOT_FOUND) {
        return BW_PRESET_IO_NOT_FOUND;
    }
    if (err != ESP_OK) {
        return BW_PRESET_IO_ERROR;
    }
    err = nvs_commit(nvs->handle);
    return err == ESP_OK ? BW_PRESET_IO_OK : BW_PRESET_IO_ERROR;
}

static bw_preset_io_result_t nvs_read_autoplay(
    void *ctx, uint8_t *enabled, char name[BW_MAX_PRESET_NAME_LEN + 1u],
    uint8_t *name_len)
{
    if (!adapter_ready(ctx) || enabled == NULL || name == NULL ||
        name_len == NULL) {
        return BW_PRESET_IO_ERROR;
    }
    const bw_presets_nvs_t *nvs = (const bw_presets_nvs_t *)ctx;
    uint8_t meta[AUTOPLAY_META_MAX_LEN];
    size_t length = 0u;
    esp_err_t err = nvs_get_blob(nvs->handle, "autoplay", NULL, &length);
    if (err == ESP_ERR_NVS_NOT_FOUND) {
        return BW_PRESET_IO_NOT_FOUND;
    }
    if (err != ESP_OK) {
        return BW_PRESET_IO_ERROR;
    }
    if (length > sizeof(meta)) {
        return BW_PRESET_IO_INVALID;
    }
    if (length == 0u) {
        return BW_PRESET_IO_INVALID;
    }
    err = nvs_get_blob(nvs->handle, "autoplay", meta, &length);
    if (err != ESP_OK || length > sizeof(meta)) {
        return BW_PRESET_IO_ERROR;
    }
    if (length < AUTOPLAY_META_OVERHEAD ||
        meta[0] != AUTOPLAY_META_MAGIC_0 ||
        meta[1] != AUTOPLAY_META_MAGIC_1 ||
        meta[2] != AUTOPLAY_META_MAGIC_2 ||
        meta[3] != AUTOPLAY_META_MAGIC_3 ||
        meta[4] != AUTOPLAY_META_VERSION) {
        return BW_PRESET_IO_INVALID;
    }
    uint8_t flag = meta[5];
    uint8_t len = meta[6];
    if (flag > 1u || len > BW_MAX_PRESET_NAME_LEN ||
        length != (size_t)AUTOPLAY_META_OVERHEAD + (size_t)len) {
        return BW_PRESET_IO_INVALID;
    }
    uint16_t stored_crc = rd_u16_le(meta + length - 2u);
    if (stored_crc != bw_preset_crc16(meta, length - 2u)) {
        return BW_PRESET_IO_INVALID;
    }
    if (flag == 0u && len != 0u) {
        return BW_PRESET_IO_INVALID;
    }
    if (flag == 1u && !bw_preset_name_valid((const char *)(meta + 7), len)) {
        return BW_PRESET_IO_INVALID;
    }
    *enabled = flag;
    *name_len = len;
    memcpy(name, meta + 7, len);
    name[len] = '\0';
    return BW_PRESET_IO_OK;
}

static bw_preset_io_result_t nvs_write_autoplay(
    void *ctx, uint8_t enabled, const char *name, uint8_t name_len)
{
    if (!adapter_ready(ctx) || enabled > 1u ||
        name_len > BW_MAX_PRESET_NAME_LEN) {
        return BW_PRESET_IO_ERROR;
    }
    if (enabled == 1u && !bw_preset_name_valid(name, name_len)) {
        return BW_PRESET_IO_ERROR;
    }
    if (enabled == 0u && name_len != 0u) {
        return BW_PRESET_IO_ERROR;
    }
    const bw_presets_nvs_t *nvs = (const bw_presets_nvs_t *)ctx;
    uint8_t meta[AUTOPLAY_META_MAX_LEN];
    size_t length = (size_t)AUTOPLAY_META_OVERHEAD + (size_t)name_len;
    memset(meta, 0, length);
    meta[0] = AUTOPLAY_META_MAGIC_0;
    meta[1] = AUTOPLAY_META_MAGIC_1;
    meta[2] = AUTOPLAY_META_MAGIC_2;
    meta[3] = AUTOPLAY_META_MAGIC_3;
    meta[4] = AUTOPLAY_META_VERSION;
    meta[5] = enabled;
    meta[6] = name_len;
    if (name_len > 0u) {
        memcpy(meta + 7, name, name_len);
    }
    wr_u16_le(meta + length - 2u, bw_preset_crc16(meta, length - 2u));

    esp_err_t err = nvs_set_blob(nvs->handle, "autoplay", meta, length);
    if (err != ESP_OK) {
        return BW_PRESET_IO_ERROR;
    }
    err = nvs_commit(nvs->handle);
    return err == ESP_OK ? BW_PRESET_IO_OK : BW_PRESET_IO_ERROR;
}

esp_err_t bw_presets_nvs_open(bw_presets_nvs_t *nvs)
{
    if (nvs == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    memset(nvs, 0, sizeof(*nvs));
    nvs->backend.ctx = nvs;
    nvs->backend.read_slot = nvs_read_slot;
    nvs->backend.write_slot = nvs_write_slot;
    nvs->backend.erase_slot = nvs_erase_slot;
    nvs->backend.read_autoplay = nvs_read_autoplay;
    nvs->backend.write_autoplay = nvs_write_autoplay;

    esp_err_t err = nvs_open(BW_PRESETS_NVS_NAMESPACE, NVS_READWRITE,
                             &nvs->handle);
    nvs->ready = (err == ESP_OK);
    return err;
}

const bw_preset_backend_t *bw_presets_nvs_iface(bw_presets_nvs_t *nvs)
{
    if (nvs == NULL) {
        return NULL;
    }
    return &nvs->backend;
}
