#include "bringup_synth.h"

#include "bringup_config.h"

_Static_assert(BW_BRINGUP_SAMPLE_RATE_HZ == 16000,
               "std_bringup profile is fixed at 16 kHz");
_Static_assert(BW_BRINGUP_BIT_WIDTH == 16,
               "std_bringup profile is fixed at 16-bit");
_Static_assert(BW_BRINGUP_START_FREQ_HZ >= 20 &&
                   BW_BRINGUP_START_FREQ_HZ <= 1000,
               "start frequency must stay within 20-1000 Hz");
_Static_assert(BW_BRINGUP_AMPLITUDE_PCT > 0 &&
                   BW_BRINGUP_AMPLITUDE_PCT <= 10,
               "bring-up amplitude must be conservative (<= 10 % FS)");
_Static_assert(BW_BRINGUP_RAMP_MS >= 100,
               "fade/glide ramp must be >= 100 ms");
_Static_assert(BW_BRINGUP_SWEEP_DWELL_MS > 0,
               "sweep dwell must be > 0 ms");

/* 256-entry full-scale sine table, indexed by the top 8 bits of phase. */
static const int16_t k_sine_table[256] = {
         0,    804,   1608,   2410,   3212,   4011,   4808,   5602,
      6393,   7179,   7962,   8739,   9512,  10278,  11039,  11793,
     12539,  13279,  14010,  14732,  15446,  16151,  16846,  17530,
     18204,  18868,  19519,  20159,  20787,  21403,  22005,  22594,
     23170,  23731,  24279,  24811,  25329,  25832,  26319,  26790,
     27245,  27683,  28105,  28510,  28898,  29268,  29621,  29956,
     30273,  30571,  30852,  31113,  31356,  31580,  31785,  31971,
     32137,  32285,  32412,  32521,  32609,  32678,  32728,  32757,
     32767,  32757,  32728,  32678,  32609,  32521,  32412,  32285,
     32137,  31971,  31785,  31580,  31356,  31113,  30852,  30571,
     30273,  29956,  29621,  29268,  28898,  28510,  28105,  27683,
     27245,  26790,  26319,  25832,  25329,  24811,  24279,  23731,
     23170,  22594,  22005,  21403,  20787,  20159,  19519,  18868,
     18204,  17530,  16846,  16151,  15446,  14732,  14010,  13279,
     12539,  11793,  11039,  10278,   9512,   8739,   7962,   7179,
      6393,   5602,   4808,   4011,   3212,   2410,   1608,    804,
         0,   -804,  -1608,  -2410,  -3212,  -4011,  -4808,  -5602,
     -6393,  -7179,  -7962,  -8739,  -9512, -10278, -11039, -11793,
    -12539, -13279, -14010, -14732, -15446, -16151, -16846, -17530,
    -18204, -18868, -19519, -20159, -20787, -21403, -22005, -22594,
    -23170, -23731, -24279, -24811, -25329, -25832, -26319, -26790,
    -27245, -27683, -28105, -28510, -28898, -29268, -29621, -29956,
    -30273, -30571, -30852, -31113, -31356, -31580, -31785, -31971,
    -32137, -32285, -32412, -32521, -32609, -32678, -32728, -32757,
    -32767, -32757, -32728, -32678, -32609, -32521, -32412, -32285,
    -32137, -31971, -31785, -31580, -31356, -31113, -30852, -30571,
    -30273, -29956, -29621, -29268, -28898, -28510, -28105, -27683,
    -27245, -26790, -26319, -25832, -25329, -24811, -24279, -23731,
    -23170, -22594, -22005, -21403, -20787, -20159, -19519, -18868,
    -18204, -17530, -16846, -16151, -15446, -14732, -14010, -13279,
    -12539, -11793, -11039, -10278,  -9512,  -8739,  -7962,  -7179,
     -6393,  -5602,  -4808,  -4011,  -3212,  -2410,  -1608,   -804,
};

static const uint32_t k_sweep_freqs_hz[] = BW_BRINGUP_SWEEP_FREQS_HZ;

#define BW_SWEEP_COUNT (sizeof(k_sweep_freqs_hz) / sizeof(k_sweep_freqs_hz[0]))

_Static_assert(sizeof(k_sweep_freqs_hz) / sizeof(k_sweep_freqs_hz[0]) > 0,
               "sweep list must not be empty");

enum {
    BW_STATE_FADE_IN = 0,
    BW_STATE_DWELL,
    BW_STATE_GLIDE,
    BW_STATE_FADE_OUT,
    BW_STATE_GAP,
};

