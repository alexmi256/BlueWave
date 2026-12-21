#include "zigbee_bridge.h"

#include <string.h>

/*
 * The hand-off mailbox and snapshot are lock-free 32-bit atomics. A target
 * where atomic int is not lock-free must not silently use a mutex in the
 * Zigbee callback or render path.
 */
_Static_assert(ATOMIC_INT_LOCK_FREE == 2,
               "Zigbee bridge requires lock-free 32-bit atomics");

#define BW_ZB_ATTR_COUNT 21u
_Static_assert(BW_ZB_ATTR_COUNT <= 24u,
               "attribute mailbox/snapshot arrays must hold every attribute");

/* Slots are contiguous for motor blocks; table order is fixed. */
enum {
    SLOT_ACTIVE_MASK = 0,
    SLOT_MODE,
    SLOT_MASTER_AMPLITUDE,
    SLOT_MUTE,
    SLOT_LIVE_RUN,
    SLOT_ALL_STOP,
    SLOT_MOTOR1_WAVEFORM,
    SLOT_MOTOR1_FREQUENCY,
    SLOT_MOTOR1_AMPLITUDE,
    SLOT_MOTOR1_PHASE,
    SLOT_MOTOR1_RAMP,
    SLOT_MOTOR2_WAVEFORM,
    SLOT_MOTOR2_FREQUENCY,
    SLOT_MOTOR2_AMPLITUDE,
    SLOT_MOTOR2_PHASE,
    SLOT_MOTOR2_RAMP,
    SLOT_MOTOR3_WAVEFORM,
    SLOT_MOTOR3_FREQUENCY,
    SLOT_MOTOR3_AMPLITUDE,
    SLOT_MOTOR3_PHASE,
    SLOT_MOTOR3_RAMP
};

#define BW_ZB_RW_REPORT (BW_ZB_ACCESS_READ_WRITE | BW_ZB_ACCESS_REPORT)
#define BW_ZB_MOTOR_ATTR(id, type, min, max, def) \
    { (id), (type), BW_ZB_RW_REPORT, (min), (max), (def) }

static const bw_zb_attr_info_t k_attrs[BW_ZB_ATTR_COUNT] = {
    { BW_ZB_ATTR_ACTIVE_MASK, BW_ZB_TYPE_UINT8,
      BW_ZB_ACCESS_READ | BW_ZB_ACCESS_REPORT, 0u, 7u, 0x07u },
    { BW_ZB_ATTR_MODE, BW_ZB_TYPE_UINT8,
      BW_ZB_ACCESS_READ | BW_ZB_ACCESS_REPORT, 0u, 3u, 0u },
    { BW_ZB_ATTR_MASTER_AMPLITUDE, BW_ZB_TYPE_UINT8, BW_ZB_RW_REPORT,
      0u, 100u, 100u },
    { BW_ZB_ATTR_MUTE, BW_ZB_TYPE_BOOL, BW_ZB_RW_REPORT, 0u, 1u, 0u },
    { BW_ZB_ATTR_LIVE_RUN, BW_ZB_TYPE_BOOL, BW_ZB_RW_REPORT, 0u, 1u, 0u },
    { BW_ZB_ATTR_ALL_STOP, BW_ZB_TYPE_BOOL, BW_ZB_ACCESS_WRITE, 0u, 1u, 0u },
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(0u) + BW_ZB_MOTOR_OFF_WAVEFORM,
        BW_ZB_TYPE_UINT8, 0u, 3u, 0u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(0u) + BW_ZB_MOTOR_OFF_FREQUENCY_HZ,
        BW_ZB_TYPE_UINT16, 20u, 1000u, 200u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(0u) + BW_ZB_MOTOR_OFF_AMPLITUDE_PCT,
        BW_ZB_TYPE_UINT8, 0u, 100u, 0u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(0u) + BW_ZB_MOTOR_OFF_PHASE_DEG,
        BW_ZB_TYPE_UINT16, 0u, 360u, 0u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(0u) + BW_ZB_MOTOR_OFF_RAMP_MS,
        BW_ZB_TYPE_UINT16, 20u, 5000u, 50u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(1u) + BW_ZB_MOTOR_OFF_WAVEFORM,
        BW_ZB_TYPE_UINT8, 0u, 3u, 0u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(1u) + BW_ZB_MOTOR_OFF_FREQUENCY_HZ,
        BW_ZB_TYPE_UINT16, 20u, 1000u, 200u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(1u) + BW_ZB_MOTOR_OFF_AMPLITUDE_PCT,
        BW_ZB_TYPE_UINT8, 0u, 100u, 0u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(1u) + BW_ZB_MOTOR_OFF_PHASE_DEG,
        BW_ZB_TYPE_UINT16, 0u, 360u, 0u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(1u) + BW_ZB_MOTOR_OFF_RAMP_MS,
        BW_ZB_TYPE_UINT16, 20u, 5000u, 50u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(2u) + BW_ZB_MOTOR_OFF_WAVEFORM,
        BW_ZB_TYPE_UINT8, 0u, 3u, 0u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(2u) + BW_ZB_MOTOR_OFF_FREQUENCY_HZ,
        BW_ZB_TYPE_UINT16, 20u, 1000u, 200u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(2u) + BW_ZB_MOTOR_OFF_AMPLITUDE_PCT,
        BW_ZB_TYPE_UINT8, 0u, 100u, 0u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(2u) + BW_ZB_MOTOR_OFF_PHASE_DEG,
        BW_ZB_TYPE_UINT16, 0u, 360u, 0u),
    BW_ZB_MOTOR_ATTR(
        BW_ZB_MOTOR_BLOCK_BASE(2u) + BW_ZB_MOTOR_OFF_RAMP_MS,
        BW_ZB_TYPE_UINT16, 20u, 5000u, 50u),
};

