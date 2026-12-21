#ifndef BLUEWAVE_ZIGBEE_BRIDGE_H
#define BLUEWAVE_ZIGBEE_BRIDGE_H

/*
 * Pure Zigbee control bridge (docs/zigbee-cluster.md, issue #99).
 *
 * This module owns the BlueWave custom cluster attribute table, validation,
 * live-control state machine, watchdog/fail-safe policy and the lock-free
 * hand-off between the Zigbee stack callbacks and the audio/render task.
 * It has no Zigbee SDK or ESP-IDF calls and is host-testable.
 *
 * Threading contract:
 *   - The render/audio task exclusively owns the bridge state (engine,
 *     targets, watchdog) and calls bw_zb_bridge_process()/render().
 *   - Zigbee callbacks call only bw_zb_bridge_post_write() /
 *     bw_zb_bridge_post_network_lost(), which perform lock-free 32-bit atomic
 *     stores and never touch the engine or block.
 *   - The Zigbee sync task reads immutable snapshots with
 *     bw_zb_bridge_snapshot() (seqlock over atomics) and updates the ZCL data
 *     model; it never mutates bridge state.
 */

#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "ble_exec.h"
#include "safety_limits.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Zigbee device identity (docs/zigbee-cluster.md section 2). */
#define BW_ZB_ENDPOINT_ID 1u
#define BW_ZB_CLUSTER_ID 0xFC00u
#define BW_ZB_MANUF_CODE 0x1132u
#define BW_ZB_HA_PROFILE_ID 0x0104u
#define BW_ZB_APP_DEVICE_ID 0x0000u
#define BW_ZB_MANUF_NAME "BlueWave"
#define BW_ZB_MODEL_ID "BlueWave Zigbee"

/* Safety watchdog: bounded fail-safe while live output is latched on. */
#define BW_ZB_WATCHDOG_TIMEOUT_MS 30000u

/* Attribute IDs (docs/zigbee-cluster.md section 3). */
enum {
    BW_ZB_ATTR_ACTIVE_MASK = 0x0000u,
    BW_ZB_ATTR_MODE = 0x0001u,
    BW_ZB_ATTR_MASTER_AMPLITUDE = 0x0010u,
    BW_ZB_ATTR_MUTE = 0x0011u,
    BW_ZB_ATTR_LIVE_RUN = 0x0012u,
    BW_ZB_ATTR_ALL_STOP = 0x0013u
};

#define BW_ZB_MOTOR_BLOCK_BASE(motor_index) \
    ((uint16_t)(0x0020u + (uint16_t)(motor_index) * 0x0010u))

enum {
    BW_ZB_MOTOR_OFF_WAVEFORM = 0x0000u,
    BW_ZB_MOTOR_OFF_FREQUENCY_HZ = 0x0001u,
    BW_ZB_MOTOR_OFF_AMPLITUDE_PCT = 0x0002u,
    BW_ZB_MOTOR_OFF_PHASE_DEG = 0x0003u,
    BW_ZB_MOTOR_OFF_RAMP_MS = 0x0004u
};

/* Motor/overall modes match docs/protocol.md section 6.2. */
typedef enum {
    BW_ZB_MODE_IDLE = 0,
    BW_ZB_MODE_LIVE = 1,
    BW_ZB_MODE_SEQUENCE = 2,
    BW_ZB_MODE_STOPPED = 3
} bw_zb_mode_t;

/* Pure attribute type model, mapped to ZCL types by the SDK adapter. */
typedef enum {
    BW_ZB_TYPE_BOOL = 0,
    BW_ZB_TYPE_UINT8 = 1,
    BW_ZB_TYPE_UINT16 = 2
} bw_zb_type_t;

#define BW_ZB_ACCESS_READ 0x01u
#define BW_ZB_ACCESS_WRITE 0x02u
#define BW_ZB_ACCESS_READ_WRITE (BW_ZB_ACCESS_READ | BW_ZB_ACCESS_WRITE)
#define BW_ZB_ACCESS_REPORT 0x04u

