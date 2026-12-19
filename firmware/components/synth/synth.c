#include "synth.h"

/* Fixed-point base: Q16 for glides, 2^32 = one cycle for phase. */
#define Q16_ONE 65536

/*
 * Static waveform tables, 256 entries over one cycle (phase top 8 bits).
 * Values are signed 16-bit full scale +/-32767 using the phase convention
 * 0 deg = 0, 90 deg = +32767. Pulse is the 50 % square derived directly from
 * the top phase bit (Q5 in docs/protocol.md).
 */
static const int16_t SINE_TABLE[256] = {
         0,    804,   1608,   2410,   3212,   4011,   4808,   5602,   6393,   7179,   7962,   8739,
      9512,  10278,  11039,  11793,  12539,  13279,  14010,  14732,  15446,  16151,  16846,  17530,
     18204,  18868,  19519,  20159,  20787,  21403,  22005,  22594,  23170,  23731,  24279,  24811,
     25329,  25832,  26319,  26790,  27245,  27683,  28105,  28510,  28898,  29268,  29621,  29956,
     30273,  30571,  30852,  31113,  31356,  31580,  31785,  31971,  32137,  32285,  32412,  32521,
     32609,  32678,  32728,  32757,  32767,  32757,  32728,  32678,  32609,  32521,  32412,  32285,
     32137,  31971,  31785,  31580,  31356,  31113,  30852,  30571,  30273,  29956,  29621,  29268,
     28898,  28510,  28105,  27683,  27245,  26790,  26319,  25832,  25329,  24811,  24279,  23731,
     23170,  22594,  22005,  21403,  20787,  20159,  19519,  18868,  18204,  17530,  16846,  16151,
     15446,  14732,  14010,  13279,  12539,  11793,  11039,  10278,   9512,   8739,   7962,   7179,
      6393,   5602,   4808,   4011,   3212,   2410,   1608,    804,      0,   -804,  -1608,  -2410,
     -3212,  -4011,  -4808,  -5602,  -6393,  -7179,  -7962,  -8739,  -9512, -10278, -11039, -11793,
    -12539, -13279, -14010, -14732, -15446, -16151, -16846, -17530, -18204, -18868, -19519, -20159,
    -20787, -21403, -22005, -22594, -23170, -23731, -24279, -24811, -25329, -25832, -26319, -26790,
    -27245, -27683, -28105, -28510, -28898, -29268, -29621, -29956, -30273, -30571, -30852, -31113,
    -31356, -31580, -31785, -31971, -32137, -32285, -32412, -32521, -32609, -32678, -32728, -32757,
    -32767, -32757, -32728, -32678, -32609, -32521, -32412, -32285, -32137, -31971, -31785, -31580,
    -31356, -31113, -30852, -30571, -30273, -29956, -29621, -29268, -28898, -28510, -28105, -27683,
    -27245, -26790, -26319, -25832, -25329, -24811, -24279, -23731, -23170, -22594, -22005, -21403,
    -20787, -20159, -19519, -18868, -18204, -17530, -16846, -16151, -15446, -14732, -14010, -13279,
    -12539, -11793, -11039, -10278,  -9512,  -8739,  -7962,  -7179,  -6393,  -5602,  -4808,  -4011,
     -3212,  -2410,  -1608,   -804,
};

