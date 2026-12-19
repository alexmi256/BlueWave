#ifndef BLUEWAVE_BLE_EXEC_H
#define BLUEWAVE_BLE_EXEC_H

/*
 * Pure control/executor state machine for the BLE live-command path
 * (docs/protocol.md sections 5-7, docs/02-architecture.md section 3.1).
 *
 * No ESP-IDF, FreeRTOS or NimBLE calls and no heap allocation. The app render
 * task owns a bw_exec_t and calls bw_exec_handle_command() at render block
 * boundaries, then renders the synth through bw_exec_render().
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "presets.h"
#include "protocol.h"
#include "sequencer.h"
#include "synth.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef uint32_t (*bw_exec_random_seed_fn)(void *ctx);

typedef struct {
    uint8_t active_mask;
    uint8_t fw_major;
    uint8_t fw_minor;
    uint8_t fw_patch;
    uint8_t autoplay_enabled; /* optional initial status flag (boot overrides) */
    const bw_preset_backend_t *preset_backend; /* persistent preset storage */
    /* Random Sequence seed source (real firmware: esp_random()). NULL uses a
     * fixed deterministic seed for host tests. */
    bw_exec_random_seed_fn random_seed;
    void *random_seed_ctx;
} bw_exec_config_t;

typedef struct {
    bw_synth_t synth;
    bw_sequencer_t sequencer;
    bw_exec_config_t config;
    bw_preset_store_t preset_store;
    uint8_t autoplay_enabled; /* stored autoplay flag for Status.flags bit2 */
    uint8_t mode;             /* BW_MODE_* */
    uint8_t error_code;       /* latched boot/preset/storage error */
} bw_exec_t;

typedef struct {
    uint8_t result; /* BW_ERR_* */
    uint16_t data_len;
    uint8_t data[BW_PROTO_PRESET_LIST_MAX_LEN];
    bool state_changed;
} bw_exec_result_t;

void bw_exec_init(bw_exec_t *exec, const bw_exec_config_t *config);

/*
 * Boot autoplay (docs/protocol.md sections 6.3, 7.4.5, invariant I6).
 * Reads the persisted autoplay setting and, only if enabled and the named
 * preset validates (magic/version/length/CRC/steps), loads the active table
 * and starts SEQUENCE playback with step-0 ramps. Invalid/missing blob or a
 * storage failure leaves the synth untouched/silent, mode IDLE, the stored
 * autoplay flag reflected in Status.flags, and the error latched in
 * error_code (PRESET_NOT_FOUND / PRESET_INVALID / STORAGE_IO). Returns true
 * if boot changed the engine state for status purposes.
 */
bool bw_exec_boot(bw_exec_t *exec);

/* Render through the sequencer/synth engine. Returns true if the engine mode
 * changed during the block (for example a non-looping sequence reached its
 * natural end and returned to IDLE). */
bool bw_exec_render(bw_exec_t *exec, int16_t *const out[BW_SYNTH_VOICES],
                    size_t frames);

uint8_t bw_exec_mode(const bw_exec_t *exec);

void bw_exec_build_device_info(const bw_exec_t *exec,
                               bw_proto_device_info_t *out);
void bw_exec_build_status(const bw_exec_t *exec, bool lease_active,
                          uint16_t lease_remaining_ms,
                          bw_proto_status_t *out);

/*
 * Execute one decoded command. Live commands mutate the synth and mode;
 * sequence commands drive the sequencer (staging/commit/start/stop/status)
 * with the preemption rules of docs/protocol.md section 6.3; preset
 * commands use the persistent preset store (section 7.4). Returns false
 * only for NULL arguments.
 */
bool bw_exec_handle_command(bw_exec_t *exec,
                            const bw_proto_command_t *command,
                            uint32_t uptime_ms, bool lease_active,
                            uint16_t lease_remaining_ms,
                            bw_exec_result_t *out);

/*
 * Async preset split for the app's storage worker: begin prepares a job
 * request without touching the preset backend. Returns true when the caller
 * must submit *request and later call bw_exec_apply_preset_job_result(); it
 * returns false when the command completed immediately (e.g. SAVE with no
 * active table, LOAD while SEQUENCE) with the response in *immediate.
 */
bool bw_exec_begin_preset_job(bw_exec_t *exec,
                              const bw_proto_command_t *command,
                              bw_preset_job_request_t *request,
                              bw_exec_result_t *immediate);

/* Apply a completed preset job result at a render block boundary. */
void bw_exec_apply_preset_job_result(bw_exec_t *exec,
                                     const bw_preset_job_request_t *request,
                                     const bw_preset_job_result_t *result,
                                     bw_exec_result_t *out);

/*
 * Link/lease safety hook called once per render block. On loss of the live
 * lease (disconnect or heartbeat expiry) while mode=LIVE, ramps all motors to
 * silence over SILENCE_RAMP_MS and moves to IDLE, preserving stored targets.
 * Returns true when state changed (caller should notify status if connected).
 */
bool bw_exec_update_link(bw_exec_t *exec, bool connected, bool lease_active);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_BLE_EXEC_H */
