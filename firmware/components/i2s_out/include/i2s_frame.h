#ifndef BLUEWAVE_I2S_FRAME_H
#define BLUEWAVE_I2S_FRAME_H

/*
 * Pure I2S frame geometry and sample packing shared by the compile-time
 * output profiles (docs/02-architecture.md section 3.3,
 * docs/05-hardware.md sections 2.2, 3.1 and 3.2).
 *
 * No ESP-IDF calls or heap allocation: host-testable. The ESP-IDF adapter
 * (i2s_out.c) owns channel initialisation and DMA writes; this module owns
 * the profile constants and the three-voice-buffer -> frame mapping seam used
 * by both std_bringup and tdm8_16.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "i2s_board.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Board-selected pins (i2s_board.h), port and engine rate shared by both
 * profiles: S3 WS/LRC GPIO4, BCLK GPIO5, DIN GPIO6 (docs/05-hardware.md
 * section 2.2), H2 SuperMini WS/LRC GPIO10, BCLK GPIO11, DIN GPIO12 (left
 * header, no flash/strap/USB/UART/LED conflict). */
#define BW_I2S_PORT_NUM 0
#define BW_I2S_GPIO_BCLK BW_BOARD_GPIO_BCLK
#define BW_I2S_GPIO_WS BW_BOARD_GPIO_WS
#define BW_I2S_GPIO_DOUT BW_BOARD_GPIO_DOUT
#define BW_I2S_SAMPLE_RATE_HZ 16000u
#define BW_I2S_DATA_BITS 16u
#define BW_I2S_SLOT_BITS 16u
#define BW_I2S_VOICES 3u

/* Compile-time profile names (firmware/README.md, docs/05 section 3). */
#define BW_I2S_STD_PROFILE_NAME "std_bringup"
#define BW_I2S_TDM_PROFILE_NAME "tdm8_16"

/*
 * std_bringup: standard Philips 2-slot, 16-bit, 16 kHz, mono-left data in
 * slot 0; motor 1 only (active_mask bit 0).
 */
#define BW_I2S_STD_TOTAL_SLOTS 2u
#define BW_I2S_STD_ACTIVE_MASK 0x01u
#define BW_I2S_STD_SLOT_MASK 0x01u
#define BW_I2S_STD_FRAME_BITS (BW_I2S_STD_TOTAL_SLOTS * BW_I2S_SLOT_BITS)
#define BW_I2S_STD_BCLK_HZ (BW_I2S_STD_FRAME_BITS * BW_I2S_SAMPLE_RATE_HZ)
#define BW_I2S_STD_WS_PULSE_BCLK (BW_I2S_STD_FRAME_BITS / 2u)

/*
 * tdm8_16: 8 slots x 16-bit PCM-short TDM, 16 kHz (128 BCLK/frame,
 * 2.048 MHz BCLK, 1-BCLK WS pulse). Slots 0-2 are enabled for motors 1-3
 * (active_mask 0x07); inactive slots 3-7 are forced to zero by the
 * transmitter. skip_mask stays false so the DMA stream contains only the
 * three active slot samples per frame and the hardware emits zero in the
 * disabled slot positions (ESP32-S3/ESP32-H2 TDM slot enable = 0).
 */
#define BW_I2S_TDM_TOTAL_SLOTS 8u
#define BW_I2S_TDM_ACTIVE_MASK 0x07u
#define BW_I2S_TDM_SLOT_MASK 0x07u
#define BW_I2S_TDM_FRAME_BITS (BW_I2S_TDM_TOTAL_SLOTS * BW_I2S_SLOT_BITS)
#define BW_I2S_TDM_BCLK_HZ (BW_I2S_TDM_FRAME_BITS * BW_I2S_SAMPLE_RATE_HZ)
#define BW_I2S_TDM_WS_PULSE_BCLK 1u

#define BW_I2S_MAX_SLOTS 8u
#define BW_I2S_MAX_DMA_SAMPLES_PER_FRAME 3u

typedef enum {
    BW_I2S_PROFILE_STD_BRINGUP = 0,
    BW_I2S_PROFILE_TDM8_16 = 1
} bw_i2s_profile_t;

typedef struct {
    const char *name;
    const char *format;
    uint32_t sample_rate_hz;
    uint32_t data_bits;
    uint32_t slot_bits;
    uint32_t total_slots;
    uint32_t active_mask; /* motor/slot mask reported in DeviceInfo/Status */
    uint32_t slot_mask;   /* bits enabled on the wire / in the I2S slot cfg */
    uint32_t frame_bits;  /* total slots * slot bits */
    uint32_t bclk_hz;     /* frame_bits * sample_rate_hz */
    uint32_t ws_pulse_bclk;
    uint32_t dma_samples_per_frame; /* active slot samples per DMA frame */
    bool skip_mask; /* false: DMA holds only active slots; hardware zeroes rest */
} bw_i2s_profile_info_t;

/* Return the fixed profile table entry, or NULL for an unknown profile. */
const bw_i2s_profile_info_t *bw_i2s_profile_info(bw_i2s_profile_t profile);
uint32_t bw_i2s_profile_active_mask(bw_i2s_profile_t profile);

/*
 * Map one rendered frame of the shared three-voice synth seam into the
 * logical slot frame: out_slots[0..total_slots-1]. Active slots 0..2 carry
 * voice samples for motors 1..3 (std_bringup uses slot 0 / voice 0 only);
 * inactive slots (including TDM slots 3-7) are exact zero. Returns false for
 * an unknown profile, NULL output, or too-small output capacity.
 */
bool bw_i2s_pack_logical_frame(bw_i2s_profile_t profile,
                               int16_t *const voices[BW_I2S_VOICES],
                               size_t frame_index, int16_t *out_slots,
                               size_t out_slots_cap);

/*
 * Pack `frames` rendered frames of the shared three-voice synth seam into
 * the interleaved DMA TX stream for the selected profile. Only enabled slots
 * appear in the DMA stream (std_bringup: 1 sample/frame = voice 0;
 * tdm8_16: 3 samples/frame = voices 0,1,2) because skip_mask is false and
 * the ESP-IDF driver sizes its active-slot DMA buffer from the slot mask.
 * Inactive TDM slots 3-7 are transmitted as zero by the hardware. A NULL
 * voice buffer contributes zero samples. Returns false for unknown profile,
 * NULL output/length pointer, or insufficient output capacity.
 */
bool bw_i2s_pack_dma(bw_i2s_profile_t profile,
                     int16_t *const voices[BW_I2S_VOICES], size_t frames,
                     int16_t *out_samples, size_t out_samples_cap,
                     size_t *out_samples_len);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_I2S_FRAME_H */