static int attr_slot(uint16_t attr_id)
{
    for (size_t i = 0u; i < BW_ZB_ATTR_COUNT; i++) {
        if (k_attrs[i].id == attr_id) {
            return (int)i;
        }
    }
    return -1;
}

size_t bw_zb_attr_count(void)
{
    return BW_ZB_ATTR_COUNT;
}

bool bw_zb_attr_at(size_t index, bw_zb_attr_info_t *out)
{
    if (out == NULL || index >= BW_ZB_ATTR_COUNT) {
        return false;
    }
    *out = k_attrs[index];
    return true;
}

bool bw_zb_attr_info(uint16_t attr_id, bw_zb_attr_info_t *out)
{
    int slot = attr_slot(attr_id);
    if (slot < 0 || out == NULL) {
        return false;
    }
    *out = k_attrs[slot];
    return true;
}

bw_zb_validate_status_t bw_zb_validate_write(uint16_t attr_id, uint8_t type,
                                             uint32_t value)
{
    bw_zb_attr_info_t info;
    if (!bw_zb_attr_info(attr_id, &info)) {
        return BW_ZB_VALIDATE_UNSUPPORTED_ATTRIBUTE;
    }
    if (type != info.type) {
        return BW_ZB_VALIDATE_WRONG_TYPE;
    }
    if ((info.access & BW_ZB_ACCESS_WRITE) == 0u) {
        return BW_ZB_VALIDATE_READ_ONLY;
    }
    if (value < info.min || value > info.max) {
        return BW_ZB_VALIDATE_INVALID_VALUE;
    }
    return BW_ZB_VALIDATE_OK;
}

static uint32_t pack_pending(uint32_t value)
{
    /* Attribute values are <= 5000, so bit 31 is a free pending marker. */
    return 0x80000000u | (value & 0x7FFFFFFFu);
}

static bool mailbox_take(bw_zb_bridge_t *bridge, int slot, uint32_t *value)
{
    if (slot < 0) {
        return false;
    }
    uint32_t packed = atomic_exchange_explicit(
        &bridge->mailbox[slot], 0u, memory_order_acquire);
    if ((packed & 0x80000000u) == 0u) {
        return false;
    }
    *value = packed & 0x7FFFFFFFu;
    return true;
}

