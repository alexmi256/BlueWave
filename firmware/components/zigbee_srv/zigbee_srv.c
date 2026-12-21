#include "zigbee_srv.h"

#include <stdatomic.h>
#include <string.h>

#include "esp_log.h"
#include "esp_zigbee.h"
#include "nvs.h"
#include "ezbee/zha.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "zigbee_local_guard.h"

#define BW_ZB_ADAPTER_MAX_ATTRS 40u
#define BW_ZB_NVS_NAMESPACE "bw_zigbee"
#define BW_ZB_NVS_KEY "state"

/* Basic identity strings are ZCL length-prefixed strings. */
static const char k_manuf_name[] = "\x08" BW_ZB_MANUF_NAME;
static const char k_model_id[] = "\x0f" BW_ZB_MODEL_ID;

static const char *TAG = "bw.zigbee";

static bw_zb_bridge_t *s_bridge;
static atomic_bool s_zcl_ready;
static atomic_uint s_force_sync_mask[2];
static bw_zb_local_guard_t s_local_guard;
static nvs_handle_t s_nvs;
static bool s_nvs_ready;
static bool s_persist_have_last;
static size_t s_persist_len;
static uint8_t s_persist_last[BW_ZB_PERSIST_LEN];
static char s_sw_build_id[256];
static uint8_t s_app_version;

/*
 * Descriptor value storage. The ZCL descriptors point at these stable
 * addresses; the sync task updates them under the Zigbee lock. u8 also
 * holds BOOL (1-byte) values.
 */
static uint8_t s_attr_u8[BW_ZB_ADAPTER_MAX_ATTRS];
static uint16_t s_attr_u16[BW_ZB_ADAPTER_MAX_ATTRS];
static uint32_t s_last_value[BW_ZB_ADAPTER_MAX_ATTRS];

static uint8_t zcl_type_for(uint8_t type)
{
    switch (type) {
    case BW_ZB_TYPE_BOOL:
        return EZB_ZCL_ATTR_TYPE_BOOL;
    case BW_ZB_TYPE_UINT16:
        return EZB_ZCL_ATTR_TYPE_UINT16;
    case BW_ZB_TYPE_UINT8:
    default:
        return EZB_ZCL_ATTR_TYPE_UINT8;
    }
}

static uint8_t zcl_access_for(uint8_t access)
{
    uint8_t zcl = 0u;
    if ((access & BW_ZB_ACCESS_READ) != 0u) {
        zcl |= EZB_ZCL_ATTR_ACCESS_READ;
    }
    if ((access & BW_ZB_ACCESS_WRITE) != 0u) {
        zcl |= EZB_ZCL_ATTR_ACCESS_WRITE;
    }
    if ((access & BW_ZB_ACCESS_REPORT) != 0u) {
        zcl |= EZB_ZCL_ATTR_ACCESS_REPORTING;
    }
    return zcl;
}

static ezb_zcl_status_t map_validate_status(bw_zb_validate_status_t status)
{
    switch (status) {
    case BW_ZB_VALIDATE_OK:
        return EZB_ZCL_STATUS_SUCCESS;
    case BW_ZB_VALIDATE_READ_ONLY:
        return EZB_ZCL_STATUS_READ_ONLY;
    case BW_ZB_VALIDATE_INVALID_VALUE:
        return EZB_ZCL_STATUS_INVALID_VALUE;
    case BW_ZB_VALIDATE_WRONG_TYPE:
        return EZB_ZCL_STATUS_INVALID_TYPE;
    case BW_ZB_VALIDATE_UNSUPPORTED_ATTRIBUTE:
    default:
        return EZB_ZCL_STATUS_UNSUP_ATTRIB;
    }
}

static uint32_t read_raw_value(const bw_zb_attr_info_t *info,
                               const void *value)
{
    if (info->type == BW_ZB_TYPE_UINT16) {
        uint16_t v = 0u;
        memcpy(&v, value, sizeof(v));
        return v;
    }
    uint8_t v = 0u;
    memcpy(&v, value, sizeof(v));
    return v;
}

