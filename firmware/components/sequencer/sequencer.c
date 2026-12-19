#include "sequencer.h"

#include <string.h>

#define SAMPLES_PER_MS (BW_SAMPLE_RATE_HZ / 1000u)

/* Fixed memory budget documented in docs/02-architecture.md section 3.1. */
_Static_assert(sizeof(bw_motor_params_t) == 10u,
               "bw_motor_params_t size changed; update docs/02 memory budget");
_Static_assert(sizeof(bw_sequencer_step_t) == 32u,
               "bw_sequencer_step_t size changed; update docs/02 memory budget");
_Static_assert(sizeof(bw_seq_table_t) == 4102u,
               "bw_seq_table_t size changed; update docs/02 memory budget");
_Static_assert(sizeof(bw_sequencer_t) == 8220u,
               "bw_sequencer_t size changed; update docs/02 memory budget");
_Static_assert((BW_SAMPLE_RATE_HZ % 1000u) == 0u,
               "16 kHz sample clock must give an exact samples-per-ms factor");
_Static_assert(BW_SEQUENCER_WIRE_STEP_SIZE == 26u,
               "docs/protocol.md section 7.3.1 step record is 26 bytes");

static uint16_t rd_u16_le(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | (uint16_t)((uint16_t)p[1] << 8));
}

static void wr_u16_le(uint8_t *p, uint16_t value)
{
    p[0] = (uint8_t)(value & 0xFFu);
    p[1] = (uint8_t)((value >> 8) & 0xFFu);
}

static bw_seq_result_t record_result(bw_sequencer_t *seq,
                                     bw_seq_result_t result)
{
    if (seq != NULL) {
        seq->error_code = (uint8_t)result;
    }
    return result;
}

static bool normalize_step(const bw_sequencer_step_t *input,
                           bw_sequencer_step_t *output)
{
    if (input == NULL || output == NULL) {
        return false;
    }
    /* duration_ms is u16, so the protocol maximum (65535) is inherent. */
    if (input->duration_ms < BW_STEP_MIN_MS) {
        return false;
    }

    bw_sequencer_step_t normalized;
    memset(&normalized, 0, sizeof(normalized));
    normalized.duration_ms = input->duration_ms;
    for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
        normalized.motor[voice] = input->motor[voice];
        if (!bw_synth_normalize_motor_params(&normalized.motor[voice])) {
            return false;
        }
    }
    *output = normalized;
    return true;
}

bool bw_sequencer_step_from_wire(
    const uint8_t wire[BW_SEQUENCER_WIRE_STEP_SIZE],
    bw_sequencer_step_t *out)
{
    if (wire == NULL || out == NULL) {
        return false;
    }

    bw_sequencer_step_t raw;
    memset(&raw, 0, sizeof(raw));
    raw.duration_ms = rd_u16_le(wire);
    for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
        const uint8_t *p = wire + 2u + (size_t)voice * 8u;
        bw_motor_params_t *m = &raw.motor[voice];
        m->waveform = p[0];
        m->frequency_hz = rd_u16_le(p + 1);
        m->amplitude_pct = p[3];
        m->phase_deg = rd_u16_le(p + 4);
        m->ramp_ms = rd_u16_le(p + 6);
    }

    bw_sequencer_step_t normalized;
    if (!normalize_step(&raw, &normalized)) {
        return false;
    }
    *out = normalized;
    return true;
}

void bw_sequencer_step_to_wire(const bw_sequencer_step_t *step,
                               uint8_t wire[BW_SEQUENCER_WIRE_STEP_SIZE])
{
    if (step == NULL || wire == NULL) {
        return;
    }

    wr_u16_le(wire, step->duration_ms);
    for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
        const bw_motor_params_t *m = &step->motor[voice];
        uint8_t *p = wire + 2u + (size_t)voice * 8u;
        p[0] = m->waveform;
        wr_u16_le(p + 1, m->frequency_hz);
        p[3] = m->amplitude_pct;
        wr_u16_le(p + 4, m->phase_deg);
        wr_u16_le(p + 6, m->ramp_ms);
    }
}

void bw_sequencer_init(bw_sequencer_t *seq)
{
    if (seq == NULL) {
        return;
    }
    memset(seq, 0, sizeof(*seq));
    seq->state = (uint8_t)BW_SEQ_STATE_IDLE;
    seq->current_step = 0xFFFFu;
    seq->error_code = (uint8_t)BW_SEQ_OK;
}

bw_seq_result_t bw_sequencer_clear_staging(bw_sequencer_t *seq)
{
    if (seq == NULL) {
        return BW_SEQ_ERR_BAD_ARGUMENT;
    }
    seq->staging.step_count = 0u;
    seq->staging.loop_mode = (uint8_t)BW_SEQ_LOOP_ONCE;
    seq->staging.loop_count = 0u;
    return record_result(seq, BW_SEQ_OK);
}

