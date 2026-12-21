#include "zigbee_bridge.h"

#include <string.h>

/*
 * The hand-off mailbox and snapshot are lock-free 32-bit atomics. A target
 * where atomic int is not lock-free must not silently use a mutex in the
 * Zigbee callback or render path.
 */
_Static_assert(ATOMIC_INT_LOCK_FREE == 2,
               "Zigbee bridge requires lock-free 32-bit atomics");

#define BW_ZB_ATTR_COUNT 38u
_Static_assert(BW_ZB_ATTR_COUNT <= BW_ZB_MAX_ATTRS,
               "attribute mailbox/snapshot arrays must hold every attribute");

#define BW_ZB_PERSIST_MAGIC_0 0x42u /* 'B' */
#define BW_ZB_PERSIST_MAGIC_1 0x57u /* 'W' */
#define BW_ZB_PERSIST_MAGIC_2 0x5Au /* 'Z' */
#define BW_ZB_PERSIST_MAGIC_3 0x42u /* 'B' */
#define BW_ZB_PERSIST_VERSION 1u
#define BW_ZB_PERSIST_CRC_OFFSET 48u
_Static_assert(BW_ZB_PERSIST_LEN == 50u,
               "persist blob is 48 payload bytes + CRC-16");

/* Slots are contiguous for fixed arrays; table order is fixed. */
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
    SLOT_MOTOR3_RAMP,
    SLOT_PATTERN_ID,
    SLOT_PATTERN_ACTIVE,
    SLOT_RANDOM_DURATION_MIN_S,
    SLOT_RANDOM_DURATION_MAX_S,
    SLOT_RANDOM_FREQUENCY_MIN_10HZ,
    SLOT_RANDOM_FREQUENCY_MAX_10HZ,
    SLOT_RANDOM_RATE_MIN_HALF_HZ,
    SLOT_RANDOM_RATE_MAX_HALF_HZ,
    SLOT_RANDOM_DUTY_MIN_PCT,
    SLOT_RANDOM_DUTY_MAX_PCT,
    SLOT_RANDOM_DEPTH_MIN_PCT,
    SLOT_RANDOM_DEPTH_MAX_PCT,
    SLOT_RANDOM_AMPLITUDE_MIN_PCT,
    SLOT_RANDOM_AMPLITUDE_MAX_PCT,
    SLOT_RANDOM_KIND_MASK,
    SLOT_RANDOM_WAVEFORM_MASK,
    SLOT_RANDOM_ENVELOPE_MASK
};

#define BW_ZB_RW_REPORT (BW_ZB_ACCESS_READ_WRITE | BW_ZB_ACCESS_REPORT)
#define BW_ZB_MOTOR_ATTR(id, type, min, max, def) \
    { (id), (type), BW_ZB_RW_REPORT, (min), (max), (def) }
#define BW_ZB_RANDOM_ATTR(off, min, max, def) \
    { (uint16_t)(BW_ZB_ATTR_RANDOM_BASE + (off)), BW_ZB_TYPE_UINT8, \
      BW_ZB_RW_REPORT, (min), (max), (def) }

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
    { BW_ZB_ATTR_PATTERN_ID, BW_ZB_TYPE_UINT8, BW_ZB_RW_REPORT, 0u, 10u,
      0u },
    { BW_ZB_ATTR_PATTERN_ACTIVE, BW_ZB_TYPE_BOOL,
      BW_ZB_ACCESS_READ | BW_ZB_ACCESS_REPORT, 0u, 1u, 0u },
    { (uint16_t)(BW_ZB_ATTR_RANDOM_BASE +
                 BW_ZB_RANDOM_OFF_DURATION_MIN_S),
      BW_ZB_TYPE_UINT8, BW_ZB_RW_REPORT, 1u, 30u, 1u },
    { (uint16_t)(BW_ZB_ATTR_RANDOM_BASE +
                 BW_ZB_RANDOM_OFF_DURATION_MAX_S),
      BW_ZB_TYPE_UINT8, BW_ZB_RW_REPORT, 1u, 30u, 30u },
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_FREQUENCY_MIN_10HZ, 2u, 25u, 2u),
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_FREQUENCY_MAX_10HZ, 2u, 25u, 25u),
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_RATE_MIN_HALF_HZ, 1u, 20u, 1u),
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_RATE_MAX_HALF_HZ, 1u, 20u, 16u),
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_DUTY_MIN_PCT, 5u, 95u, 20u),
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_DUTY_MAX_PCT, 5u, 95u, 70u),
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_DEPTH_MIN_PCT, 0u, 100u, 30u),
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_DEPTH_MAX_PCT, 0u, 100u, 100u),
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_AMPLITUDE_MIN_PCT, 0u, 100u, 10u),
    BW_ZB_RANDOM_ATTR(BW_ZB_RANDOM_OFF_AMPLITUDE_MAX_PCT, 0u, 100u, 50u),
    { (uint16_t)(BW_ZB_ATTR_RANDOM_BASE + BW_ZB_RANDOM_OFF_KIND_MASK),
      BW_ZB_TYPE_UINT8, BW_ZB_RW_REPORT, 1u, 15u, 0x0Fu },
    { (uint16_t)(BW_ZB_ATTR_RANDOM_BASE + BW_ZB_RANDOM_OFF_WAVEFORM_MASK),
      BW_ZB_TYPE_UINT8, BW_ZB_RW_REPORT, 1u, 7u, 0x07u },
    { (uint16_t)(BW_ZB_ATTR_RANDOM_BASE + BW_ZB_RANDOM_OFF_ENVELOPE_MASK),
      BW_ZB_TYPE_UINT8, BW_ZB_RW_REPORT, 1u, 7u, 0x07u },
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