static bool motor_attr_decode(uint16_t attr_id, uint8_t *voice,
                              uint8_t *offset)
{
    if (attr_id < BW_ZB_MOTOR_BLOCK_BASE(0u) ||
        attr_id > BW_ZB_MOTOR_BLOCK_BASE(2u) + BW_ZB_MOTOR_OFF_RAMP_MS) {
        return false;
    }
    uint16_t rel = (uint16_t)(attr_id - BW_ZB_MOTOR_BLOCK_BASE(0u));
    uint8_t m = (uint8_t)(rel / 0x10u);
    uint8_t off = (uint8_t)(rel % 0x10u);
    if (m >= BW_SYNTH_VOICES || off > BW_ZB_MOTOR_OFF_RAMP_MS) {
        return false;
    }
    *voice = m;
    *offset = off;
    return true;
}

static uint32_t attr_value_from_snapshot(const bw_zb_snapshot_t *snap,
                                         uint16_t attr_id)
{
    switch (attr_id) {
    case BW_ZB_ATTR_ACTIVE_MASK:
        return snap->active_mask;
    case BW_ZB_ATTR_MODE:
        return snap->mode;
    case BW_ZB_ATTR_PATTERN_ID:
        return snap->pattern_id;
    case BW_ZB_ATTR_PATTERN_ACTIVE:
        return snap->pattern_active;
    case BW_ZB_ATTR_MASTER_AMPLITUDE:
        return snap->master_amplitude_pct;
    case BW_ZB_ATTR_MUTE:
        return snap->mute;
    case BW_ZB_ATTR_LIVE_RUN:
        return snap->live_run;
    case BW_ZB_ATTR_ALL_STOP:
        return 0u;
    default:
        break;
    }
    if (attr_id >= BW_ZB_ATTR_RANDOM_BASE &&
        attr_id < (uint16_t)(BW_ZB_ATTR_RANDOM_BASE +
                             BW_ZB_RANDOM_ATTR_COUNT)) {
        uint8_t field = 0u;
        uint8_t offset = (uint8_t)(attr_id - BW_ZB_ATTR_RANDOM_BASE);
        if (bw_zb_random_bounds_get(&snap->random_bounds, offset,
                                    &field)) {
            return field;
        }
        return 0u;
    }
    uint8_t voice = 0u;
    uint8_t offset = 0u;
    if (!motor_attr_decode(attr_id, &voice, &offset)) {
        return 0u;
    }
    const bw_zb_snapshot_t *s = snap;
    switch (offset) {
    case BW_ZB_MOTOR_OFF_WAVEFORM:
        return s->motor[voice].waveform;
    case BW_ZB_MOTOR_OFF_FREQUENCY_HZ:
        return s->motor[voice].frequency_hz;
    case BW_ZB_MOTOR_OFF_AMPLITUDE_PCT:
        return s->motor[voice].amplitude_pct;
    case BW_ZB_MOTOR_OFF_PHASE_DEG:
        return s->motor[voice].phase_deg;
    case BW_ZB_MOTOR_OFF_RAMP_MS:
    default:
        return s->motor[voice].ramp_ms;
    }
}

/*
 * ESP-Zigbee-SDK 2.1.1 invokes the custom-cluster check/write callbacks for
 * local ezb_zcl_set_attr_value() updates too, not only for remote ZCL writes.
 * Local updates in the sync task are already validated snapshot values, so
 * they are tagged with that task's token; remote callbacks run on the Zigbee
 * mainloop task and therefore never match (even concurrently).
 */
static bool bw_local_update_active(void)
{
    return bw_zb_local_guard_is_local(
        &s_local_guard, (uintptr_t)xTaskGetCurrentTaskHandle());
}

static ezb_zcl_status_t bw_zcl_check_value(uint16_t attr_id, uint8_t ep_id,
                                           void *value)
{
    if (ep_id != BW_ZB_ENDPOINT_ID || value == NULL) {
        return EZB_ZCL_STATUS_UNSUP_ATTRIB;
    }
    if (bw_local_update_active()) {
        return EZB_ZCL_STATUS_SUCCESS;
    }
    bw_zb_attr_info_t info;
    if (!bw_zb_attr_info(attr_id, &info) || s_bridge == NULL) {
        return EZB_ZCL_STATUS_UNSUP_ATTRIB;
    }
    uint32_t raw = read_raw_value(&info, value);
    return map_validate_status(
        bw_zb_bridge_check_write(s_bridge, attr_id, info.type, raw));
}

