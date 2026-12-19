#include "synth.h"

#include "waveform.h"

/* Fixed-point base: Q16 for glides, 2^32 = one cycle for phase. */
#define Q16_ONE 65536

/* Compile-time checks that the wire enum values match docs/protocol.md 5.1. */
_Static_assert(BW_WAVEFORM_OFF == 0, "waveform off must be 0");
_Static_assert(BW_WAVEFORM_SINE == 1, "waveform sine must be 1");
_Static_assert(BW_WAVEFORM_TRIANGLE == 2, "waveform triangle must be 2");
_Static_assert(BW_WAVEFORM_PULSE == 3, "waveform pulse must be 3");

static uint16_t clamp_ramp_ms(uint16_t ramp_ms)
{
    if (ramp_ms < BW_RAMP_MIN_MS) {
        return (uint16_t)BW_RAMP_MIN_MS;
    }
    if (ramp_ms > BW_RAMP_MAX_MS) {
        return (uint16_t)BW_RAMP_MAX_MS;
    }
    return ramp_ms;
}

static uint32_t ramp_samples(uint16_t ramp_ms)
{
    uint16_t clamped = clamp_ramp_ms(ramp_ms);
    return (uint32_t)clamped * (BW_SAMPLE_RATE_HZ / 1000u);
}

static void glide_init(bw_synth_glide_t *glide, int32_t value)
{
    glide->current = value;
    glide->target = value;
    glide->step = 0;
    glide->rem = 0;
    glide->accum = 0;
    glide->total = 1;
    glide->remaining = 0u;
}

/*
 * Start a linear glide from the current instantaneous value to target over
 * `samples` render samples. The quotient/remainder error accumulator gives an
 * exact total delta without per-sample division or cumulative drift.
 */
static void glide_start(bw_synth_glide_t *glide, int32_t target,
                        uint32_t samples)
{
    int32_t delta = target - glide->current;

    glide->target = target;
    if (samples == 0u || delta == 0) {
        glide->current = target;
        glide->step = 0;
        glide->rem = 0;
        glide->accum = 0;
        glide->total = 1;
        glide->remaining = 0u;
        return;
    }

    glide->total = (int32_t)samples;
    glide->step = delta / glide->total;
    glide->rem = delta % glide->total;
    glide->accum = 0;
    glide->remaining = samples;
}

static int32_t glide_next(bw_synth_glide_t *glide)
{
    if (glide->remaining == 0u) {
        return glide->current;
    }

    int32_t inc = glide->step;
    if (glide->rem != 0) {
        int64_t acc = (int64_t)glide->accum + (int64_t)glide->rem;
        if (acc >= (int64_t)glide->total) {
            inc += 1;
            acc -= (int64_t)glide->total;
        } else if (acc <= -(int64_t)glide->total) {
            inc -= 1;
            acc += (int64_t)glide->total;
        }
        glide->accum = (int32_t)acc;
    }

    glide->current += inc;
    glide->remaining -= 1u;
    if (glide->remaining == 0u) {
        glide->current = glide->target;
    }
    return glide->current;
}

bw_motor_params_t bw_synth_default_motor_params(void)
{
    /* docs/protocol.md section 5.1 defaults: off, 200 Hz, 0 %, 0 deg, 50 ms. */
    bw_motor_params_t params = {
        .waveform = BW_WAVEFORM_OFF,
        .frequency_hz = 200u,
        .amplitude_pct = 0u,
        .phase_deg = 0u,
        .ramp_ms = 50u,
    };
    return params;
}

bw_global_params_t bw_synth_default_global_params(void)
{
    /* docs/protocol.md section 5.2 defaults: master 100 %, unmuted, running. */
    bw_global_params_t global = {
        .master_amplitude_pct = 100u,
        .mute = 0u,
        .run_latch = 1u,
    };
    return global;
}