bool bw_zb_bridge_post_write(bw_zb_bridge_t *bridge, uint16_t attr_id,
                             uint32_t value)
{
    if (bridge == NULL) {
        return false;
    }
    int slot = attr_slot(attr_id);
    if (slot < 0) {
        return false;
    }
    const bw_zb_attr_info_t *info = &k_attrs[slot];
    if (bw_zb_validate_write(attr_id, info->type, value) !=
        BW_ZB_VALIDATE_OK) {
        return false;
    }
    atomic_store_explicit(&bridge->mailbox[slot], pack_pending(value),
                          memory_order_release);
    return true;
}

void bw_zb_bridge_post_network_lost(bw_zb_bridge_t *bridge)
{
    if (bridge == NULL) {
        return;
    }
    atomic_store_explicit(&bridge->net_lost, true, memory_order_release);
}

static uint16_t stored_ramp_ms(const bw_zb_bridge_t *bridge, uint8_t voice)
{
    const bw_motor_params_t *p =
        bw_synth_motor_params(&bridge->exec.synth, voice);
    if (p == NULL || p->ramp_ms < (uint16_t)BW_RAMP_MIN_MS) {
        return (uint16_t)BW_RAMP_MIN_MS;
    }
    return p->ramp_ms;
}

static uint16_t global_ramp_ms(const bw_zb_bridge_t *bridge)
{
    uint16_t ramp = (uint16_t)BW_RAMP_MIN_MS;
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        uint16_t r = stored_ramp_ms(bridge, voice);
        if (r > ramp) {
            ramp = r;
        }
    }
    return ramp;
}

static void publish_snapshot(bw_zb_bridge_t *bridge)
{
    uint32_t words[BW_ZB_SNAPSHOT_WORDS];
    memset(words, 0, sizeof(words));
    words[0] = bridge->active_mask;
    words[1] = bridge->mode;
    words[2] = bridge->master_amplitude_pct;
    words[3] = bridge->mute;
    words[4] = bridge->live_run;
    words[5] = bridge->failsafe;
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        const bw_motor_params_t *p =
            bw_synth_motor_params(&bridge->exec.synth, voice);
        size_t base = 6u + (size_t)voice * 5u;
        if (p != NULL) {
            words[base + 0u] = p->waveform;
            words[base + 1u] = p->frequency_hz;
            words[base + 2u] = p->amplitude_pct;
            words[base + 3u] = p->phase_deg;
            words[base + 4u] = p->ramp_ms;
        }
    }

    unsigned seq = atomic_load_explicit(&bridge->snap_seq,
                                        memory_order_relaxed);
    atomic_store_explicit(&bridge->snap_seq, seq + 1u,
                          memory_order_relaxed);
    atomic_thread_fence(memory_order_release);
    for (size_t i = 0u; i < BW_ZB_SNAPSHOT_WORDS; i++) {
        atomic_store_explicit(&bridge->snap[i], words[i],
                              memory_order_relaxed);
    }
    atomic_store_explicit(&bridge->snap_seq, seq + 2u,
                          memory_order_release);
}

bool bw_zb_bridge_snapshot(const bw_zb_bridge_t *bridge,
                           bw_zb_snapshot_t *out)
{
    if (bridge == NULL || out == NULL) {
        return false;
    }
    uint32_t words[BW_ZB_SNAPSHOT_WORDS];
    for (;;) {
        unsigned seq1 = atomic_load_explicit(&bridge->snap_seq,
                                             memory_order_acquire);
        if ((seq1 & 1u) != 0u) {
            continue;
        }
        for (size_t i = 0u; i < BW_ZB_SNAPSHOT_WORDS; i++) {
            words[i] = atomic_load_explicit(&bridge->snap[i],
                                            memory_order_relaxed);
        }
        atomic_thread_fence(memory_order_acquire);
        unsigned seq2 = atomic_load_explicit(&bridge->snap_seq,
                                             memory_order_acquire);
        if (seq1 == seq2) {
            break;
        }
    }

    out->active_mask = (uint8_t)words[0];
    out->mode = (uint8_t)words[1];
    out->master_amplitude_pct = (uint8_t)words[2];
    out->mute = (uint8_t)words[3];
    out->live_run = (uint8_t)words[4];
    out->failsafe = (uint8_t)words[5];
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        size_t base = 6u + (size_t)voice * 5u;
        out->motor[voice].waveform = (uint8_t)words[base + 0u];
        out->motor[voice].frequency_hz = (uint16_t)words[base + 1u];
        out->motor[voice].amplitude_pct = (uint8_t)words[base + 2u];
        out->motor[voice].phase_deg = (uint16_t)words[base + 3u];
        out->motor[voice].ramp_ms = (uint16_t)words[base + 4u];
    }
    return true;
}