bw_seq_result_t bw_sequencer_append(bw_sequencer_t *seq, uint8_t start_index,
                                   uint8_t step_count,
                                   const bw_sequencer_step_t *steps)
{
    if (seq == NULL) {
        return BW_SEQ_ERR_BAD_ARGUMENT;
    }
    if (steps == NULL || step_count < 1u ||
        step_count > BW_MAX_STEPS_PER_APPEND) {
        return record_result(seq, BW_SEQ_ERR_BAD_ARGUMENT);
    }
    if (start_index != seq->staging.step_count) {
        return record_result(seq, BW_SEQ_ERR_SEQUENCE_CHUNK);
    }
    if ((uint32_t)start_index + (uint32_t)step_count >
        (uint32_t)BW_SEQUENCER_MAX_STEPS) {
        return record_result(seq, BW_SEQ_ERR_SEQUENCE_TOO_LARGE);
    }

    bw_sequencer_step_t normalized[BW_MAX_STEPS_PER_APPEND];
    for (uint8_t i = 0; i < step_count; i++) {
        if (!normalize_step(&steps[i], &normalized[i])) {
            return record_result(seq, BW_SEQ_ERR_OUT_OF_RANGE);
        }
    }

    for (uint8_t i = 0; i < step_count; i++) {
        seq->staging.steps[start_index + i] = normalized[i];
    }
    seq->staging.step_count = (uint16_t)(start_index + step_count);
    return record_result(seq, BW_SEQ_OK);
}

bw_seq_result_t bw_sequencer_commit(bw_sequencer_t *seq, uint8_t loop_mode,
                                   uint16_t loop_count)
{
    if (seq == NULL) {
        return BW_SEQ_ERR_BAD_ARGUMENT;
    }
    if (seq->state == (uint8_t)BW_SEQ_STATE_PLAYING) {
        return record_result(seq, BW_SEQ_ERR_INVALID_STATE);
    }
    if (loop_mode > (uint8_t)BW_SEQ_LOOP_FOREVER) {
        return record_result(seq, BW_SEQ_ERR_OUT_OF_RANGE);
    }
    if (loop_mode == (uint8_t)BW_SEQ_LOOP_REPEAT) {
        if (loop_count == 0u) {
            return record_result(seq, BW_SEQ_ERR_OUT_OF_RANGE);
        }
    } else if (loop_count != 0u) {
        return record_result(seq, BW_SEQ_ERR_OUT_OF_RANGE);
    }
    if (seq->staging.step_count == 0u) {
        return record_result(seq, BW_SEQ_ERR_SEQUENCE_INVALID);
    }

    /* Atomic swap of the committed table, then clear staging. */
    seq->active = seq->staging;
    seq->active.loop_mode = loop_mode;
    seq->active.loop_count = loop_count;
    seq->staging.step_count = 0u;
    seq->staging.loop_mode = (uint8_t)BW_SEQ_LOOP_ONCE;
    seq->staging.loop_count = 0u;
    return record_result(seq, BW_SEQ_OK);
}

bw_seq_result_t bw_sequencer_load_active(bw_sequencer_t *seq,
                                         const bw_seq_table_t *table)
{
    if (seq == NULL || table == NULL) {
        return BW_SEQ_ERR_BAD_ARGUMENT;
    }
    if (seq->state == (uint8_t)BW_SEQ_STATE_PLAYING) {
        return record_result(seq, BW_SEQ_ERR_INVALID_STATE);
    }
    if (table->step_count < 1u ||
        table->step_count > BW_SEQUENCER_MAX_STEPS) {
        return record_result(seq, BW_SEQ_ERR_SEQUENCE_INVALID);
    }
    if (table->loop_mode > (uint8_t)BW_SEQ_LOOP_FOREVER) {
        return record_result(seq, BW_SEQ_ERR_OUT_OF_RANGE);
    }
    if (table->loop_mode == (uint8_t)BW_SEQ_LOOP_REPEAT) {
        if (table->loop_count == 0u) {
            return record_result(seq, BW_SEQ_ERR_OUT_OF_RANGE);
        }
    } else if (table->loop_count != 0u) {
        return record_result(seq, BW_SEQ_ERR_OUT_OF_RANGE);
    }

    /*
     * Validate all steps first, then normalise in place one step at a time
     * (no full-table local: this is called from the render/control task with
     * a small stack). Works when table aliases seq->active too.
     */
    for (uint16_t i = 0u; i < table->step_count; i++) {
        bw_sequencer_step_t normalized;
        if (!normalize_step(&table->steps[i], &normalized)) {
            return record_result(seq, BW_SEQ_ERR_OUT_OF_RANGE);
        }
    }
    for (uint16_t i = 0u; i < table->step_count; i++) {
        bw_sequencer_step_t normalized;
        (void)normalize_step(&table->steps[i], &normalized);
        seq->active.steps[i] = normalized;
    }
    for (uint16_t i = table->step_count; i < BW_SEQUENCER_MAX_STEPS; i++) {
        memset(&seq->active.steps[i], 0, sizeof(seq->active.steps[i]));
    }
    seq->active.step_count = table->step_count;
    seq->active.loop_mode = table->loop_mode;
    seq->active.loop_count = table->loop_count;
    seq->staging.step_count = 0u;
    seq->staging.loop_mode = (uint8_t)BW_SEQ_LOOP_ONCE;
    seq->staging.loop_count = 0u;
    seq->current_step = 0xFFFFu;
    seq->step_sample_pos = 0u;
    return record_result(seq, BW_SEQ_OK);
}

