#ifndef BLUEWAVE_CONTROL_H
#define BLUEWAVE_CONTROL_H

/*
 * Pure live-control dispatcher, lease state machine and status composer
 * (docs/protocol.md sections 6-7). Runs on the render task at block
 * boundaries; no ESP-IDF calls, no heap allocation, host-testable. Preset
 * commands may use non-blocking submit/poll hooks so NVS I/O runs on a
 * separate worker task rather than the render task.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "ble_exec.h"
#include "protocol.h"
#include "synth.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Non-blocking hooks for offloading NVS preset jobs off the render task. */
typedef bool (*bw_control_preset_submit_fn)(
    void *ctx, const bw_preset_job_request_t *request);
typedef bool (*bw_control_preset_poll_fn)(
    void *ctx, bw_preset_job_result_t *result);

typedef struct {
    uint8_t fw_major;
    uint8_t fw_minor;
    uint8_t fw_patch;
    uint8_t active_mask;
    const bw_preset_backend_t *preset_backend;
    void *preset_ctx;
    bw_control_preset_submit_fn preset_submit;
    bw_control_preset_poll_fn preset_poll;
    bw_exec_random_seed_fn random_seed;
    void *random_seed_ctx;
} bw_control_config_t;

typedef struct {
    bw_exec_t exec;
    bool connected;
    bool notifications_enabled;
    bool lease_active;
    uint32_t lease_deadline_ms;
    bool status_dirty;
    bool status_sent_once;
    uint32_t last_status_ms;
    uint16_t notify_seq;
    uint32_t link_epoch;
    bool link_epoch_seen;
    void *preset_ctx;
    bw_control_preset_submit_fn preset_submit;
    bw_control_preset_poll_fn preset_poll;
    bool preset_pending;
    uint16_t preset_seq;
    uint8_t preset_opcode;
    uint32_t preset_link_epoch;
    bw_preset_job_request_t preset_request;
    bw_preset_job_result_t preset_result;
} bw_control_t;

void bw_control_init(bw_control_t *ctrl, const bw_control_config_t *cfg);
/* Run the validated NVS autoplay boot path before the first render block.
 * Leaves motors silent on absent/corrupt/wrong-version data (invariant I6).
 * Returns true when boot changed engine state (started autoplay or latched
 * an error). */
bool bw_control_boot(bw_control_t *ctrl);
void bw_control_connect(bw_control_t *ctrl, uint32_t now_ms);
void bw_control_disconnect(bw_control_t *ctrl, uint32_t now_ms);
void bw_control_set_notifications(bw_control_t *ctrl, bool enabled);

/* Poll the transport link snapshot once per render block. Any epoch change is
 * a link transition (including a disconnect+reconnect between polls): the
 * old link is disconnected first so live output ramps to silence, then a
 * connected link starts a fresh lease without resuming output. */
void bw_control_sync_link(bw_control_t *ctrl, bool connected,
                          bool notifications_enabled, uint32_t link_epoch,
                          uint32_t now_ms);

/* Lease timeout check; call once per render block boundary. */
void bw_control_tick(bw_control_t *ctrl, uint32_t now_ms);

/*
 * Handle one complete COMMAND frame assembled by the transport. Builds the
 * RESPONSE frame (including frame/argument error responses). Refreshes the
 * lease on every frame that passes frame validation (known opcode + exact
 * payload length).
 * Returns BW_ERR_OK when a response was written.
 */
uint8_t bw_control_process_frame(bw_control_t *ctrl, const uint8_t *frame,
                                 size_t frame_len, uint32_t now_ms,
                                 uint8_t *response_out, size_t response_cap,
                                 size_t *response_len);

/* True while a preset job handed to the off-render worker is outstanding. */
bool bw_control_preset_busy(const bw_control_t *ctrl);

/*
 * Poll the off-render preset worker once (non-blocking). When its result is
 * ready, apply it to the engine at this block boundary and encode the
 * RESPONSE. Returns false while no job/result is ready; returns true when
 * the pending job was consumed, with *response_len == 0 if the link changed
 * and the response must be dropped.
 */
bool bw_control_poll_preset_result(bw_control_t *ctrl, uint8_t *response_out,
                                   size_t response_cap, size_t *response_len);

/* Build the error RESPONSE for a transport chunk-envelope failure. */
uint8_t bw_control_process_chunk_error(bw_control_t *ctrl, uint8_t error_code,
                                       bool has_seq, uint16_t seq,
                                       bool has_opcode, uint8_t opcode,
                                       uint8_t *response_out,
                                       size_t response_cap,
                                       size_t *response_len);

/* Return true and write the next STATUS notification when pending, enabled
 * and the 100 ms throttle permits it (latest-wins coalescing). */
bool bw_control_poll_status(bw_control_t *ctrl, uint32_t now_ms,
                            uint8_t *notify_out, size_t notify_cap,
                            size_t *notify_len);

void bw_control_render(bw_control_t *ctrl, int16_t *const out[BW_SYNTH_VOICES],
                       size_t frames);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_CONTROL_H */
