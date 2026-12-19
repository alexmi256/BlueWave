#ifndef BLUEWAVE_BRINGUP_CONFIG_H
#define BLUEWAVE_BRINGUP_CONFIG_H

/*
 * F1 single-motor bring-up constants (issue #12).
 *
 * These are the only knobs needed for the #10 temperature runs and the #28
 * sand spike: edit the frequency/sweep constants below, rebuild and flash;
 * the renderer and I2S backend need no structural changes.
 *
 * Hardware references:
 *  - Pin map: docs/05-hardware.md section 2.2 (BCLK GPIO4, WS/LRC GPIO5,
 *    DIN GPIO6; no MCLK).
 *  - Format: docs/05-hardware.md section 3.2 (std_bringup: standard Philips
 *    2-slot, 16 kHz, 16-bit, mono data in the left slot).
 *  - Amplitude/ramp: docs/05-hardware.md sections 4.1 and 4.7 (provisional
 *    <= 10 % digital full scale until H5 temperature checks; ramp >= 100 ms).
 *
 * F2 will move the shared safety limits into one firmware limits header;
 * until then these stay local to firmware/main/.
 */

#define BW_BRINGUP_PROFILE_NAME "std_bringup"

#define BW_BRINGUP_I2S_PORT_NUM     0
#define BW_BRINGUP_GPIO_BCLK        4
#define BW_BRINGUP_GPIO_WS          5
#define BW_BRINGUP_GPIO_DOUT        6

#define BW_BRINGUP_SAMPLE_RATE_HZ   16000
#define BW_BRINGUP_BIT_WIDTH        16

/* Fitted slots reported in DeviceInfo/Status: std_bringup drives motor 1 on
 * the left slot only (bit 0); tdm8_16 (F4) will report 0x07. */
#define BW_BRINGUP_ACTIVE_MASK      0x01u

/* Start frequency (Hz); must stay within the 20-1000 Hz drive range. */
#define BW_BRINGUP_START_FREQ_HZ    65

/*
 * Conservative start amplitude in percent of digital full scale (signed
 * 16-bit). Keep <= 10 % until H5 records temperature checks with margin.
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
