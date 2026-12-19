#ifndef BLUEWAVE_BRINGUP_SYNTH_H
#define BLUEWAVE_BRINGUP_SYNTH_H

#include <stddef.h>
#include <stdint.h>

/* Minimal F1 single-motor sine oscillator with faded start/stop and sweep. */
typedef struct {
    uint32_t phase;
    int64_t phase_inc_q16;
    int64_t phase_inc_target_q16;
    int64_t phase_inc_step_q16;
    int64_t env_q31;
    int64_t env_step_q31;
    int64_t env_target_q31;
    uint32_t state;
    uint32_t state_samples_remaining;
    uint32_t sweep_index;
    uint32_t ramp_samples;
    uint32_t dwell_samples;
    uint32_t gap_samples;
} bw_bringup_synth_t;

void bw_bringup_synth_init(bw_bringup_synth_t *synth);

/* Render num_samples mono 16-bit samples. Caller provides the buffer. */
void bw_bringup_synth_render(bw_bringup_synth_t *synth, int16_t *out,
                             size_t num_samples);

#endif /* BLUEWAVE_BRINGUP_SYNTH_H */
