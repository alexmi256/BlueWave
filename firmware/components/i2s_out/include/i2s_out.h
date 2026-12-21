#ifndef BLUEWAVE_I2S_OUT_H
#define BLUEWAVE_I2S_OUT_H

/*
 * I2S output backend boundary (docs/02-architecture.md section 3,
 * docs/05-hardware.md section 3).
 *
 * One compile-time profile is selected for the whole build via the CMake
 * cache variable BW_I2S_PROFILE, and one board pin set via BW_BOARD
 * (s3 = WS/LRC GPIO4, BCLK GPIO5, DIN GPIO6; h2 = WS/LRC GPIO10,
 * BCLK GPIO11, DIN GPIO12; see i2s_board.h):
 *   - std_bringup (default): standard Philips 2-slot 16-bit, mono-left on
 *     the board's BCLK/WS/DOUT pins, active_mask 0x01 (motor 1 only);
 *   - tdm8_16: ESP-IDF TDM TX master, 8 x 16-bit slots, 16 kHz, PCM-short
 *     1-BCLK WS pulse, slots 0-2 active (active_mask 0x07), slots 3-7 zero.
 *
 * The render path always hands the same three synth voice buffers to
 * bw_i2s_out_write(); profile-specific slot mapping and DMA frame packing
 * stay inside the backend (i2s_frame.c).
 */

#include <stddef.h>
#include <stdint.h>

#include "driver/i2s_std.h"
#include "esp_err.h"
#include "i2s_frame.h"

#ifdef __cplusplus
extern "C" {
#endif

#if defined(BW_I2S_CFG_TDM8_16)
#define BW_I2S_COMPILED_PROFILE BW_I2S_PROFILE_TDM8_16
#define BW_I2S_COMPILED_PROFILE_NAME BW_I2S_TDM_PROFILE_NAME
#define BW_I2S_COMPILED_ACTIVE_MASK BW_I2S_TDM_ACTIVE_MASK
#elif defined(BW_I2S_CFG_STD_BRINGUP)
#define BW_I2S_COMPILED_PROFILE BW_I2S_PROFILE_STD_BRINGUP
#define BW_I2S_COMPILED_PROFILE_NAME BW_I2S_STD_PROFILE_NAME
#define BW_I2S_COMPILED_ACTIVE_MASK BW_I2S_STD_ACTIVE_MASK
#else
#error "BW_I2S_PROFILE must select std_bringup or tdm8_16"
#endif

/* Largest render block the adapter will pack in its static DMA scratch. */
#define BW_I2S_WRITE_MAX_FRAMES 1024u

const bw_i2s_profile_info_t *bw_i2s_out_profile(void);

/*
 * Allocate and initialise I2S port 0 as master TX in the compiled profile,
 * then enable the channel. DMA uses auto_clear so a stalled render task
 * outputs silence. No MCLK pin is configured (MAX98357A does not need one).
 */
esp_err_t bw_i2s_out_init(i2s_chan_handle_t *tx_handle_out);

/*
 * Pack and write `frames` of the shared three-voice synth buffers to the
 * compiled profile's I2S stream. Blocks on the DMA write only; no heap
 * allocation and no logging in the render path.
 */
esp_err_t bw_i2s_out_write(i2s_chan_handle_t tx_handle,
                           int16_t *const voices[BW_I2S_VOICES],
                           size_t frames);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_I2S_OUT_H */
