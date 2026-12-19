#ifndef BLUEWAVE_SAFETY_LIMITS_H
#define BLUEWAVE_SAFETY_LIMITS_H

/*
 * BlueWave single firmware limits header (docs/03-conventions.md section 3).
 *
 * Every hard safety clamp and protocol limit lives here so synth, sequencer,
 * presets and the BLE dispatcher share one source. Values mirror
 * docs/protocol.md section 3 (protocol version 1); raising a safety ceiling
 * requires new measurement evidence recorded in docs/05-hardware.md (H5,
 * issue #10).
 */

/* Engine timing: 16 kHz render rate (docs/03-conventions.md, docs/05 section 3.1). */
#define BW_SAMPLE_RATE_HZ 16000u

/* Frequency limits: 20 Hz hard floor and 1000 Hz provisional ceiling (Q6).
 * No DC / sub-20 Hz drive; zero Hz means silence. Ceiling remains 1000 Hz
 * until H5 empirical temperature checks (docs/protocol.md section 3, docs/05 section 4.1). */
#define BW_FREQ_MIN_HZ 20u
#define BW_FREQ_MAX_HZ_DEFAULT 1000u

/* Amplitude range and production drive ceiling. The ceiling is applied after
 * all scaling (motor target * master gain, mute, pattern envelope/mix) and is
 * 100 % after the H5 bench data recorded in docs/05 section 4.1. The
 * per-motor continuous high-amplitude limits below are the thermal protection:
 * > 50 % for at most 5 s (then <= 50 %) and > 75 % for at most 2.5 s (then
 * <= 75 %). The de-click ramp pre-ramps the cap so it reaches the limit by the
 * deadline without a sample step (docs/protocol.md sections 3 and 5.3). */
#define BW_AMPLITUDE_MAX_PCT 100u
#define BW_AMPLITUDE_CEILING_DEFAULT_PCT 100u
#define BW_HIGH_AMP_LIMIT_PCT 50u
#define BW_HIGH_AMP_MAX_MS 5000u
#define BW_PEAK_AMP_LIMIT_PCT 75u
#define BW_PEAK_AMP_MAX_MS 2500u
#define BW_LIMIT_RAMP_MS 20u

/* Phase offset range in degrees; 360 normalises to 0 (docs/protocol.md section 5.1). */
#define BW_PHASE_MAX_DEG 360u

/* Ramp/glide bounds. Minimum soft start/stop/glide is 20 ms; maximum wire
 * ramp is 5000 ms; silence ramps on lease loss/stop are 300 ms
 * (docs/protocol.md sections 3 and 5.4). */
#define BW_RAMP_MIN_MS 20u
#define BW_RAMP_MAX_MS 5000u
#define BW_SILENCE_RAMP_MS 300u

/* Sequence limits (docs/protocol.md section 3, section 7.3). */
#define BW_STEP_MIN_MS 1u
#define BW_STEP_MAX_MS 65535u
#define BW_MAX_SEQUENCE_STEPS 128u
#define BW_MAX_STEPS_PER_APPEND 8u

/* Preset and lease/status limits (docs/protocol.md section 3, sections 6-7). */
#define BW_MAX_PRESETS 16u
#define BW_MAX_PRESET_NAME_LEN 24u
#define BW_LEASE_TIMEOUT_MS 3000u
#define BW_HEARTBEAT_RECOMMENDED_MS 1000u
#define BW_STATUS_MIN_INTERVAL_MS 100u
#define BW_SEQ_PROGRESS_INTERVAL_MS 500u

/* Firmware pattern primitives (docs/protocol.md section 7.6, issue #73).
 * Rate is millihertz (1/1000 Hz) so slow swells and heartbeats fit in u16.
 * Pattern amplitude always passes through BW_AMPLITUDE_CEILING_DEFAULT_PCT. */
#define BW_PATTERN_RATE_GATE_MIN_MHZ 1000u
#define BW_PATTERN_RATE_GATE_MAX_MHZ 50000u
#define BW_PATTERN_RATE_PING_MIN_MHZ 100u
#define BW_PATTERN_RATE_PING_MAX_MHZ 20000u
#define BW_PATTERN_RATE_SWELL_MIN_MHZ 50u
#define BW_PATTERN_RATE_SWELL_MAX_MHZ 20000u
#define BW_PATTERN_DUTY_MIN_PCT 5u
#define BW_PATTERN_DUTY_MAX_PCT 95u
#define BW_PATTERN_EDGE_MIN_MS 1u
#define BW_PATTERN_ENV_MAX_MS 5000u

/* Firmware Random Sequence pattern (kind 5, docs/protocol.md section 7.6).
 * Stepped grid ranges for RandomParams and generated segment fields. */
#define BW_PATTERN_RANDOM_DURATION_MIN_S 1u
#define BW_PATTERN_RANDOM_DURATION_MAX_S 30u
#define BW_PATTERN_RANDOM_FREQ_MIN_10HZ 2u
#define BW_PATTERN_RANDOM_FREQ_MAX_10HZ 25u
#define BW_PATTERN_RANDOM_RATE_MIN_HALF_HZ 1u
#define BW_PATTERN_RANDOM_RATE_MAX_HALF_HZ 20u
#define BW_PATTERN_RANDOM_DUTY_MIN_PCT 5u
#define BW_PATTERN_RANDOM_DUTY_MAX_PCT 95u
#define BW_PATTERN_RANDOM_PCT_STEP 5u
#define BW_PATTERN_RANDOM_SEGMENT_RAMP_MS 50u
#define BW_PATTERN_RANDOM_GATE_RATE_MIN_HALF_HZ 2u
#define BW_PATTERN_RANDOM_GATE_ATTACK_MIN_MS 5u
#define BW_PATTERN_RANDOM_GATE_ATTACK_MAX_MS 50u
#define BW_PATTERN_RANDOM_PING_ATTACK_MIN_MS 5u
#define BW_PATTERN_RANDOM_PING_ATTACK_MAX_MS 20u
#define BW_PATTERN_RANDOM_PING_SUSTAIN_MIN_MS 10u
#define BW_PATTERN_RANDOM_PING_SUSTAIN_MAX_MS 80u
#define BW_PATTERN_RANDOM_PING_DECAY_MIN_MS 5u
#define BW_PATTERN_RANDOM_PING_DECAY_MAX_MS 20u

/* Frame/transport constants (docs/protocol.md sections 3-4). */
#define BW_PROTOCOL_VERSION 1u
#define BW_MAX_FRAME_LEN 512u
#define BW_MAX_PAYLOAD_LEN 504u
#define BW_ATT_SAFE_PAYLOAD 20u
#define BW_CHUNK_DATA_MAX 18u
#define BW_MAX_CHUNKS_PER_FRAME 29u
#define BW_CHUNK_TIMEOUT_MS 1000u

#endif /* BLUEWAVE_SAFETY_LIMITS_H */
