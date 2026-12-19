#ifndef BLUEWAVE_PRESETS_NVS_H
#define BLUEWAVE_PRESETS_NVS_H

/*
 * Thin ESP-IDF NVS adapter for the preset store (issue #18).
 *
 * Dedicated namespace "bw_presets":
 *   keys "slot00".."slot15"  one BWP1 blob per preset (<= 3366 B each)
 *   key  "autoplay"          versioned + CRC metadata: flag + 0..24 B name
 *
 * The NVS data partition is sized by firmware/partitions.csv (0x40000 B).
 * All serialization, validation and list/delete logic stays in the pure
 * presets module; this adapter only performs the raw key reads/writes.
 */

#include "esp_err.h"
#include "nvs.h"
#include "presets.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BW_PRESETS_NVS_NAMESPACE "bw_presets"

typedef struct {
    nvs_handle_t handle;
    bool ready;
    bw_preset_backend_t backend;
} bw_presets_nvs_t;

/* Open the namespace read/write. Even on failure the interface is valid and
 * returns STORAGE_IO from every operation so boot fails silent. */
esp_err_t bw_presets_nvs_open(bw_presets_nvs_t *nvs);

/* Backend interface for bw_preset_store_init / bw_exec_config_t. */
const bw_preset_backend_t *bw_presets_nvs_iface(bw_presets_nvs_t *nvs);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_PRESETS_NVS_H */
