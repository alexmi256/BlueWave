#include "bluewave_version.h"
#include "bringup_config.h"

#include <stdio.h>

#include "driver/i2s_std.h"
#include "esp_err.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "i2s_out.h"

#ifdef BW_APP_MODE_BLE
#include "ble_srv.h"
#include "control.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "nvs_flash.h"
#include "preset_worker.h"
#include "presets_nvs.h"
#endif
#ifdef BW_TRANSPORT_ZIGBEE
#include "esp_random.h"
#include "esp_timer.h"
#include "nvs_flash.h"
#include "zigbee_bridge.h"
#include "zigbee_srv.h"
#endif

static const char *TAG = "bw.app";
static const char *I2S_TAG = "bw.i2s";
#ifdef BW_APP_MODE_BLE
static const char *NVS_TAG = "bw.nvs";
static bw_control_t s_control;
static bw_presets_nvs_t s_presets_nvs;
static bw_preset_worker_t s_preset_worker;
#endif
#ifdef BW_TRANSPORT_ZIGBEE
static bw_zb_bridge_t s_zb_bridge;
#endif

/* 10 ms render block at 16 kHz; control updates apply between blocks. */
#define BW_RENDER_BLOCK_SAMPLES (BW_BRINGUP_SAMPLE_RATE_HZ / 100)

#ifdef BW_TRANSPORT_ZIGBEE

static uint32_t zb_now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

static uint32_t zb_random_seed(void *ctx)
{
    (void)ctx;
    return esp_random();
}

static void render_task(void *arg)
{
    i2s_chan_handle_t tx_handle = (i2s_chan_handle_t)arg;
    static int16_t left[BW_RENDER_BLOCK_SAMPLES];
    static int16_t scratch1[BW_RENDER_BLOCK_SAMPLES];
    static int16_t scratch2[BW_RENDER_BLOCK_SAMPLES];

    for (;;) {
        bw_zb_bridge_process(&s_zb_bridge, zb_now_ms());
        int16_t *channels[BW_SYNTH_VOICES] = {left, scratch1, scratch2};
        bw_zb_bridge_render(&s_zb_bridge, channels, BW_RENDER_BLOCK_SAMPLES);
        esp_err_t err =
            bw_i2s_out_write(tx_handle, channels, BW_RENDER_BLOCK_SAMPLES);
        if (err != ESP_OK) {
            ESP_LOGE(I2S_TAG, "i2s output write failed: %s",
                     esp_err_to_name(err));
            vTaskDelay(pdMS_TO_TICKS(1000));
        }
    }
}

void app_main(void)
{
    ESP_LOGI(TAG,
             "BlueWave %s Zigbee Router on board=%s profile=%s "
             "active_mask=0x%02x",
             BLUEWAVE_VERSION, BW_BOARD_NAME, BW_I2S_COMPILED_PROFILE_NAME,
             (unsigned)BW_I2S_COMPILED_ACTIVE_MASK);

    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES ||
        ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        ret = nvs_flash_init();
    }
    ESP_ERROR_CHECK(ret);

    /* Zigbee boots IDLE/silent (never autoplay/preset). Restore stored
     * motors/globals/Random bounds from the BlueWave Zigbee NVS namespace;
     * live_run/pattern stay off so no output starts without an explicit
     * command. */
    bw_zb_bridge_init(&s_zb_bridge, BW_I2S_COMPILED_ACTIVE_MASK,
                      BLUEWAVE_VERSION_MAJOR, BLUEWAVE_VERSION_MINOR,
                      BLUEWAVE_VERSION_PATCH);
    bw_zb_bridge_set_random_seed(&s_zb_bridge, zb_random_seed, NULL);
    {
        uint8_t blob[BW_ZB_PERSIST_LEN];
        size_t blob_len = 0u;
        esp_err_t perr =
            bw_zigbee_nvs_load(blob, sizeof(blob), &blob_len);
        if (perr == ESP_OK) {
            if (!bw_zb_bridge_load_persist(&s_zb_bridge, blob, blob_len)) {
                ESP_LOGW(TAG,
                         "persisted BlueWave state invalid; using defaults");
            } else {
                ESP_LOGI(TAG, "restored persisted BlueWave targets/bounds");
            }
        } else if (perr != ESP_ERR_NVS_NOT_FOUND) {
            ESP_LOGW(TAG, "persisted state read failed: %s",
                     esp_err_to_name(perr));
        }
    }

    i2s_chan_handle_t tx_handle = NULL;
    ESP_ERROR_CHECK(bw_i2s_out_init(&tx_handle));
    BaseType_t ok = xTaskCreate(render_task, "bw_render", 8192, tx_handle,
                                configMAX_PRIORITIES - 2, NULL);
    if (ok != pdPASS) {
        ESP_LOGE(TAG, "failed to create render task");
        return;
    }

    ret = bw_zigbee_srv_start(&s_zb_bridge, BLUEWAVE_VERSION,
                              (uint8_t)BLUEWAVE_VERSION_MAJOR);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Zigbee server failed to start: %s",
                 esp_err_to_name(ret));
    }
}

