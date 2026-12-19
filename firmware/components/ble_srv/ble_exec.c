#include "ble_exec.h"

#include <string.h>

#include "safety_limits.h"

static bw_motor_params_t to_synth_motor(const bw_proto_motor_params_t *in)
{
    bw_motor_params_t out = {
        .waveform = in->waveform,
        .frequency_hz = in->frequency_hz,
        .amplitude_pct = in->amplitude_pct,
        .phase_deg = in->phase_deg,
        .ramp_ms = in->ramp_ms,
    };
    return out;
}

static bw_proto_motor_params_t from_synth_motor(
    const bw_motor_params_t *in)
{
    bw_proto_motor_params_t out = {
        .waveform = in->waveform,
        .frequency_hz = in->frequency_hz,
        .amplitude_pct = in->amplitude_pct,
        .phase_deg = in->phase_deg,
        .ramp_ms = in->ramp_ms,
    };
    return out;
}

static bw_pattern_params_t to_synth_pattern(
    const bw_proto_pattern_params_t *in)
{
    bw_pattern_params_t out;
    memset(&out, 0, sizeof(out));
    out.kind = in->kind;
    out.motor_mask = in->motor_mask;
    out.waveform = in->waveform;
    out.flags = in->flags;
    out.phase_deg = in->phase_deg;
    out.phase_spread_deg = in->phase_spread_deg;
    out.frequency_a_hz = in->frequency_a_hz;
    out.frequency_b_hz = in->frequency_b_hz;
    out.rate_mhz = in->rate_mhz;
    out.envelope_shape = in->envelope_shape;
    out.duty_pct = in->duty_pct;
    out.depth_pct = in->depth_pct;
    out.amplitude_pct = in->amplitude_pct;
    out.attack_ms = in->attack_ms;
    out.sustain_ms = in->sustain_ms;
    out.decay_ms = in->decay_ms;
    out.ramp_ms = in->ramp_ms;
    return out;
}

static bw_proto_pattern_params_t from_synth_pattern(
    const bw_pattern_params_t *in)
{
    bw_proto_pattern_params_t out;
    memset(&out, 0, sizeof(out));
    out.kind = in->kind;
    out.motor_mask = in->motor_mask;
    out.waveform = in->waveform;
    out.flags = in->flags;
    out.phase_deg = in->phase_deg;
    out.phase_spread_deg = in->phase_spread_deg;
    out.frequency_a_hz = in->frequency_a_hz;
    out.frequency_b_hz = in->frequency_b_hz;
    out.rate_mhz = in->rate_mhz;
    out.envelope_shape = in->envelope_shape;
    out.duty_pct = in->duty_pct;
    out.depth_pct = in->depth_pct;
    out.amplitude_pct = in->amplitude_pct;
    out.attack_ms = in->attack_ms;
    out.sustain_ms = in->sustain_ms;
    out.decay_ms = in->decay_ms;
    out.ramp_ms = in->ramp_ms;
    return out;
}

static bw_random_params_t to_synth_random(
    const bw_proto_random_params_t *in)
{
    bw_random_params_t out;
    memset(&out, 0, sizeof(out));
    out.kind = in->kind;
    out.motor_mask = in->motor_mask;
    out.kind_mask = in->kind_mask;
    out.waveform_mask = in->waveform_mask;
    out.envelope_mask = in->envelope_mask;
    out.duration_min_s = in->duration_min_s;
    out.duration_max_s = in->duration_max_s;
    out.frequency_min_10hz = in->frequency_min_10hz;
    out.frequency_max_10hz = in->frequency_max_10hz;
    out.rate_min_half_hz = in->rate_min_half_hz;
    out.rate_max_half_hz = in->rate_max_half_hz;
    out.duty_min_pct = in->duty_min_pct;
    out.duty_max_pct = in->duty_max_pct;
    out.depth_min_pct = in->depth_min_pct;
    out.depth_max_pct = in->depth_max_pct;
    out.amplitude_min_pct = in->amplitude_min_pct;
    out.amplitude_max_pct = in->amplitude_max_pct;
    return out;
}

static bw_proto_random_params_t from_synth_random(
    const bw_random_params_t *in)
{
    bw_proto_random_params_t out;
    memset(&out, 0, sizeof(out));
    out.kind = in->kind;
    out.motor_mask = in->motor_mask;
    out.kind_mask = in->kind_mask;
    out.waveform_mask = in->waveform_mask;
    out.envelope_mask = in->envelope_mask;
    out.duration_min_s = in->duration_min_s;
    out.duration_max_s = in->duration_max_s;
    out.frequency_min_10hz = in->frequency_min_10hz;
    out.frequency_max_10hz = in->frequency_max_10hz;
    out.rate_min_half_hz = in->rate_min_half_hz;
    out.rate_max_half_hz = in->rate_max_half_hz;
    out.duty_min_pct = in->duty_min_pct;
    out.duty_max_pct = in->duty_max_pct;
    out.depth_min_pct = in->depth_min_pct;
    out.depth_max_pct = in->depth_max_pct;
    out.amplitude_min_pct = in->amplitude_min_pct;
    out.amplitude_max_pct = in->amplitude_max_pct;
    return out;
}

