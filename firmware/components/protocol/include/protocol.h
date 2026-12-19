#ifndef BLUEWAVE_PROTOCOL_H
#define BLUEWAVE_PROTOCOL_H

/*
 * Pure protocol codec, chunk reassembly and command decoder for BlueWave
 * protocol version 1 (docs/protocol.md). No ESP-IDF calls, no heap
 * allocation; every buffer is caller-provided or sized at compile time.
 *
 * This module owns the wire bytes only. Command execution against the synth
 * engine and lease/state semantics live in ble_srv (bw_exec) and the NimBLE
 * adapter.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "safety_limits.h"

#ifdef __cplusplus
extern "C" {
#endif

/* GATT identity (docs/protocol.md section 2). */
#define BW_PROTO_DEVICE_NAME "BlueWave"
#define BW_PROTO_SERVICE_UUID "b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a00"
#define BW_PROTO_COMMAND_RX_UUID "b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a01"
#define BW_PROTO_STATUS_TX_UUID "b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a02"

/* Frame layout (docs/protocol.md section 4.2). */
#define BW_PROTO_FRAME_HEADER_LEN 6u
#define BW_PROTO_CRC_LEN 2u
#define BW_PROTO_FRAME_OVERHEAD 8u
#define BW_PROTO_CHUNK_OFFSET_LEN 2u
#define BW_PROTO_CHUNK_MIN_LEN (BW_PROTO_CHUNK_OFFSET_LEN + 1u)
#define BW_PROTO_CHUNK_MAX_LEN (BW_PROTO_CHUNK_OFFSET_LEN + BW_CHUNK_DATA_MAX)

/* Struct sizes (docs/protocol.md sections 5, 7). */
#define BW_PROTO_MOTOR_PARAMS_LEN 8u
#define BW_PROTO_MOTOR_COUNT 3u
#define BW_PROTO_STEP_LEN 26u
#define BW_PROTO_DEVICE_INFO_LEN 42u
#define BW_PROTO_STATUS_LEN 44u
#define BW_PROTO_SEQUENCE_STATUS_LEN 16u
#define BW_PROTO_PATTERN_PARAMS_LEN 26u
#define BW_PROTO_PATTERN_STATUS_LEN 28u
#define BW_PROTO_RANDOM_PARAMS_LEN BW_PROTO_PATTERN_PARAMS_LEN
#define BW_PROTO_FEATURES_LEN 4u
#define BW_PROTO_FEATURE_RANDOM_PATTERN 0x00000001u
#define BW_PROTO_STATUS_NOTIFY_OPCODE 0x70u
#define BW_PROTO_STATUS_NOTIFY_BODY_LEN (1u + BW_PROTO_STATUS_LEN)
#define BW_PROTO_PRESET_LIST_MAX_LEN 427u

/* Frame types. */
enum {
    BW_PROTO_FRAME_COMMAND = 0x01,
    BW_PROTO_FRAME_RESPONSE = 0x02,
    BW_PROTO_FRAME_NOTIFICATION = 0x03
};

/* Command opcodes (docs/protocol.md section 7). */
enum {
    BW_OP_PING = 0x01,
    BW_OP_INFO = 0x02,
    BW_OP_GET_STATUS = 0x03,
    BW_OP_SET_MOTOR = 0x10,
    BW_OP_SET_RUN = 0x11,
    BW_OP_SET_GLOBAL = 0x12,
    BW_OP_ALL_STOP = 0x13,
    BW_OP_SET_PATTERN = 0x14,
    BW_OP_PATTERN_OFF = 0x15,
    BW_OP_GET_PATTERN = 0x16,
    BW_OP_GET_FEATURES = 0x17,
    BW_OP_SEQ_CLEAR = 0x20,
    BW_OP_SEQ_APPEND = 0x21,
    BW_OP_SEQ_COMMIT = 0x22,
    BW_OP_SEQ_START = 0x23,
    BW_OP_SEQ_STOP = 0x24,
    BW_OP_SEQ_STATUS = 0x25,
    BW_OP_SAVE_PRESET = 0x30,
    BW_OP_LOAD_PRESET = 0x31,
    BW_OP_DELETE_PRESET = 0x32,
    BW_OP_LIST_PRESETS = 0x33,
    BW_OP_SET_AUTOPLAY = 0x34,
    BW_OP_STATUS_NOTIFY = 0x70
};