static void bw_zcl_write_attr(uint8_t ep_id, uint16_t attr_id, void *new_value,
                              uint16_t manuf_code)
{
    (void)manuf_code;
    if (ep_id != BW_ZB_ENDPOINT_ID || new_value == NULL || s_bridge == NULL) {
        return;
    }
    if (bw_local_update_active()) {
        return;
    }
    bw_zb_attr_info_t info;
    if (!bw_zb_attr_info(attr_id, &info)) {
        return;
    }
    uint32_t raw = read_raw_value(&info, new_value);
    if (!bw_zb_bridge_post_write(s_bridge, attr_id, raw)) {
        ESP_LOGW(TAG, "dropped invalid write attr=0x%04x value=%lu",
                 (unsigned)attr_id, (unsigned long)raw);
        return;
    }
    /* The ZCL attribute descriptor already holds the written value; force
     * the sync task to publish the bridge's normalised value back (for
     * example phase 360 -> 0) even when the snapshot was already equal. */
    size_t count = bw_zb_attr_count();
    for (size_t i = 0u; i < count; i++) {
        bw_zb_attr_info_t item;
        if (bw_zb_attr_at(i, &item) && item.id == attr_id) {
            size_t word = i / 32u;
            atomic_fetch_or_explicit(&s_force_sync_mask[word],
                                     1u << (i % 32u),
                                     memory_order_release);
            break;
        }
    }
}

static void bw_custom_cluster_init(uint8_t ep_id)
{
    (void)ep_id;
    ezb_zcl_custom_cluster_handlers_t handlers = {
        .cluster_id = BW_ZB_CLUSTER_ID,
        .cluster_role = EZB_ZCL_CLUSTER_SERVER,
        .check_value_cb = bw_zcl_check_value,
        .write_attr_cb = bw_zcl_write_attr,
        .cmd_disc_cb = NULL,
        .process_cmd_cb = NULL,
    };
    ESP_ERROR_CHECK(ezb_zcl_custom_cluster_handlers_register(&handlers));
}

static void bw_factory_reset_task(void *ctx)
{
    (void)ctx;
    ESP_LOGW(TAG, "Zigbee factory reset requested; clearing datasets");
    esp_err_t err = bw_zigbee_nvs_erase();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "BlueWave NVS erase failed: %s",
                 esp_err_to_name(err));
    }
    esp_zigbee_factory_reset();
}

static void bw_zcl_action_handler(ezb_zcl_core_action_callback_id_t callback_id,
                                  void *message)
{
    switch (callback_id) {
    case EZB_ZCL_CORE_BASIC_RESET_TO_FACTORY_DEFAULT_CB_ID: {
        ezb_zcl_basic_reset_factory_default_message_t *msg =
            (ezb_zcl_basic_reset_factory_default_message_t *)message;
        if (msg != NULL) {
            msg->out.result = EZB_ZCL_STATUS_SUCCESS;
        }
        if (s_bridge != NULL) {
            bw_zb_bridge_post_network_lost(s_bridge);
        }
        (void)esp_zigbee_task_queue_post(bw_factory_reset_task, NULL);
        break;
    }
    default:
        break;
    }
}

