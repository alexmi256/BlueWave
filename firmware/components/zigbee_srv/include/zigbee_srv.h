#ifndef BLUEWAVE_ZIGBEE_SRV_H
#define BLUEWAVE_ZIGBEE_SRV_H

/*
 * ESP-Zigbee-SDK adapter for the BlueWave Zigbee transport (issue #99).
 *
 * Creates endpoint 1 (Basic + Identify + manufacturer-specific custom
 * cluster 0xFC00, manufacturer code 0x1132) as a Router and bridges ZCL
 * attribute reads/writes, reporting and network-loss signals to the pure
 * zigbee_bridge layer. ZCL callbacks only post lock-free mailbox events;
 * a low-priority sync task updates ZCL attribute values/reports under the
 * Zigbee stack lock, and the render task owns the audio engine.
 */

#include <stdint.h>

#include "esp_err.h"
#include "zigbee_bridge.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Start the Zigbee stack task and attribute sync task. The caller owns
 * `bridge` (static storage) and must have called bw_zb_bridge_init();
 * nvs_flash_init() must have been called before this function.
 * `sw_version` is reported as Basic SWBuildID (char* string) and
 * `app_version` as Basic ApplicationVersion. */
esp_err_t bw_zigbee_srv_start(bw_zb_bridge_t *bridge, const char *sw_version,
                              uint8_t app_version);

/*
 * BlueWave Zigbee NVS persistence adapter (namespace "bw_zigbee", key
 * "state", fixed 50-byte blob; docs/zigbee-cluster.md section 10).
 * nvs_flash_init() must have been called first. The app loads the blob and
 * restores it with bw_zb_bridge_load_persist() before the render task starts;
 * the sync task saves changed state off the render path. Factory reset erases
 * the namespace. All functions use the same static NVS handle.
 */
esp_err_t bw_zigbee_nvs_load(uint8_t *out, size_t out_cap, size_t *out_len);
esp_err_t bw_zigbee_nvs_save(const uint8_t *data, size_t len);
esp_err_t bw_zigbee_nvs_erase(void);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_ZIGBEE_SRV_H */