static bool random_attr_offset(uint16_t attr_id, uint8_t *offset)
{
    if (attr_id < BW_ZB_ATTR_RANDOM_BASE) {
        return false;
    }
    uint16_t off = (uint16_t)(attr_id - BW_ZB_ATTR_RANDOM_BASE);
    if (off >= BW_ZB_RANDOM_ATTR_COUNT) {
        return false;
    }
    if (offset != NULL) {
        *offset = (uint8_t)off;
    }
    return true;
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

static bool pct_on_grid5(uint32_t value)
{
    return (value % BW_PATTERN_RANDOM_PCT_STEP) == 0u;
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
    switch (attr_id) {
    case BW_ZB_ATTR_RANDOM_DUTY_MIN_PCT:
    case BW_ZB_ATTR_RANDOM_DUTY_MAX_PCT:
    case BW_ZB_ATTR_RANDOM_DEPTH_MIN_PCT:
    case BW_ZB_ATTR_RANDOM_DEPTH_MAX_PCT:
    case BW_ZB_ATTR_RANDOM_AMPLITUDE_MIN_PCT:
    case BW_ZB_ATTR_RANDOM_AMPLITUDE_MAX_PCT:
        if (!pct_on_grid5(value)) {
            return BW_ZB_VALIDATE_INVALID_VALUE;
        }
        break;
    default:
        break;
    }
    return BW_ZB_VALIDATE_OK;
}

bw_zb_validate_status_t bw_zb_bridge_check_write(
    const bw_zb_bridge_t *bridge, uint16_t attr_id, uint8_t type,
    uint32_t value)
{
    if (bridge == NULL) {
        return BW_ZB_VALIDATE_INVALID_VALUE;
    }
    bw_zb_validate_status_t status = bw_zb_validate_write(attr_id, type, value);
    if (status != BW_ZB_VALIDATE_OK) {
        return status;
    }
    uint8_t motor_mask = (uint8_t)(bridge->active_mask & 0x07u);
    uint8_t off = 0u;
    if (random_attr_offset(attr_id, &off)) {
        bw_zb_random_bounds_t candidate = bridge->random_cfg;
        if (!bw_zb_random_bounds_set(&candidate, off, (uint8_t)value) ||
            !bw_zb_random_bounds_validate(&candidate, motor_mask)) {
            return BW_ZB_VALIDATE_INVALID_VALUE;
        }
        return BW_ZB_VALIDATE_OK;
    }
    if (attr_id == BW_ZB_ATTR_PATTERN_ID) {
        uint8_t id = (uint8_t)value;
        if (id == BW_ZB_PATTERN_ID_NONE) {
            return BW_ZB_VALIDATE_OK;
        }
        if (id <= BW_ZB_QUICK_PATTERN_COUNT) {
            bw_pattern_params_t params;
            if (!bw_zb_quick_pattern_params(id, motor_mask, &params)) {
                return BW_ZB_VALIDATE_INVALID_VALUE;
            }
            return BW_ZB_VALIDATE_OK;
        }
        if (id == BW_ZB_PATTERN_ID_RANDOM) {
            if (!bw_zb_random_bounds_validate(&bridge->random_cfg,
                                              motor_mask)) {
                return BW_ZB_VALIDATE_INVALID_VALUE;
            }
            return BW_ZB_VALIDATE_OK;
        }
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

static void publish_random_bounds(bw_zb_bridge_t *bridge,
                                  const bw_zb_random_bounds_t *bounds,
                                  bool accepted_write)
{
    bridge->random_cfg = *bounds;
    /* Publish to the render task via the bounds seqlock. */
    unsigned seq = atomic_load_explicit(&bridge->rand_seq,
                                        memory_order_relaxed);
    atomic_store_explicit(&bridge->rand_seq, seq + 1u, memory_order_relaxed);
    atomic_thread_fence(memory_order_release);
    for (uint8_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
        uint8_t field = 0u;
        if (bw_zb_random_bounds_get(bounds, i, &field)) {
            atomic_store_explicit(&bridge->rand_words[i], field,
                                  memory_order_relaxed);
        }
    }
    atomic_store_explicit(&bridge->rand_seq, seq + 2u, memory_order_release);
    atomic_store_explicit(&bridge->rand_write_flag, accepted_write,
                          memory_order_release);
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
    if (bw_zb_bridge_check_write(bridge, attr_id, info->type, value) !=
        BW_ZB_VALIDATE_OK) {
        return false;
    }
    uint8_t off = 0u;
    if (random_attr_offset(attr_id, &off)) {
        bw_zb_random_bounds_t candidate = bridge->random_cfg;
        if (!bw_zb_random_bounds_set(&candidate, off, (uint8_t)value)) {
            return false;
        }
        publish_random_bounds(bridge, &candidate, true);
        return true;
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
    /* Discard an unprocessed Random bounds write along with the mailbox
     * writes: restore the producer copy/seqlock to the last render-published
     * bounds before signalling loss. */
    bw_zb_snapshot_t snap;
    if (bw_zb_bridge_snapshot(bridge, &snap)) {
        publish_random_bounds(bridge, &snap.random_bounds, false);
    }
    atomic_store_explicit(&bridge->net_lost, true, memory_order_release);
}

void bw_zb_bridge_set_random_seed(bw_zb_bridge_t *bridge,
                                  bw_exec_random_seed_fn seed, void *ctx)
{
    if (bridge == NULL) {
        return;
    }
    bridge->exec.config.random_seed = seed;
    bridge->exec.config.random_seed_ctx = ctx;
}

static bool read_random_bounds(const bw_zb_bridge_t *bridge,
                               bw_zb_random_bounds_t *out)
{
    if (bridge == NULL || out == NULL) {
        return false;
    }
    uint8_t fields[BW_ZB_RANDOM_ATTR_COUNT];
    for (;;) {
        unsigned seq1 = atomic_load_explicit(&bridge->rand_seq,
                                             memory_order_acquire);
        if ((seq1 & 1u) != 0u) {
            continue;
        }
        for (uint8_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
            fields[i] = (uint8_t)atomic_load_explicit(
                &bridge->rand_words[i], memory_order_relaxed);
        }
        atomic_thread_fence(memory_order_acquire);
        unsigned seq2 = atomic_load_explicit(&bridge->rand_seq,
                                             memory_order_acquire);
        if (seq1 == seq2) {
            break;
        }
    }
    bw_zb_random_bounds_t bounds;
    bw_zb_random_bounds_defaults(&bounds);
    for (uint8_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
        (void)bw_zb_random_bounds_set(&bounds, i, fields[i]);
    }
    *out = bounds;
    return true;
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

static uint32_t next_random_seed(const bw_zb_bridge_t *bridge)
{
    if (bridge->exec.config.random_seed != NULL) {
        return bridge->exec.config.random_seed(
            bridge->exec.config.random_seed_ctx);
    }
    return 0xC0FFEEu;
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
    words[6] = bridge->active_pattern_id;
    words[7] = bridge->active_pattern_id != 0u ? 1u : 0u;
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        const bw_motor_params_t *p =
            bw_synth_motor_params(&bridge->exec.synth, voice);
        size_t base = 8u + (size_t)voice * 5u;
        if (p != NULL) {
            words[base + 0u] = p->waveform;
            words[base + 1u] = p->frequency_hz;
            words[base + 2u] = p->amplitude_pct;
            words[base + 3u] = p->phase_deg;
            words[base + 4u] = p->ramp_ms;
        }
    }
    for (uint8_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
        uint8_t field = 0u;
        (void)bw_zb_random_bounds_get(&bridge->random_applied, i, &field);
        words[23u + i] = field;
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
    out->pattern_id = (uint8_t)words[6];
    out->pattern_active = (uint8_t)words[7];
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        size_t base = 8u + (size_t)voice * 5u;
        out->motor[voice].waveform = (uint8_t)words[base + 0u];
        out->motor[voice].frequency_hz = (uint16_t)words[base + 1u];
        out->motor[voice].amplitude_pct = (uint8_t)words[base + 2u];
        out->motor[voice].phase_deg = (uint16_t)words[base + 3u];
        out->motor[voice].ramp_ms = (uint16_t)words[base + 4u];
    }
    bw_zb_random_bounds_defaults(&out->random_bounds);
    for (uint8_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
        (void)bw_zb_random_bounds_set(&out->random_bounds, i,
                                      (uint8_t)words[23u + i]);
    }
    return true;
}

/* ---- Persistence serialization (docs/zigbee-cluster.md section 10) ---- */

static uint16_t rd_u16_le(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | (uint16_t)((uint16_t)p[1] << 8));
}

static void wr_u16_le(uint8_t *p, uint16_t value)
{
    p[0] = (uint8_t)(value & 0xFFu);
    p[1] = (uint8_t)((value >> 8) & 0xFFu);
}

bool bw_zb_persist_from_snapshot(const bw_zb_snapshot_t *snap,
                                 bw_zb_persist_t *out)
{
    if (snap == NULL || out == NULL) {
        return false;
    }
    memset(out, 0, sizeof(*out));
    out->master_amplitude_pct = snap->master_amplitude_pct;
    out->mute = snap->mute != 0u ? 1u : 0u;
    out->pattern_id = snap->pattern_id;
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        out->motor[voice].waveform = snap->motor[voice].waveform;
        out->motor[voice].frequency_hz = snap->motor[voice].frequency_hz;
        out->motor[voice].amplitude_pct = snap->motor[voice].amplitude_pct;
        out->motor[voice].phase_deg = snap->motor[voice].phase_deg;
        out->motor[voice].ramp_ms = snap->motor[voice].ramp_ms;
    }
    out->random_bounds = snap->random_bounds;
    return true;
}

bool bw_zb_persist_encode(const bw_zb_persist_t *in, uint8_t *out,
                          size_t out_cap, size_t *out_len)
{
    if (in == NULL || out == NULL || out_len == NULL ||
        out_cap < BW_ZB_PERSIST_LEN) {
        return false;
    }
    if (in->master_amplitude_pct > BW_AMPLITUDE_MAX_PCT || in->mute > 1u ||
        in->pattern_id > BW_ZB_PATTERN_ID_MAX) {
        return false;
    }
    uint8_t buf[BW_ZB_PERSIST_LEN];
    memset(buf, 0, sizeof(buf));
    buf[0] = BW_ZB_PERSIST_MAGIC_0;
    buf[1] = BW_ZB_PERSIST_MAGIC_1;
    buf[2] = BW_ZB_PERSIST_MAGIC_2;
    buf[3] = BW_ZB_PERSIST_MAGIC_3;
    buf[4] = BW_ZB_PERSIST_VERSION;
    buf[5] = 0u;
    buf[6] = in->master_amplitude_pct;
    buf[7] = in->mute;
    buf[8] = in->pattern_id;
    size_t off = 9u;
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        bw_motor_params_t m = in->motor[voice];
        if (!bw_synth_normalize_motor_params(&m)) {
            return false;
        }
        buf[off + 0u] = m.waveform;
        wr_u16_le(&buf[off + 1u], m.frequency_hz);
        buf[off + 3u] = m.amplitude_pct;
        wr_u16_le(&buf[off + 4u], m.phase_deg);
        wr_u16_le(&buf[off + 6u], m.ramp_ms);
        off += 8u;
    }
    if (!bw_zb_random_bounds_validate(&in->random_bounds, 0x07u)) {
        return false;
    }
    for (uint8_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
        uint8_t field = 0u;
        if (!bw_zb_random_bounds_get(&in->random_bounds, i, &field)) {
            return false;
        }
        buf[off + i] = field;
    }
    uint16_t crc = bw_preset_crc16(buf, BW_ZB_PERSIST_CRC_OFFSET);
    wr_u16_le(&buf[BW_ZB_PERSIST_CRC_OFFSET], crc);
    memcpy(out, buf, BW_ZB_PERSIST_LEN);
    *out_len = BW_ZB_PERSIST_LEN;
    return true;
}

bool bw_zb_persist_decode(const uint8_t *blob, size_t blob_len,
                          uint8_t active_mask, bw_zb_persist_t *out)
{
    if (blob == NULL || out == NULL || blob_len != BW_ZB_PERSIST_LEN ||
        active_mask == 0u || (active_mask & (uint8_t)~0x07u) != 0u) {
        return false;
    }
    if (blob[0] != BW_ZB_PERSIST_MAGIC_0 ||
        blob[1] != BW_ZB_PERSIST_MAGIC_1 ||
        blob[2] != BW_ZB_PERSIST_MAGIC_2 ||
        blob[3] != BW_ZB_PERSIST_MAGIC_3 ||
        blob[4] != BW_ZB_PERSIST_VERSION || blob[5] != 0u) {
        return false;
    }
    uint16_t stored_crc = rd_u16_le(&blob[BW_ZB_PERSIST_CRC_OFFSET]);
    if (stored_crc != bw_preset_crc16(blob, BW_ZB_PERSIST_CRC_OFFSET)) {
        return false;
    }
    bw_zb_persist_t decoded;
    memset(&decoded, 0, sizeof(decoded));
    decoded.master_amplitude_pct = blob[6];
    decoded.mute = blob[7];
    decoded.pattern_id = blob[8];
    if (decoded.master_amplitude_pct > BW_AMPLITUDE_MAX_PCT ||
        decoded.mute > 1u || decoded.pattern_id > BW_ZB_PATTERN_ID_MAX) {
        return false;
    }
    size_t off = 9u;
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        bw_motor_params_t m;
        m.waveform = blob[off + 0u];
        m.frequency_hz = rd_u16_le(&blob[off + 1u]);
        m.amplitude_pct = blob[off + 3u];
        m.phase_deg = rd_u16_le(&blob[off + 4u]);
        m.ramp_ms = rd_u16_le(&blob[off + 6u]);
        if (!bw_synth_normalize_motor_params(&m)) {
            return false;
        }
        decoded.motor[voice] = m;
        off += 8u;
    }
    bw_zb_random_bounds_t bounds;
    bw_zb_random_bounds_defaults(&bounds);
    for (uint8_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
        if (!bw_zb_random_bounds_set(&bounds, i, blob[off + i])) {
            return false;
        }
    }
    if (!bw_zb_random_bounds_validate(&bounds, active_mask)) {
        return false;
    }
    decoded.random_bounds = bounds;
    *out = decoded;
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
    for (size_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
        atomic_init(&bridge->rand_words[i], 0u);
    }
    atomic_init(&bridge->rand_write_flag, false);
    atomic_init(&bridge->rand_seq, 0u);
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
    bridge->active_pattern_id = 0u;
    bridge->watchdog_active = false;
    bridge->watchdog_deadline_ms = 0u;
    bridge->exec.mode = (uint8_t)BW_MODE_IDLE;

    bw_zb_random_bounds_defaults(&bridge->random_cfg);
    bridge->random_applied = bridge->random_cfg;
    for (uint8_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
        uint8_t field = 0u;
        (void)bw_zb_random_bounds_get(&bridge->random_cfg, i, &field);
        atomic_store_explicit(&bridge->rand_words[i], field,
                              memory_order_relaxed);
    }

    /* Boot silent: close the synth run gate so stored target writes are
     * silent until an explicit live_run=1 or pattern command opens it. */
    (void)bw_synth_set_run(&bridge->exec.synth, 0u,
                           (uint16_t)BW_RAMP_MIN_MS);
    publish_snapshot(bridge);
}