/* Deterministic fallback when no seed hook is configured (host tests). */
#define BW_EXEC_DEFAULT_RANDOM_SEED 0xC0FFEEu

static uint32_t next_random_seed(const bw_exec_t *exec)
{
    if (exec->config.random_seed != NULL) {
        return exec->config.random_seed(exec->config.random_seed_ctx);
    }
    return BW_EXEC_DEFAULT_RANDOM_SEED;
}

static void write_le32(uint8_t *p, uint32_t value)
{
    p[0] = (uint8_t)(value & 0xFFu);
    p[1] = (uint8_t)((value >> 8) & 0xFFu);
    p[2] = (uint8_t)((value >> 16) & 0xFFu);
    p[3] = (uint8_t)((value >> 24) & 0xFFu);
}

/*
 * Retarget every voice to its stored live target without changing that
 * stored target (docs/protocol.md sections 6.3 and 7.1.3). When
 * override_ramp_ms is true every voice glides over ramp_ms (SET_RUN(1)
 * preemption); otherwise each voice uses its own stored ramp_ms.
 */
static void retarget_live_voices(bw_synth_t *synth, bool override_ramp_ms,
                                 uint16_t ramp_ms)
{
    for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
        const bw_motor_params_t *stored =
            bw_synth_motor_params(synth, voice);
        if (stored == NULL) {
            continue;
        }
        bw_motor_params_t saved = *stored;
        bw_motor_params_t target = saved;
        if (override_ramp_ms) {
            target.ramp_ms = ramp_ms;
        }
        (void)bw_synth_set_motor(synth, voice, &target);
        synth->voices[voice].params = saved;
    }
}

/* Live commands preempt sequence playback per docs/protocol.md 6.3. */
static void preempt_sequence_if_playing(bw_exec_t *exec)
{
    if (exec->mode == BW_MODE_SEQUENCE) {
        bw_sequencer_preempt(&exec->sequencer);
    }
}

void bw_exec_init(bw_exec_t *exec, const bw_exec_config_t *config)
{
    if (exec == NULL) {
        return;
    }
    memset(exec, 0, sizeof(*exec));
    if (config != NULL) {
        exec->config = *config;
    } else {
        exec->config.active_mask = 0x07;
    }
    if ((exec->config.active_mask & (uint8_t)~0x07u) != 0u) {
        exec->config.active_mask &= 0x07u;
    }
    bw_synth_init(&exec->synth);
    bw_synth_set_active_mask(&exec->synth, exec->config.active_mask);
    bw_sequencer_init(&exec->sequencer);
    bw_preset_store_init(&exec->preset_store, exec->config.preset_backend);
    exec->autoplay_enabled = exec->config.autoplay_enabled != 0u ? 1u : 0u;
    exec->mode = BW_MODE_IDLE;
    exec->error_code = BW_ERR_OK;
}

bool bw_exec_boot(bw_exec_t *exec)
{
    if (exec == NULL) {
        return false;
    }
    if (exec->config.preset_backend == NULL) {
        return false;
    }
    uint8_t before_flag = exec->autoplay_enabled;
    uint8_t before_error = exec->error_code;

    /*
     * Decode directly into the sequencer's active table only after the blob
     * fully validates; on failure the store leaves the table untouched. No
     * full-table temporary here (render task stack is limited).
     */
    uint8_t stored_flag = 0u;
    bw_preset_result_t r = bw_preset_store_boot(
        &exec->preset_store, &exec->sequencer.active, &stored_flag);
    exec->autoplay_enabled = stored_flag != 0u ? 1u : 0u;

    if (r != BW_PRESET_OK) {
        exec->mode = BW_MODE_IDLE;
        exec->error_code = (uint8_t)r;
        return exec->autoplay_enabled != before_flag ||
               exec->error_code != before_error;
    }
    if (stored_flag == 0u) {
        exec->error_code = BW_ERR_OK;
        return exec->autoplay_enabled != before_flag ||
               exec->error_code != before_error;
    }

    /* Validated blob: normalize/load the active table, clear staging and
     * start with step-0 ramps. Any failure still leaves motors silent. */
    bw_seq_result_t lr =
        bw_sequencer_load_active(&exec->sequencer, &exec->sequencer.active);
    if (lr != BW_SEQ_OK) {
        exec->mode = BW_MODE_IDLE;
        exec->error_code = (uint8_t)BW_ERR_PRESET_INVALID;
        return true;
    }
    bw_seq_result_t sr =
        bw_sequencer_start(&exec->sequencer, &exec->synth);
    if (sr != BW_SEQ_OK) {
        exec->mode = BW_MODE_IDLE;
        exec->error_code = (uint8_t)BW_ERR_PRESET_INVALID;
        return true;
    }
    exec->mode = BW_MODE_SEQUENCE;
    exec->error_code = BW_ERR_OK;
    return true;
}