static int64_t freq_to_phase_inc_q16(uint32_t freq_hz)
{
    /* Enforce the 20-1000 Hz drive range for every sweep/start entry. */
    if (freq_hz < 20u) {
        freq_hz = 20u;
    } else if (freq_hz > 1000u) {
        freq_hz = 1000u;
    }
    return (int64_t)((((uint64_t)freq_hz) << 48) /
                     (uint64_t)BW_BRINGUP_SAMPLE_RATE_HZ);
}

static uint32_t ms_to_samples(uint32_t ms)
{
    return (uint32_t)(((uint64_t)BW_BRINGUP_SAMPLE_RATE_HZ * ms) / 1000u);
}

static int64_t amplitude_q31(void)
{
    return ((int64_t)INT32_MAX * BW_BRINGUP_AMPLITUDE_PCT) / 100;
}

static void start_fade_in(bw_bringup_synth_t *s)
{
    uint32_t ramp = s->ramp_samples;
    s->sweep_index = 0;
    s->phase_inc_q16 = freq_to_phase_inc_q16(k_sweep_freqs_hz[0]);
    s->phase_inc_target_q16 = s->phase_inc_q16;
    s->phase_inc_step_q16 = 0;
    s->env_q31 = 0;
    s->env_target_q31 = amplitude_q31();
    s->env_step_q31 = (s->env_target_q31 + (int64_t)(ramp / 2u)) / (int64_t)ramp;
    s->state = BW_STATE_FADE_IN;
    s->state_samples_remaining = ramp;
}

static void start_dwell(bw_bringup_synth_t *s)
{
    s->state = BW_STATE_DWELL;
    s->state_samples_remaining = s->dwell_samples;
}

static void start_fade_out(bw_bringup_synth_t *s)
{
    uint32_t ramp = s->ramp_samples;
    s->env_step_q31 = (s->env_q31 + (int64_t)(ramp / 2u)) / (int64_t)ramp;
    s->env_target_q31 = 0;
    s->phase_inc_step_q16 = 0;
    s->state = BW_STATE_FADE_OUT;
    s->state_samples_remaining = ramp;
}

void bw_bringup_synth_init(bw_bringup_synth_t *s)
{
    s->phase = 0;
    s->ramp_samples = ms_to_samples(BW_BRINGUP_RAMP_MS);
    s->dwell_samples = ms_to_samples(BW_BRINGUP_SWEEP_DWELL_MS);
    s->gap_samples = ms_to_samples(BW_BRINGUP_SWEEP_GAP_MS);
    start_fade_in(s);
}

void bw_bringup_synth_render(bw_bringup_synth_t *s, int16_t *out,
                             size_t num_samples)
{
    for (size_t n = 0; n < num_samples; n++) {
        switch (s->state) {
        case BW_STATE_FADE_IN:
            s->env_q31 += s->env_step_q31;
            if (--s->state_samples_remaining == 0u) {
                s->env_q31 = s->env_target_q31;
                start_dwell(s);
            }
            break;

        case BW_STATE_DWELL:
            if (--s->state_samples_remaining == 0u) {
                if (s->sweep_index + 1u < BW_SWEEP_COUNT) {
                    s->sweep_index++;
                    s->phase_inc_target_q16 =
                        freq_to_phase_inc_q16(k_sweep_freqs_hz[s->sweep_index]);
                    s->phase_inc_step_q16 =
                        (s->phase_inc_target_q16 - s->phase_inc_q16) /
                        (int64_t)s->ramp_samples;
                    s->state = BW_STATE_GLIDE;
                    s->state_samples_remaining = s->ramp_samples;
                } else {
                    start_fade_out(s);
                }
            }
            break;

        case BW_STATE_GLIDE:
            s->phase_inc_q16 += s->phase_inc_step_q16;
            if (--s->state_samples_remaining == 0u) {
                s->phase_inc_q16 = s->phase_inc_target_q16;
                start_dwell(s);
            }
            break;

        case BW_STATE_FADE_OUT:
            s->env_q31 -= s->env_step_q31;
            if (--s->state_samples_remaining == 0u) {
                s->env_q31 = 0;
                if (s->gap_samples == 0u) {
                    start_fade_in(s);
                } else {
                    s->state = BW_STATE_GAP;
                    s->state_samples_remaining = s->gap_samples;
                }
            }
            break;

        case BW_STATE_GAP:
            if (--s->state_samples_remaining == 0u) {
                start_fade_in(s);
            }
            break;

        default:
            break;
        }

        if (s->env_q31 <= 0) {
            out[n] = 0;
        } else {
            uint32_t index = s->phase >> 24;
            int32_t sine = k_sine_table[index];
            out[n] = (int16_t)(((int64_t)sine * s->env_q31) >> 31);
        }
        s->phase += (uint32_t)(s->phase_inc_q16 >> 16);
    }
}