bool bw_zb_bridge_load_persist(bw_zb_bridge_t *bridge, const uint8_t *blob,
                               size_t len)
{
    if (bridge == NULL) {
        return false;
    }
    bw_zb_persist_t persisted;
    if (!bw_zb_persist_decode(blob, len, bridge->active_mask, &persisted)) {
        return false;
    }
    bridge->master_amplitude_pct = persisted.master_amplitude_pct;
    bridge->mute = persisted.mute != 0u ? 1u : 0u;
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        bw_motor_params_t params = persisted.motor[voice];
        if (bw_synth_normalize_motor_params(&params)) {
            (void)bw_synth_set_motor(&bridge->exec.synth, voice, &params);
        }
    }
    (void)bw_synth_set_global(&bridge->exec.synth,
                              bridge->master_amplitude_pct, bridge->mute,
                              global_ramp_ms(bridge));
    bridge->random_cfg = persisted.random_bounds;
    bridge->random_applied = persisted.random_bounds;
    unsigned seq = atomic_load_explicit(&bridge->rand_seq,
                                        memory_order_relaxed);
    atomic_store_explicit(&bridge->rand_seq, seq + 1u, memory_order_relaxed);
    atomic_thread_fence(memory_order_release);
    for (uint8_t i = 0u; i < BW_ZB_RANDOM_ATTR_COUNT; i++) {
        uint8_t field = 0u;
        (void)bw_zb_random_bounds_get(&bridge->random_cfg, i, &field);
        atomic_store_explicit(&bridge->rand_words[i], field,
                              memory_order_relaxed);
    }
    atomic_store_explicit(&bridge->rand_seq, seq + 2u, memory_order_release);
    atomic_store_explicit(&bridge->rand_write_flag, false,
                          memory_order_release);

    /* Never auto-resume live or a pattern on boot; pattern_id reports 0. */
    bridge->live_run = 0u;
    bridge->mode = (uint8_t)BW_ZB_MODE_IDLE;
    bridge->exec.mode = (uint8_t)BW_MODE_IDLE;
    bridge->failsafe = 0u;
    bridge->active_pattern_id = 0u;
    bridge->watchdog_active = false;
    bridge->watchdog_deadline_ms = 0u;
    publish_snapshot(bridge);
    return true;
}