bool bw_synth_normalize_motor_params(bw_motor_params_t *params)
{
    if (params == NULL) {
        return false;
    }

    /* Validate raw wire values before any normalisation (all-or-nothing). */
    if (params->waveform > (uint8_t)BW_WAVEFORM_PULSE) {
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
    if (params->frequency_hz != 0u &&
        (params->frequency_hz < BW_FREQ_MIN_HZ ||
         params->frequency_hz > BW_FREQ_MAX_HZ_DEFAULT)) {
        return false;
    }

    bw_motor_params_t normalized = *params;
    if (normalized.phase_deg == BW_PHASE_MAX_DEG) {
        normalized.phase_deg = 0u;
    }
    if (normalized.ramp_ms < BW_RAMP_MIN_MS) {
        normalized.ramp_ms = (uint16_t)BW_RAMP_MIN_MS;
    }
    if (normalized.frequency_hz == 0u) {
        normalized.waveform = BW_WAVEFORM_OFF;
    }
    *params = normalized;
    return true;
}

/* Defensive engine-side clamp: never trust a direct caller to exceed limits. */
static void sanitize_motor_for_engine(bw_motor_params_t *params)
{
    if (params->waveform > (uint8_t)BW_WAVEFORM_PULSE) {
        params->waveform = BW_WAVEFORM_OFF;
    }
    if (params->frequency_hz == 0u) {
        params->waveform = BW_WAVEFORM_OFF;
    } else {
        if (params->frequency_hz < BW_FREQ_MIN_HZ) {
            params->frequency_hz = (uint16_t)BW_FREQ_MIN_HZ;
        }
        if (params->frequency_hz > BW_FREQ_MAX_HZ_DEFAULT) {
            params->frequency_hz = (uint16_t)BW_FREQ_MAX_HZ_DEFAULT;
        }
    }
    if (params->amplitude_pct > BW_AMPLITUDE_MAX_PCT) {
        params->amplitude_pct = (uint8_t)BW_AMPLITUDE_MAX_PCT;
    }
    if (params->phase_deg >= BW_PHASE_MAX_DEG) {
        params->phase_deg = (uint16_t)(params->phase_deg % BW_PHASE_MAX_DEG);
    }
    params->ramp_ms = clamp_ramp_ms(params->ramp_ms);
}

static int32_t rendered_frequency_q16(const bw_motor_params_t *target)
{
    /* frequency_hz == 0 means off/silence, never a glide through sub-20 Hz/DC. */
    uint16_t frequency_hz = target->frequency_hz;
    if (frequency_hz == 0u) {
        frequency_hz = (uint16_t)BW_FREQ_MIN_HZ;
    }
    return (int32_t)frequency_hz * Q16_ONE;
}

static void start_voice_glides(bw_synth_voice_t *v,
                               const bw_motor_params_t *target,
                               uint32_t samples)
{
    glide_start(&v->freq_q16, rendered_frequency_q16(target), samples);
    glide_start(&v->amp_q16, (int32_t)target->amplitude_pct * Q16_ONE,
                samples);
    glide_start(&v->phase_q16, (int32_t)target->phase_deg * Q16_ONE, samples);

    for (uint8_t w = 0; w < 3u; w++) {
        uint8_t waveform_value = (uint8_t)(w + 1u);
        int32_t target_weight =
            (target->waveform == waveform_value) ? Q16_ONE : 0;
        glide_start(&v->wave_q16[w], target_weight, samples);
    }
}

void bw_synth_init(bw_synth_t *synth)
{
    if (synth == NULL) {
        return;
    }

    *synth = (bw_synth_t){0};
    bw_motor_params_t motor_defaults = bw_synth_default_motor_params();
    for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
        bw_synth_voice_t *v = &synth->voices[voice];
        v->params = motor_defaults;
        v->phase = 0u;
        glide_init(&v->freq_q16,
                   (int32_t)motor_defaults.frequency_hz * Q16_ONE);
        glide_init(&v->amp_q16,
                   (int32_t)motor_defaults.amplitude_pct * Q16_ONE);
        glide_init(&v->phase_q16,
                   (int32_t)motor_defaults.phase_deg * Q16_ONE);
        for (uint8_t w = 0; w < 3u; w++) {
            glide_init(&v->wave_q16[w], 0);
        }
    }

    synth->global = bw_synth_default_global_params();
    glide_init(&synth->master_gain_q16,
               (int32_t)synth->global.master_amplitude_pct * Q16_ONE);
    /* Gate starts open (run_latch default 1); voices are off/silent anyway. */
    glide_init(&synth->output_gate_q16, Q16_ONE);
    glide_init(&synth->pattern_blend_q16, Q16_ONE);
    glide_init(&synth->pattern_presence_q16, 0);
    synth->pattern_on = false;
    synth->pattern_has_prev = false;
}