static bool bw_app_signal_handler(const ezb_app_signal_t *app_signal)
{
    ezb_app_signal_type_t type = ezb_app_signal_get_type(app_signal);
    switch (type) {
    case EZB_ZDO_SIGNAL_SKIP_STARTUP:
        ESP_LOGI(TAG, "stack startup");
        (void)ezb_bdb_start_top_level_commissioning(
            EZB_BDB_MODE_INITIALIZATION);
        break;
    case EZB_BDB_SIGNAL_DEVICE_FIRST_START:
    case EZB_BDB_SIGNAL_DEVICE_REBOOT: {
        ezb_bdb_comm_status_t status =
            *(const ezb_bdb_comm_status_t *)ezb_app_signal_get_params(
                app_signal);
        bool factory_new = ezb_bdb_is_factory_new();
        ESP_LOGI(TAG, "device start status=0x%02x factory_new=%u",
                 (unsigned)status, (unsigned)factory_new);
        if (status == EZB_BDB_STATUS_SUCCESS && factory_new) {
            (void)ezb_bdb_start_top_level_commissioning(
                EZB_BDB_MODE_NETWORK_STEERING);
        }
        break;
    }
    case EZB_BDB_SIGNAL_STEERING: {
        ezb_bdb_comm_status_t status =
            *(const ezb_bdb_comm_status_t *)ezb_app_signal_get_params(
                app_signal);
        ESP_LOGI(TAG, "network steering status=0x%02x", (unsigned)status);
        break;
    }
    case EZB_ZDO_SIGNAL_LEAVE:
    case EZB_ZDO_SIGNAL_PARENT_LOST:
    case EZB_NWK_SIGNAL_NO_ACTIVE_LINKS_LEFT:
        if (s_bridge != NULL) {
            bw_zb_bridge_post_network_lost(s_bridge);
        }
        ESP_LOGW(TAG, "network loss: %s", ezb_app_signal_to_string(type));
        break;
    default:
        break;
    }
    return true;
}

static esp_err_t bw_create_device(void)
{
    bw_zb_snapshot_t snap;
    if (!bw_zb_bridge_snapshot(s_bridge, &snap)) {
        return ESP_FAIL;
    }

    ezb_af_device_desc_t dev_desc = ezb_af_create_device_desc();

    ezb_zcl_basic_cluster_server_config_t basic_cfg = {
        .zcl_version = EZB_ZCL_BASIC_ZCL_VERSION_DEFAULT_VALUE,
        .power_source = EZB_ZCL_BASIC_POWER_SOURCE_SINGLE_PHASE_MAINS,
    };
    ezb_zcl_cluster_desc_t basic_desc =
        ezb_zcl_basic_create_cluster_desc(&basic_cfg, EZB_ZCL_CLUSTER_SERVER);
    ESP_ERROR_CHECK(ezb_zcl_basic_cluster_desc_add_attr(
        basic_desc, EZB_ZCL_ATTR_BASIC_MANUFACTURER_NAME_ID,
        (void *)k_manuf_name));
    ESP_ERROR_CHECK(ezb_zcl_basic_cluster_desc_add_attr(
        basic_desc, EZB_ZCL_ATTR_BASIC_MODEL_IDENTIFIER_ID,
        (void *)k_model_id));
    ESP_ERROR_CHECK(ezb_zcl_basic_cluster_desc_add_attr(
        basic_desc, EZB_ZCL_ATTR_BASIC_APPLICATION_VERSION_ID,
        &s_app_version));
    ESP_ERROR_CHECK(ezb_zcl_basic_cluster_desc_add_attr(
        basic_desc, EZB_ZCL_ATTR_BASIC_SW_BUILD_ID_ID,
        (void *)s_sw_build_id));

    ezb_zcl_identify_cluster_server_config_t identify_cfg = {
        .identify_time = EZB_ZCL_IDENTIFY_IDENTIFY_TIME_DEFAULT_VALUE,
    };
    ezb_zcl_cluster_desc_t identify_desc =
        ezb_zcl_identify_create_cluster_desc(&identify_cfg,
                                             EZB_ZCL_CLUSTER_SERVER);

    ezb_zcl_custom_cluster_config_t custom_cfg = {
        .cluster_id = BW_ZB_CLUSTER_ID,
        .init_func = bw_custom_cluster_init,
        .deinit_func = NULL,
    };
    ezb_zcl_cluster_desc_t custom_desc =
        ezb_zcl_custom_create_cluster_desc(&custom_cfg,
                                           EZB_ZCL_CLUSTER_SERVER);

    size_t count = bw_zb_attr_count();
    if (count > BW_ZB_ADAPTER_MAX_ATTRS) {
        return ESP_FAIL;
    }
    for (size_t i = 0u; i < count; i++) {
        bw_zb_attr_info_t info;
        if (!bw_zb_attr_at(i, &info)) {
            return ESP_FAIL;
        }
        uint32_t initial = attr_value_from_snapshot(&snap, info.id);
        s_last_value[i] = initial;
        void *storage = NULL;
        if (info.type == BW_ZB_TYPE_UINT16) {
            s_attr_u16[i] = (uint16_t)initial;
            storage = &s_attr_u16[i];
        } else {
            s_attr_u8[i] = (uint8_t)initial;
            storage = &s_attr_u8[i];
        }
        ESP_ERROR_CHECK(ezb_zcl_custom_cluster_desc_add_manuf_attr(
            custom_desc, info.id, zcl_type_for(info.type),
            zcl_access_for(info.access), BW_ZB_MANUF_CODE, storage));
    }

    ezb_af_ep_config_t ep_cfg = {
        .ep_id = BW_ZB_ENDPOINT_ID,
        .app_profile_id = BW_ZB_HA_PROFILE_ID,
        .app_device_id = BW_ZB_APP_DEVICE_ID,
        .app_device_version = 1u,
    };
    ezb_af_ep_desc_t ep_desc = ezb_af_create_endpoint_desc(&ep_cfg);
    ESP_ERROR_CHECK(ezb_af_endpoint_add_cluster_desc(ep_desc, basic_desc));
    ESP_ERROR_CHECK(ezb_af_endpoint_add_cluster_desc(ep_desc, identify_desc));
    ESP_ERROR_CHECK(ezb_af_endpoint_add_cluster_desc(ep_desc, custom_desc));
    ESP_ERROR_CHECK(ezb_af_device_add_endpoint_desc(dev_desc, ep_desc));
    ESP_ERROR_CHECK(ezb_af_device_desc_register(dev_desc));
    return ESP_OK;
}

