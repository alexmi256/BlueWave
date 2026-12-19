#include "control.h"

#include <string.h>

static uint16_t lease_remaining_ms(const bw_control_t *ctrl, uint32_t now_ms)
{
    if (!ctrl->lease_active) {
        return 0u;
    }
    int32_t remaining = (int32_t)(ctrl->lease_deadline_ms - now_ms);
    if (remaining <= 0) {
        return 0u;
    }
    if ((uint32_t)remaining > BW_LEASE_TIMEOUT_MS) {
        return (uint16_t)BW_LEASE_TIMEOUT_MS;
    }
    return (uint16_t)remaining;
}

static void refresh_lease(bw_control_t *ctrl, uint32_t now_ms)
{
    if (!ctrl->lease_active) {
        ctrl->status_dirty = true;
    }
    ctrl->lease_active = true;
    ctrl->lease_deadline_ms = now_ms + BW_LEASE_TIMEOUT_MS;
}

void bw_control_init(bw_control_t *ctrl, const bw_control_config_t *cfg)
{
    if (ctrl == NULL) {
        return;
    }
    memset(ctrl, 0, sizeof(*ctrl));
    bw_exec_config_t exec_cfg = {
        .active_mask = cfg != NULL ? cfg->active_mask : 0x01u,
        .fw_major = cfg != NULL ? cfg->fw_major : 0u,
        .fw_minor = cfg != NULL ? cfg->fw_minor : 1u,
        .fw_patch = cfg != NULL ? cfg->fw_patch : 0u,
        .autoplay_enabled = 0u,
        .preset_backend = cfg != NULL ? cfg->preset_backend : NULL,
        .random_seed = cfg != NULL ? cfg->random_seed : NULL,
        .random_seed_ctx = cfg != NULL ? cfg->random_seed_ctx : NULL,
    };
    bw_exec_init(&ctrl->exec, &exec_cfg);
    if (cfg != NULL) {
        ctrl->preset_ctx = cfg->preset_ctx;
        ctrl->preset_submit = cfg->preset_submit;
        ctrl->preset_poll = cfg->preset_poll;
    }
    ctrl->notify_seq = 0u;
}

bool bw_control_boot(bw_control_t *ctrl)
{
    if (ctrl == NULL) {
        return false;
    }
    bool changed = bw_exec_boot(&ctrl->exec);
    if (changed) {
        ctrl->status_dirty = true;
    }
    return changed;
}

void bw_control_connect(bw_control_t *ctrl, uint32_t now_ms)
{
    if (ctrl == NULL) {
        return;
    }
    ctrl->connected = true;
    ctrl->notifications_enabled = false;
    ctrl->lease_active = true;
    ctrl->lease_deadline_ms = now_ms + BW_LEASE_TIMEOUT_MS;
    /* Reconnect reports a latched boot/preset error promptly; sequence mode
     * is also covered by poll_status's first-notification rule. */
    ctrl->status_dirty = (ctrl->exec.error_code != (uint8_t)BW_ERR_OK);
    ctrl->status_sent_once = false;
    ctrl->last_status_ms = 0u;
}

void bw_control_disconnect(bw_control_t *ctrl, uint32_t now_ms)
{
    (void)now_ms;
    if (ctrl == NULL) {
        return;
    }
    ctrl->connected = false;
    ctrl->notifications_enabled = false;
    ctrl->lease_active = false;
    ctrl->lease_deadline_ms = 0u;
    ctrl->status_dirty = false;
    ctrl->status_sent_once = false;
    (void)bw_exec_update_link(&ctrl->exec, false, false);
}

void bw_control_set_notifications(bw_control_t *ctrl, bool enabled)
{
    if (ctrl == NULL) {
        return;
    }
    ctrl->notifications_enabled = enabled;
}