static const int16_t TRIANGLE_TABLE[256] = {
         0,    512,   1024,   1536,   2048,   2560,   3072,   3584,   4096,   4608,   5120,   5632,
      6144,   6656,   7168,   7680,   8192,   8704,   9216,   9728,  10240,  10752,  11264,  11776,
     12288,  12800,  13312,  13824,  14336,  14848,  15360,  15872,  16384,  16895,  17407,  17919,
     18431,  18943,  19455,  19967,  20479,  20991,  21503,  22015,  22527,  23039,  23551,  24063,
     24575,  25087,  25599,  26111,  26623,  27135,  27647,  28159,  28671,  29183,  29695,  30207,
     30719,  31231,  31743,  32255,  32767,  32255,  31743,  31231,  30719,  30207,  29695,  29183,
     28671,  28159,  27647,  27135,  26623,  26111,  25599,  25087,  24575,  24063,  23551,  23039,
     22527,  22015,  21503,  20991,  20479,  19967,  19455,  18943,  18431,  17919,  17407,  16895,
     16384,  15872,  15360,  14848,  14336,  13824,  13312,  12800,  12288,  11776,  11264,  10752,
     10240,   9728,   9216,   8704,   8192,   7680,   7168,   6656,   6144,   5632,   5120,   4608,
      4096,   3584,   3072,   2560,   2048,   1536,   1024,    512,      0,   -512,  -1024,  -1536,
     -2048,  -2560,  -3072,  -3584,  -4096,  -4608,  -5120,  -5632,  -6144,  -6656,  -7168,  -7680,
     -8192,  -8704,  -9216,  -9728, -10240, -10752, -11264, -11776, -12288, -12800, -13312, -13824,
    -14336, -14848, -15360, -15872, -16384, -16895, -17407, -17919, -18431, -18943, -19455, -19967,
    -20479, -20991, -21503, -22015, -22527, -23039, -23551, -24063, -24575, -25087, -25599, -26111,
    -26623, -27135, -27647, -28159, -28671, -29183, -29695, -30207, -30719, -31231, -31743, -32255,
    -32767, -32255, -31743, -31231, -30719, -30207, -29695, -29183, -28671, -28159, -27647, -27135,
    -26623, -26111, -25599, -25087, -24575, -24063, -23551, -23039, -22527, -22015, -21503, -20991,
    -20479, -19967, -19455, -18943, -18431, -17919, -17407, -16895, -16384, -15872, -15360, -14848,
    -14336, -13824, -13312, -12800, -12288, -11776, -11264, -10752, -10240,  -9728,  -9216,  -8704,
     -8192,  -7680,  -7168,  -6656,  -6144,  -5632,  -5120,  -4608,  -4096,  -3584,  -3072,  -2560,
     -2048,  -1536,  -1024,   -512,
};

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

static int32_t table_lookup(const int16_t *table, uint32_t phase)
{
    uint32_t index = phase >> 24;
    int32_t fraction = (int32_t)((phase >> 16) & 0xFFu);
    int32_t current = table[index];
    int32_t next = table[(index + 1u) & 0xFFu];
    return current + ((next - current) * fraction) / 256;
}

static int32_t mix_waveforms(uint32_t phase, int32_t sine_weight,
                             int32_t triangle_weight, int32_t pulse_weight)
{
    int32_t sine = table_lookup(SINE_TABLE, phase);
    int32_t triangle = table_lookup(TRIANGLE_TABLE, phase);
    int32_t pulse = ((phase & 0x80000000u) != 0u) ? -BW_SYNTH_PCM_MAX
                                                 : BW_SYNTH_PCM_MAX;

    int64_t mixed = (int64_t)sine_weight * sine +
                    (int64_t)triangle_weight * triangle +
                    (int64_t)pulse_weight * pulse;
    int64_t sample = mixed / Q16_ONE;

    if (sample > BW_SYNTH_PCM_MAX) {
        sample = BW_SYNTH_PCM_MAX;
    } else if (sample < -BW_SYNTH_PCM_MAX) {
        sample = -BW_SYNTH_PCM_MAX;
    }
    return (int32_t)sample;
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

            int32_t wave_sample = mix_waveforms(effective_phase, sine_weight,
                                                triangle_weight, pulse_weight);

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
                (int64_t)wave_sample * (int64_t)effective_pct_q16 *
                (int64_t)gate_q16;
            if (scaled >= 0) {
                scaled = (scaled + scale_denominator / 2) / scale_denominator;
            } else {
                scaled =
                    -(((-scaled) + scale_denominator / 2) / scale_denominator);
            }
            if (scaled > BW_SYNTH_PCM_MAX) {
                scaled = BW_SYNTH_PCM_MAX;
            } else if (scaled < -BW_SYNTH_PCM_MAX) {
                scaled = -BW_SYNTH_PCM_MAX;
            }

            if (out[voice] != NULL) {
                out[voice][frame] = (int16_t)scaled;
            }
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