static void bw_report_attr(uint16_t attr_id)
{
    ezb_zcl_report_attr_cmd_t report = {
        .cmd_ctrl =
            {
                .fc.manuf_specific = 1u,
                .fc.direction = EZB_ZCL_CMD_DIRECTION_TO_CLI,
                .fc.dis_default_rsp = true,
                .manuf_code = BW_ZB_MANUF_CODE,
                .dst_addr.addr_mode = EZB_ADDR_MODE_NONE,
                .src_ep = BW_ZB_ENDPOINT_ID,
                .cluster_id = BW_ZB_CLUSTER_ID,
            },
        .payload = {.attr_id = attr_id},
    };
    (void)ezb_zcl_report_attr_cmd_req(&report);
}

static void bw_zigbee_sync_task(void *arg)
{
    (void)arg;
    while (!atomic_load_explicit(&s_zcl_ready, memory_order_acquire)) {
        vTaskDelay(pdMS_TO_TICKS(50));
    }

    size_t count = bw_zb_attr_count();
    uintptr_t task_token = (uintptr_t)xTaskGetCurrentTaskHandle();
    for (;;) {
        bw_zb_snapshot_t snap;
        uint32_t force0 = atomic_exchange_explicit(
            &s_force_sync_mask[0], 0u, memory_order_acquire);
        uint32_t force1 = atomic_exchange_explicit(
            &s_force_sync_mask[1], 0u, memory_order_acquire);
        if (s_bridge != NULL && bw_zb_bridge_snapshot(s_bridge, &snap)) {
            size_t changed[BW_ZB_ADAPTER_MAX_ATTRS];
            uint32_t new_values[BW_ZB_ADAPTER_MAX_ATTRS];
            size_t changed_count = 0u;
            for (size_t i = 0u; i < count; i++) {
                bw_zb_attr_info_t info;
                if (!bw_zb_attr_at(i, &info) ||
                    (info.access & BW_ZB_ACCESS_READ) == 0u) {
                    continue;
                }
                uint32_t value = attr_value_from_snapshot(&snap, info.id);
                uint32_t force_word = (i < 32u) ? force0 : force1;
                bool forced = (force_word & (1u << (i % 32u))) != 0u;
                if (value != s_last_value[i] || forced) {
                    changed[changed_count] = i;
                    new_values[changed_count] = value;
                    changed_count++;
                }
            }
            if (changed_count > 0u) {
                bool synced = false;
                esp_zigbee_lock_acquire(portMAX_DELAY);
                if (!bw_zb_local_guard_enter(&s_local_guard, task_token)) {
                    ESP_LOGE(TAG,
                             "local attribute update guard busy; retrying");
                } else {
                    for (size_t c = 0u; c < changed_count; c++) {
                        size_t i = changed[c];
                        bw_zb_attr_info_t info;
                        if (!bw_zb_attr_at(i, &info)) {
                            continue;
                        }
                        uint32_t value = new_values[c];
                        void *storage = NULL;
                        if (info.type == BW_ZB_TYPE_UINT16) {
                            s_attr_u16[i] = (uint16_t)value;
                            storage = &s_attr_u16[i];
                        } else {
                            s_attr_u8[i] = (uint8_t)value;
                            storage = &s_attr_u8[i];
                        }
                        (void)ezb_zcl_set_attr_value(
                            BW_ZB_ENDPOINT_ID, BW_ZB_CLUSTER_ID,
                            EZB_ZCL_CLUSTER_SERVER, info.id,
                            BW_ZB_MANUF_CODE, storage, false);
                    }
                    for (size_t c = 0u; c < changed_count; c++) {
                        size_t i = changed[c];
                        bw_zb_attr_info_t info;
                        if (bw_zb_attr_at(i, &info) &&
                            (info.access & BW_ZB_ACCESS_REPORT) != 0u) {
                            bw_report_attr(info.id);
                        }
                    }
                    bw_zb_local_guard_leave(&s_local_guard, task_token);
                    synced = true;
                }
                esp_zigbee_lock_release();
                if (synced) {
                    for (size_t c = 0u; c < changed_count; c++) {
                        s_last_value[changed[c]] = new_values[c];
                    }
                }
            }

            /* Persist motor/global/Random/pattern selection off the render
             * task and without holding the Zigbee stack lock. */
            bw_zb_persist_t persist;
            uint8_t blob[BW_ZB_PERSIST_LEN];
            size_t blob_len = 0u;
            if (bw_zb_persist_from_snapshot(&snap, &persist) &&
                bw_zb_persist_encode(&persist, blob, sizeof(blob),
                                     &blob_len)) {
                bool different = !s_persist_have_last ||
                                 blob_len != s_persist_len ||
                                 memcmp(blob, s_persist_last, blob_len) != 0;
                if (different) {
                    esp_err_t err = bw_zigbee_nvs_save(blob, blob_len);
                    if (err == ESP_OK) {
                        memcpy(s_persist_last, blob, blob_len);
                        s_persist_len = blob_len;
                        s_persist_have_last = true;
                    } else {
                        ESP_LOGW(TAG, "state persist failed: %s",
                                 esp_err_to_name(err));
                    }
                }
            }
        }
        vTaskDelay(pdMS_TO_TICKS(50));
    }
}