/*
 * Apply a sequence step or fade target without changing the synth's stored
 * live target (docs/protocol.md section 7.1.3: Status.motors[] always reports
 * stored live targets, not sequence step values). F2's bw_synth_set_motor()
 * stores params and starts the glide in one call; render uses the glide
 * state, so restore the stored live target immediately after it. This keeps
 * the live target in the synth intact without editing the synth component.
 */
static void apply_playback_target(bw_synth_t *synth, uint8_t voice,
                                  const bw_motor_params_t *target)
{
    bw_motor_params_t live = synth->voices[voice].params;
    (void)bw_synth_set_motor(synth, voice, target);
    synth->voices[voice].params = live;
}

static void apply_step_to_synth(bw_synth_t *synth,
                                const bw_sequencer_step_t *step)
{
    for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
        apply_playback_target(synth, voice, &step->motor[voice]);
    }
}

static void begin_silence_fade(bw_synth_t *synth,
                               const bw_motor_params_t motors[BW_SYNTH_VOICES])
{
    for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
        bw_motor_params_t target = motors[voice];
        target.waveform = (uint8_t)BW_WAVEFORM_OFF;
        target.ramp_ms = (uint16_t)BW_SILENCE_RAMP_MS;
        apply_playback_target(synth, voice, &target);
    }
}

bw_seq_result_t bw_sequencer_start(bw_sequencer_t *seq, bw_synth_t *synth)
{
    if (seq == NULL) {
        return BW_SEQ_ERR_BAD_ARGUMENT;
    }
    if (synth == NULL) {
        return record_result(seq, BW_SEQ_ERR_BAD_ARGUMENT);
    }
    if (seq->active.step_count == 0u) {
        return record_result(seq, BW_SEQ_ERR_INVALID_STATE);
    }

    const bw_sequencer_step_t *first = &seq->active.steps[0];
    const bw_global_params_t *global = bw_synth_global_params(synth);
    if (global != NULL && global->run_latch == 0u) {
        /* Open the shared gate over the shortest step-0 motor ramp so no
         * motor's own step-0 ramp is stretched by the gate. */
        uint16_t gate_ramp = first->motor[0].ramp_ms;
        for (uint8_t voice = 1u; voice < BW_SYNTH_VOICES; voice++) {
            if (first->motor[voice].ramp_ms < gate_ramp) {
                gate_ramp = first->motor[voice].ramp_ms;
            }
        }
        (void)bw_synth_set_run(synth, 1u, gate_ramp);
    }

    apply_step_to_synth(synth, first);
    seq->state = (uint8_t)BW_SEQ_STATE_PLAYING;
    seq->current_step = 0u;
    seq->step_sample_pos = 0u;
    seq->loops_completed = 0u;
    return record_result(seq, BW_SEQ_OK);
}

bw_seq_result_t bw_sequencer_stop(bw_sequencer_t *seq, bw_synth_t *synth)
{
    if (seq == NULL) {
        return BW_SEQ_ERR_BAD_ARGUMENT;
    }
    if (synth == NULL) {
        return record_result(seq, BW_SEQ_ERR_BAD_ARGUMENT);
    }
    if (seq->state == (uint8_t)BW_SEQ_STATE_PLAYING) {
        uint16_t last_step = seq->current_step;
        seq->state = (uint8_t)BW_SEQ_STATE_STOPPED;
        seq->current_step = 0xFFFFu;
        seq->step_sample_pos = 0u;
        if (last_step < seq->active.step_count) {
            begin_silence_fade(synth,
                               seq->active.steps[last_step].motor);
        }
    }
    return record_result(seq, BW_SEQ_OK);
}