static void stop_and_latch(bw_zb_bridge_t *bridge, bool failsafe)
{
    bw_sequencer_preempt(&bridge->exec.sequencer);
    (void)bw_synth_stop_all(&bridge->exec.synth,
                            (uint16_t)BW_SILENCE_RAMP_MS);
    bridge->live_run = 0u;
    bridge->mode = (uint8_t)BW_ZB_MODE_STOPPED;
    bridge->exec.mode = (uint8_t)BW_MODE_STOPPED;
    bridge->active_pattern_id = 0u;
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

static void retarget_live_voices(bw_synth_t *synth, uint16_t ramp_ms)
{
    for (uint8_t voice = 0u; voice < BW_SYNTH_VOICES; voice++) {
        const bw_motor_params_t *stored =
            bw_synth_motor_params(synth, voice);
        if (stored == NULL) {
            continue;
        }
        bw_motor_params_t saved = *stored;
        bw_motor_params_t target = saved;
        target.ramp_ms = ramp_ms;
        (void)bw_synth_set_motor(synth, voice, &target);
        synth->voices[voice].params = saved;
    }
}

static bool start_pattern(bw_zb_bridge_t *bridge, uint8_t pattern_id)
{
    bw_synth_t *synth = &bridge->exec.synth;
    bool started = false;
    bw_sequencer_preempt(&bridge->exec.sequencer);
    if (pattern_id >= 1u && pattern_id <= BW_ZB_QUICK_PATTERN_COUNT) {
        bw_pattern_params_t params;
        if (!bw_zb_quick_pattern_params(pattern_id, bridge->active_mask,
                                        &params)) {
            return false;
        }
        started = bw_synth_set_pattern(synth, &params);
    } else if (pattern_id == BW_ZB_PATTERN_ID_RANDOM) {
        bw_random_params_t params;
        if (!bw_zb_random_bounds_to_params(&bridge->random_applied,
                                           bridge->active_mask, &params) ||
            !bw_random_normalize_params(&params)) {
            return false;
        }
        started = bw_synth_set_random(synth, &params,
                                      next_random_seed(bridge));
    }
    if (!started) {
        return false;
    }
    bridge->active_pattern_id = pattern_id;
    bridge->live_run = 0u;
    bridge->mode = (uint8_t)BW_ZB_MODE_LIVE;
    bridge->exec.mode = (uint8_t)BW_MODE_LIVE;
    bridge->watchdog_active = false;
    bridge->watchdog_deadline_ms = 0u;
    return true;
}

void bw_zb_bridge_process(bw_zb_bridge_t *bridge, uint32_t now_ms)
{
    if (bridge == NULL) {
        return;
    }
    bool dirty = false;
    bool any_valid_write = false;
    bool loss_handled = false;

    /* Network/leave fail-safe takes priority and discards queued stale
     * commands from the old session. */
    if (atomic_exchange_explicit(&bridge->net_lost, false,
                                 memory_order_acquire)) {
        for (size_t i = 0u; i < BW_ZB_ATTR_COUNT; i++) {
            atomic_store_explicit(&bridge->mailbox[i], 0u,
                                  memory_order_relaxed);
        }
        (void)atomic_exchange_explicit(&bridge->rand_write_flag, false,
                                       memory_order_acquire);
        stop_and_latch(bridge, true);
        loss_handled = true;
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

    /* Random Sequence bounds changes are validated by the producer and
     * published through the seqlock; apply/restart an active Random
     * Sequence before starting a new pattern in the same block. */
    bw_zb_random_bounds_t latest_bounds;
    bool rand_write_seen = atomic_exchange_explicit(
        &bridge->rand_write_flag, false, memory_order_acquire);
    if (read_random_bounds(bridge, &latest_bounds) &&
        memcmp(&latest_bounds, &bridge->random_applied,
               sizeof(latest_bounds)) != 0) {
        bridge->random_applied = latest_bounds;
        dirty = true;
        if (loss_handled) {
            /* A concurrently observed stale write must not clear failsafe
             * or restart output; keep only the rolled-back applied copy. */
            rand_write_seen = false;
        } else {
            rand_write_seen = true;
            if (bridge->active_pattern_id == BW_ZB_PATTERN_ID_RANDOM) {
                bw_random_params_t params;
                if (bw_zb_random_bounds_to_params(&bridge->random_applied,
                                                  bridge->active_mask,
                                                  &params) &&
                    bw_random_normalize_params(&params)) {
                    (void)bw_synth_set_random(&bridge->exec.synth, &params,
                                              next_random_seed(bridge));
                }
            }
        }
    }
    if (loss_handled) {
        rand_write_seen = false;
    }
    if (rand_write_seen) {
        any_valid_write = true;
    }

    if (mailbox_take(bridge, SLOT_PATTERN_ID, &value)) {
        any_valid_write = true;
        uint8_t pattern_id = (uint8_t)value;
        if (pattern_id == BW_ZB_PATTERN_ID_NONE) {
            bool had_pattern = bridge->active_pattern_id != 0u ||
                               bw_synth_pattern_active(&bridge->exec.synth);
            if (had_pattern) {
                /* Zigbee writes while live_run=false/pattern inactive must
                 * stay silent; closing the run latch makes PATTERN_OFF-like
                 * silence ramp leave stored targets hidden until live_run=1
                 * or a new pattern start. */
                (void)bw_synth_stop_all(&bridge->exec.synth,
                                        (uint16_t)BW_SILENCE_RAMP_MS);
                bridge->active_pattern_id = 0u;
                if (bridge->live_run == 0u) {
                    bridge->mode = (uint8_t)BW_ZB_MODE_IDLE;
                    bridge->exec.mode = (uint8_t)BW_MODE_IDLE;
                }
                dirty = true;
            }
        } else if (start_pattern(bridge, pattern_id)) {
            dirty = true;
        }
    }

    if (mailbox_take(bridge, SLOT_LIVE_RUN, &value)) {
        any_valid_write = true;
        if (value != 0u) {
            uint16_t ramp = global_ramp_ms(bridge);
            bool was_running = bridge->exec.synth.global.run_latch != 0u;
            if (bridge->active_pattern_id != 0u ||
                bw_synth_pattern_active(&bridge->exec.synth)) {
                (void)bw_synth_clear_pattern(&bridge->exec.synth, ramp);
            }
            bridge->active_pattern_id = 0u;
            (void)bw_synth_set_run(&bridge->exec.synth, 1u, ramp);
            if (was_running) {
                retarget_live_voices(&bridge->exec.synth, ramp);
            }
            bridge->live_run = 1u;
            bridge->mode = (uint8_t)BW_ZB_MODE_LIVE;
            bridge->exec.mode = (uint8_t)BW_MODE_LIVE;
            bridge->failsafe = 0u;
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