static void bw_zigbee_task(void *arg)
{
    (void)arg;
    esp_zigbee_config_t config = {0};
    config.device_config.device_type = EZB_NWK_DEVICE_TYPE_ROUTER;
    config.device_config.zczr_config.max_children = 10u;
    config.platform_config.storage_partition_name = "nvs";
    config.platform_config.radio_config.radio_mode =
        ESP_ZIGBEE_RADIO_MODE_NATIVE;

    ESP_ERROR_CHECK(esp_zigbee_init(&config));
    ESP_ERROR_CHECK(ezb_bdb_set_primary_channel_set(0x07FFF800u));
    ESP_ERROR_CHECK(ezb_bdb_set_secondary_channel_set(0x07FFF800u));
    ESP_ERROR_CHECK(ezb_app_signal_add_handler(bw_app_signal_handler));
    ezb_af_node_desc_set_manuf_code(BW_ZB_MANUF_CODE);
    ESP_ERROR_CHECK(bw_create_device());
    ezb_zcl_core_action_handler_register(bw_zcl_action_handler);
    ESP_ERROR_CHECK(esp_zigbee_start(false));
    atomic_store_explicit(&s_zcl_ready, true, memory_order_release);
    esp_zigbee_launch_mainloop();
    atomic_store_explicit(&s_zcl_ready, false, memory_order_release);
    (void)esp_zigbee_deinit();
    vTaskDelete(NULL);
}