void bw_control_sync_link(bw_control_t *ctrl, bool connected,
                          bool notifications_enabled, uint32_t link_epoch,
                          uint32_t now_ms)
{
    if (ctrl == NULL) {
        return;
    }
    bool epoch_changed =
        !ctrl->link_epoch_seen || ctrl->link_epoch != link_epoch;
    if (epoch_changed) {
        if (ctrl->connected) {
            bw_control_disconnect(ctrl, now_ms);
        } else if (!connected) {
            (void)bw_exec_update_link(&ctrl->exec, false, false);
        }
        if (connected) {
            bw_control_connect(ctrl, now_ms);
        }
        ctrl->link_epoch = link_epoch;
        ctrl->link_epoch_seen = true;
    }
    if (connected) {
        bw_control_set_notifications(ctrl, notifications_enabled);
    } else if (ctrl->connected) {
        bw_control_disconnect(ctrl, now_ms);
    }
}

void bw_control_tick(bw_control_t *ctrl, uint32_t now_ms)
{
    if (ctrl == NULL || !ctrl->lease_active) {
        return;
    }
    if ((int32_t)(now_ms - ctrl->lease_deadline_ms) >= 0) {
        ctrl->lease_active = false;
        ctrl->lease_deadline_ms = 0u;
        (void)bw_exec_update_link(&ctrl->exec, true, false);
        ctrl->status_dirty = true;
    }
}

static bool is_preset_opcode(uint8_t opcode)
{
    return opcode == (uint8_t)BW_OP_SAVE_PRESET ||
           opcode == (uint8_t)BW_OP_LOAD_PRESET ||
           opcode == (uint8_t)BW_OP_DELETE_PRESET ||
           opcode == (uint8_t)BW_OP_LIST_PRESETS ||
           opcode == (uint8_t)BW_OP_SET_AUTOPLAY;
}

bool bw_control_preset_busy(const bw_control_t *ctrl)
{
    return ctrl != NULL && ctrl->preset_pending;
}

bool bw_control_poll_preset_result(bw_control_t *ctrl, uint8_t *response_out,
                                   size_t response_cap, size_t *response_len)
{
    if (ctrl == NULL || response_out == NULL || response_len == NULL) {
        return false;
    }
    *response_len = 0u;
    if (!ctrl->preset_pending || ctrl->preset_poll == NULL) {
        return false;
    }
    if (!ctrl->preset_poll(ctrl->preset_ctx, &ctrl->preset_result)) {
        return false;
    }

    bool deliver = ctrl->connected &&
                   ctrl->preset_link_epoch == ctrl->link_epoch;
    uint16_t seq = ctrl->preset_seq;
    uint8_t opcode = ctrl->preset_opcode;
    bw_exec_result_t result;
    bw_exec_apply_preset_job_result(&ctrl->exec, &ctrl->preset_request,
                                    &ctrl->preset_result, &result);
    ctrl->preset_pending = false;
    if (result.state_changed) {
        ctrl->status_dirty = true;
    }
    if (!deliver) {
        return true;
    }

    uint16_t written = 0u;
    if (!bw_proto_encode_response(
            seq, opcode, result.result,
            result.data_len > 0u ? result.data : NULL, result.data_len,
            response_out, (uint16_t)response_cap, &written)) {
        return true;
    }
    *response_len = written;
    return true;
}