bool bw_exec_render(bw_exec_t *exec,
                    int16_t *const out[BW_SYNTH_VOICES], size_t frames)
{
    if (exec == NULL) {
        return false;
    }
    bw_sequencer_render(&exec->sequencer, &exec->synth, out, frames);
    if (exec->mode == BW_MODE_SEQUENCE) {
        bw_sequencer_status_t seq_status;
        bw_sequencer_status(&exec->sequencer, &seq_status);
        if (seq_status.state != (uint8_t)BW_SEQ_STATE_PLAYING) {
            /* Natural end (ONCE or final REPEAT pass) already started the
             * 300 ms silence fade; the protocol mode returns to IDLE. */
            exec->mode = BW_MODE_IDLE;
            return true;
        }
    }
    return false;
}

uint8_t bw_exec_mode(const bw_exec_t *exec)
{
    if (exec == NULL) {
        return BW_MODE_IDLE;
    }
    return exec->mode;
}

void bw_exec_build_device_info(const bw_exec_t *exec,
                               bw_proto_device_info_t *out)
{
    if (exec == NULL || out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    out->protocol_version = BW_PROTOCOL_VERSION;
    out->fw_major = exec->config.fw_major;
    out->fw_minor = exec->config.fw_minor;
    out->fw_patch = exec->config.fw_patch;
    memcpy(out->name, BW_PROTO_DEVICE_NAME, sizeof(BW_PROTO_DEVICE_NAME));
    out->sample_rate_hz = BW_SAMPLE_RATE_HZ;
    out->active_mask = exec->config.active_mask;
    out->max_amplitude_pct = (uint8_t)BW_AMPLITUDE_CEILING_DEFAULT_PCT;
    out->min_frequency_hz = (uint16_t)BW_FREQ_MIN_HZ;
    out->max_frequency_hz = (uint16_t)BW_FREQ_MAX_HZ_DEFAULT;
    out->min_ramp_ms = (uint16_t)BW_RAMP_MIN_MS;
    out->max_ramp_ms = (uint16_t)BW_RAMP_MAX_MS;
    out->max_sequence_steps = (uint16_t)BW_MAX_SEQUENCE_STEPS;
    out->max_presets = (uint8_t)BW_MAX_PRESETS;
    out->max_preset_name_len = (uint8_t)BW_MAX_PRESET_NAME_LEN;
    out->lease_timeout_ms = (uint16_t)BW_LEASE_TIMEOUT_MS;
    out->silence_ramp_ms = (uint16_t)BW_SILENCE_RAMP_MS;
}

void bw_exec_build_status(const bw_exec_t *exec, bool lease_active,
                          uint16_t lease_remaining_ms,
                          bw_proto_status_t *out)
{
    if (exec == NULL || out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    out->mode = exec->mode;

    uint8_t flags = 0u;
    if (exec->mode != BW_MODE_STOPPED) {
        flags |= BW_STATUS_FLAG_RUN_LATCH;
    }
    const bw_global_params_t *global =
        bw_synth_global_params(&exec->synth);
    if (global != NULL && global->mute != 0u) {
        flags |= BW_STATUS_FLAG_MUTE;
    }
    if (exec->autoplay_enabled != 0u) {
        flags |= BW_STATUS_FLAG_AUTOPLAY_ENABLED;
    }
    if (lease_active) {
        flags |= BW_STATUS_FLAG_LEASE_ACTIVE;
    }
    out->flags = flags;
    out->active_mask = exec->config.active_mask;
    out->master_amplitude_pct =
        global != NULL ? global->master_amplitude_pct : 100u;
    out->error_code = exec->error_code;

    bw_sequencer_status_t seq_status;
    bw_sequencer_status(&exec->sequencer, &seq_status);
    out->seq_loop_mode = seq_status.loop_mode;
    out->seq_loop_count = seq_status.loop_count;
    out->seq_step_count = seq_status.active_step_count;
    out->seq_current_step = (exec->mode == BW_MODE_SEQUENCE)
                                ? seq_status.current_step
                                : 0xFFFFu;
    out->seq_loops_completed = seq_status.loops_completed;

    if (lease_active) {
        if (lease_remaining_ms > BW_LEASE_TIMEOUT_MS) {
            lease_remaining_ms = (uint16_t)BW_LEASE_TIMEOUT_MS;
        }
        out->lease_remaining_ms = lease_remaining_ms;
    } else {
        out->lease_remaining_ms = 0u;
    }
    out->reserved = 0u;

    for (uint8_t i = 0; i < BW_PROTO_MOTOR_COUNT; i++) {
        const bw_motor_params_t *stored =
            bw_synth_motor_params(&exec->synth, i);
        if (stored != NULL) {
            out->motors[i] = from_synth_motor(stored);
        } else {
            out->motors[i] = bw_proto_default_motor_params();
        }
    }
}

static bool apply_set_motor(bw_exec_t *exec,
                            const bw_proto_command_t *command)
{
    uint8_t voice = (uint8_t)(command->args.set_motor.motor_index - 1u);
    bw_motor_params_t params =
        to_synth_motor(&command->args.set_motor.params);

    if (exec->mode == BW_MODE_SEQUENCE) {
        preempt_sequence_if_playing(exec);
        (void)bw_synth_set_motor(&exec->synth, voice, &params);
        retarget_live_voices(&exec->synth, false, 0u);
        exec->mode = BW_MODE_LIVE;
        return true;
    }
    if (bw_synth_pattern_active(&exec->synth)) {
        (void)bw_synth_clear_pattern(&exec->synth, params.ramp_ms);
        (void)bw_synth_set_motor(&exec->synth, voice, &params);
        retarget_live_voices(&exec->synth, false, 0u);
        exec->mode = BW_MODE_LIVE;
        return true;
    }

    bool was_idle = (exec->mode == BW_MODE_IDLE);
    (void)bw_synth_set_motor(&exec->synth, voice, &params);

    if (exec->mode == BW_MODE_STOPPED) {
        /* Store only; output stays latched silent. */
        return true;
    }

    const bw_global_params_t *global =
        bw_synth_global_params(&exec->synth);
    bool synth_stopped = (global != NULL && global->run_latch == 0u);
    if (synth_stopped) {
        /* Re-open the gate after a lease-loss/disconnect silence ramp. */
        exec->mode = BW_MODE_LIVE;
        (void)bw_synth_set_run(&exec->synth, 1u, params.ramp_ms);
        retarget_live_voices(&exec->synth, false, 0u);
    } else if (was_idle) {
        /* Entering LIVE from IDLE follows all stored live targets. */
        retarget_live_voices(&exec->synth, false, 0u);
        exec->mode = BW_MODE_LIVE;
    } else {
        exec->mode = BW_MODE_LIVE;
    }
    return true;
}

static bool apply_set_run(bw_exec_t *exec,
                          const bw_proto_command_t *command)
{
    uint16_t ramp_ms = command->args.set_run.ramp_ms;
    if (command->args.set_run.run == 0u) {
        preempt_sequence_if_playing(exec);
        (void)bw_synth_stop_all(&exec->synth, ramp_ms);
        exec->mode = BW_MODE_STOPPED;
        return true;
    }

    preempt_sequence_if_playing(exec);
    if (bw_synth_pattern_active(&exec->synth)) {
        (void)bw_synth_clear_pattern(&exec->synth, ramp_ms);
    }
    (void)bw_synth_set_run(&exec->synth, 1u, ramp_ms);
    retarget_live_voices(&exec->synth, true, ramp_ms);
    exec->mode = BW_MODE_LIVE;
    return true;
}

static bool apply_set_global(bw_exec_t *exec,
                             const bw_proto_command_t *command)
{
    if (exec->mode == BW_MODE_SEQUENCE) {
        preempt_sequence_if_playing(exec);
        (void)bw_synth_set_global(
            &exec->synth, command->args.set_global.master_amplitude_pct,
            command->args.set_global.mute,
            command->args.set_global.ramp_ms);
        retarget_live_voices(&exec->synth, false, 0u);
        exec->mode = BW_MODE_LIVE;
        return true;
    }
    if (bw_synth_pattern_active(&exec->synth)) {
        (void)bw_synth_clear_pattern(&exec->synth,
                                     command->args.set_global.ramp_ms);
        (void)bw_synth_set_global(
            &exec->synth, command->args.set_global.master_amplitude_pct,
            command->args.set_global.mute,
            command->args.set_global.ramp_ms);
        retarget_live_voices(&exec->synth, false, 0u);
        exec->mode = BW_MODE_LIVE;
        return true;
    }

    (void)bw_synth_set_global(
        &exec->synth, command->args.set_global.master_amplitude_pct,
        command->args.set_global.mute, command->args.set_global.ramp_ms);
    return true;
}

static void fill_proto_sequence_status(
    const bw_sequencer_status_t *in, bw_proto_sequence_status_t *out)
{
    memset(out, 0, sizeof(*out));
    out->play_state = in->play_state;
    out->loop_mode = in->loop_mode;
    out->loop_count = in->loop_count;
    out->staging_step_count = in->staging_step_count;
    out->active_step_count = in->active_step_count;
    out->current_step = in->current_step;
    out->step_elapsed_ms = in->step_elapsed_ms;
    out->loops_completed = in->loops_completed;
}

static bool apply_set_pattern(bw_exec_t *exec,
                              const bw_proto_command_t *command)
{
    if (command->args.set_pattern.params.kind ==
        (uint8_t)BW_PROTO_PATTERN_KIND_RANDOM) {
        bw_random_params_t params =
            to_synth_random(&command->args.set_pattern.random_params);
        bw_random_params_t checked = params;
        if (!bw_random_normalize_params(&checked)) {
            return false;
        }
        if (exec->mode == BW_MODE_SEQUENCE) {
            preempt_sequence_if_playing(exec);
        }
        if (!bw_synth_set_random(&exec->synth, &checked,
                                 next_random_seed(exec))) {
            return false;
        }
        exec->mode = BW_MODE_LIVE;
        return true;
    }
    bw_pattern_params_t params =
        to_synth_pattern(&command->args.set_pattern.params);
    if (exec->mode == BW_MODE_SEQUENCE) {
        preempt_sequence_if_playing(exec);
    }
    if (!bw_synth_set_pattern(&exec->synth, &params)) {
        return false;
    }
    exec->mode = BW_MODE_LIVE;
    return true;
}

static bool apply_pattern_off(bw_exec_t *exec,
                              const bw_proto_command_t *command)
{
    if (!bw_synth_pattern_active(&exec->synth)) {
        return false;
    }
    uint16_t ramp_ms = command->args.pattern_off.ramp_ms;
    /* PATTERN_OFF fades the current mix to silence and keeps stored live
     * targets hidden; mode IDLE preserves run_latch=1. */
    (void)bw_synth_pattern_off(&exec->synth, ramp_ms);
    if (exec->mode == BW_MODE_LIVE) {
        exec->mode = BW_MODE_IDLE;
    }
    return true;
}

static void execute_sequence_command(bw_exec_t *exec,
                                     const bw_proto_command_t *command,
                                     bw_exec_result_t *out)
{
    switch (command->opcode) {
    case BW_OP_SEQ_CLEAR:
        out->result =
            (uint8_t)bw_sequencer_clear_staging(&exec->sequencer);
        out->state_changed = (out->result == (uint8_t)BW_SEQ_OK);
        return;

    case BW_OP_SEQ_APPEND: {
        bw_sequencer_step_t steps[BW_MAX_STEPS_PER_APPEND];
        uint8_t start_index = command->args.seq_append.start_index;
        uint8_t count = command->args.seq_append.step_count;
        if (count < 1u || count > BW_MAX_STEPS_PER_APPEND) {
            out->result = (uint8_t)BW_SEQ_ERR_BAD_ARGUMENT;
            out->state_changed = false;
            return;
        }
        /* Validation order matches docs/protocol.md section 7.3.3: the
         * staging index is checked before capacity and step fields. */
        if (start_index != exec->sequencer.staging.step_count) {
            out->result = (uint8_t)BW_SEQ_ERR_SEQUENCE_CHUNK;
            out->state_changed = false;
            return;
        }
        if ((uint32_t)start_index + (uint32_t)count >
            (uint32_t)BW_MAX_SEQUENCE_STEPS) {
            out->result = (uint8_t)BW_SEQ_ERR_SEQUENCE_TOO_LARGE;
            out->state_changed = false;
            return;
        }
        for (uint8_t i = 0u; i < count; i++) {
            if (!bw_sequencer_step_from_wire(
                    command->args.seq_append.steps[i], &steps[i])) {
                out->result = (uint8_t)BW_SEQ_ERR_OUT_OF_RANGE;
                out->state_changed = false;
                return;
            }
        }
        out->result = (uint8_t)bw_sequencer_append(
            &exec->sequencer, start_index, count, steps);
        out->state_changed = (out->result == (uint8_t)BW_SEQ_OK);
        return;
    }

    case BW_OP_SEQ_COMMIT:
        out->result = (uint8_t)bw_sequencer_commit(
            &exec->sequencer, command->args.seq_commit.loop_mode,
            command->args.seq_commit.loop_count);
        out->state_changed = (out->result == (uint8_t)BW_SEQ_OK);
        return;

    case BW_OP_SEQ_START:
        if (bw_synth_pattern_active(&exec->synth) &&
            exec->sequencer.active.step_count > 0u) {
            uint16_t ramp = 0u;
            for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
                uint16_t r =
                    exec->sequencer.active.steps[0].motor[voice].ramp_ms;
                if (r > ramp) {
                    ramp = r;
                }
            }
            (void)bw_synth_clear_pattern(&exec->synth, ramp);
        }
        out->result =
            (uint8_t)bw_sequencer_start(&exec->sequencer, &exec->synth);
        if (out->result == (uint8_t)BW_SEQ_OK) {
            exec->mode = BW_MODE_SEQUENCE;
            out->state_changed = true;
        }
        return;

    case BW_OP_SEQ_STOP:
        if (exec->mode == BW_MODE_SEQUENCE) {
            out->result =
                (uint8_t)bw_sequencer_stop(&exec->sequencer, &exec->synth);
            if (out->result == (uint8_t)BW_SEQ_OK) {
                exec->mode = BW_MODE_IDLE;
                out->state_changed = true;
            }
        } else {
            out->result = (uint8_t)BW_SEQ_OK;
            out->state_changed = false;
        }
        return;

    case BW_OP_SEQ_STATUS: {
        bw_sequencer_status_t seq_status;
        bw_sequencer_status(&exec->sequencer, &seq_status);
        bw_proto_sequence_status_t proto_status;
        fill_proto_sequence_status(&seq_status, &proto_status);
        if (!bw_proto_encode_sequence_status(&proto_status, out->data)) {
            out->result = BW_ERR_BAD_FRAME;
            out->data_len = 0u;
            return;
        }
        out->data_len = BW_PROTO_SEQUENCE_STATUS_LEN;
        out->result = BW_ERR_OK;
        return;
    }

    default:
        out->result = BW_ERR_UNKNOWN_OPCODE;
        return;
    }
}

static void finish_preset_mutation(bw_exec_t *exec, bw_exec_result_t *out,
                                   bw_preset_result_t result)
{
    out->result = (uint8_t)result;
    out->state_changed =
        (exec->error_code != (uint8_t)result) || result == BW_PRESET_OK;
    exec->error_code =
        result == BW_PRESET_OK ? (uint8_t)BW_ERR_OK : (uint8_t)result;
    if (result == BW_PRESET_OK) {
        out->state_changed = true;
    }
}

static void execute_preset_command(bw_exec_t *exec,
                                   const bw_proto_command_t *command,
                                   bw_exec_result_t *out)
{
    switch (command->opcode) {
    case BW_OP_SAVE_PRESET: {
        bw_preset_result_t r;
        if (exec->sequencer.active.step_count == 0u) {
            r = BW_PRESET_ERR_INVALID_STATE;
        } else {
            r = bw_preset_store_save(
                &exec->preset_store, command->args.preset.name,
                command->args.preset.name_len, &exec->sequencer.active);
        }
        finish_preset_mutation(exec, out, r);
        return;
    }

    case BW_OP_LOAD_PRESET: {
        bw_preset_result_t r;
        if (exec->mode == BW_MODE_SEQUENCE) {
            r = BW_PRESET_ERR_INVALID_STATE;
        } else {
            /* Decode into active only after full validation (atomic on
             * error); then reset playback/staging state via the sequencer. */
            r = bw_preset_store_load(
                &exec->preset_store, command->args.preset.name,
                command->args.preset.name_len, &exec->sequencer.active);
            if (r == BW_PRESET_OK) {
                bw_seq_result_t lr = bw_sequencer_load_active(
                    &exec->sequencer, &exec->sequencer.active);
                r = (bw_preset_result_t)lr;
            }
        }
        finish_preset_mutation(exec, out, r);
        return;
    }

    case BW_OP_DELETE_PRESET: {
        uint8_t autoplay_after = exec->autoplay_enabled;
        bw_preset_result_t r = bw_preset_store_delete(
            &exec->preset_store, command->args.preset.name,
            command->args.preset.name_len, &autoplay_after);
        if (r == BW_PRESET_OK) {
            exec->autoplay_enabled = autoplay_after != 0u ? 1u : 0u;
        }
        finish_preset_mutation(exec, out, r);
        return;
    }

    case BW_OP_LIST_PRESETS: {
        bw_preset_list_t list;
        bw_preset_result_t r =
            bw_preset_store_list(&exec->preset_store, &list);
        if (r != BW_PRESET_OK) {
            uint8_t before = exec->error_code;
            exec->error_code = (uint8_t)r;
            out->result = (uint8_t)r;
            out->data_len = 0u;
            out->state_changed = exec->error_code != before;
            return;
        }
        size_t len = 0u;
        if (!bw_preset_list_encode(&list, out->data, sizeof(out->data),
                                   &len)) {
            out->result = BW_ERR_BAD_FRAME;
            out->data_len = 0u;
            return;
        }
        out->result = BW_ERR_OK;
        out->data_len = (uint16_t)len;
        out->state_changed = false;
        return;
    }

    case BW_OP_SET_AUTOPLAY: {
        uint8_t enabled = command->args.set_autoplay.enabled;
        bw_preset_result_t r = bw_preset_store_set_autoplay(
            &exec->preset_store, enabled,
            command->args.set_autoplay.name,
            command->args.set_autoplay.name_len);
        if (r == BW_PRESET_OK) {
            exec->autoplay_enabled = enabled != 0u ? 1u : 0u;
        }
        finish_preset_mutation(exec, out, r);
        return;
    }

    default:
        out->result = BW_ERR_UNKNOWN_OPCODE;
        return;
    }
}

static void copy_preset_name(const bw_proto_command_t *command,
                             bw_preset_job_request_t *request)
{
    const char *name;
    uint8_t len;
    if (command->opcode == BW_OP_SET_AUTOPLAY) {
        name = command->args.set_autoplay.name;
        len = command->args.set_autoplay.name_len;
    } else {
        name = command->args.preset.name;
        len = command->args.preset.name_len;
    }
    request->name_len = len;
    if (len > 0u) {
        memcpy(request->name, name, len);
    }
    request->name[len] = '\0';
}

bool bw_exec_begin_preset_job(bw_exec_t *exec,
                              const bw_proto_command_t *command,
                              bw_preset_job_request_t *request,
                              bw_exec_result_t *immediate)
{
    if (exec == NULL || command == NULL || request == NULL ||
        immediate == NULL) {
        return false;
    }
    memset(immediate, 0, sizeof(*immediate));
    immediate->result = BW_ERR_OK;
    memset(request, 0, sizeof(*request));
    copy_preset_name(command, request);

    switch (command->opcode) {
    case BW_OP_SAVE_PRESET:
        if (exec->sequencer.active.step_count == 0u) {
            finish_preset_mutation(exec, immediate,
                                   BW_PRESET_ERR_INVALID_STATE);
            return false;
        }
        request->kind = (uint8_t)BW_PRESET_JOB_SAVE;
        request->table = exec->sequencer.active;
        return true;

    case BW_OP_LOAD_PRESET:
        if (exec->mode == BW_MODE_SEQUENCE) {
            finish_preset_mutation(exec, immediate,
                                   BW_PRESET_ERR_INVALID_STATE);
            return false;
        }
        request->kind = (uint8_t)BW_PRESET_JOB_LOAD;
        return true;

    case BW_OP_DELETE_PRESET:
        request->kind = (uint8_t)BW_PRESET_JOB_DELETE;
        return true;

    case BW_OP_LIST_PRESETS:
        request->kind = (uint8_t)BW_PRESET_JOB_LIST;
        return true;

    case BW_OP_SET_AUTOPLAY:
        request->kind = (uint8_t)BW_PRESET_JOB_SET_AUTOPLAY;
        request->enabled = command->args.set_autoplay.enabled;
        return true;

    default:
        immediate->result = BW_ERR_UNKNOWN_OPCODE;
        return false;
    }
}

void bw_exec_apply_preset_job_result(bw_exec_t *exec,
                                     const bw_preset_job_request_t *request,
                                     const bw_preset_job_result_t *result,
                                     bw_exec_result_t *out)
{
    if (exec == NULL || request == NULL || result == NULL || out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    out->result = BW_ERR_OK;
    bw_preset_result_t r = result->result;

    switch (request->kind) {
    case BW_PRESET_JOB_SAVE:
        finish_preset_mutation(exec, out, r);
        return;

    case BW_PRESET_JOB_LOAD:
        if (r == BW_PRESET_OK) {
            if (!result->has_table) {
                r = BW_PRESET_ERR_PRESET_INVALID;
            } else {
                bw_seq_result_t lr = bw_sequencer_load_active(
                    &exec->sequencer, &result->payload.table);
                r = (bw_preset_result_t)lr;
            }
        }
        finish_preset_mutation(exec, out, r);
        return;

    case BW_PRESET_JOB_DELETE:
        if (r == BW_PRESET_OK) {
            exec->autoplay_enabled =
                result->autoplay_enabled != 0u ? 1u : 0u;
        }
        finish_preset_mutation(exec, out, r);
        return;

    case BW_PRESET_JOB_LIST:
        if (r != BW_PRESET_OK) {
            uint8_t before = exec->error_code;
            exec->error_code = (uint8_t)r;
            out->result = (uint8_t)r;
            out->data_len = 0u;
            out->state_changed = exec->error_code != before;
            return;
        }
        if (result->data_len > sizeof(out->data)) {
            out->result = BW_ERR_BAD_FRAME;
            out->data_len = 0u;
            return;
        }
        out->result = BW_ERR_OK;
        out->data_len = result->data_len;
        if (result->data_len > 0u) {
            memcpy(out->data, result->payload.data, result->data_len);
        }
        out->state_changed = false;
        return;

    case BW_PRESET_JOB_SET_AUTOPLAY:
        if (r == BW_PRESET_OK) {
            exec->autoplay_enabled =
                result->autoplay_enabled != 0u ? 1u : 0u;
        }
        finish_preset_mutation(exec, out, r);
        return;

    default:
        out->result = BW_ERR_UNKNOWN_OPCODE;
        return;
    }
}

bool bw_exec_handle_command(bw_exec_t *exec,
                            const bw_proto_command_t *command,
                            uint32_t uptime_ms, bool lease_active,
                            uint16_t lease_remaining_ms,
                            bw_exec_result_t *out)
{
    if (exec == NULL || command == NULL || out == NULL) {
        return false;
    }
    memset(out, 0, sizeof(*out));
    out->result = BW_ERR_OK;

    switch (command->opcode) {
    case BW_OP_PING:
        write_le32(out->data, uptime_ms);
        out->data_len = 4u;
        return true;

    case BW_OP_INFO: {
        bw_proto_device_info_t info;
        bw_exec_build_device_info(exec, &info);
        if (!bw_proto_encode_device_info(&info, out->data)) {
            out->result = BW_ERR_BAD_FRAME;
            return true;
        }
        out->data_len = BW_PROTO_DEVICE_INFO_LEN;
        return true;
    }

    case BW_OP_GET_STATUS: {
        bw_proto_status_t status;
        bw_exec_build_status(exec, lease_active, lease_remaining_ms, &status);
        if (!bw_proto_encode_status(&status, out->data)) {
            out->result = BW_ERR_BAD_FRAME;
            return true;
        }
        out->data_len = BW_PROTO_STATUS_LEN;
        return true;
    }

    case BW_OP_SET_MOTOR:
        out->state_changed = apply_set_motor(exec, command);
        return true;

    case BW_OP_SET_RUN:
        out->state_changed = apply_set_run(exec, command);
        return true;

    case BW_OP_SET_GLOBAL:
        out->state_changed = apply_set_global(exec, command);
        return true;

    case BW_OP_ALL_STOP:
        preempt_sequence_if_playing(exec);
        (void)bw_synth_stop_all(&exec->synth,
                                command->args.all_stop.ramp_ms);
        exec->mode = BW_MODE_STOPPED;
        out->state_changed = true;
        return true;

    case BW_OP_SET_PATTERN:
        out->state_changed = apply_set_pattern(exec, command);
        if (!out->state_changed) {
            out->result = BW_ERR_OUT_OF_RANGE;
        }
        return true;

    case BW_OP_PATTERN_OFF:
        out->state_changed = apply_pattern_off(exec, command);
        return true;

    case BW_OP_GET_PATTERN: {
        bw_proto_pattern_status_t ps;
        memset(&ps, 0, sizeof(ps));
        const bw_random_params_t *random_params =
            bw_synth_random_params(&exec->synth);
        const bw_pattern_params_t *active =
            bw_synth_pattern_params(&exec->synth);
        ps.active = active != NULL ? 1u : 0u;
        ps.mode = exec->mode;
        if (random_params != NULL) {
            ps.params.kind = (uint8_t)BW_PROTO_PATTERN_KIND_RANDOM;
            ps.random_params = from_synth_random(random_params);
        } else if (active != NULL) {
            ps.params = from_synth_pattern(active);
        }
        if (!bw_proto_encode_pattern_status(&ps, out->data)) {
            out->result = BW_ERR_BAD_FRAME;
            out->data_len = 0u;
            return true;
        }
        out->data_len = BW_PROTO_PATTERN_STATUS_LEN;
        out->result = BW_ERR_OK;
        return true;
    }

    case BW_OP_GET_FEATURES:
        write_le32(out->data, BW_PROTO_FEATURE_RANDOM_PATTERN);
        out->data_len = BW_PROTO_FEATURES_LEN;
        out->result = BW_ERR_OK;
        return true;

    case BW_OP_SEQ_CLEAR:
    case BW_OP_SEQ_APPEND:
    case BW_OP_SEQ_COMMIT:
    case BW_OP_SEQ_START:
    case BW_OP_SEQ_STOP:
    case BW_OP_SEQ_STATUS:
        execute_sequence_command(exec, command, out);
        return true;

    case BW_OP_SAVE_PRESET:
    case BW_OP_LOAD_PRESET:
    case BW_OP_DELETE_PRESET:
    case BW_OP_LIST_PRESETS:
    case BW_OP_SET_AUTOPLAY:
        execute_preset_command(exec, command, out);
        return true;

    default:
        out->result = BW_ERR_UNKNOWN_OPCODE;
        return true;
    }
}

bool bw_exec_update_link(bw_exec_t *exec, bool connected, bool lease_active)
{
    if (exec == NULL) {
        return false;
    }
    if (exec->mode == BW_MODE_LIVE && (!connected || !lease_active)) {
        (void)bw_synth_stop_all(&exec->synth, BW_SILENCE_RAMP_MS);
        exec->mode = BW_MODE_IDLE;
        return true;
    }
    return false;
}