/* Result/error codes (docs/protocol.md section 8). */
enum {
    BW_ERR_OK = 0x00,
    BW_ERR_BAD_FRAME = 0x01,
    BW_ERR_UNSUPPORTED_VERSION = 0x02,
    BW_ERR_UNKNOWN_OPCODE = 0x03,
    BW_ERR_OUT_OF_RANGE = 0x04,
    BW_ERR_BAD_ARGUMENT = 0x05,
    BW_ERR_INVALID_STATE = 0x06,
    BW_ERR_SEQUENCE_CHUNK = 0x07,
    BW_ERR_SEQUENCE_INVALID = 0x08,
    BW_ERR_SEQUENCE_TOO_LARGE = 0x09,
    BW_ERR_NOT_READY = 0x0A,
    BW_ERR_PRESET_NOT_FOUND = 0x0B,
    BW_ERR_PRESET_INVALID = 0x0C,
    BW_ERR_STORAGE_FULL = 0x0D,
    BW_ERR_STORAGE_IO = 0x0E,
    BW_ERR_FRAME_TOO_LARGE = 0x0F,
    BW_ERR_CHUNK_ORDER = 0x10,
    BW_ERR_BUSY = 0x11
};

/* Motor/state enums (docs/protocol.md sections 5, 6). */
enum {
    BW_WAVE_OFF = 0,
    BW_WAVE_SINE = 1,
    BW_WAVE_TRIANGLE = 2,
    BW_WAVE_PULSE = 3
};

enum {
    BW_MODE_IDLE = 0,
    BW_MODE_LIVE = 1,
    BW_MODE_SEQUENCE = 2,
    BW_MODE_STOPPED = 3
};

enum {
    BW_PROTO_PATTERN_KIND_GATE = 1,
    BW_PROTO_PATTERN_KIND_PING = 2,
    BW_PROTO_PATTERN_KIND_SWELL = 3,
    BW_PROTO_PATTERN_KIND_BEAT = 4,
    BW_PROTO_PATTERN_KIND_RANDOM = 5
};

enum {
    BW_PROTO_PATTERN_ENV_SINE = 0,
    BW_PROTO_PATTERN_ENV_TRIANGLE = 1,
    BW_PROTO_PATTERN_ENV_RAMP = 2
};

enum {
    BW_PROTO_PATTERN_FLAG_DOUBLE_TAP = 0x01
};

enum {
    BW_LOOP_ONCE = 0,
    BW_LOOP_REPEAT = 1,
    BW_LOOP_FOREVER = 2
};

enum {
    BW_STATUS_FLAG_RUN_LATCH = 0x01,
    BW_STATUS_FLAG_MUTE = 0x02,
    BW_STATUS_FLAG_AUTOPLAY_ENABLED = 0x04,
    BW_STATUS_FLAG_LEASE_ACTIVE = 0x08
};

typedef struct {
    uint8_t waveform;
    uint16_t frequency_hz;
    uint8_t amplitude_pct;
    uint16_t phase_deg;
    uint16_t ramp_ms;
} bw_proto_motor_params_t;

typedef struct {
    uint8_t protocol_version;
    uint8_t fw_major;
    uint8_t fw_minor;
    uint8_t fw_patch;
    char name[16]; /* NUL padded, 1..15 printable ASCII + NULs */
    uint32_t sample_rate_hz;
    uint8_t active_mask;
    uint8_t max_amplitude_pct;
    uint16_t min_frequency_hz;
    uint16_t max_frequency_hz;
    uint16_t min_ramp_ms;
    uint16_t max_ramp_ms;
    uint16_t max_sequence_steps;
    uint8_t max_presets;
    uint8_t max_preset_name_len;
    uint16_t lease_timeout_ms;
    uint16_t silence_ramp_ms;
} bw_proto_device_info_t;

