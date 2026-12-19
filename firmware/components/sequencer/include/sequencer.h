#ifndef BLUEWAVE_SEQUENCER_H
#define BLUEWAVE_SEQUENCER_H

/*
 * Pure 128-step sequence engine (docs/02-architecture.md section 3.5,
 * docs/protocol.md section 7.3). No ESP-IDF calls, no heap allocation.
 *
 * The sequencer owns the staging and active step tables, the sample-clock
 * playback state and loop counters, and drives the synth through its public
 * API (bw_synth_set_motor / bw_synth_set_run) at exact 16 kHz sample
 * boundaries. BLE command handling (#17) decodes protocol frames, calls the
 * clear/append/commit/start/stop API and reports bw_sequencer_status() as
 * SequenceStatus. The render task calls bw_sequencer_render() once per block.
 *
 * Step and fade targets glide the shared bw_synth_t through an override path
 * that leaves every voice's stored live target (`bw_synth_motor_params()`)
 * unchanged, per docs/protocol.md section 7.1.3. On a live preemption (#17),
 * call bw_sequencer_preempt() and then retarget the synth voices to the
 * stored live targets (or stop ramp), because the voices' glide targets are
 * still the last sequence step. After SEQ_STOP/natural end in IDLE, #17 must
 * similarly apply the stored live targets over the SET_RUN command ramp.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "safety_limits.h"
#include "synth.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BW_SEQUENCER_MAX_STEPS BW_MAX_SEQUENCE_STEPS
#define BW_SEQUENCER_WIRE_STEP_SIZE 26u

/* Result codes match docs/protocol.md section 8 numeric values so #17 can
 * place them directly in a RESPONSE frame result byte. */
typedef enum {
    BW_SEQ_OK = 0x00,
    BW_SEQ_ERR_OUT_OF_RANGE = 0x04,
    BW_SEQ_ERR_BAD_ARGUMENT = 0x05,
    BW_SEQ_ERR_INVALID_STATE = 0x06,
    BW_SEQ_ERR_SEQUENCE_CHUNK = 0x07,
    BW_SEQ_ERR_SEQUENCE_INVALID = 0x08,
    BW_SEQ_ERR_SEQUENCE_TOO_LARGE = 0x09
} bw_seq_result_t;

/*
 * Sequencer playback state. IDLE is boot/finished, PLAYING is stepping on
 * the sample clock, STOPPED is an explicit stop/preemption. Protocol
 * SequenceStatus.play_state maps both IDLE and STOPPED to 0 and PLAYING to 1.
 */
typedef enum {
    BW_SEQ_STATE_IDLE = 0,
    BW_SEQ_STATE_PLAYING = 1,
    BW_SEQ_STATE_STOPPED = 2
} bw_seq_state_t;

/* Loop modes from docs/protocol.md sections 7.3.4 and 7.3.8. */
typedef enum {
    BW_SEQ_LOOP_ONCE = 0,
    BW_SEQ_LOOP_REPEAT = 1,
    BW_SEQ_LOOP_FOREVER = 2
} bw_seq_loop_mode_t;

/*
 * One sequence step: docs/protocol.md section 7.3.1 fields exactly
 * (duration_ms plus all three motors' MotorParams), stored normalised per
 * section 5.1. The packed wire encoding is 26 bytes; use the wire helpers
 * below to decode/encode it.
 */
typedef struct {
    uint16_t duration_ms;                      /* 1..65535 ms */
    bw_motor_params_t motor[BW_SYNTH_VOICES];  /* motor 1..3 */
} bw_sequencer_step_t;

/* Fixed-capacity table (active or staging), 128 steps. */
typedef struct {
    bw_sequencer_step_t steps[BW_SEQUENCER_MAX_STEPS];
    uint16_t step_count;
    uint8_t loop_mode;
    uint16_t loop_count;
} bw_seq_table_t;

/*
 * Complete sequencer state (fixed size, safe to allocate statically).
 * Fields are exposed for static allocation and host inspection; callers
 * should use the API below rather than mutating them directly.
 */
typedef struct {
    bw_seq_table_t active;
    bw_seq_table_t staging;
    uint16_t current_step;      /* 0..127 while playing, else 0xFFFF */
    uint32_t step_sample_pos;   /* samples elapsed in current step */
    uint32_t loops_completed;   /* completed full passes since start */
    uint8_t state;              /* bw_seq_state_t */
    uint8_t error_code;         /* last API result (bw_seq_result_t) */
} bw_sequencer_t;

/* Snapshot for SEQ_STATUS / GET_STATUS (#17). Mirrors the 16-byte
 * SequenceStatus fields plus sequencer state and latched error_code. */
typedef struct {
    uint8_t state;                /* bw_seq_state_t: idle/playing/stopped */
    uint8_t play_state;           /* 0 stopped, 1 playing (protocol byte) */
    uint8_t loop_mode;            /* 0 ONCE, 1 REPEAT, 2 FOREVER; 0 if no table */
    uint8_t error_code;           /* last sequencer result, 0 = OK */
    uint16_t loop_count;          /* passes for REPEAT, else 0 */
    uint16_t staging_step_count;  /* 0..128 */
    uint16_t active_step_count;   /* 0..128 */
    uint16_t current_step;        /* 0..127 playing, else 0xFFFF */
    uint16_t step_elapsed_ms;     /* elapsed in current step; 0 when stopped */
    uint32_t loops_completed;     /* completed passes since last start */
} bw_sequencer_status_t;

/* Boot state: both tables empty, IDLE, current_step 0xFFFF, error OK. */
void bw_sequencer_init(bw_sequencer_t *seq);