uint8_t bw_control_process_frame(bw_control_t *ctrl, const uint8_t *frame,
                                 size_t frame_len, uint32_t now_ms,
                                 uint8_t *response_out, size_t response_cap,
                                 size_t *response_len)
{
    if (ctrl == NULL || response_out == NULL || response_len == NULL ||
        frame == NULL) {
        return (uint8_t)BW_ERR_BAD_ARGUMENT;
    }
    *response_len = 0u;
    if (frame_len > BW_MAX_FRAME_LEN) {
        frame_len = BW_MAX_FRAME_LEN;
    }

    bw_proto_frame_t parsed;
    bw_proto_frame_error_t ferr;
    if (!bw_proto_decode_command_frame(frame, (uint16_t)frame_len, &parsed,
                                       &ferr)) {
        uint16_t seq = ferr.has_seq ? ferr.seq : 0u;
        uint8_t opcode = ferr.has_opcode ? ferr.opcode : 0u;
        uint16_t written = 0u;
        if (!bw_proto_encode_response(seq, opcode, ferr.error_code, NULL, 0u,
                                      response_out, (uint16_t)response_cap,
                                      &written)) {
            return (uint8_t)BW_ERR_BAD_FRAME;
        }
        *response_len = written;
        return (uint8_t)BW_ERR_OK;
    }

    uint16_t seq = parsed.seq;
    uint8_t opcode = parsed.payload[0];
    uint8_t err = BW_ERR_OK;

    if (!bw_proto_command_length_ok(parsed.payload, parsed.payload_len, &err)) {
        uint16_t written = 0u;
        if (!bw_proto_encode_response(seq, opcode, err, NULL, 0u, response_out,
                                      (uint16_t)response_cap, &written)) {
            return (uint8_t)BW_ERR_BAD_FRAME;
        }
        *response_len = written;
        return (uint8_t)BW_ERR_OK;
    }

    /* Valid frame: known opcode + exact payload length refreshes the lease
     * even when argument validation or execution returns an error. */
    refresh_lease(ctrl, now_ms);

    bw_proto_command_t cmd;
    if (!bw_proto_decode_command(parsed.payload, parsed.payload_len, &cmd,
                                 &err)) {
        uint16_t written = 0u;
        if (!bw_proto_encode_response(seq, opcode, err, NULL, 0u, response_out,
                                      (uint16_t)response_cap, &written)) {
            return (uint8_t)BW_ERR_BAD_FRAME;
        }
        *response_len = written;
        return (uint8_t)BW_ERR_OK;
    }

    if (ctrl->preset_submit != NULL && ctrl->preset_poll != NULL &&
        is_preset_opcode(cmd.opcode)) {
        if (ctrl->preset_pending) {
            uint16_t written = 0u;
            if (!bw_proto_encode_response(seq, cmd.opcode, BW_ERR_BUSY, NULL,
                                          0u, response_out,
                                          (uint16_t)response_cap, &written)) {
                return (uint8_t)BW_ERR_BAD_FRAME;
            }
            *response_len = written;
            return (uint8_t)BW_ERR_OK;
        }
        bw_exec_result_t immediate;
        if (!bw_exec_begin_preset_job(&ctrl->exec, &cmd,
                                      &ctrl->preset_request, &immediate)) {
            if (immediate.state_changed) {
                ctrl->status_dirty = true;
            }
            uint16_t written = 0u;
            if (!bw_proto_encode_response(
                    seq, cmd.opcode, immediate.result,
                    immediate.data_len > 0u ? immediate.data : NULL,
                    immediate.data_len, response_out,
                    (uint16_t)response_cap, &written)) {
                return (uint8_t)BW_ERR_BAD_FRAME;
            }
            *response_len = written;
            return (uint8_t)BW_ERR_OK;
        }
        if (!ctrl->preset_submit(ctrl->preset_ctx, &ctrl->preset_request)) {
            uint16_t written = 0u;
            if (!bw_proto_encode_response(seq, cmd.opcode, BW_ERR_BUSY, NULL,
                                          0u, response_out,
                                          (uint16_t)response_cap, &written)) {
                return (uint8_t)BW_ERR_BAD_FRAME;
            }
            *response_len = written;
            return (uint8_t)BW_ERR_OK;
        }
        ctrl->preset_pending = true;
        ctrl->preset_seq = seq;
        ctrl->preset_opcode = cmd.opcode;
        ctrl->preset_link_epoch = ctrl->link_epoch;
        *response_len = 0u;
        return (uint8_t)BW_ERR_OK;
    }

    bw_exec_result_t result;
    if (!bw_exec_handle_command(&ctrl->exec, &cmd, now_ms, ctrl->lease_active,
                                lease_remaining_ms(ctrl, now_ms), &result)) {
        result.result = (uint8_t)BW_ERR_BAD_ARGUMENT;
        result.data_len = 0u;
        result.state_changed = false;
    }
    if (result.state_changed) {
        ctrl->status_dirty = true;
    }

    uint16_t written = 0u;
    if (!bw_proto_encode_response(seq, cmd.opcode, result.result,
                                  result.data_len > 0u ? result.data : NULL,
                                  result.data_len, response_out,
                                  (uint16_t)response_cap, &written)) {
        return (uint8_t)BW_ERR_BAD_FRAME;
    }
    *response_len = written;
    return (uint8_t)BW_ERR_OK;
}

