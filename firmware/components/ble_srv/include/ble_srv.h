#ifndef BLUEWAVE_BLE_SRV_H
#define BLUEWAVE_BLE_SRV_H

/*
 * NimBLE GATT transport adapter for BlueWave (docs/protocol.md section 2,
 * docs/02-architecture.md section 3, issue #16).
 *
 * GATT callbacks run in the NimBLE host task. They reassemble chunked RX
 * frames with the pure protocol module and post transport events (complete
 * frames, chunk errors, connect/disconnect/subscribe) to the control/render
 * task; they never touch engine state. TX RESPONSE/STATUS frames are queued
 * by the control task and serialized by a dedicated TX task, one complete
 * frame (all of its chunks) at a time, with responses taking priority over
 * the latest-wins pending status snapshot.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "protocol.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    BW_BLE_EVENT_RX_FRAME = 1,
    BW_BLE_EVENT_CHUNK_ERROR
} bw_ble_event_type_t;

typedef struct {
    bool connected;
    uint32_t epoch;
    bool notifications_enabled;
} bw_ble_link_state_t;

typedef struct {
    bw_ble_event_type_t type;
    uint32_t now_ms;
    uint32_t link_epoch;
    uint16_t frame_len; /* RX_FRAME */
    uint8_t frame[BW_MAX_FRAME_LEN];
    uint8_t error_code; /* CHUNK_ERROR */
    bool has_seq;
    uint16_t seq;
    bool has_opcode;
    uint8_t opcode;
} bw_ble_event_t;

/*
 * Initialize NimBLE, register the BlueWave 128-bit service/characteristics,
 * start the TX task and begin connectable advertising as "BlueWave".
 * nvs_flash_init() must have been called by the app first.
 */
esp_err_t ble_srv_start(void);

/*
 * Snapshot the current link state. The control/render task polls this each
 * render block so connect/disconnect/subscribe transitions (and the epoch
 * bump on every link change) can never be lost to a busy event queue.
 */
void ble_srv_get_link_state(bw_ble_link_state_t *state);

/* Pop the next RX transport event for the control/render task (non-blocking
 * for timeout_ms == 0). Returns false when none is pending. */
bool ble_srv_receive_event(bw_ble_event_t *event, uint32_t timeout_ms);

/* True while the response queue has a free slot. The render task's single
 * response producer checks this before popping an event so RESPONSE frames
 * are never dropped for lack of queue space. */
bool ble_srv_can_enqueue_response(void);

/* Queue a complete RESPONSE or STATUS notification frame for delivery on
 * Status TX. Non-blocking; copies the frame. The status queue has depth one
 * and overwrites older unsent snapshots (latest-wins). */
bool ble_srv_enqueue_response(const uint8_t *frame, size_t len);
bool ble_srv_enqueue_status(const uint8_t *frame, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_BLE_SRV_H */
