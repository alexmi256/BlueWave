#include "protocol.h"

#include <string.h>

#include "pattern.h"
#include "pattern_random.h"

#define BW_PROTO_MAX_DATA_IN_RESPONSE (BW_MAX_PAYLOAD_LEN - 2u)

static uint16_t read_le16(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static void write_le16(uint8_t *p, uint16_t value)
{
    p[0] = (uint8_t)(value & 0xFFu);
    p[1] = (uint8_t)((value >> 8) & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t value)
{
    p[0] = (uint8_t)(value & 0xFFu);
    p[1] = (uint8_t)((value >> 8) & 0xFFu);
    p[2] = (uint8_t)((value >> 16) & 0xFFu);
    p[3] = (uint8_t)((value >> 24) & 0xFFu);
}

uint16_t bw_proto_crc16(const uint8_t *data, size_t len)
{
    uint16_t crc = 0xFFFFu;
    if (data == NULL) {
        return crc;
    }
    for (size_t i = 0; i < len; i++) {
        crc ^= (uint16_t)((uint16_t)data[i] << 8);
        for (unsigned bit = 0; bit < 8u; bit++) {
            if ((crc & 0x8000u) != 0u) {
                crc = (uint16_t)((crc << 1) ^ 0x1021u);
            } else {
                crc = (uint16_t)(crc << 1);
            }
        }
    }
    return crc;
}

bw_proto_motor_params_t bw_proto_default_motor_params(void)
{
    bw_proto_motor_params_t params = {
        .waveform = BW_WAVE_OFF,
        .frequency_hz = 200u,
        .amplitude_pct = 0u,
        .phase_deg = 0u,
        .ramp_ms = 50u,
    };
    return params;
}

bool bw_proto_normalize_motor_params(bw_proto_motor_params_t *params)
{
    if (params == NULL) {
        return false;
    }
    if (params->waveform > BW_WAVE_PULSE) {
        return false;
    }
    if (params->frequency_hz != 0u &&
        (params->frequency_hz < BW_FREQ_MIN_HZ ||
         params->frequency_hz > BW_FREQ_MAX_HZ_DEFAULT)) {
        return false;
    }
    if (params->amplitude_pct > BW_AMPLITUDE_MAX_PCT) {
        return false;
    }
    if (params->phase_deg > BW_PHASE_MAX_DEG) {
        return false;
    }
    if (params->ramp_ms > BW_RAMP_MAX_MS) {
        return false;
    }

    bw_proto_motor_params_t normalized = *params;
    if (normalized.phase_deg == BW_PHASE_MAX_DEG) {
        normalized.phase_deg = 0u;
    }
    if (normalized.ramp_ms < BW_RAMP_MIN_MS) {
        normalized.ramp_ms = (uint16_t)BW_RAMP_MIN_MS;
    }
    if (normalized.frequency_hz == 0u) {
        normalized.waveform = BW_WAVE_OFF;
    }
    *params = normalized;
    return true;
}

void bw_proto_encode_motor_params(const bw_proto_motor_params_t *params,
                                  uint8_t out[BW_PROTO_MOTOR_PARAMS_LEN])
{
    out[0] = params->waveform;
    write_le16(out + 1, params->frequency_hz);
    out[3] = params->amplitude_pct;
    write_le16(out + 4, params->phase_deg);
    write_le16(out + 6, params->ramp_ms);
}

bool bw_proto_decode_motor_params(const uint8_t in[BW_PROTO_MOTOR_PARAMS_LEN],
                                  bw_proto_motor_params_t *out)
{
    if (in == NULL || out == NULL) {
        return false;
    }
    bw_proto_motor_params_t params = {
        .waveform = in[0],
        .frequency_hz = read_le16(in + 1),
        .amplitude_pct = in[3],
        .phase_deg = read_le16(in + 4),
        .ramp_ms = read_le16(in + 6),
    };
    if (!bw_proto_normalize_motor_params(&params)) {
        return false;
    }
    *out = params;
    return true;
}

static void to_pattern_params(const bw_proto_pattern_params_t *in,
                              bw_pattern_params_t *out)
{
    memset(out, 0, sizeof(*out));
    out->kind = in->kind;
    out->motor_mask = in->motor_mask;
    out->waveform = in->waveform;
    out->flags = in->flags;
    out->phase_deg = in->phase_deg;
    out->phase_spread_deg = in->phase_spread_deg;
    out->frequency_a_hz = in->frequency_a_hz;
    out->frequency_b_hz = in->frequency_b_hz;
    out->rate_mhz = in->rate_mhz;
    out->envelope_shape = in->envelope_shape;
    out->duty_pct = in->duty_pct;
    out->depth_pct = in->depth_pct;
    out->amplitude_pct = in->amplitude_pct;
    out->attack_ms = in->attack_ms;
    out->sustain_ms = in->sustain_ms;
    out->decay_ms = in->decay_ms;
    out->ramp_ms = in->ramp_ms;
}

static void from_pattern_params(const bw_pattern_params_t *in,
                                bw_proto_pattern_params_t *out)
{
    memset(out, 0, sizeof(*out));
    out->kind = in->kind;
    out->motor_mask = in->motor_mask;
    out->waveform = in->waveform;
    out->flags = in->flags;
    out->phase_deg = in->phase_deg;
    out->phase_spread_deg = in->phase_spread_deg;
    out->frequency_a_hz = in->frequency_a_hz;
    out->frequency_b_hz = in->frequency_b_hz;
    out->rate_mhz = in->rate_mhz;
    out->envelope_shape = in->envelope_shape;
    out->duty_pct = in->duty_pct;
    out->depth_pct = in->depth_pct;
    out->amplitude_pct = in->amplitude_pct;
    out->attack_ms = in->attack_ms;
    out->sustain_ms = in->sustain_ms;
    out->decay_ms = in->decay_ms;
    out->ramp_ms = in->ramp_ms;
}

bool bw_proto_normalize_pattern_params(bw_proto_pattern_params_t *params)
{
    if (params == NULL) {
        return false;
    }
    bw_pattern_params_t internal;
    to_pattern_params(params, &internal);
    if (!bw_pattern_normalize_params(&internal)) {
        return false;
    }
    from_pattern_params(&internal, params);
    return true;
}

void bw_proto_encode_pattern_params(
    const bw_proto_pattern_params_t *params,
    uint8_t out[BW_PROTO_PATTERN_PARAMS_LEN])
{
    if (params == NULL || out == NULL) {
        return;
    }
    out[0] = params->kind;
    out[1] = params->motor_mask;
    out[2] = params->waveform;
    out[3] = params->flags;
    write_le16(out + 4, params->phase_deg);
    write_le16(out + 6, params->phase_spread_deg);
    write_le16(out + 8, params->frequency_a_hz);
    write_le16(out + 10, params->frequency_b_hz);
    write_le16(out + 12, params->rate_mhz);
    out[14] = params->envelope_shape;
    out[15] = params->duty_pct;
    out[16] = params->depth_pct;
    out[17] = params->amplitude_pct;
    write_le16(out + 18, params->attack_ms);
    write_le16(out + 20, params->sustain_ms);
    write_le16(out + 22, params->decay_ms);
    write_le16(out + 24, params->ramp_ms);
}

bool bw_proto_decode_pattern_params(
    const uint8_t in[BW_PROTO_PATTERN_PARAMS_LEN],
    bw_proto_pattern_params_t *out)
{
    if (in == NULL || out == NULL) {
        return false;
    }
    bw_proto_pattern_params_t params = {
        .kind = in[0],
        .motor_mask = in[1],
        .waveform = in[2],
        .flags = in[3],
        .phase_deg = read_le16(in + 4),
        .phase_spread_deg = read_le16(in + 6),
        .frequency_a_hz = read_le16(in + 8),
        .frequency_b_hz = read_le16(in + 10),
        .rate_mhz = read_le16(in + 12),
        .envelope_shape = in[14],
        .duty_pct = in[15],
        .depth_pct = in[16],
        .amplitude_pct = in[17],
        .attack_ms = read_le16(in + 18),
        .sustain_ms = read_le16(in + 20),
        .decay_ms = read_le16(in + 22),
        .ramp_ms = read_le16(in + 24),
    };
    if (!bw_proto_normalize_pattern_params(&params)) {
        return false;
    }
    *out = params;
    return true;
}

bool bw_proto_encode_pattern_status(
    const bw_proto_pattern_status_t *status,
    uint8_t out[BW_PROTO_PATTERN_STATUS_LEN])
{
    if (status == NULL || out == NULL || status->active > 1u ||
        status->mode > BW_MODE_STOPPED) {
        return false;
    }
    memset(out, 0, BW_PROTO_PATTERN_STATUS_LEN);
    out[0] = status->active;
    out[1] = status->mode;
    if (status->active == 0u) {
        return true;
    }
    if (status->mode != BW_MODE_LIVE) {
        return false;
    }
    if (status->params.kind == (uint8_t)BW_PROTO_PATTERN_KIND_RANDOM) {
        bw_proto_random_params_t random_params = status->random_params;
        if (!bw_proto_normalize_random_params(&random_params)) {
            return false;
        }
        bw_proto_encode_random_params(&random_params, out + 2u);
        return true;
    }
    bw_proto_pattern_params_t params = status->params;
    if (!bw_proto_normalize_pattern_params(&params)) {
        return false;
    }
    bw_proto_encode_pattern_params(&params, out + 2u);
    return true;
}

static void to_random_params(const bw_proto_random_params_t *in,
                             bw_random_params_t *out)
{
    memset(out, 0, sizeof(*out));
    out->kind = in->kind;
    out->motor_mask = in->motor_mask;
    out->kind_mask = in->kind_mask;
    out->waveform_mask = in->waveform_mask;
    out->envelope_mask = in->envelope_mask;
    out->duration_min_s = in->duration_min_s;
    out->duration_max_s = in->duration_max_s;
    out->frequency_min_10hz = in->frequency_min_10hz;
    out->frequency_max_10hz = in->frequency_max_10hz;
    out->rate_min_half_hz = in->rate_min_half_hz;
    out->rate_max_half_hz = in->rate_max_half_hz;
    out->duty_min_pct = in->duty_min_pct;
    out->duty_max_pct = in->duty_max_pct;
    out->depth_min_pct = in->depth_min_pct;
    out->depth_max_pct = in->depth_max_pct;
    out->amplitude_min_pct = in->amplitude_min_pct;
    out->amplitude_max_pct = in->amplitude_max_pct;
}

static void from_random_params(const bw_random_params_t *in,
                               bw_proto_random_params_t *out)
{
    memset(out, 0, sizeof(*out));
    out->kind = in->kind;
    out->motor_mask = in->motor_mask;
    out->kind_mask = in->kind_mask;
    out->waveform_mask = in->waveform_mask;
    out->envelope_mask = in->envelope_mask;
    out->duration_min_s = in->duration_min_s;
    out->duration_max_s = in->duration_max_s;
    out->frequency_min_10hz = in->frequency_min_10hz;
    out->frequency_max_10hz = in->frequency_max_10hz;
    out->rate_min_half_hz = in->rate_min_half_hz;
    out->rate_max_half_hz = in->rate_max_half_hz;
    out->duty_min_pct = in->duty_min_pct;
    out->duty_max_pct = in->duty_max_pct;
    out->depth_min_pct = in->depth_min_pct;
    out->depth_max_pct = in->depth_max_pct;
    out->amplitude_min_pct = in->amplitude_min_pct;
    out->amplitude_max_pct = in->amplitude_max_pct;
}

bool bw_proto_normalize_random_params(bw_proto_random_params_t *params)
{
    if (params == NULL) {
        return false;
    }
    bw_random_params_t internal;
    to_random_params(params, &internal);
    if (!bw_random_normalize_params(&internal)) {
        return false;
    }
    from_random_params(&internal, params);
    return true;
}

void bw_proto_encode_random_params(
    const bw_proto_random_params_t *params,
    uint8_t out[BW_PROTO_RANDOM_PARAMS_LEN])
{
    if (params == NULL || out == NULL) {
        return;
    }
    memset(out, 0, BW_PROTO_RANDOM_PARAMS_LEN);
    out[0] = params->kind;
    out[1] = params->motor_mask;
    out[2] = params->kind_mask;
    out[3] = params->waveform_mask;
    out[4] = params->envelope_mask;
    out[5] = params->duration_min_s;
    out[6] = params->duration_max_s;
    out[7] = params->frequency_min_10hz;
    out[8] = params->frequency_max_10hz;
    out[9] = params->rate_min_half_hz;
    out[10] = params->rate_max_half_hz;
    out[11] = params->duty_min_pct;
    out[12] = params->duty_max_pct;
    out[13] = params->depth_min_pct;
    out[14] = params->depth_max_pct;
    out[15] = params->amplitude_min_pct;
    out[16] = params->amplitude_max_pct;
}

bool bw_proto_decode_random_params(
    const uint8_t in[BW_PROTO_RANDOM_PARAMS_LEN],
    bw_proto_random_params_t *out)
{
    if (in == NULL || out == NULL) {
        return false;
    }
    for (uint8_t i = 17u; i < BW_PROTO_RANDOM_PARAMS_LEN; i++) {
        if (in[i] != 0u) {
            return false;
        }
    }
    bw_proto_random_params_t params = {
        .kind = in[0],
        .motor_mask = in[1],
        .kind_mask = in[2],
        .waveform_mask = in[3],
        .envelope_mask = in[4],
        .duration_min_s = in[5],
        .duration_max_s = in[6],
        .frequency_min_10hz = in[7],
        .frequency_max_10hz = in[8],
        .rate_min_half_hz = in[9],
        .rate_max_half_hz = in[10],
        .duty_min_pct = in[11],
        .duty_max_pct = in[12],
        .depth_min_pct = in[13],
        .depth_max_pct = in[14],
        .amplitude_min_pct = in[15],
        .amplitude_max_pct = in[16],
    };
    if (!bw_proto_normalize_random_params(&params)) {
        return false;
    }
    *out = params;
    return true;
}

static void frame_error_init(bw_proto_frame_error_t *err, const uint8_t *frame,
                             uint16_t frame_len)
{
    if (err == NULL) {
        return;
    }
    memset(err, 0, sizeof(*err));
    if (frame == NULL || frame_len < BW_PROTO_FRAME_HEADER_LEN) {
        return;
    }
    err->has_seq = true;
    err->seq = read_le16(frame + 2);
    uint16_t declared = read_le16(frame + 4);
    if (frame_len >= BW_PROTO_FRAME_HEADER_LEN + 1u && declared >= 1u) {
        err->has_opcode = true;
        err->opcode = frame[BW_PROTO_FRAME_HEADER_LEN];
    }
}

bool bw_proto_encode_frame(uint8_t type, uint16_t seq, const uint8_t *payload,
                           uint16_t payload_len, uint8_t *out,
                           uint16_t out_cap, uint16_t *out_len)
{
    if (out == NULL || out_len == NULL || payload == NULL || payload_len < 1u ||
        payload_len > BW_MAX_PAYLOAD_LEN) {
        return false;
    }
    if (type != BW_PROTO_FRAME_COMMAND && type != BW_PROTO_FRAME_RESPONSE &&
        type != BW_PROTO_FRAME_NOTIFICATION) {
        return false;
    }
    uint16_t total = (uint16_t)(BW_PROTO_FRAME_OVERHEAD + payload_len);
    if (out_cap < total) {
        return false;
    }
    out[0] = BW_PROTOCOL_VERSION;
    out[1] = type;
    write_le16(out + 2, seq);
    write_le16(out + 4, payload_len);
    memcpy(out + BW_PROTO_FRAME_HEADER_LEN, payload, payload_len);
    uint16_t crc = bw_proto_crc16(out, (size_t)(total - BW_PROTO_CRC_LEN));
    write_le16(out + total - BW_PROTO_CRC_LEN, crc);
    *out_len = total;
    return true;
}

static bool decode_frame_common(const uint8_t *frame, uint16_t frame_len,
                                bool command_only, bw_proto_frame_t *out,
                                bw_proto_frame_error_t *err)
{
    frame_error_init(err, frame, frame_len);
    if (frame == NULL || out == NULL) {
        if (err != NULL) {
            err->error_code = BW_ERR_BAD_FRAME;
        }
        return false;
    }
    memset(out, 0, sizeof(*out));
    if (frame_len < BW_PROTO_FRAME_HEADER_LEN) {
        if (err != NULL) {
            err->error_code = BW_ERR_BAD_FRAME;
        }
        return false;
    }
    if (frame[0] != BW_PROTOCOL_VERSION) {
        if (err != NULL) {
            err->error_code = BW_ERR_UNSUPPORTED_VERSION;
        }
        return false;
    }
    uint8_t type = frame[1];
    bool type_ok;
    if (command_only) {
        type_ok = (type == BW_PROTO_FRAME_COMMAND);
    } else {
        type_ok = (type == BW_PROTO_FRAME_COMMAND ||
                   type == BW_PROTO_FRAME_RESPONSE ||
                   type == BW_PROTO_FRAME_NOTIFICATION);
    }
    if (!type_ok) {
        if (err != NULL) {
            err->error_code = BW_ERR_BAD_FRAME;
        }
        return false;
    }
    uint16_t payload_len = read_le16(frame + 4);
    if (payload_len > BW_MAX_PAYLOAD_LEN) {
        if (err != NULL) {
            err->error_code = BW_ERR_FRAME_TOO_LARGE;
        }
        return false;
    }
    uint16_t expected = (uint16_t)(BW_PROTO_FRAME_OVERHEAD + payload_len);
    if (frame_len != expected) {
        if (err != NULL) {
            err->error_code = BW_ERR_BAD_FRAME;
        }
        return false;
    }
    uint16_t stored_crc = read_le16(frame + expected - BW_PROTO_CRC_LEN);
    uint16_t computed_crc =
        bw_proto_crc16(frame, (size_t)(expected - BW_PROTO_CRC_LEN));
    if (stored_crc != computed_crc) {
        if (err != NULL) {
            err->error_code = BW_ERR_BAD_FRAME;
        }
        return false;
    }
    if (payload_len < 1u) {
        if (err != NULL) {
            err->error_code = BW_ERR_BAD_FRAME;
        }
        return false;
    }
    out->version = frame[0];
    out->type = type;
    out->seq = read_le16(frame + 2);
    out->payload_len = payload_len;
    out->payload = frame + BW_PROTO_FRAME_HEADER_LEN;
    out->crc16 = stored_crc;
    return true;
}

bool bw_proto_decode_frame(const uint8_t *frame, uint16_t frame_len,
                           bw_proto_frame_t *out, bw_proto_frame_error_t *err)
{
    return decode_frame_common(frame, frame_len, false, out, err);
}

bool bw_proto_decode_command_frame(const uint8_t *frame, uint16_t frame_len,
                                   bw_proto_frame_t *out,
                                   bw_proto_frame_error_t *err)
{
    return decode_frame_common(frame, frame_len, true, out, err);
}

bool bw_proto_encode_response(uint16_t seq, uint8_t opcode, uint8_t result,
                              const uint8_t *data, uint16_t data_len,
                              uint8_t *out, uint16_t out_cap, uint16_t *out_len)
{
    if (out == NULL || out_len == NULL) {
        return false;
    }
    if (result != BW_ERR_OK) {
        data = NULL;
        data_len = 0u;
    }
    if (data_len > BW_PROTO_MAX_DATA_IN_RESPONSE) {
        return false;
    }
    if (data_len > 0u && data == NULL) {
        return false;
    }
    uint16_t payload_len = (uint16_t)(2u + data_len);
    uint16_t total = (uint16_t)(BW_PROTO_FRAME_OVERHEAD + payload_len);
    if (out_cap < total) {
        return false;
    }
    out[0] = BW_PROTOCOL_VERSION;
    out[1] = BW_PROTO_FRAME_RESPONSE;
    write_le16(out + 2, seq);
    write_le16(out + 4, payload_len);
    out[BW_PROTO_FRAME_HEADER_LEN] = opcode;
    out[BW_PROTO_FRAME_HEADER_LEN + 1u] = result;
    if (data_len > 0u) {
        memcpy(out + BW_PROTO_FRAME_HEADER_LEN + 2u, data, data_len);
    }
    uint16_t crc = bw_proto_crc16(out, (size_t)(total - BW_PROTO_CRC_LEN));
    write_le16(out + total - BW_PROTO_CRC_LEN, crc);
    *out_len = total;
    return true;
}

bool bw_proto_encode_notification(uint16_t seq, uint8_t notify_opcode,
                                  const uint8_t *body, uint16_t body_len,
                                  uint8_t *out, uint16_t out_cap,
                                  uint16_t *out_len)
{
    if (out == NULL || out_len == NULL) {
        return false;
    }
    if (body_len > 0u && body == NULL) {
        return false;
    }
    if (body_len > BW_MAX_PAYLOAD_LEN - 1u) {
        return false;
    }
    uint16_t payload_len = (uint16_t)(1u + body_len);
    uint16_t total = (uint16_t)(BW_PROTO_FRAME_OVERHEAD + payload_len);
    if (out_cap < total) {
        return false;
    }
    out[0] = BW_PROTOCOL_VERSION;
    out[1] = BW_PROTO_FRAME_NOTIFICATION;
    write_le16(out + 2, seq);
    write_le16(out + 4, payload_len);
    out[BW_PROTO_FRAME_HEADER_LEN] = notify_opcode;
    if (body_len > 0u) {
        memcpy(out + BW_PROTO_FRAME_HEADER_LEN + 1u, body, body_len);
    }
    uint16_t crc = bw_proto_crc16(out, (size_t)(total - BW_PROTO_CRC_LEN));
    write_le16(out + total - BW_PROTO_CRC_LEN, crc);
    *out_len = total;
    return true;
}

bool bw_proto_encode_device_info(const bw_proto_device_info_t *info,
                                 uint8_t out[BW_PROTO_DEVICE_INFO_LEN])
{
    if (info == NULL || out == NULL) {
        return false;
    }
    size_t name_len = 0;
    while (name_len < sizeof(info->name) && info->name[name_len] != '\0') {
        uint8_t c = (uint8_t)info->name[name_len];
        if (c < 0x20u || c > 0x7Eu) {
            return false;
        }
        name_len++;
    }
    if (name_len == 0u || name_len >= sizeof(info->name)) {
        return false;
    }
    if (info->protocol_version != BW_PROTOCOL_VERSION) {
        return false;
    }
    if ((info->active_mask & (uint8_t)~0x07u) != 0u) {
        return false;
    }

    memset(out, 0, BW_PROTO_DEVICE_INFO_LEN);
    out[0] = info->protocol_version;
    out[1] = info->fw_major;
    out[2] = info->fw_minor;
    out[3] = info->fw_patch;
    memcpy(out + 4, info->name, name_len);
    write_le32(out + 20, info->sample_rate_hz);
    out[24] = info->active_mask;
    out[25] = info->max_amplitude_pct;
    write_le16(out + 26, info->min_frequency_hz);
    write_le16(out + 28, info->max_frequency_hz);
    write_le16(out + 30, info->min_ramp_ms);
    write_le16(out + 32, info->max_ramp_ms);
    write_le16(out + 34, info->max_sequence_steps);
    out[36] = info->max_presets;
    out[37] = info->max_preset_name_len;
    write_le16(out + 38, info->lease_timeout_ms);
    write_le16(out + 40, info->silence_ramp_ms);
    return true;
}

bool bw_proto_encode_status(const bw_proto_status_t *status,
                            uint8_t out[BW_PROTO_STATUS_LEN])
{
    if (status == NULL || out == NULL || status->reserved != 0u) {
        return false;
    }
    if (status->mode > BW_MODE_STOPPED) {
        return false;
    }
    if ((status->flags & 0xF0u) != 0u) {
        return false;
    }
    if ((status->active_mask & (uint8_t)~0x07u) != 0u) {
        return false;
    }
    if (status->master_amplitude_pct > BW_AMPLITUDE_MAX_PCT) {
        return false;
    }
    if (status->error_code > BW_ERR_BUSY) {
        return false;
    }

    memset(out, 0, BW_PROTO_STATUS_LEN);
    out[0] = status->mode;
    out[1] = status->flags;
    out[2] = status->active_mask;
    out[3] = status->master_amplitude_pct;
    out[4] = status->error_code;
    out[5] = status->seq_loop_mode;
    write_le16(out + 6, status->seq_loop_count);
    write_le16(out + 8, status->seq_step_count);
    write_le16(out + 10, status->seq_current_step);
    write_le32(out + 12, status->seq_loops_completed);
    write_le16(out + 16, status->lease_remaining_ms);
    /* bytes 18..19 reserved zero */
    for (uint8_t i = 0; i < BW_PROTO_MOTOR_COUNT; i++) {
        bw_proto_motor_params_t params = status->motors[i];
        bw_proto_normalize_motor_params(&params);
        bw_proto_encode_motor_params(&params, out + 20u + (size_t)i * 8u);
    }
    return true;
}

bool bw_proto_encode_sequence_status(
    const bw_proto_sequence_status_t *status,
    uint8_t out[BW_PROTO_SEQUENCE_STATUS_LEN])
{
    if (status == NULL || out == NULL || status->play_state > 1u) {
        return false;
    }
    if (status->loop_mode > BW_LOOP_FOREVER) {
        return false;
    }
    if (status->loop_mode == BW_LOOP_REPEAT) {
        if (status->loop_count < 1u) {
            return false;
        }
    } else if (status->loop_count != 0u) {
        return false;
    }
    if (status->staging_step_count > BW_MAX_SEQUENCE_STEPS ||
        status->active_step_count > BW_MAX_SEQUENCE_STEPS) {
        return false;
    }
    if (status->current_step != 0xFFFFu &&
        status->current_step >= BW_MAX_SEQUENCE_STEPS) {
        return false;
    }
    if (status->play_state == 0u &&
        (status->current_step != 0xFFFFu ||
         status->step_elapsed_ms != 0u)) {
        return false;
    }
    if (status->active_step_count == 0u &&
        (status->loop_mode != BW_LOOP_ONCE || status->loop_count != 0u)) {
        return false;
    }

    memset(out, 0, BW_PROTO_SEQUENCE_STATUS_LEN);
    out[0] = status->play_state;
    out[1] = status->loop_mode;
    write_le16(out + 2, status->loop_count);
    write_le16(out + 4, status->staging_step_count);
    write_le16(out + 6, status->active_step_count);
    write_le16(out + 8, status->current_step);
    write_le16(out + 10, status->step_elapsed_ms);
    write_le32(out + 12, status->loops_completed);
    return true;
}

uint16_t bw_proto_chunk_count(uint16_t frame_len)
{
    if (frame_len == 0u) {
        return 0u;
    }
    return (uint16_t)((frame_len + BW_CHUNK_DATA_MAX - 1u) / BW_CHUNK_DATA_MAX);
}

bool bw_proto_make_chunk(const uint8_t *frame, uint16_t frame_len,
                         uint16_t chunk_index,
                         uint8_t out[BW_CHUNK_DATA_MAX + BW_PROTO_CHUNK_OFFSET_LEN],
                         uint16_t *out_len)
{
    if (frame == NULL || out == NULL || out_len == NULL || frame_len == 0u ||
        frame_len > BW_MAX_FRAME_LEN) {
        return false;
    }
    uint16_t count = bw_proto_chunk_count(frame_len);
    if (chunk_index >= count) {
        return false;
    }
    uint16_t offset = (uint16_t)(chunk_index * BW_CHUNK_DATA_MAX);
    uint16_t remaining = (uint16_t)(frame_len - offset);
    uint16_t data_len = remaining > BW_CHUNK_DATA_MAX
                            ? (uint16_t)BW_CHUNK_DATA_MAX
                            : remaining;
    write_le16(out, offset);
    memcpy(out + BW_PROTO_CHUNK_OFFSET_LEN, frame + offset, data_len);
    *out_len = (uint16_t)(BW_PROTO_CHUNK_OFFSET_LEN + data_len);
    return true;
}

void bw_proto_reassembler_reset(bw_proto_reassembler_t *reassembler)
{
    if (reassembler == NULL) {
        return;
    }
    reassembler->length = 0u;
    reassembler->last_offset = 0u;
    reassembler->last_data_len = 0u;
    reassembler->has_last = false;
    reassembler->last_activity_ms = 0u;
}

static void reassembler_meta(const bw_proto_reassembler_t *reassembler,
                             bw_proto_feed_result_t *result)
{
    if (reassembler->length >= BW_PROTO_FRAME_HEADER_LEN) {
        result->has_seq = true;
        result->seq = read_le16(reassembler->buffer + 2);
        uint16_t declared = read_le16(reassembler->buffer + 4);
        if (reassembler->length >= BW_PROTO_FRAME_HEADER_LEN + 1u &&
            declared >= 1u) {
            result->has_opcode = true;
            result->opcode = reassembler->buffer[BW_PROTO_FRAME_HEADER_LEN];
        }
    }
}

static bw_proto_feed_result_t reassembler_fail(
    bw_proto_reassembler_t *reassembler, uint8_t error_code)
{
    bw_proto_feed_result_t result = {0};
    result.status = BW_PROTO_FEED_ERROR;
    result.error_code = error_code;
    reassembler_meta(reassembler, &result);
    bw_proto_reassembler_reset(reassembler);
    return result;
}

static bw_proto_feed_result_t reassembler_after_append(
    bw_proto_reassembler_t *reassembler, uint8_t *out_frame,
    uint16_t out_frame_cap, uint16_t *out_frame_len)
{
    bw_proto_feed_result_t result = {0};
    if (reassembler->length >= BW_PROTO_FRAME_HEADER_LEN) {
        uint16_t payload_len = read_le16(reassembler->buffer + 4);
        if (payload_len > BW_MAX_PAYLOAD_LEN) {
            return reassembler_fail(reassembler, BW_ERR_FRAME_TOO_LARGE);
        }
        uint16_t expected =
            (uint16_t)(BW_PROTO_FRAME_OVERHEAD + payload_len);
        if (reassembler->length > expected) {
            return reassembler_fail(reassembler, BW_ERR_BAD_FRAME);
        }
        if (reassembler->length == expected) {
            uint16_t frame_len = reassembler->length;
            if (out_frame == NULL || out_frame_len == NULL ||
                out_frame_cap < frame_len) {
                return reassembler_fail(reassembler, BW_ERR_BAD_FRAME);
            }
            memcpy(out_frame, reassembler->buffer, frame_len);
            *out_frame_len = frame_len;
            bw_proto_reassembler_reset(reassembler);
            result.status = BW_PROTO_FEED_COMPLETE;
            return result;
        }
    }
    result.status = BW_PROTO_FEED_NEED_MORE;
    return result;
}

bw_proto_feed_result_t bw_proto_reassembler_feed(
    bw_proto_reassembler_t *reassembler, const uint8_t *chunk,
    uint16_t chunk_len, uint32_t now_ms, uint8_t *out_frame,
    uint16_t out_frame_cap, uint16_t *out_frame_len)
{
    bw_proto_feed_result_t result = {0};
    if (reassembler == NULL) {
        result.status = BW_PROTO_FEED_ERROR;
        result.error_code = BW_ERR_BAD_FRAME;
        return result;
    }
    if (chunk == NULL || chunk_len < BW_PROTO_CHUNK_MIN_LEN ||
        chunk_len > BW_PROTO_CHUNK_MAX_LEN) {
        return reassembler_fail(reassembler, BW_ERR_BAD_FRAME);
    }
    if (reassembler->length > 0u &&
        (uint32_t)(now_ms - reassembler->last_activity_ms) >
            BW_CHUNK_TIMEOUT_MS) {
        bw_proto_reassembler_reset(reassembler);
    }

    uint16_t offset = read_le16(chunk);
    const uint8_t *data = chunk + BW_PROTO_CHUNK_OFFSET_LEN;
    uint16_t data_len = (uint16_t)(chunk_len - BW_PROTO_CHUNK_OFFSET_LEN);

    if (offset == 0u) {
        bw_proto_reassembler_reset(reassembler);
        memcpy(reassembler->buffer, data, data_len);
        reassembler->length = data_len;
        reassembler->last_offset = 0u;
        reassembler->last_data_len = (uint8_t)data_len;
        memcpy(reassembler->last_data, data, data_len);
        reassembler->has_last = true;
        reassembler->last_activity_ms = now_ms;
        return reassembler_after_append(reassembler, out_frame,
                                        out_frame_cap, out_frame_len);
    }

    if (reassembler->length > 0u && reassembler->has_last &&
        reassembler->last_offset == offset &&
        reassembler->last_data_len == data_len &&
        memcmp(reassembler->last_data, data, data_len) == 0) {
        result.status = BW_PROTO_FEED_NEED_MORE;
        return result;
    }

    if (reassembler->length == 0u || offset != reassembler->length) {
        return reassembler_fail(reassembler, BW_ERR_CHUNK_ORDER);
    }
    if ((uint32_t)reassembler->length + data_len > BW_MAX_FRAME_LEN) {
        return reassembler_fail(reassembler, BW_ERR_FRAME_TOO_LARGE);
    }
    memcpy(reassembler->buffer + reassembler->length, data, data_len);
    reassembler->length = (uint16_t)(reassembler->length + data_len);
    reassembler->last_offset = offset;
    reassembler->last_data_len = (uint8_t)data_len;
    memcpy(reassembler->last_data, data, data_len);
    reassembler->has_last = true;
    reassembler->last_activity_ms = now_ms;
    return reassembler_after_append(reassembler, out_frame, out_frame_cap,
                                    out_frame_len);
}

static bool opcode_is_known(uint8_t opcode)
{
    switch (opcode) {
    case BW_OP_PING:
    case BW_OP_INFO:
    case BW_OP_GET_STATUS:
    case BW_OP_SET_MOTOR:
    case BW_OP_SET_RUN:
    case BW_OP_SET_GLOBAL:
    case BW_OP_ALL_STOP:
    case BW_OP_SET_PATTERN:
    case BW_OP_PATTERN_OFF:
    case BW_OP_GET_PATTERN:
    case BW_OP_GET_FEATURES:
    case BW_OP_SEQ_CLEAR:
    case BW_OP_SEQ_APPEND:
    case BW_OP_SEQ_COMMIT:
    case BW_OP_SEQ_START:
    case BW_OP_SEQ_STOP:
    case BW_OP_SEQ_STATUS:
    case BW_OP_SAVE_PRESET:
    case BW_OP_LOAD_PRESET:
    case BW_OP_DELETE_PRESET:
    case BW_OP_LIST_PRESETS:
    case BW_OP_SET_AUTOPLAY:
        return true;
    default:
        return false;
    }
}

bool bw_proto_command_length_ok(const uint8_t *payload, uint16_t payload_len,
                                uint8_t *error)
{
    if (error == NULL) {
        return false;
    }
    if (payload == NULL || payload_len < 1u) {
        *error = BW_ERR_BAD_FRAME;
        return false;
    }
    uint8_t opcode = payload[0];
    if (!opcode_is_known(opcode)) {
        *error = BW_ERR_UNKNOWN_OPCODE;
        return false;
    }

    bool ok = false;
    switch (opcode) {
    case BW_OP_PING:
    case BW_OP_INFO:
    case BW_OP_GET_STATUS:
    case BW_OP_SEQ_CLEAR:
    case BW_OP_SEQ_START:
    case BW_OP_SEQ_STOP:
    case BW_OP_SEQ_STATUS:
    case BW_OP_GET_PATTERN:
    case BW_OP_GET_FEATURES:
    case BW_OP_LIST_PRESETS:
        ok = (payload_len == 1u);
        break;
    case BW_OP_SET_MOTOR:
        ok = (payload_len == 10u);
        break;
    case BW_OP_SET_RUN:
        ok = (payload_len == 4u);
        break;
    case BW_OP_SET_GLOBAL:
        ok = (payload_len == 5u);
        break;
    case BW_OP_ALL_STOP:
        ok = (payload_len == 3u);
        break;
    case BW_OP_SET_PATTERN:
        ok = (payload_len == (1u + BW_PROTO_PATTERN_PARAMS_LEN));
        break;
    case BW_OP_PATTERN_OFF:
        ok = (payload_len == 3u);
        break;
    case BW_OP_SEQ_APPEND: {
        if (payload_len < 3u) {
            ok = false;
            break;
        }
        uint8_t step_count = payload[2];
        if (step_count < 1u || step_count > BW_MAX_STEPS_PER_APPEND) {
            ok = false;
            break;
        }
        uint16_t expected =
            (uint16_t)(3u + (uint16_t)step_count * BW_PROTO_STEP_LEN);
        ok = (payload_len == expected);
        break;
    }
    case BW_OP_SEQ_COMMIT:
        ok = (payload_len == 4u);
        break;
    case BW_OP_SAVE_PRESET:
    case BW_OP_LOAD_PRESET:
    case BW_OP_DELETE_PRESET: {
        if (payload_len < 2u) {
            ok = false;
            break;
        }
        uint8_t name_len = payload[1];
        ok = (payload_len == (uint16_t)(2u + name_len));
        break;
    }
    case BW_OP_SET_AUTOPLAY: {
        if (payload_len < 3u) {
            ok = false;
            break;
        }
        uint8_t enabled = payload[1];
        uint8_t name_len = payload[2];
        if (enabled == 0u) {
            ok = (name_len == 0u && payload_len == 3u);
        } else if (enabled == 1u) {
            ok = (payload_len == (uint16_t)(3u + name_len));
        } else {
            /* Value range is checked by bw_proto_decode_command. */
            ok = true;
        }
        break;
    }
    default:
        ok = false;
        break;
    }
    *error = ok ? BW_ERR_OK : BW_ERR_BAD_ARGUMENT;
    return ok;
}

static bool validate_name_bytes(const uint8_t *name, uint8_t name_len,
                                uint8_t *error)
{
    if (name_len < 1u || name_len > BW_MAX_PRESET_NAME_LEN) {
        *error = BW_ERR_BAD_ARGUMENT;
        return false;
    }
    for (uint8_t i = 0; i < name_len; i++) {
        if (name[i] < 0x20u || name[i] > 0x7Eu) {
            *error = BW_ERR_BAD_ARGUMENT;
            return false;
        }
    }
    return true;
}

bool bw_proto_decode_command(const uint8_t *payload, uint16_t payload_len,
                             bw_proto_command_t *out, uint8_t *error)
{
    if (error == NULL) {
        return false;
    }
    uint8_t length_error = BW_ERR_BAD_FRAME;
    if (!bw_proto_command_length_ok(payload, payload_len, &length_error)) {
        *error = length_error;
        return false;
    }
    if (out == NULL) {
        *error = BW_ERR_BAD_ARGUMENT;
        return false;
    }

    uint8_t opcode = payload[0];
    const uint8_t *body = payload + 1;
    bw_proto_command_t cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.opcode = opcode;

    switch (opcode) {
    case BW_OP_PING:
    case BW_OP_INFO:
    case BW_OP_GET_STATUS:
        break;

    case BW_OP_SET_MOTOR: {
        uint8_t motor_index = body[0];
        if (motor_index < 1u || motor_index > BW_PROTO_MOTOR_COUNT) {
            *error = BW_ERR_BAD_ARGUMENT;
            return false;
        }
        bw_proto_motor_params_t params;
        if (!bw_proto_decode_motor_params(body + 1, &params)) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        cmd.args.set_motor.motor_index = motor_index;
        cmd.args.set_motor.params = params;
        break;
    }

    case BW_OP_SET_RUN: {
        uint8_t run = body[0];
        if (run != 0u && run != 1u) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        uint16_t ramp_ms = read_le16(body + 1);
        if (ramp_ms > BW_RAMP_MAX_MS) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        if (ramp_ms < BW_RAMP_MIN_MS) {
            ramp_ms = (uint16_t)BW_RAMP_MIN_MS;
        }
        cmd.args.set_run.run = run;
        cmd.args.set_run.ramp_ms = ramp_ms;
        break;
    }

    case BW_OP_SET_GLOBAL: {
        uint8_t master = body[0];
        if (master > BW_AMPLITUDE_MAX_PCT) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        uint8_t mute = body[1];
        if (mute != 0u && mute != 1u) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        uint16_t ramp_ms = read_le16(body + 2);
        if (ramp_ms > BW_RAMP_MAX_MS) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        if (ramp_ms < BW_RAMP_MIN_MS) {
            ramp_ms = (uint16_t)BW_RAMP_MIN_MS;
        }
        cmd.args.set_global.master_amplitude_pct = master;
        cmd.args.set_global.mute = mute;
        cmd.args.set_global.ramp_ms = ramp_ms;
        break;
    }

    case BW_OP_ALL_STOP: {
        uint16_t ramp_ms = read_le16(body);
        if (ramp_ms > BW_RAMP_MAX_MS) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        if (ramp_ms < BW_RAMP_MIN_MS) {
            ramp_ms = (uint16_t)BW_RAMP_MIN_MS;
        }
        cmd.args.all_stop.ramp_ms = ramp_ms;
        break;
    }

    case BW_OP_SET_PATTERN: {
        if (body[0] == (uint8_t)BW_PROTO_PATTERN_KIND_RANDOM) {
            bw_proto_random_params_t random_params;
            if (!bw_proto_decode_random_params(body, &random_params)) {
                *error = BW_ERR_OUT_OF_RANGE;
                return false;
            }
            cmd.args.set_pattern.params.kind =
                (uint8_t)BW_PROTO_PATTERN_KIND_RANDOM;
            cmd.args.set_pattern.random_params = random_params;
        } else {
            bw_proto_pattern_params_t params;
            if (!bw_proto_decode_pattern_params(body, &params)) {
                *error = BW_ERR_OUT_OF_RANGE;
                return false;
            }
            cmd.args.set_pattern.params = params;
        }
        break;
    }

    case BW_OP_PATTERN_OFF: {
        uint16_t ramp_ms = read_le16(body);
        if (ramp_ms > BW_RAMP_MAX_MS) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        if (ramp_ms < BW_RAMP_MIN_MS) {
            ramp_ms = (uint16_t)BW_RAMP_MIN_MS;
        }
        cmd.args.pattern_off.ramp_ms = ramp_ms;
        break;
    }

    case BW_OP_SEQ_APPEND: {
        uint8_t start_index = body[0];
        uint8_t step_count = body[1];
        cmd.args.seq_append.start_index = start_index;
        cmd.args.seq_append.step_count = step_count;
        memcpy(cmd.args.seq_append.steps, payload + 3u,
               (size_t)step_count * BW_PROTO_STEP_LEN);
        break;
    }

    case BW_OP_SEQ_COMMIT: {
        uint8_t loop_mode = body[0];
        if (loop_mode > BW_LOOP_FOREVER) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        uint16_t loop_count = read_le16(body + 1);
        if (loop_mode == BW_LOOP_REPEAT) {
            if (loop_count < 1u) {
                *error = BW_ERR_OUT_OF_RANGE;
                return false;
            }
        } else if (loop_count != 0u) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        cmd.args.seq_commit.loop_mode = loop_mode;
        cmd.args.seq_commit.loop_count = loop_count;
        break;
    }

    case BW_OP_SAVE_PRESET:
    case BW_OP_LOAD_PRESET:
    case BW_OP_DELETE_PRESET: {
        uint8_t name_len = body[0];
        if (!validate_name_bytes(body + 1, name_len, error)) {
            return false;
        }
        cmd.args.preset.name_len = name_len;
        memcpy(cmd.args.preset.name, body + 1, name_len);
        cmd.args.preset.name[name_len] = '\0';
        break;
    }

    case BW_OP_SET_AUTOPLAY: {
        uint8_t enabled = body[0];
        if (enabled != 0u && enabled != 1u) {
            *error = BW_ERR_OUT_OF_RANGE;
            return false;
        }
        uint8_t name_len = body[1];
        if (enabled == 1u &&
            !validate_name_bytes(body + 2, name_len, error)) {
            return false;
        }
        cmd.args.set_autoplay.enabled = enabled;
        cmd.args.set_autoplay.name_len = enabled == 1u ? name_len : 0u;
        if (enabled == 1u) {
            memcpy(cmd.args.set_autoplay.name, body + 2, name_len);
            cmd.args.set_autoplay.name[name_len] = '\0';
        }
        break;
    }

    case BW_OP_SEQ_CLEAR:
    case BW_OP_SEQ_START:
    case BW_OP_SEQ_STOP:
    case BW_OP_SEQ_STATUS:
    case BW_OP_GET_PATTERN:
    case BW_OP_GET_FEATURES:
    case BW_OP_LIST_PRESETS:
        break;

    default:
        *error = BW_ERR_UNKNOWN_OPCODE;
        return false;
    }

    *out = cmd;
    *error = BW_ERR_OK;
    return true;
}
