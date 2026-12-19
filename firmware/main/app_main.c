#include "bluewave_version.h"

#include "esp_log.h"

static const char *TAG = "bw.app";

void app_main(void)
{
    /* Scaffold boot: no I2S or BLE setup yet, so all outputs stay silent. */
    ESP_LOGI(TAG, "BlueWave %s booting silent (scaffold)", BLUEWAVE_VERSION);
}