void bw_zb_bridge_init(bw_zb_bridge_t *bridge, uint8_t active_mask,
                       uint8_t fw_major, uint8_t fw_minor, uint8_t fw_patch)
{
    if (bridge == NULL) {
        return;
    }
    memset(bridge, 0, sizeof(*bridge));
    for (size_t i = 0u; i < BW_ZB_ATTR_COUNT; i++) {
        atomic_init(&bridge->mailbox[i], 0u);
    }
    for (size_t i = 0u; i < BW_ZB_SNAPSHOT_WORDS; i++) {
        atomic_init(&bridge->snap[i], 0u);
    }
    atomic_init(&bridge->snap_seq, 0u);
    atomic_init(&bridge->net_lost, false);

    bw_exec_config_t cfg = {
        .active_mask = active_mask,
        .fw_major = fw_major,
        .fw_minor = fw_minor,
        .fw_patch = fw_patch,
        .autoplay_enabled = 0u,
        .preset_backend = NULL,
        .random_seed = NULL,
        .random_seed_ctx = NULL,
    };
    bw_exec_init(&bridge->exec, &cfg);
    bridge->active_mask = (uint8_t)(active_mask & 0x07u);
    bridge->master_amplitude_pct = 100u;
    bridge->mute = 0u;
    bridge->live_run = 0u;
    bridge->mode = (uint8_t)BW_ZB_MODE_IDLE;
    bridge->failsafe = 0u;
    bridge->watchdog_active = false;
    bridge->watchdog_deadline_ms = 0u;
    bridge->exec.mode = (uint8_t)BW_MODE_IDLE;

    /* Boot silent: close the synth run gate so stored target writes are
     * silent until an explicit live_run=1 command opens it with a ramp. */
    (void)bw_synth_set_run(&bridge->exec.synth, 0u,
                           (uint16_t)BW_RAMP_MIN_MS);
    publish_snapshot(bridge);
}

static void stop_and_latch(bw_zb_bridge_t *bridge, bool failsafe)
{
    bw_sequencer_preempt(&bridge->exec.sequencer);
    (void)bw_synth_stop_all(&bridge->exec.synth,
                            (uint16_t)BW_SILENCE_RAMP_MS);
    bridge->live_run = 0u;
    bridge->mode = (uint8_t)BW_ZB_MODE_STOPPED;
    bridge->exec.mode = (uint8_t)BW_MODE_STOPPED;
    bridge->watchdog_active = false;
    bridge->watchdog_deadline_ms = 0u;
    if (failsafe) {
        bridge->failsafe = 1u;
    }
}

static bool process_motor_writes(bw_zb_bridge_t *bridge, uint8_t voice,
                                 bool *any_valid_write)
{
    size_t base = SLOT_MOTOR1_WAVEFORM + (size_t)voice * 5u;
    bw_motor_params_t params = *bw_synth_motor_params(&bridge->exec.synth,
                                                      voice);
    bool changed = false;
    uint32_t value = 0u;

    if (mailbox_take(bridge, (int)(base + 0u), &value)) {
        params.waveform = (uint8_t)value;
        changed = true;
        *any_valid_write = true;
    }
    if (mailbox_take(bridge, (int)(base + 1u), &value)) {
        params.frequency_hz = (uint16_t)value;
        changed = true;
        *any_valid_write = true;
    }
    if (mailbox_take(bridge, (int)(base + 2u), &value)) {
        params.amplitude_pct = (uint8_t)value;
        changed = true;
        *any_valid_write = true;
    }
    if (mailbox_take(bridge, (int)(base + 3u), &value)) {
        params.phase_deg = (uint16_t)value;
        changed = true;
        *any_valid_write = true;
    }
    if (mailbox_take(bridge, (int)(base + 4u), &value)) {
        params.ramp_ms = (uint16_t)value;
        changed = true;
        *any_valid_write = true;
    }
    if (!changed) {
        return false;
    }
    if (!bw_synth_normalize_motor_params(&params)) {
        return false;
    }
    (void)bw_synth_set_motor(&bridge->exec.synth, voice, &params);
    return true;
}

