#include "bluewave_version.h"
#include "bringup_config.h"
#include "bringup_synth.h"

#include <stdio.h>

#include "driver/i2s_std.h"
#include "esp_err.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "bw.app";
static const char *I2S_TAG = "bw.i2s";

/* ~10 ms render block at 16 kHz; one mono sample per frame (left slot). */
#define BW_RENDER_BLOCK_SAMPLES (BW_BRINGUP_SAMPLE_RATE_HZ / 100)

static void log_bringup_config(void)
{
    static const uint32_t sweep_hz[] = BW_BRINGUP_SWEEP_FREQS_HZ;
    char sweep_text[128];
    size_t off = 0;

    sweep_text[0] = '\0';
    for (size_t i = 0; i < sizeof(sweep_hz) / sizeof(sweep_hz[0]); i++) {
        int written = snprintf(sweep_text + off, sizeof(sweep_text) - off,
                               "%s%u", (i == 0u) ? "" : ",",
                               (unsigned)sweep_hz[i]);
        if (written < 0 || (size_t)written >= sizeof(sweep_text) - off) {
            break;
        }
        off += (size_t)written;
    }

    ESP_LOGI(TAG,
             "std_bringup config: profile=%s i2s_port=I2S%d mclk=none "
             "bclk=GPIO%d ws=GPIO%d dout=GPIO%d sample_rate_hz=%d bit_width=%d "
             "slot_layout=philips-2slot-16bit-mono-left start_freq_hz=%u "
             "start_amplitude_pct=%u ramp_ms=%u sweep_dwell_ms=%u "
             "sweep_gap_ms=%u sweep_hz=[%s] version=%s",
             BW_BRINGUP_PROFILE_NAME, BW_BRINGUP_I2S_PORT_NUM,
             BW_BRINGUP_GPIO_BCLK, BW_BRINGUP_GPIO_WS, BW_BRINGUP_GPIO_DOUT,
             BW_BRINGUP_SAMPLE_RATE_HZ, BW_BRINGUP_BIT_WIDTH,
             (unsigned)BW_BRINGUP_START_FREQ_HZ,
             (unsigned)BW_BRINGUP_AMPLITUDE_PCT,
             (unsigned)BW_BRINGUP_RAMP_MS,
             (unsigned)BW_BRINGUP_SWEEP_DWELL_MS,
             (unsigned)BW_BRINGUP_SWEEP_GAP_MS, sweep_text, BLUEWAVE_VERSION);
}

static i2s_chan_handle_t init_std_bringup_i2s(void)
{
    i2s_chan_handle_t tx_handle = NULL;

    i2s_chan_config_t chan_cfg =
        I2S_CHANNEL_DEFAULT_CONFIG(BW_BRINGUP_I2S_PORT_NUM, I2S_ROLE_MASTER);
    chan_cfg.auto_clear = true;
    ESP_ERROR_CHECK(i2s_new_channel(&chan_cfg, &tx_handle, NULL));

    i2s_std_config_t std_cfg = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(BW_BRINGUP_SAMPLE_RATE_HZ),
        .slot_cfg =
            I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT,
                                                I2S_SLOT_MODE_MONO),
        .gpio_cfg = {
            .mclk = I2S_GPIO_UNUSED,
            .bclk = BW_BRINGUP_GPIO_BCLK,
            .ws = BW_BRINGUP_GPIO_WS,
            .dout = BW_BRINGUP_GPIO_DOUT,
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

    ESP_ERROR_CHECK(i2s_channel_init_std_mode(tx_handle, &std_cfg));
    ESP_ERROR_CHECK(i2s_channel_enable(tx_handle));
    ESP_LOGI(I2S_TAG, "I2S0 std_bringup started: Philips 2-slot 16-bit mono-left");
    return tx_handle;
}

static void render_task(void *arg)
{
    i2s_chan_handle_t tx_handle = (i2s_chan_handle_t)arg;
    bw_bringup_synth_t synth;
    int16_t block[BW_RENDER_BLOCK_SAMPLES];

    bw_bringup_synth_init(&synth);

    while (true) {
        bw_bringup_synth_render(&synth, block, BW_RENDER_BLOCK_SAMPLES);
        size_t bytes_written = 0;
        size_t bytes = sizeof(block);
        esp_err_t err = i2s_channel_write(tx_handle, block, bytes,
                                          &bytes_written, portMAX_DELAY);
        if (err != ESP_OK) {
            ESP_LOGE(I2S_TAG, "i2s_channel_write failed: %s",
                     esp_err_to_name(err));
            vTaskDelay(pdMS_TO_TICKS(1000));
        }
    }
}

void app_main(void)
{
    ESP_LOGI(TAG, "BlueWave %s F1 single-motor bring-up", BLUEWAVE_VERSION);
    log_bringup_config();

    i2s_chan_handle_t tx_handle = init_std_bringup_i2s();
    BaseType_t ok = xTaskCreate(render_task, "bw_render", 4096, tx_handle,
                                configMAX_PRIORITIES - 2, NULL);
    if (ok != pdPASS) {
        ESP_LOGE(TAG, "failed to create render task");
    }
}