bool bw_synth_set_motor(bw_synth_t *synth, uint8_t voice,
                        const bw_motor_params_t *params)
{
    if (synth == NULL || params == NULL || voice >= BW_SYNTH_VOICES) {
        return false;
    }

    bw_motor_params_t target = *params;
    sanitize_motor_for_engine(&target);

    bw_synth_voice_t *v = &synth->voices[voice];
    v->params = target;
    if (synth->global.run_latch == 0u) {
        /* STOPPED stores targets only; SET_RUN(1) applies them over its ramp. */
        return true;
    }

    start_voice_glides(v, &target, ramp_samples(target.ramp_ms));
    return true;
}

bool bw_synth_set_global(bw_synth_t *synth, uint8_t master_amplitude_pct,
                         uint8_t mute, uint16_t ramp_ms)
{
    if (synth == NULL) {
        return false;
    }

    if (master_amplitude_pct > BW_AMPLITUDE_MAX_PCT) {
        master_amplitude_pct = (uint8_t)BW_AMPLITUDE_MAX_PCT;
    }
    uint8_t mute_flag = (mute != 0u) ? 1u : 0u;

    synth->global.master_amplitude_pct = master_amplitude_pct;
    synth->global.mute = mute_flag;
    if (synth->global.run_latch == 0u) {
        /* STOPPED stores globals only; SET_RUN(1) applies them over its ramp. */
        return true;
    }

    int32_t target =
        mute_flag ? 0 : (int32_t)master_amplitude_pct * Q16_ONE;
    glide_start(&synth->master_gain_q16, target, ramp_samples(ramp_ms));
    return true;
}

bool bw_synth_set_run(bw_synth_t *synth, uint8_t run, uint16_t ramp_ms)
{
    if (synth == NULL) {
        return false;
    }

    uint8_t was_running = synth->global.run_latch;
    uint8_t run_flag = (run != 0u) ? 1u : 0u;
    synth->global.run_latch = run_flag;

    uint32_t samples = ramp_samples(ramp_ms);
    int32_t target = run_flag ? Q16_ONE : 0;
    glide_start(&synth->output_gate_q16, target, samples);

    if (run_flag == 0u) {
        /* SET_RUN(0)/ALL_STOP stops a pattern and prevents resume on SET_RUN(1). */
        synth->pattern_on = false;
        glide_start(&synth->pattern_presence_q16, 0, samples);
    }

    if (run_flag != 0u && was_running == 0u) {
        /* Resuming from STOPPED: glide all stored targets over the command ramp. */
        for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
            bw_synth_voice_t *v = &synth->voices[voice];
            start_voice_glides(v, &v->params, samples);
        }
        int32_t master_target =
            synth->global.mute
                ? 0
                : (int32_t)synth->global.master_amplitude_pct * Q16_ONE;
        glide_start(&synth->master_gain_q16, master_target, samples);
    }
    return true;
}

bool bw_synth_stop_all(bw_synth_t *synth, uint16_t ramp_ms)
{
    return bw_synth_set_run(synth, 0u, ramp_ms);
}