void bw_sequencer_preempt(bw_sequencer_t *seq)
{
    if (seq == NULL) {
        return;
    }
    if (seq->state == (uint8_t)BW_SEQ_STATE_PLAYING) {
        seq->state = (uint8_t)BW_SEQ_STATE_STOPPED;
        seq->current_step = 0xFFFFu;
        seq->step_sample_pos = 0u;
    }
    seq->error_code = (uint8_t)BW_SEQ_OK;
}

void bw_sequencer_status(const bw_sequencer_t *seq,
                         bw_sequencer_status_t *out)
{
    if (out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    if (seq == NULL) {
        out->current_step = 0xFFFFu;
        return;
    }

    bool playing = seq->state == (uint8_t)BW_SEQ_STATE_PLAYING;
    out->state = seq->state;
    out->play_state = playing ? 1u : 0u;
    out->error_code = seq->error_code;
    out->staging_step_count = seq->staging.step_count;
    out->active_step_count = seq->active.step_count;
    out->current_step = playing ? seq->current_step : 0xFFFFu;
    out->step_elapsed_ms =
        playing ? (uint16_t)(seq->step_sample_pos / SAMPLES_PER_MS) : 0u;
    out->loops_completed = seq->loops_completed;
    if (seq->active.step_count > 0u) {
        out->loop_mode = seq->active.loop_mode;
        out->loop_count = seq->active.loop_count;
    }
}

static void advance_step(bw_sequencer_t *seq, bw_synth_t *synth)
{
    if ((uint32_t)seq->current_step + 1u <
        (uint32_t)seq->active.step_count) {
        seq->current_step = (uint16_t)(seq->current_step + 1u);
        seq->step_sample_pos = 0u;
        apply_step_to_synth(synth, &seq->active.steps[seq->current_step]);
        return;
    }

    seq->loops_completed += 1u;
    uint8_t loop_mode = seq->active.loop_mode;
    bool wrap = (loop_mode == (uint8_t)BW_SEQ_LOOP_FOREVER) ||
                (loop_mode == (uint8_t)BW_SEQ_LOOP_REPEAT &&
                 seq->loops_completed < (uint32_t)seq->active.loop_count);
    if (wrap) {
        seq->current_step = 0u;
        seq->step_sample_pos = 0u;
        apply_step_to_synth(synth, &seq->active.steps[0]);
        return;
    }

    /* Natural end (ONCE or final REPEAT pass): fade out over 300 ms. */
    uint16_t last_step = seq->current_step;
    seq->state = (uint8_t)BW_SEQ_STATE_IDLE;
    seq->current_step = 0xFFFFu;
    seq->step_sample_pos = 0u;
    if (last_step < seq->active.step_count) {
        begin_silence_fade(synth, seq->active.steps[last_step].motor);
    }
}

static void render_chunk(bw_synth_t *synth,
                         int16_t *const out[BW_SYNTH_VOICES],
                         size_t offset, size_t frames)
{
    int16_t *chunk[BW_SYNTH_VOICES];
    for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
        chunk[voice] = (out[voice] != NULL) ? (out[voice] + offset) : NULL;
    }
    bw_synth_render(synth, chunk, frames);
}

void bw_sequencer_render(bw_sequencer_t *seq, bw_synth_t *synth,
                         int16_t *const out[BW_SYNTH_VOICES], size_t frames)
{
    if (seq == NULL || synth == NULL || out == NULL || frames == 0u) {
        return;
    }

    size_t done = 0u;
    while (done < frames) {
        if (seq->state != (uint8_t)BW_SEQ_STATE_PLAYING) {
            render_chunk(synth, out, done, frames - done);
            break;
        }
        if (seq->current_step >= seq->active.step_count) {
            /* Defensive recovery; start()/advance_step() keep this valid. */
            seq->state = (uint8_t)BW_SEQ_STATE_IDLE;
            seq->current_step = 0xFFFFu;
            seq->step_sample_pos = 0u;
            if (seq->active.step_count > 0u) {
                begin_silence_fade(synth, seq->active.steps[0].motor);
            }
            continue;
        }

        const bw_sequencer_step_t *step =
            &seq->active.steps[seq->current_step];
        uint32_t step_samples =
            (uint32_t)step->duration_ms * (uint32_t)SAMPLES_PER_MS;
        if (seq->step_sample_pos >= step_samples) {
            advance_step(seq, synth);
            continue;
        }

        uint32_t remaining = step_samples - seq->step_sample_pos;
        size_t block = frames - done;
        if ((uint64_t)remaining < (uint64_t)block) {
            block = (size_t)remaining;
        }
        render_chunk(synth, out, done, block);
        done += block;
        seq->step_sample_pos += (uint32_t)block;
        if (seq->step_sample_pos >= step_samples) {
            advance_step(seq, synth);
        }
    }
}