void bw_zb_bridge_process(bw_zb_bridge_t *bridge, uint32_t now_ms)
{
    if (bridge == NULL) {
        return;
    }
    bool dirty = false;
    bool any_valid_write = false;

    /* Network/leave fail-safe takes priority and discards queued stale
     * commands from the old session. */
    if (atomic_exchange_explicit(&bridge->net_lost, false,
                                 memory_order_acquire)) {
        for (size_t i = 0u; i < BW_ZB_ATTR_COUNT; i++) {
            atomic_store_explicit(&bridge->mailbox[i], 0u,
                                  memory_order_relaxed);
        }
        stop_and_latch(bridge, true);
        dirty = true;
    }

    /* Stored target/global writes first, so a simultaneous live_run=1
     * starts from the latest values. */
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        if (process_motor_writes(bridge, voice, &any_valid_write)) {
            dirty = true;
        }
    }

    bool global_changed = false;
    uint32_t value = 0u;
    if (mailbox_take(bridge, SLOT_MASTER_AMPLITUDE, &value)) {
        bridge->master_amplitude_pct = (uint8_t)value;
        global_changed = true;
        any_valid_write = true;
    }
    if (mailbox_take(bridge, SLOT_MUTE, &value)) {
        bridge->mute = (uint8_t)(value != 0u ? 1u : 0u);
        global_changed = true;
        any_valid_write = true;
    }
    if (global_changed) {
        (void)bw_synth_set_global(&bridge->exec.synth,
                                  bridge->master_amplitude_pct,
                                  bridge->mute, global_ramp_ms(bridge));
        dirty = true;
    }

    if (mailbox_take(bridge, SLOT_LIVE_RUN, &value)) {
        any_valid_write = true;
        if (value != 0u) {
            bridge->live_run = 1u;
            bridge->mode = (uint8_t)BW_ZB_MODE_LIVE;
            bridge->exec.mode = (uint8_t)BW_MODE_LIVE;
            bridge->failsafe = 0u;
            (void)bw_synth_set_run(&bridge->exec.synth, 1u,
                                   global_ramp_ms(bridge));
            bridge->watchdog_active = true;
            bridge->watchdog_deadline_ms =
                now_ms + BW_ZB_WATCHDOG_TIMEOUT_MS;
        } else {
            stop_and_latch(bridge, false);
        }
        dirty = true;
    }

    /* ALL_STOP is processed last so a concurrent write can never leave the
     * plate running after an explicit stop pulse. */
    if (mailbox_take(bridge, SLOT_ALL_STOP, &value)) {
        if (value != 0u) {
            stop_and_latch(bridge, false);
            any_valid_write = true;
            dirty = true;
        }
    }

    if (any_valid_write) {
        bridge->failsafe = 0u;
        if (bridge->live_run != 0u) {
            bridge->watchdog_active = true;
            bridge->watchdog_deadline_ms =
                now_ms + BW_ZB_WATCHDOG_TIMEOUT_MS;
        }
        dirty = true;
    }

    if (bridge->live_run != 0u && bridge->watchdog_active &&
        (int32_t)(now_ms - bridge->watchdog_deadline_ms) >= 0) {
        stop_and_latch(bridge, true);
        dirty = true;
    }

    if (dirty) {
        publish_snapshot(bridge);
    }
}

bool bw_zb_bridge_render(bw_zb_bridge_t *bridge,
                         int16_t *const out[BW_SYNTH_VOICES], size_t frames)
{
    if (bridge == NULL || out == NULL) {
        return false;
    }
    bool changed = bw_exec_render(&bridge->exec, out, frames);
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        if ((bridge->active_mask & (uint8_t)(1u << voice)) == 0u &&
            out[voice] != NULL) {
            memset(out[voice], 0, frames * sizeof(int16_t));
        }
    }
    return changed;
}