#elif defined(BW_APP_MODE_BLE)

static uint32_t app_now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

static uint32_t app_random_seed(void *ctx)
{
    (void)ctx;
    return esp_random();
}

static void render_task(void *arg)
{
    i2s_chan_handle_t tx_handle = (i2s_chan_handle_t)arg;
    static bw_ble_event_t event;
    static uint8_t response[BW_MAX_FRAME_LEN];
    static uint8_t notification[BW_PROTO_STATUS_LEN +
                                BW_PROTO_FRAME_OVERHEAD + 1u];
    static int16_t left[BW_RENDER_BLOCK_SAMPLES];
    static int16_t scratch1[BW_RENDER_BLOCK_SAMPLES];
    static int16_t scratch2[BW_RENDER_BLOCK_SAMPLES];

    for (;;) {
        uint32_t now_ms = app_now_ms();
        bw_ble_link_state_t link;
        ble_srv_get_link_state(&link);
        bw_control_sync_link(&s_control, link.connected,
                             link.notifications_enabled, link.epoch, now_ms);

        bool response_slot = ble_srv_can_enqueue_response();
        /* Apply a completed off-render preset job at this block boundary.
         * When disconnected, still consume the result so the worker queue
         * drains, but drop its response. */
        if (bw_control_preset_busy(&s_control) &&
            (response_slot || !link.connected)) {
            size_t preset_len = 0u;
            if (bw_control_poll_preset_result(&s_control, response,
                                              sizeof(response),
                                              &preset_len)) {
                if (link.connected && preset_len > 0u) {
                    if (!ble_srv_enqueue_response(response, preset_len)) {
                        ESP_LOGE(TAG, "response queue rejected frame");
                    }
                    response_slot = ble_srv_can_enqueue_response();
                }
            }
        }

        /* Drain BLE transport events and apply at this block boundary. When
         * disconnected, discard stale events; when connected, only pop an
         * event while the response queue has a free slot so a RESPONSE can
         * never be dropped. While a preset job is in flight, leave further
         * commands queued to preserve response ordering. */
        while (!bw_control_preset_busy(&s_control) &&
               (!link.connected || response_slot)) {
            if (!ble_srv_receive_event(&event, 0)) {
                break;
            }
            if (!link.connected || event.link_epoch != link.epoch) {
                continue;
            }
            bool produced_response = false;
            if (event.type == BW_BLE_EVENT_RX_FRAME) {
                size_t response_len = 0u;
                if (bw_control_process_frame(
                        &s_control, event.frame, event.frame_len, now_ms,
                        response, sizeof(response), &response_len) ==
                        (uint8_t)BW_ERR_OK &&
                    response_len > 0u) {
                    if (!ble_srv_enqueue_response(response, response_len)) {
                        ESP_LOGE(TAG, "response queue rejected frame");
                    }
                    produced_response = true;
                }
            } else if (event.type == BW_BLE_EVENT_CHUNK_ERROR) {
                size_t response_len = 0u;
                if (bw_control_process_chunk_error(
                        &s_control, event.error_code, event.has_seq,
                        event.seq, event.has_opcode, event.opcode, response,
                        sizeof(response), &response_len) ==
                        (uint8_t)BW_ERR_OK &&
                    response_len > 0u) {
                    if (!ble_srv_enqueue_response(response, response_len)) {
                        ESP_LOGE(TAG, "response queue rejected frame");
                    }
                    produced_response = true;
                }
            }
            if (produced_response) {
                response_slot = ble_srv_can_enqueue_response();
            }
        }

        bw_control_tick(&s_control, now_ms);

        size_t notify_len = 0u;
        if (bw_control_poll_status(&s_control, now_ms, notification,
                                   sizeof(notification), &notify_len)) {
            (void)ble_srv_enqueue_status(notification, notify_len);
        }

        int16_t *channels[BW_SYNTH_VOICES] = {left, scratch1, scratch2};
        bw_control_render(&s_control, channels, BW_RENDER_BLOCK_SAMPLES);
        esp_err_t err =
            bw_i2s_out_write(tx_handle, channels, BW_RENDER_BLOCK_SAMPLES);
        if (err != ESP_OK) {
            ESP_LOGE(I2S_TAG, "i2s output write failed: %s",
                     esp_err_to_name(err));
            vTaskDelay(pdMS_TO_TICKS(1000));
        }
    }
}

