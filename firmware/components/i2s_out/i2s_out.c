#include "i2s_out.h"

#include <inttypes.h>

#include "driver/i2s_tdm.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"

static const char *TAG = "bw.i2s";

/* Fixed render-path scratch: no allocation on the audio task. */
static int16_t s_dma_buf[BW_I2S_WRITE_MAX_FRAMES *
                         BW_I2S_MAX_DMA_SAMPLES_PER_FRAME];

const bw_i2s_profile_info_t *bw_i2s_out_profile(void)
{
    return bw_i2s_profile_info(BW_I2S_COMPILED_PROFILE);
}

esp_err_t bw_i2s_out_init(i2s_chan_handle_t *tx_handle_out)
{
    if (tx_handle_out == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    *tx_handle_out = NULL;

    i2s_chan_config_t chan_cfg =
        I2S_CHANNEL_DEFAULT_CONFIG(BW_I2S_PORT_NUM, I2S_ROLE_MASTER);
    chan_cfg.auto_clear = true;

    i2s_chan_handle_t tx_handle = NULL;
    esp_err_t err = i2s_new_channel(&chan_cfg, &tx_handle, NULL);
    if (err != ESP_OK) {
        return err;
    }

#if defined(BW_I2S_CFG_TDM8_16)
    i2s_tdm_config_t tdm_cfg = {
        .clk_cfg = I2S_TDM_CLK_DEFAULT_CONFIG(BW_I2S_SAMPLE_RATE_HZ),
        .slot_cfg =
            I2S_TDM_PCM_SHORT_SLOT_DEFAULT_CONFIG(
                I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO,
                I2S_TDM_SLOT0 | I2S_TDM_SLOT1 | I2S_TDM_SLOT2),
        .gpio_cfg = {
            .mclk = I2S_GPIO_UNUSED,
            .bclk = BW_I2S_GPIO_BCLK,
            .ws = BW_I2S_GPIO_WS,
            .dout = BW_I2S_GPIO_DOUT,
            .din = I2S_GPIO_UNUSED,
            .invert_flags = {
                .mclk_inv = false,
                .bclk_inv = false,
                .ws_inv = false,
            },
        },
    };
    /* MCLK is not routed to a pin; 384 keeps BCLK = 2.048 MHz an exact
     * integer division (6.144 MHz / 3). */
    tdm_cfg.clk_cfg.mclk_multiple = I2S_MCLK_MULTIPLE_384;
    tdm_cfg.slot_cfg.data_bit_width = I2S_DATA_BIT_WIDTH_16BIT;
    tdm_cfg.slot_cfg.slot_bit_width = I2S_SLOT_BIT_WIDTH_16BIT;
    tdm_cfg.slot_cfg.slot_mask =
        (i2s_tdm_slot_mask_t)(I2S_TDM_SLOT0 | I2S_TDM_SLOT1 | I2S_TDM_SLOT2);
    tdm_cfg.slot_cfg.total_slot = BW_I2S_TDM_TOTAL_SLOTS;
    tdm_cfg.slot_cfg.ws_width = BW_I2S_TDM_WS_PULSE_BCLK;
    tdm_cfg.slot_cfg.skip_mask = false;

    err = i2s_channel_init_tdm_mode(tx_handle, &tdm_cfg);
#else
    i2s_std_config_t std_cfg = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(BW_I2S_SAMPLE_RATE_HZ),
        .slot_cfg =
            I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT,
                                                I2S_SLOT_MODE_MONO),
        .gpio_cfg = {
            .mclk = I2S_GPIO_UNUSED,
            .bclk = BW_I2S_GPIO_BCLK,
            .ws = BW_I2S_GPIO_WS,
            .dout = BW_I2S_GPIO_DOUT,
            .din = I2S_GPIO_UNUSED,
            .invert_flags = {
                .mclk_inv = false,
                .bclk_inv = false,
                .ws_inv = false,
            },
        },
    };
    /* Explicitly select the left slot for the mono bring-up stream. */
    std_cfg.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT;

    err = i2s_channel_init_std_mode(tx_handle, &std_cfg);
#endif
    if (err != ESP_OK) {
        (void)i2s_del_channel(tx_handle);
        return err;
    }

    err = i2s_channel_enable(tx_handle);
    if (err != ESP_OK) {
        (void)i2s_del_channel(tx_handle);
        return err;
    }

    const bw_i2s_profile_info_t *info = bw_i2s_out_profile();
    ESP_LOGI(TAG,
             "I2S%d %s started: board=%s format=%s mclk=none bclk=GPIO%d "
             "ws=GPIO%d dout=GPIO%d sample_rate_hz=%" PRIu32
             " data_bits=%" PRIu32 " slot_bits=%" PRIu32
             " total_slots=%" PRIu32 " active_mask=0x%02" PRIx32
             " slot_mask=0x%02" PRIx32 " frame_bits=%" PRIu32
             " bclk_hz=%" PRIu32 " ws_pulse_bclk=%" PRIu32 " skip_mask=%u",
             BW_I2S_PORT_NUM, info->name, BW_BOARD_NAME, info->format,
             BW_I2S_GPIO_BCLK, BW_I2S_GPIO_WS, BW_I2S_GPIO_DOUT,
             info->sample_rate_hz, info->data_bits, info->slot_bits,
             info->total_slots, info->active_mask, info->slot_mask,
             info->frame_bits, info->bclk_hz, info->ws_pulse_bclk,
             (unsigned)info->skip_mask);

    *tx_handle_out = tx_handle;
    return ESP_OK;
}

esp_err_t bw_i2s_out_write(i2s_chan_handle_t tx_handle,
                           int16_t *const voices[BW_I2S_VOICES],
                           size_t frames)
{
    if (tx_handle == NULL || voices == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (frames == 0u) {
        return ESP_OK;
    }
    if (frames > BW_I2S_WRITE_MAX_FRAMES) {
        return ESP_ERR_INVALID_SIZE;
    }

    size_t samples = 0u;
    if (!bw_i2s_pack_dma(BW_I2S_COMPILED_PROFILE, voices, frames, s_dma_buf,
                         sizeof(s_dma_buf) / sizeof(s_dma_buf[0]),
                         &samples)) {
        return ESP_ERR_INVALID_ARG;
    }

    size_t bytes = samples * sizeof(int16_t);
    size_t bytes_written = 0u;
    esp_err_t err = i2s_channel_write(tx_handle, s_dma_buf, bytes,
                                      &bytes_written, portMAX_DELAY);
    if (err == ESP_OK && bytes_written != bytes) {
        return ESP_ERR_INVALID_SIZE;
    }
    return err;
}