typedef struct {
    uint8_t mode;
    uint8_t flags;
    uint8_t active_mask;
    uint8_t master_amplitude_pct;
    uint8_t error_code;
    uint8_t seq_loop_mode;
    uint16_t seq_loop_count;
    uint16_t seq_step_count;
    uint16_t seq_current_step;
    uint32_t seq_loops_completed;
    uint16_t lease_remaining_ms;
    uint16_t reserved;
    bw_proto_motor_params_t motors[BW_PROTO_MOTOR_COUNT];
} bw_proto_status_t;

/* SequenceStatus response data (docs/protocol.md section 7.3.7). */
typedef struct {
    uint8_t play_state; /* 0 stopped, 1 playing */
    uint8_t loop_mode;  /* 0 ONCE, 1 REPEAT, 2 FOREVER */
    uint16_t loop_count;
    uint16_t staging_step_count;
    uint16_t active_step_count;
    uint16_t current_step;
    uint16_t step_elapsed_ms;
    uint32_t loops_completed;
} bw_proto_sequence_status_t;

/* Firmware pattern parameters/status (docs/protocol.md section 7.6). */
typedef struct {
    uint8_t kind;
    uint8_t motor_mask;
    uint8_t waveform;
    uint8_t flags;
    uint16_t phase_deg;
    uint16_t phase_spread_deg;
    uint16_t frequency_a_hz;
    uint16_t frequency_b_hz;
    uint16_t rate_mhz;
    uint8_t envelope_shape;
    uint8_t duty_pct;
    uint8_t depth_pct;
    uint8_t amplitude_pct;
    uint16_t attack_ms;
    uint16_t sustain_ms;
    uint16_t decay_ms;
    uint16_t ramp_ms;
} bw_proto_pattern_params_t;

/* Random Sequence RandomParams (docs/protocol.md section 7.6.1a): the same
 * 26-byte envelope as PatternParams reinterpreted when kind=5. */
typedef struct {
    uint8_t kind;               /* BW_PROTO_PATTERN_KIND_RANDOM (5) */
    uint8_t motor_mask;         /* 0x01..0x07 */
    uint8_t kind_mask;          /* bits 0..3 = GATE/PING/SWELL/BEAT */
    uint8_t waveform_mask;      /* bits 0..2 = sine/triangle/pulse */
    uint8_t envelope_mask;      /* bits 0..2 = sine/triangle/ramp */
    uint8_t duration_min_s;     /* 1..30 */
    uint8_t duration_max_s;     /* 1..30, >= min */
    uint8_t frequency_min_10hz; /* 2..25 */
    uint8_t frequency_max_10hz; /* 2..25, >= min */
    uint8_t rate_min_half_hz;   /* 1..20 */
    uint8_t rate_max_half_hz;   /* 1..20, >= min */
    uint8_t duty_min_pct;       /* 5..95, multiple of 5 */
    uint8_t duty_max_pct;       /* 5..95, multiple of 5, >= min */
    uint8_t depth_min_pct;      /* 0..100, multiple of 5 */
    uint8_t depth_max_pct;      /* 0..100, multiple of 5, >= min */
    uint8_t amplitude_min_pct;  /* 0..100, multiple of 5 */
    uint8_t amplitude_max_pct;  /* 0..100, multiple of 5, >= min */
} bw_proto_random_params_t;

typedef struct {
    uint8_t active; /* 0/1 */
    uint8_t mode;   /* BW_MODE_*; must be LIVE when active */
    bw_proto_pattern_params_t params;
    /* Populated when params.kind == BW_PROTO_PATTERN_KIND_RANDOM; the 26-byte
     * wire body is then encoded/decoded as RandomParams instead of params. */
    bw_proto_random_params_t random_params;
} bw_proto_pattern_status_t;

/* CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, xorout 0. */
uint16_t bw_proto_crc16(const uint8_t *data, size_t len);

/* MotorParams defaults/normalisation (docs/protocol.md section 5.1). */
bw_proto_motor_params_t bw_proto_default_motor_params(void);
bool bw_proto_normalize_motor_params(bw_proto_motor_params_t *params);
void bw_proto_encode_motor_params(const bw_proto_motor_params_t *params,
                                  uint8_t out[BW_PROTO_MOTOR_PARAMS_LEN]);
bool bw_proto_decode_motor_params(const uint8_t in[BW_PROTO_MOTOR_PARAMS_LEN],
                                  bw_proto_motor_params_t *out);

/* PatternParams normalization/encoding (docs/protocol.md section 7.6). */
bool bw_proto_normalize_pattern_params(bw_proto_pattern_params_t *params);
void bw_proto_encode_pattern_params(
    const bw_proto_pattern_params_t *params,
    uint8_t out[BW_PROTO_PATTERN_PARAMS_LEN]);
bool bw_proto_decode_pattern_params(
    const uint8_t in[BW_PROTO_PATTERN_PARAMS_LEN],
    bw_proto_pattern_params_t *out);
bool bw_proto_encode_pattern_status(
    const bw_proto_pattern_status_t *status,
    uint8_t out[BW_PROTO_PATTERN_STATUS_LEN]);
bool bw_proto_normalize_random_params(bw_proto_random_params_t *params);
void bw_proto_encode_random_params(
    const bw_proto_random_params_t *params,
    uint8_t out[BW_PROTO_RANDOM_PARAMS_LEN]);
bool bw_proto_decode_random_params(
    const uint8_t in[BW_PROTO_RANDOM_PARAMS_LEN],
    bw_proto_random_params_t *out);

/* Frame encode/decode (docs/protocol.md section 4.2, 4.3). */
typedef struct {
    uint8_t version;
    uint8_t type;
    uint16_t seq;
    uint16_t payload_len;
    const uint8_t *payload;
    uint16_t crc16;
} bw_proto_frame_t;

typedef struct {
    uint8_t error_code;
    bool has_seq;
    uint16_t seq;
    bool has_opcode;
    uint8_t opcode;
} bw_proto_frame_error_t;

bool bw_proto_encode_frame(uint8_t type, uint16_t seq, const uint8_t *payload,
                           uint16_t payload_len, uint8_t *out,
                           uint16_t out_cap, uint16_t *out_len);
bool bw_proto_decode_frame(const uint8_t *frame, uint16_t frame_len,
                           bw_proto_frame_t *out, bw_proto_frame_error_t *err);
bool bw_proto_decode_command_frame(const uint8_t *frame, uint16_t frame_len,
                                   bw_proto_frame_t *out,
                                   bw_proto_frame_error_t *err);

bool bw_proto_encode_response(uint16_t seq, uint8_t opcode, uint8_t result,
                              const uint8_t *data, uint16_t data_len,
                              uint8_t *out, uint16_t out_cap,
                              uint16_t *out_len);
bool bw_proto_encode_notification(uint16_t seq, uint8_t notify_opcode,
                                  const uint8_t *body, uint16_t body_len,
                                  uint8_t *out, uint16_t out_cap,
                                  uint16_t *out_len);

/* DeviceInfo/Status bodies (42/44 bytes) for INFO/GET_STATUS/STATUS. */
bool bw_proto_encode_device_info(const bw_proto_device_info_t *info,
                                 uint8_t out[BW_PROTO_DEVICE_INFO_LEN]);
bool bw_proto_encode_status(const bw_proto_status_t *status,
                            uint8_t out[BW_PROTO_STATUS_LEN]);
bool bw_proto_encode_sequence_status(
    const bw_proto_sequence_status_t *status,
    uint8_t out[BW_PROTO_SEQUENCE_STATUS_LEN]);

