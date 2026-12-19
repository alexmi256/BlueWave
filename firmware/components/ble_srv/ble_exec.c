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

static void write_le32(uint8_t *p, uint32_t value)
{
    p[0] = (uint8_t)(value & 0xFFu);
    p[1] = (uint8_t)((value >> 8) & 0xFFu);
    p[2] = (uint8_t)((value >> 16) & 0xFFu);
    p[3] = (uint8_t)((value >> 24) & 0xFFu);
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
    exec->mode = BW_MODE_IDLE;
    exec->error_code = BW_ERR_OK;
}

void bw_exec_render(bw_exec_t *exec,
                    int16_t *const out[BW_SYNTH_VOICES], size_t frames)
{
    if (exec == NULL) {
        return;
    }
    bw_synth_render(&exec->synth, out, frames);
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
    if (exec->config.autoplay_enabled != 0u) {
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
    out->seq_loop_mode = BW_LOOP_ONCE;
    out->seq_loop_count = 0u;
    out->seq_step_count = 0u;
    out->seq_current_step = 0xFFFFu;
    out->seq_loops_completed = 0u;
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
    (void)bw_synth_set_motor(&exec->synth, voice, &params);

    if (exec->mode == BW_MODE_STOPPED) {
        /* Store only; output stays latched silent. */
        return true;
    }

    const bw_global_params_t *global =
        bw_synth_global_params(&exec->synth);
    bool synth_stopped = (global != NULL && global->run_latch == 0u);
    exec->mode = BW_MODE_LIVE;
    if (synth_stopped) {
        /* Re-open the gate after a lease-loss/disconnect silence ramp. */
        (void)bw_synth_set_run(&exec->synth, 1u,
                               command->args.set_motor.params.ramp_ms);
    }
    return true;
}

static bool apply_set_run(bw_exec_t *exec, const bw_proto_command_t *command)
{
    uint16_t ramp_ms = command->args.set_run.ramp_ms;
    if (command->args.set_run.run == 0u) {
        (void)bw_synth_stop_all(&exec->synth, ramp_ms);
        exec->mode = BW_MODE_STOPPED;
        return true;
    }

    (void)bw_synth_set_run(&exec->synth, 1u, ramp_ms);
    exec->mode = BW_MODE_LIVE;
    return true;
}

static bool apply_set_global(bw_exec_t *exec,
                             const bw_proto_command_t *command)
{
    (void)bw_synth_set_global(
        &exec->synth, command->args.set_global.master_amplitude_pct,
        command->args.set_global.mute, command->args.set_global.ramp_ms);
    if (exec->mode == BW_MODE_SEQUENCE) {
        exec->mode = BW_MODE_LIVE;
    }
    return true;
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

    if (command->deferred) {
        out->result = BW_ERR_NOT_READY;
        out->state_changed = false;
        return true;
    }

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
        (void)bw_synth_stop_all(&exec->synth,
                                command->args.all_stop.ramp_ms);
        exec->mode = BW_MODE_STOPPED;
        out->state_changed = true;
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