static void silence_live_glides(bw_synth_t *synth, uint32_t samples)
{
    for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
        bw_synth_voice_t *v = &synth->voices[voice];
        bw_motor_params_t saved = v->params;
        bw_motor_params_t silent = saved;
        silent.waveform = (uint8_t)BW_WAVEFORM_OFF;
        start_voice_glides(v, &silent, samples);
        v->params = saved;
    }
}

bool bw_synth_set_pattern(bw_synth_t *synth,
                          const bw_pattern_params_t *params)
{
    if (synth == NULL || params == NULL) {
        return false;
    }
    bw_pattern_params_t target = *params;
    if (!bw_pattern_normalize_params(&target)) {
        return false;
    }
    uint32_t samples = ramp_samples(target.ramp_ms);

    if (synth->global.run_latch == 0u) {
        /* Explicit pattern start overrides a stopped latch. Open the gate and
         * silence the live layer so stored live targets never leak through. */
        synth->global.run_latch = 1u;
        /* Gate is still closed here, so silencing the live layer immediately
         * cannot click and guarantees stored live targets never leak in. */
        silence_live_glides(synth, 0u);
        glide_start(&synth->output_gate_q16, Q16_ONE, samples);
        int32_t master_target =
            synth->global.mute
                ? 0
                : (int32_t)synth->global.master_amplitude_pct * Q16_ONE;
        glide_start(&synth->master_gain_q16, master_target, samples);
    }

    bool had_pattern = synth->pattern_on ||
                       synth->pattern_presence_q16.current > 0 ||
                       synth->pattern_presence_q16.remaining != 0u;
    if (had_pattern) {
        synth->pattern_prev = synth->pattern_cur;
        synth->pattern_has_prev = true;
        bw_pattern_state_continue(&synth->pattern_cur, &target,
                                  &synth->pattern_prev);
        glide_init(&synth->pattern_blend_q16, 0);
        glide_start(&synth->pattern_blend_q16, Q16_ONE, samples);
        glide_start(&synth->pattern_presence_q16, Q16_ONE, samples);
    } else {
        synth->pattern_has_prev = false;
        bw_pattern_state_init(&synth->pattern_cur, &target);
        glide_init(&synth->pattern_blend_q16, Q16_ONE);
        glide_start(&synth->pattern_presence_q16, Q16_ONE, samples);
    }
    synth->pattern_on = true;
    return true;
}

bool bw_synth_clear_pattern(bw_synth_t *synth, uint16_t ramp_ms)
{
    if (synth == NULL) {
        return false;
    }
    bool was_on = synth->pattern_on;
    synth->pattern_on = false;
    glide_start(&synth->pattern_presence_q16, 0, ramp_samples(ramp_ms));
    return was_on;
}

bool bw_synth_silence_live(bw_synth_t *synth, uint16_t ramp_ms)
{
    if (synth == NULL) {
        return false;
    }
    silence_live_glides(synth, ramp_samples(ramp_ms));
    return true;
}

bool bw_synth_pattern_active(const bw_synth_t *synth)
{
    return synth != NULL && synth->pattern_on;
}

const bw_pattern_params_t *bw_synth_pattern_params(const bw_synth_t *synth)
{
    if (synth == NULL || !synth->pattern_on) {
        return NULL;
    }
    return &synth->pattern_cur.params;
}

static uint32_t phase_increment(int32_t freq_q16)
{
    if (freq_q16 <= 0) {
        return 0u;
    }
    uint64_t scaled =
        ((uint64_t)(uint32_t)freq_q16 << 16) / (uint64_t)BW_SAMPLE_RATE_HZ;
    return (uint32_t)scaled;
}

static uint32_t phase_offset_u32(int32_t phase_deg_q16)
{
    if (phase_deg_q16 <= 0) {
        return 0u;
    }
    if (phase_deg_q16 > (int32_t)(BW_PHASE_MAX_DEG * Q16_ONE)) {
        phase_deg_q16 = (int32_t)(BW_PHASE_MAX_DEG * Q16_ONE);
    }
    uint64_t scaled =
        ((uint64_t)(uint32_t)phase_deg_q16 << 16) / (uint64_t)BW_PHASE_MAX_DEG;
    return (uint32_t)scaled;
}