typedef struct {
    uint16_t id;
    uint8_t type;   /* bw_zb_type_t */
    uint8_t access; /* BW_ZB_ACCESS_* */
    uint32_t min;
    uint32_t max;
    uint32_t default_value;
} bw_zb_attr_info_t;

typedef enum {
    BW_ZB_VALIDATE_OK = 0,
    BW_ZB_VALIDATE_UNSUPPORTED_ATTRIBUTE,
    BW_ZB_VALIDATE_READ_ONLY,
    BW_ZB_VALIDATE_INVALID_VALUE,
    BW_ZB_VALIDATE_WRONG_TYPE
} bw_zb_validate_status_t;

size_t bw_zb_attr_count(void);
bool bw_zb_attr_at(size_t index, bw_zb_attr_info_t *out);
bool bw_zb_attr_info(uint16_t attr_id, bw_zb_attr_info_t *out);
bw_zb_validate_status_t bw_zb_validate_write(uint16_t attr_id, uint8_t type,
                                             uint32_t value);

/* Attribute values published to the Zigbee sync task. */
typedef struct {
    uint8_t active_mask;
    uint8_t mode; /* bw_zb_mode_t */
    uint8_t master_amplitude_pct;
    uint8_t mute;
    uint8_t live_run;
    uint8_t failsafe;
    struct {
        uint8_t waveform;
        uint16_t frequency_hz;
        uint8_t amplitude_pct;
        uint16_t phase_deg;
        uint16_t ramp_ms;
    } motor[BW_SYNTH_VOICES];
} bw_zb_snapshot_t;

/*
 * Fixed-capacity lock-free attribute mailbox plus snapshot seqlock.
 * The struct is safe to allocate statically (see fields exposed for host
 * tests, as with bw_exec_t/bw_synth_t).
 */
#define BW_ZB_SNAPSHOT_WORDS 24u

typedef struct {
    bw_exec_t exec;
    uint8_t active_mask;
    uint8_t master_amplitude_pct;
    uint8_t mute;
    uint8_t live_run;
    uint8_t mode;     /* bw_zb_mode_t */
    uint8_t failsafe; /* latched after network loss/watchdog stop */
    bool watchdog_active;
    uint32_t watchdog_deadline_ms;
    atomic_bool net_lost;
    atomic_uint mailbox[24]; /* indexed by attribute table slot */
    atomic_uint snap_seq;
    atomic_uint snap[BW_ZB_SNAPSHOT_WORDS];
} bw_zb_bridge_t;

void bw_zb_bridge_init(bw_zb_bridge_t *bridge, uint8_t active_mask,
                       uint8_t fw_major, uint8_t fw_minor, uint8_t fw_patch);

/*
 * Non-blocking producer side (Zigbee task / callbacks). Returns false for
 * unknown/read-only/out-of-range attributes without touching state. Writes
 * are latest-wins per attribute and become visible to the render task only
 * after the next bw_zb_bridge_process().
 */
bool bw_zb_bridge_post_write(bw_zb_bridge_t *bridge, uint16_t attr_id,
                             uint32_t value);
void bw_zb_bridge_post_network_lost(bw_zb_bridge_t *bridge);

/* Render-task side: drain the mailbox, apply state/watchdog at a block
 * boundary and publish a fresh snapshot when anything changed. */
void bw_zb_bridge_process(bw_zb_bridge_t *bridge, uint32_t now_ms);

/* Render through the shared synth/sequencer engine; unfitted voices are
 * forced to exact zero after rendering. */
bool bw_zb_bridge_render(bw_zb_bridge_t *bridge,
                         int16_t *const out[BW_SYNTH_VOICES], size_t frames);

/* Copy a consistent snapshot (lock-free seqlock over atomic words). */
bool bw_zb_bridge_snapshot(const bw_zb_bridge_t *bridge,
                           bw_zb_snapshot_t *out);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_ZIGBEE_BRIDGE_H */