/* Chunk transport helpers (docs/protocol.md section 4.1). */
uint16_t bw_proto_chunk_count(uint16_t frame_len);
bool bw_proto_make_chunk(const uint8_t *frame, uint16_t frame_len,
                         uint16_t chunk_index,
                         uint8_t out[BW_CHUNK_DATA_MAX + BW_PROTO_CHUNK_OFFSET_LEN],
                         uint16_t *out_len);

typedef struct {
    uint8_t buffer[BW_MAX_FRAME_LEN];
    uint16_t length;
    uint16_t last_offset;
    uint8_t last_data[BW_CHUNK_DATA_MAX];
    uint8_t last_data_len;
    bool has_last;
    uint32_t last_activity_ms;
} bw_proto_reassembler_t;

typedef enum {
    BW_PROTO_FEED_NEED_MORE = 0,
    BW_PROTO_FEED_COMPLETE = 1,
    BW_PROTO_FEED_ERROR = 2
} bw_proto_feed_status_t;

typedef struct {
    bw_proto_feed_status_t status;
    uint16_t seq;
    uint8_t opcode;
    bool has_seq;
    bool has_opcode;
    uint8_t error_code;
} bw_proto_feed_result_t;

void bw_proto_reassembler_reset(bw_proto_reassembler_t *reassembler);
bw_proto_feed_result_t bw_proto_reassembler_feed(
    bw_proto_reassembler_t *reassembler, const uint8_t *chunk,
    uint16_t chunk_len, uint32_t now_ms, uint8_t *out_frame,
    uint16_t out_frame_cap, uint16_t *out_frame_len);

/* Decoded command payloads (docs/protocol.md section 7). */
typedef struct {
    uint8_t opcode;
    union {
        struct {
            uint8_t start_index;
            uint8_t step_count;
            /* Raw 26-byte step records (docs/protocol.md section 7.3.1);
             * validation happens in the executor after the staging-index
             * and capacity checks so error precedence matches section 7.3.3. */
            uint8_t steps[BW_MAX_STEPS_PER_APPEND][BW_PROTO_STEP_LEN];
        } seq_append;
        struct {
            uint8_t loop_mode;
            uint16_t loop_count;
        } seq_commit;
        struct {
            uint8_t motor_index; /* 1..3 */
            bw_proto_motor_params_t params;
        } set_motor;
        struct {
            uint8_t run; /* 0/1 */
            uint16_t ramp_ms;
        } set_run;
        struct {
            uint8_t master_amplitude_pct;
            uint8_t mute; /* 0/1 */
            uint16_t ramp_ms;
        } set_global;
        struct {
            uint16_t ramp_ms;
        } all_stop;
        struct {
            /* params.kind selects the wire interpretation: 1..4 normal
             * PatternParams, 5 RandomParams (random_params). */
            bw_proto_pattern_params_t params;
            bw_proto_random_params_t random_params;
        } set_pattern;
        struct {
            uint16_t ramp_ms;
        } pattern_off;
        struct {
            uint8_t name_len;
            char name[BW_MAX_PRESET_NAME_LEN + 1u];
        } preset;
        struct {
            uint8_t enabled;
            uint8_t name_len;
            char name[BW_MAX_PRESET_NAME_LEN + 1u];
        } set_autoplay;
    } args;
} bw_proto_command_t;

/*
 * Step 4 of the frame-level rejection order: payload present, known opcode,
 * and structural payload length matching the opcode (including derived
 * lengths for SEQ_APPEND/name commands). True means the frame is valid for
 * lease-refresh purposes even if arguments later fail range checks.
 */
bool bw_proto_command_length_ok(const uint8_t *payload, uint16_t payload_len,
                                uint8_t *error);

/*
 * Step 5: validate/normalise arguments. On success fills *out, including
 * decoded preset names for SAVE/LOAD/DELETE_PRESET and SET_AUTOPLAY. On
 * failure returns false and sets *error; *out is not modified.
 */
bool bw_proto_decode_command(const uint8_t *payload, uint16_t payload_len,
                             bw_proto_command_t *out, uint8_t *error);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_PROTOCOL_H */