void app_main(void)
{
    ESP_LOGI(TAG,
             "BlueWave %s BLE GATT server on board=%s profile=%s "
             "(active_mask=0x%02x)",
             BLUEWAVE_VERSION, BW_BOARD_NAME, BW_I2S_COMPILED_PROFILE_NAME,
             (unsigned)BW_I2S_COMPILED_ACTIVE_MASK);

    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES ||
        ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        ret = nvs_flash_init();
    }
    ESP_ERROR_CHECK(ret);

    /* NVS open and boot autoplay validation happen here on the main task
     * before the audio/render task exists; subsequent preset commands go to
     * the dedicated worker task so the render task never performs NVS I/O. */
    esp_err_t perr = bw_presets_nvs_open(&s_presets_nvs);
    if (perr != ESP_OK) {
        ESP_LOGE(NVS_TAG, "preset namespace open failed: %s",
                 esp_err_to_name(perr));
    }
    const bw_preset_backend_t *preset_backend =
        bw_presets_nvs_iface(&s_presets_nvs);
    esp_err_t werr =
        bw_preset_worker_start(&s_preset_worker, preset_backend);
    if (werr != ESP_OK) {
        ESP_LOGE(NVS_TAG, "preset worker start failed: %s",
                 esp_err_to_name(werr));
    }

    bw_control_config_t cfg = {
        .fw_major = BLUEWAVE_VERSION_MAJOR,
        .fw_minor = BLUEWAVE_VERSION_MINOR,
        .fw_patch = BLUEWAVE_VERSION_PATCH,
        .active_mask = BW_I2S_COMPILED_ACTIVE_MASK,
        .preset_backend = preset_backend,
        .preset_ctx = &s_preset_worker,
        .preset_submit = bw_preset_worker_submit,
        .preset_poll = bw_preset_worker_poll,
        .random_seed = app_random_seed,
        .random_seed_ctx = NULL,
    };
    bw_control_init(&s_control, &cfg);
    (void)bw_control_boot(&s_control);
    if (s_control.exec.error_code != (uint8_t)BW_ERR_OK) {
        ESP_LOGE(NVS_TAG,
                 "boot autoplay failed mode=%u autoplay=%u error=%u; "
                 "motors silent",
                 (unsigned)s_control.exec.mode,
                 (unsigned)s_control.exec.autoplay_enabled,
                 (unsigned)s_control.exec.error_code);
    } else {
        ESP_LOGI(NVS_TAG, "boot ok mode=%u autoplay=%u",
                 (unsigned)s_control.exec.mode,
                 (unsigned)s_control.exec.autoplay_enabled);
    }

    i2s_chan_handle_t tx_handle = NULL;
    ESP_ERROR_CHECK(bw_i2s_out_init(&tx_handle));
    BaseType_t ok = xTaskCreate(render_task, "bw_render", 8192, tx_handle,
                                configMAX_PRIORITIES - 2, NULL);
    if (ok != pdPASS) {
        ESP_LOGE(TAG, "failed to create render task");
        return;
    }

    ret = ble_srv_start();
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "BLE server failed to start: %s", esp_err_to_name(ret));
    }
}