/*
 * SEQ_CLEAR: reset only the staging table/count. Active table and playback
 * are untouched. Idempotent.
 */
bw_seq_result_t bw_sequencer_clear_staging(bw_sequencer_t *seq);

/*
 * SEQ_APPEND: append `step_count` (1..8) steps at `start_index`, which must
 * equal the current staging step count (strict sequential upload). Every
 * step is validated/normalised per docs/protocol.md sections 5.1 and 7.3.1
 * before any staging state changes. Returns:
 *   BW_SEQ_ERR_BAD_ARGUMENT        step_count outside 1..8 or null steps
 *   BW_SEQ_ERR_SEQUENCE_CHUNK       start_index != staging count
 *   BW_SEQ_ERR_SEQUENCE_TOO_LARGE   start_index + step_count > 128
 *   BW_SEQ_ERR_OUT_OF_RANGE         invalid step field (whole append rejected)
 * On any error staging is unchanged.
 */
bw_seq_result_t bw_sequencer_append(bw_sequencer_t *seq, uint8_t start_index,
                                   uint8_t step_count,
                                   const bw_sequencer_step_t *steps);

/*
 * SEQ_COMMIT: atomically replace the active table and loop metadata from
 * staging, then clear staging. Rejects with BW_SEQ_ERR_INVALID_STATE while
 * PLAYING (active table in use), BW_SEQ_ERR_OUT_OF_RANGE for an invalid
 * loop_mode/loop_count combination, and BW_SEQ_ERR_SEQUENCE_INVALID when
 * staging is empty. On any error active and staging are unchanged.
 */
bw_seq_result_t bw_sequencer_commit(bw_sequencer_t *seq, uint8_t loop_mode,
                                   uint16_t loop_count);

/*
 * LOAD_PRESET / autoplay load: atomically replace the active table and loop
 * metadata from a validated snapshot and clear staging. Rejected with
 * BW_SEQ_ERR_INVALID_STATE while PLAYING; invalid/empty table or loop
 * metadata is rejected without mutation. Playback state (IDLE/STOPPED,
 * current step, loop count) and the synth are otherwise untouched.
 */
bw_seq_result_t bw_sequencer_load_active(bw_sequencer_t *seq,
                                         const bw_seq_table_t *table);

/*
 * SEQ_START / autoplay start: requires an active table (>= 1 step), else
 * BW_SEQ_ERR_INVALID_STATE. Starts or restarts at step 0 on the next render
 * call: state PLAYING, loops_completed cleared to 0, and all three motors
 * glide from their instantaneous output to step 0 targets over step 0's
 * per-motor ramp_ms. Overrides a stopped synth run latch (run_latch=0) with
 * a soft start; if the latch was 0, the shared output gate opens over the
 * shortest step-0 motor ramp so no motor's ramp is stretched.
 */
bw_seq_result_t bw_sequencer_start(bw_sequencer_t *seq, bw_synth_t *synth);

/*
 * SEQ_STOP: if PLAYING, stop scheduling steps immediately and ramp all three
 * motors to silence through the synth over BW_SILENCE_RAMP_MS; state becomes
 * STOPPED, current_step 0xFFFF, loops_completed preserved, active table and
 * stored live targets preserved. In IDLE/STOPPED this is an OK no-op. The
 * synth fade continues through subsequent bw_sequencer_render() calls while
 * not playing.
 */
bw_seq_result_t bw_sequencer_stop(bw_sequencer_t *seq, bw_synth_t *synth);

/*
 * Immediate preemption helper for #17's live-command rule (SET_MOTOR /
 * SET_GLOBAL / SET_RUN / ALL_STOP while playing): stop scheduling steps
 * without touching the synth, so the caller can glide the synth from its
 * instantaneous output to live targets or its own stop ramp. Preserves the
 * active table and loops_completed. No-op when not PLAYING.
 */
void bw_sequencer_preempt(bw_sequencer_t *seq);

/* Copy a consistent status snapshot; current_step is 0xFFFF unless PLAYING. */
void bw_sequencer_status(const bw_sequencer_t *seq,
                         bw_sequencer_status_t *out);

/*
 * Render `frames` samples through the synth, applying step-boundary target
 * changes at the exact sample boundary (a step lasts duration_ms * 16
 * samples at 16000 Hz). Output buffers are channel-major like
 * bw_synth_render(); they may be NULL for a voice. Loop wraps and natural
 * ends happen inside the same call, so block size does not affect timing.
 * When not PLAYING, all frames are delegated to bw_synth_render() so a
 * pending silence fade completes.
 */
void bw_sequencer_render(bw_sequencer_t *seq, bw_synth_t *synth,
                         int16_t *const out[BW_SYNTH_VOICES], size_t frames);

/*
 * Decode a packed 26-byte docs/protocol.md section 7.3.1 step record
 * (duration_ms u16 LE followed by three 8-byte MotorParams: waveform u8,
 * frequency_hz u16 LE, amplitude_pct u8, phase_deg u16 LE, ramp_ms u16 LE).
 * Validates and normalises; returns false and leaves *out unchanged on any
 * invalid field. Encode writes the normalised fields back to the packed
 * 26-byte layout.
 */
bool bw_sequencer_step_from_wire(
    const uint8_t wire[BW_SEQUENCER_WIRE_STEP_SIZE],
    bw_sequencer_step_t *out);
void bw_sequencer_step_to_wire(const bw_sequencer_step_t *step,
                               uint8_t wire[BW_SEQUENCER_WIRE_STEP_SIZE]);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_SEQUENCER_H */