static esp_err_t ensure_nvs_open(void)
{
    if (s_nvs_ready) {
        return ESP_OK;
    }
    esp_err_t err = nvs_open(BW_ZB_NVS_NAMESPACE, NVS_READWRITE, &s_nvs);
    if (err == ESP_OK) {
        s_nvs_ready = true;
    }
    return err;
}

esp_err_t bw_zigbee_nvs_load(uint8_t *out, size_t out_cap, size_t *out_len)
{
    if (out == NULL || out_len == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    esp_err_t err = ensure_nvs_open();
    if (err != ESP_OK) {
        return err;
    }
    size_t length = 0u;
    err = nvs_get_blob(s_nvs, BW_ZB_NVS_KEY, NULL, &length);
    if (err != ESP_OK) {
        return err;
    }
    if (length == 0u || length > out_cap) {
        return ESP_ERR_INVALID_SIZE;
    }
    err = nvs_get_blob(s_nvs, BW_ZB_NVS_KEY, out, &length);
    if (err != ESP_OK) {
        return err;
    }
    if (length > out_cap) {
        return ESP_ERR_INVALID_SIZE;
    }
    *out_len = length;
    return ESP_OK;
}

esp_err_t bw_zigbee_nvs_save(const uint8_t *data, size_t len)
{
    if (data == NULL || len != BW_ZB_PERSIST_LEN) {
        return ESP_ERR_INVALID_ARG;
    }
    esp_err_t err = ensure_nvs_open();
    if (err != ESP_OK) {
        return err;
    }
    err = nvs_set_blob(s_nvs, BW_ZB_NVS_KEY, data, len);
    if (err != ESP_OK) {
        return err;
    }
    return nvs_commit(s_nvs);
}

esp_err_t bw_zigbee_nvs_erase(void)
{
    esp_err_t err = ensure_nvs_open();
    if (err != ESP_OK) {
        return err;
    }
    err = nvs_erase_key(s_nvs, BW_ZB_NVS_KEY);
    if (err == ESP_ERR_NVS_NOT_FOUND) {
        return ESP_OK;
    }
    if (err != ESP_OK) {
        return err;
    }
    return nvs_commit(s_nvs);
}

esp_err_t bw_zigbee_srv_start(bw_zb_bridge_t *bridge, const char *sw_version,
                              uint8_t app_version)
{
    if (bridge == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    const char *version = sw_version != NULL ? sw_version : "BlueWave";
    size_t len = strlen(version);
    if (len > sizeof(s_sw_build_id) - 1u) {
        len = sizeof(s_sw_build_id) - 1u;
    }
    s_sw_build_id[0] = (char)(uint8_t)len;
    memcpy(&s_sw_build_id[1], version, len);
    s_app_version = app_version;
    s_bridge = bridge;
    atomic_init(&s_zcl_ready, false);
    atomic_init(&s_force_sync_mask[0], 0u);
    atomic_init(&s_force_sync_mask[1], 0u);
    bw_zb_local_guard_init(&s_local_guard);
    s_persist_have_last = false;
    s_persist_len = 0u;
    size_t loaded_len = 0u;
    if (bw_zigbee_nvs_load(s_persist_last, sizeof(s_persist_last),
                           &loaded_len) == ESP_OK &&
        loaded_len == BW_ZB_PERSIST_LEN) {
        s_persist_len = loaded_len;
        s_persist_have_last = true;
    }
    if (xTaskCreate(bw_zigbee_task, "bw_zigbee", 4096, NULL, 5, NULL) !=
        pdPASS) {
        return ESP_ERR_NO_MEM;
    }
    if (xTaskCreate(bw_zigbee_sync_task, "bw_zb_sync", 4096, NULL, 4, NULL) !=
        pdPASS) {
        return ESP_ERR_NO_MEM;
    }
    return ESP_OK;
}
