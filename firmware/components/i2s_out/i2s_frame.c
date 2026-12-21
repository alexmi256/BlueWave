#include "i2s_frame.h"

/* Frame arithmetic pinned against docs/05-hardware.md sections 3.1-3.2. */
_Static_assert(BW_I2S_SAMPLE_RATE_HZ == 16000u,
               "both output profiles run at 16 kHz");
_Static_assert(BW_I2S_DATA_BITS == 16u && BW_I2S_SLOT_BITS == 16u,
               "both output profiles use 16-bit data and slots");
_Static_assert(BW_I2S_STD_TOTAL_SLOTS == 2u &&
                   BW_I2S_STD_FRAME_BITS == 32u &&
                   BW_I2S_STD_BCLK_HZ == 512000u,
               "std_bringup is a 2 x 16-bit frame at 512 kHz BCLK");
_Static_assert(BW_I2S_TDM_TOTAL_SLOTS == 8u &&
                   BW_I2S_TDM_FRAME_BITS == 128u &&
                   BW_I2S_TDM_BCLK_HZ == 2048000u,
               "tdm8_16 is 8 x 16-bit = 128 BCLK/frame at 2.048 MHz");
_Static_assert(BW_I2S_TDM_WS_PULSE_BCLK == 1u,
               "MAX98357A TDM needs the 1-BCLK PCM-short frame sync");
_Static_assert(BW_I2S_TDM_ACTIVE_MASK == 0x07u,
               "tdm8_16 fits motors 1-3 on slots 0-2");
_Static_assert(BW_I2S_STD_ACTIVE_MASK == 0x01u,
               "std_bringup fits motor 1 only");
_Static_assert(BW_I2S_MAX_SLOTS == 8u,
               "logical slot view covers the full TDM frame");
_Static_assert(BW_I2S_GPIO_BCLK != BW_I2S_GPIO_WS &&
                   BW_I2S_GPIO_BCLK != BW_I2S_GPIO_DOUT &&
                   BW_I2S_GPIO_WS != BW_I2S_GPIO_DOUT,
               "BCLK, WS and DOUT must use distinct GPIOs");
_Static_assert(BW_I2S_GPIO_WS < BW_I2S_GPIO_BCLK &&
                   BW_I2S_GPIO_BCLK < BW_I2S_GPIO_DOUT,
               "consecutive header pins must follow MAX98357A LRC/BCLK/DIN order");
_Static_assert(BW_I2S_GPIO_WS < BW_I2S_GPIO_BCLK &&
                   BW_I2S_GPIO_BCLK < BW_I2S_GPIO_DOUT,
               "consecutive header pins must follow MAX98357A LRC, BCLK, DIN order");

static const bw_i2s_profile_info_t k_profiles[] = {
    {
        .name = BW_I2S_STD_PROFILE_NAME,
        .format = "philips-2slot-16bit-mono-left",
        .sample_rate_hz = BW_I2S_SAMPLE_RATE_HZ,
        .data_bits = BW_I2S_DATA_BITS,
        .slot_bits = BW_I2S_SLOT_BITS,
        .total_slots = BW_I2S_STD_TOTAL_SLOTS,
        .active_mask = BW_I2S_STD_ACTIVE_MASK,
        .slot_mask = BW_I2S_STD_SLOT_MASK,
        .frame_bits = BW_I2S_STD_FRAME_BITS,
        .bclk_hz = BW_I2S_STD_BCLK_HZ,
        .ws_pulse_bclk = BW_I2S_STD_WS_PULSE_BCLK,
        .dma_samples_per_frame = 1u,
        .skip_mask = false,
    },
    {
        .name = BW_I2S_TDM_PROFILE_NAME,
        .format = "tdm8x16-pcm-short-slots0-2",
        .sample_rate_hz = BW_I2S_SAMPLE_RATE_HZ,
        .data_bits = BW_I2S_DATA_BITS,
        .slot_bits = BW_I2S_SLOT_BITS,
        .total_slots = BW_I2S_TDM_TOTAL_SLOTS,
        .active_mask = BW_I2S_TDM_ACTIVE_MASK,
        .slot_mask = BW_I2S_TDM_SLOT_MASK,
        .frame_bits = BW_I2S_TDM_FRAME_BITS,
        .bclk_hz = BW_I2S_TDM_BCLK_HZ,
        .ws_pulse_bclk = BW_I2S_TDM_WS_PULSE_BCLK,
        .dma_samples_per_frame = 3u,
        .skip_mask = false,
    },
};

const bw_i2s_profile_info_t *bw_i2s_profile_info(bw_i2s_profile_t profile)
{
    switch (profile) {
    case BW_I2S_PROFILE_STD_BRINGUP:
        return &k_profiles[0];
    case BW_I2S_PROFILE_TDM8_16:
        return &k_profiles[1];
    default:
        return NULL;
    }
}

uint32_t bw_i2s_profile_active_mask(bw_i2s_profile_t profile)
{
    const bw_i2s_profile_info_t *info = bw_i2s_profile_info(profile);
    return info != NULL ? info->active_mask : 0u;
}

static int16_t voice_sample(int16_t *const voices[BW_I2S_VOICES], uint32_t slot,
                            size_t frame_index)
{
    if (voices == NULL || slot >= BW_I2S_VOICES || voices[slot] == NULL) {
        return 0;
    }
    return voices[slot][frame_index];
}

bool bw_i2s_pack_logical_frame(bw_i2s_profile_t profile,
                               int16_t *const voices[BW_I2S_VOICES],
                               size_t frame_index, int16_t *out_slots,
                               size_t out_slots_cap)
{
    const bw_i2s_profile_info_t *info = bw_i2s_profile_info(profile);
    if (info == NULL || out_slots == NULL ||
        out_slots_cap < (size_t)info->total_slots) {
        return false;
    }
    for (uint32_t slot = 0u; slot < info->total_slots; slot++) {
        bool active = (info->active_mask & (1u << slot)) != 0u;
        out_slots[slot] = active ? voice_sample(voices, slot, frame_index) : 0;
    }
    return true;
}

bool bw_i2s_pack_dma(bw_i2s_profile_t profile,
                     int16_t *const voices[BW_I2S_VOICES], size_t frames,
                     int16_t *out_samples, size_t out_samples_cap,
                     size_t *out_samples_len)
{
    if (out_samples_len != NULL) {
        *out_samples_len = 0u;
    }
    const bw_i2s_profile_info_t *info = bw_i2s_profile_info(profile);
    if (info == NULL || out_samples_len == NULL ||
        info->dma_samples_per_frame == 0u) {
        return false;
    }
    if (frames != 0u && out_samples == NULL) {
        return false;
    }
    if (frames > SIZE_MAX / (size_t)info->dma_samples_per_frame) {
        return false;
    }
    size_t needed = frames * (size_t)info->dma_samples_per_frame;
    if (needed > out_samples_cap) {
        return false;
    }

    size_t pos = 0u;
    for (size_t frame = 0u; frame < frames; frame++) {
        for (uint32_t slot = 0u; slot < info->total_slots; slot++) {
            bool active = (info->slot_mask & (1u << slot)) != 0u;
            if (!active) {
                continue;
            }
            if (pos >= needed) {
                return false;
            }
            out_samples[pos++] = voice_sample(voices, slot, frame);
        }
    }
    /* The slot mask must produce exactly the documented active-slot count. */
    if (pos != needed) {
        return false;
    }
    *out_samples_len = pos;
    return true;
}