uint8_t bw_control_process_chunk_error(bw_control_t *ctrl, uint8_t error_code,
                                       bool has_seq, uint16_t seq,
                                       bool has_opcode, uint8_t opcode,
                                       uint8_t *response_out,
                                       size_t response_cap,
                                       size_t *response_len)
{
    (void)ctrl;
    if (response_out == NULL || response_len == NULL) {
        return (uint8_t)BW_ERR_BAD_ARGUMENT;
    }
    *response_len = 0u;
    uint16_t response_seq = has_seq ? seq : 0u;
    uint8_t response_opcode = has_opcode ? opcode : 0u;
    uint16_t written = 0u;
    if (!bw_proto_encode_response(response_seq, response_opcode, error_code,
                                  NULL, 0u, response_out,
                                  (uint16_t)response_cap, &written)) {
        return (uint8_t)BW_ERR_BAD_FRAME;
    }
    *response_len = written;
    return (uint8_t)BW_ERR_OK;
}

bool bw_control_poll_status(bw_control_t *ctrl, uint32_t now_ms,
                            uint8_t *notify_out, size_t notify_cap,
                            size_t *notify_len)
{
    if (ctrl == NULL || notify_out == NULL || notify_len == NULL) {
        return false;
    }
    *notify_len = 0u;
    if (!ctrl->connected || !ctrl->notifications_enabled) {
        return false;
    }
    bool due = ctrl->status_dirty;
    if (!due && ctrl->exec.mode == BW_MODE_SEQUENCE) {
        /* Sequence playback is exempt from the lease but reports throttled
         * progress at most every SEQ_PROGRESS_INTERVAL_MS (docs/protocol.md
         * section 7.5). */
        due = !ctrl->status_sent_once ||
              (uint32_t)(now_ms - ctrl->last_status_ms) >=
                  BW_SEQ_PROGRESS_INTERVAL_MS;
    }
    if (!due) {
        return false;
    }
    if (ctrl->status_sent_once &&
        (uint32_t)(now_ms - ctrl->last_status_ms) <
            BW_STATUS_MIN_INTERVAL_MS) {
        return false;
    }

    bw_proto_status_t status;
    bw_exec_build_status(&ctrl->exec, ctrl->lease_active,
                         lease_remaining_ms(ctrl, now_ms), &status);
    uint8_t status_bytes[BW_PROTO_STATUS_LEN];
    if (!bw_proto_encode_status(&status, status_bytes)) {
        return false;
    }
    uint16_t written = 0u;
    if (!bw_proto_encode_notification(
            ctrl->notify_seq, (uint8_t)BW_PROTO_STATUS_NOTIFY_OPCODE,
            status_bytes, (uint16_t)sizeof(status_bytes), notify_out,
            (uint16_t)notify_cap, &written)) {
        return false;
    }
    ctrl->notify_seq = (uint16_t)(ctrl->notify_seq + 1u);
    ctrl->status_dirty = false;
    ctrl->status_sent_once = true;
    ctrl->last_status_ms = now_ms;
    *notify_len = written;
    return true;
}

void bw_control_render(bw_control_t *ctrl,
                       int16_t *const out[BW_SYNTH_VOICES], size_t frames)
{
    if (ctrl == NULL) {
        return;
    }
    if (bw_exec_render(&ctrl->exec, out, frames)) {
        ctrl->status_dirty = true;
    }
}
