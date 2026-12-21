#ifndef BLUEWAVE_BRINGUP_CONFIG_H
#define BLUEWAVE_BRINGUP_CONFIG_H

#include "i2s_frame.h"

/*
 * F1 single-motor bring-up constants (issue #12).
 *
 * These are the only knobs needed for the #10 temperature runs and the #28
 * sand spike: edit the frequency/sweep constants below, rebuild and flash;
 * the renderer and I2S backend need no structural changes.
 *
 * Hardware references:
 *  - Pin map: board-selected in i2s_board.h (S3 WS/LRC GPIO4, BCLK GPIO5,
 *    DIN GPIO6 per docs/05-hardware.md section 2.2; H2 SuperMini WS/LRC
 *    GPIO10, BCLK GPIO11, DIN GPIO12 per firmware/README.md; no MCLK).
 *  - Format: docs/05-hardware.md section 3.2 (std_bringup: standard Philips
 *    2-slot, 16 kHz, 16-bit, mono data in the left slot).
 *  - Amplitude/ramp: docs/05-hardware.md sections 4.1 and 4.7 (conservative
 *    <= 10 % bring-up start; H5 production limits in 4.1; ramp >= 100 ms).
 *
 * Pin, rate and frame constants live once in i2s_frame.h and are shared by
 * the std_bringup and tdm8_16 output profiles.
 */

#define BW_BRINGUP_PROFILE_NAME     BW_I2S_STD_PROFILE_NAME

#define BW_BRINGUP_I2S_PORT_NUM     BW_I2S_PORT_NUM
#define BW_BRINGUP_GPIO_BCLK        BW_I2S_GPIO_BCLK
#define BW_BRINGUP_GPIO_WS          BW_I2S_GPIO_WS
#define BW_BRINGUP_GPIO_DOUT        BW_I2S_GPIO_DOUT

#define BW_BRINGUP_SAMPLE_RATE_HZ   BW_I2S_SAMPLE_RATE_HZ
#define BW_BRINGUP_BIT_WIDTH        BW_I2S_DATA_BITS

/* Fitted slots reported in DeviceInfo/Status: std_bringup drives motor 1 on
 * the left slot only (bit 0); the compile-time tdm8_16 profile reports 0x07. */
#define BW_BRINGUP_ACTIVE_MASK      BW_I2S_STD_ACTIVE_MASK

/* Start frequency (Hz); must stay within the 20-1000 Hz drive range. */
#define BW_BRINGUP_START_FREQ_HZ    65

/*
 * Conservative bring-up start amplitude in percent of digital full scale
 * (signed 16-bit). Keep <= 10 % for first power-on; production firmware
 * enforces the H5 per-motor continuous limits (docs/05 section 4.1).
 */
#define BW_BRINGUP_AMPLITUDE_PCT    8

/* Linear fade-in, frequency glide and fade-out time (issue requires >= 100 ms). */
#define BW_BRINGUP_RAMP_MS          250

/*
 * Sweep list in Hz (slow sweep through a short list, all within 20-1000 Hz);
 * the first entry is the start frequency (BW_BRINGUP_START_FREQ_HZ). #10 and
 * the #28 spike can change this list, the dwell, or the gap here. A gap of 0
 * gives a continuous sweep.
 */
#define BW_BRINGUP_SWEEP_FREQS_HZ   { BW_BRINGUP_START_FREQ_HZ, 100, 150, 250, 400, 650 }
#define BW_BRINGUP_SWEEP_DWELL_MS   1500
#define BW_BRINGUP_SWEEP_GAP_MS     1000

#endif /* BLUEWAVE_BRINGUP_CONFIG_H */