static int64_t scale_to_pcm(int64_t wave_sample, int32_t effective_pct_q16,
                            int32_t gate_q16, int64_t denominator)
{
    int64_t scaled =
        wave_sample * (int64_t)effective_pct_q16 * (int64_t)gate_q16;
    if (scaled >= 0) {
        scaled = (scaled + denominator / 2) / denominator;
    } else {
        scaled = -(((-scaled) + denominator / 2) / denominator);
    }
    if (scaled > BW_SYNTH_PCM_MAX) {
        scaled = BW_SYNTH_PCM_MAX;
    } else if (scaled < -BW_SYNTH_PCM_MAX) {
        scaled = -BW_SYNTH_PCM_MAX;
    }
    return scaled;
}

void bw_synth_render(bw_synth_t *synth, int16_t *const out[BW_SYNTH_VOICES],
                     size_t frames)
{
    if (synth == NULL || out == NULL) {
        return;
    }

    const int32_t ceiling_q16 =
        (int32_t)(BW_AMPLITUDE_CEILING_DEFAULT_PCT * Q16_ONE);
    const int64_t scale_denominator =
        (int64_t)BW_AMPLITUDE_MAX_PCT * Q16_ONE * Q16_ONE;

    for (size_t frame = 0; frame < frames; frame++) {
        int32_t master_q16 = glide_next(&synth->master_gain_q16);
        int32_t gate_q16 = glide_next(&synth->output_gate_q16);
        if (master_q16 < 0) {
            master_q16 = 0;
        } else if (master_q16 > (int32_t)(BW_AMPLITUDE_MAX_PCT * Q16_ONE)) {
            master_q16 = (int32_t)(BW_AMPLITUDE_MAX_PCT * Q16_ONE);
        }
        if (gate_q16 < 0) {
            gate_q16 = 0;
        } else if (gate_q16 > Q16_ONE) {
            gate_q16 = Q16_ONE;
        }

        int32_t presence_q16 = 0;
        int32_t blend_q16 = Q16_ONE;
        bool pattern_path = false;
        bool fading_pattern = synth->pattern_on ||
                              synth->pattern_presence_q16.current != 0 ||
                              synth->pattern_presence_q16.remaining != 0u;
        if (fading_pattern) {
            presence_q16 = glide_next(&synth->pattern_presence_q16);
            blend_q16 = glide_next(&synth->pattern_blend_q16);
            if (presence_q16 < 0) {
                presence_q16 = 0;
            } else if (presence_q16 > Q16_ONE) {
                presence_q16 = Q16_ONE;
            }
            if (blend_q16 < 0) {
                blend_q16 = 0;
            } else if (blend_q16 > Q16_ONE) {
                blend_q16 = Q16_ONE;
            }
            pattern_path = synth->pattern_on || presence_q16 > 0;
            if (pattern_path) {
                bw_pattern_state_tick(&synth->pattern_cur);
                if (synth->pattern_has_prev) {
                    bw_pattern_state_tick(&synth->pattern_prev);
                }
            }
        }

        int32_t pattern_amp_q16 =
            (int32_t)synth->pattern_cur.params.amplitude_pct * Q16_ONE;
        int32_t pattern_effective_pct_q16 =
            (int32_t)(((int64_t)pattern_amp_q16 * (int64_t)master_q16) /
                      ((int64_t)BW_AMPLITUDE_MAX_PCT * Q16_ONE));
        if (pattern_effective_pct_q16 < 0) {
            pattern_effective_pct_q16 = 0;
        } else if (pattern_effective_pct_q16 > ceiling_q16) {
            pattern_effective_pct_q16 = ceiling_q16;
        }

        for (uint8_t voice = 0; voice < BW_SYNTH_VOICES; voice++) {
            bw_synth_voice_t *v = &synth->voices[voice];

            int32_t freq_q16 = glide_next(&v->freq_q16);
            v->phase += phase_increment(freq_q16);

            int32_t phase_deg_q16 = glide_next(&v->phase_q16);
            uint32_t effective_phase =
                v->phase + phase_offset_u32(phase_deg_q16);

            int32_t sine_weight = glide_next(&v->wave_q16[0]);
            int32_t triangle_weight = glide_next(&v->wave_q16[1]);
            int32_t pulse_weight = glide_next(&v->wave_q16[2]);

            int32_t wave_sample = bw_waveform_mix(effective_phase, sine_weight,
                                                  triangle_weight,
                                                  pulse_weight);

            int32_t amp_q16 = glide_next(&v->amp_q16);
            if (amp_q16 < 0) {
                amp_q16 = 0;
            } else if (amp_q16 > (int32_t)(BW_AMPLITUDE_MAX_PCT * Q16_ONE)) {
                amp_q16 = (int32_t)(BW_AMPLITUDE_MAX_PCT * Q16_ONE);
            }

            /* Safety ceiling applies after motor amplitude * master gain. */
            int32_t effective_pct_q16 =
                (int32_t)(((int64_t)amp_q16 * (int64_t)master_q16) /
                          ((int64_t)BW_AMPLITUDE_MAX_PCT * Q16_ONE));
            if (effective_pct_q16 < 0) {
                effective_pct_q16 = 0;
            } else if (effective_pct_q16 > ceiling_q16) {
                effective_pct_q16 = ceiling_q16;
            }

            int64_t scaled =
                scale_to_pcm(wave_sample, effective_pct_q16, gate_q16,
                             scale_denominator);

            if (pattern_path) {
                int32_t cur_sample =
                    bw_pattern_state_sample(&synth->pattern_cur, voice);
                int64_t pattern_wave = (int64_t)cur_sample;
                if (synth->pattern_has_prev) {
                    int32_t prev_sample =
                        bw_pattern_state_sample(&synth->pattern_prev, voice);
                    pattern_wave =
                        ((int64_t)prev_sample * (Q16_ONE - blend_q16) +
                         (int64_t)cur_sample * blend_q16) /
                        Q16_ONE;
                }
                int64_t pattern_scaled =
                    scale_to_pcm(pattern_wave, pattern_effective_pct_q16,
                                 gate_q16, scale_denominator);
                int64_t combined =
                    (scaled * (Q16_ONE - presence_q16) +
                     pattern_scaled * presence_q16);
                if (combined >= 0) {
                    combined = (combined + Q16_ONE / 2) / Q16_ONE;
                } else {
                    combined =
                        -(((-combined) + Q16_ONE / 2) / Q16_ONE);
                }
                if (combined > BW_SYNTH_PCM_MAX) {
                    combined = BW_SYNTH_PCM_MAX;
                } else if (combined < -BW_SYNTH_PCM_MAX) {
                    combined = -BW_SYNTH_PCM_MAX;
                }
                scaled = combined;
            }

            if (out[voice] != NULL) {
                out[voice][frame] = (int16_t)scaled;
            }
        }

        if (pattern_path) {
            bw_pattern_state_advance(&synth->pattern_cur);
            if (synth->pattern_has_prev) {
                bw_pattern_state_advance(&synth->pattern_prev);
            }
        }
        if (!synth->pattern_on && presence_q16 == 0) {
            synth->pattern_has_prev = false;
        }
    }
}

const bw_motor_params_t *bw_synth_motor_params(const bw_synth_t *synth,
                                               uint8_t voice)
{
    if (synth == NULL || voice >= BW_SYNTH_VOICES) {
        return NULL;
    }
    return &synth->voices[voice].params;
}

const bw_global_params_t *bw_synth_global_params(const bw_synth_t *synth)
{
    if (synth == NULL) {
        return NULL;
    }
    return &synth->global;
}