#else /* std_bringup F1 bring-up app */

#include "bringup_synth.h"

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
             "std_bringup config: board=%s profile=%s active_mask=0x%02x "
             "i2s_port=I2S%d mclk=none bclk=GPIO%d ws=GPIO%d dout=GPIO%d "
             "sample_rate_hz=%d bit_width=%d "
             "slot_layout=philips-2slot-16bit-mono-left "
             "start_freq_hz=%u start_amplitude_pct=%u ramp_ms=%u "
             "sweep_dwell_ms=%u sweep_gap_ms=%u sweep_hz=[%s] version=%s",
             BW_BOARD_NAME, BW_BRINGUP_PROFILE_NAME,
             (unsigned)BW_I2S_COMPILED_ACTIVE_MASK,
             BW_BRINGUP_I2S_PORT_NUM,
             BW_BRINGUP_GPIO_BCLK, BW_BRINGUP_GPIO_WS, BW_BRINGUP_GPIO_DOUT,
             BW_BRINGUP_SAMPLE_RATE_HZ, BW_BRINGUP_BIT_WIDTH,
             (unsigned)sweep_hz[0],
             (unsigned)BW_BRINGUP_AMPLITUDE_PCT,
             (unsigned)BW_BRINGUP_RAMP_MS,
             (unsigned)BW_BRINGUP_SWEEP_DWELL_MS,
             (unsigned)BW_BRINGUP_SWEEP_GAP_MS, sweep_text, BLUEWAVE_VERSION);
}

static void render_task(void *arg)
{
    i2s_chan_handle_t tx_handle = (i2s_chan_handle_t)arg;
    bw_bringup_synth_t synth;
    int16_t block[BW_RENDER_BLOCK_SAMPLES];

    bw_bringup_synth_init(&synth);

    while (true) {
        bw_bringup_synth_render(&synth, block, BW_RENDER_BLOCK_SAMPLES);
        int16_t *voices[BW_I2S_VOICES] = {block, NULL, NULL};
        esp_err_t err =
            bw_i2s_out_write(tx_handle, voices, BW_RENDER_BLOCK_SAMPLES);
        if (err != ESP_OK) {
            ESP_LOGE(I2S_TAG, "i2s output write failed: %s",
                     esp_err_to_name(err));
            vTaskDelay(pdMS_TO_TICKS(1000));
        }
    }
}

void app_main(void)
{
    ESP_LOGI(TAG, "BlueWave %s F1 single-motor bring-up", BLUEWAVE_VERSION);
    log_bringup_config();

    i2s_chan_handle_t tx_handle = NULL;
    ESP_ERROR_CHECK(bw_i2s_out_init(&tx_handle));
    BaseType_t ok = xTaskCreate(render_task, "bw_render", 8192, tx_handle,
                                configMAX_PRIORITIES - 2, NULL);
    if (ok != pdPASS) {
        ESP_LOGE(TAG, "failed to create render task");
    }
}

#endif /* BW_APP_MODE_BLE */
