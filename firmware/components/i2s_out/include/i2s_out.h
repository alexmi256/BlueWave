#ifndef BLUEWAVE_I2S_OUT_H
#define BLUEWAVE_I2S_OUT_H

/*
 * I2S output backend boundary (docs/02-architecture.md section 3,
 * docs/05-hardware.md section 3).
 * Compile stub only: the std_bringup and tdm8_16 profiles are implemented by
 * F1 and F4.
 */

#ifdef __cplusplus
extern "C" {
#endif

/* Scaffold placeholder; removed when F1/F4 land the backends. */
const char *bw_i2s_out_scaffold_id(void);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_I2S_OUT_H */
