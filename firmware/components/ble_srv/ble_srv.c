#include "ble_srv.h"

#include <string.h>

#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

#include "host/ble_gap.h"
#include "host/ble_gatt.h"
#include "host/ble_hs.h"
#include "host/ble_hs_mbuf.h"
#include "host/ble_store.h"
#include "host/ble_uuid.h"
#include "host/util/util.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"

void ble_store_config_init(void);

#define BW_BLE_EVENT_QUEUE_LEN 6u
#define BW_BLE_RESPONSE_QUEUE_LEN 6u

static const char *TAG = "bw.ble";

/*
 * NimBLE's ble_uuid128_t stores the 128-bit UUID least-significant byte
 * first. docs/protocol.md section 2.2:
 *   service b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a00
 *   RX      b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a01
 *   TX      b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a02
 */
static const ble_uuid128_t s_service_uuid = BLE_UUID128_INIT(
    0x00, 0x7a, 0x8e, 0x2b, 0x0d, 0x5f, 0x61, 0x9c, 0x8a, 0x4e, 0x2f, 0x3d,
    0xc4, 0xa7, 0xe0, 0xb1);
static const ble_uuid128_t s_rx_uuid = BLE_UUID128_INIT(
    0x01, 0x7a, 0x8e, 0x2b, 0x0d, 0x5f, 0x61, 0x9c, 0x8a, 0x4e, 0x2f, 0x3d,
    0xc4, 0xa7, 0xe0, 0xb1);
static const ble_uuid128_t s_tx_uuid = BLE_UUID128_INIT(
    0x02, 0x7a, 0x8e, 0x2b, 0x0d, 0x5f, 0x61, 0x9c, 0x8a, 0x4e, 0x2f, 0x3d,
    0xc4, 0xa7, 0xe0, 0xb1);

static uint16_t s_rx_val_handle;
static uint16_t s_tx_val_handle;

typedef struct {
    uint16_t len;
    uint8_t data[BW_MAX_FRAME_LEN];
} bw_ble_tx_item_t;

static QueueHandle_t s_event_queue;
static QueueHandle_t s_response_queue;
static QueueHandle_t s_status_queue;
static TaskHandle_t s_tx_task;
static uint8_t s_own_addr_type;

static portMUX_TYPE s_link_mux = portMUX_INITIALIZER_UNLOCKED;
static uint16_t s_conn_handle = BLE_HS_CONN_HANDLE_NONE;
static bool s_subscribed;
static uint32_t s_link_epoch;

/* RX reassembly is only touched by the NimBLE host task (one client). */
static bw_proto_reassembler_t s_reassembler;

static uint32_t ble_now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

static void ble_link_snapshot(uint16_t *conn_handle, bool *subscribed,
                              uint32_t *epoch)
{
    taskENTER_CRITICAL(&s_link_mux);
    *conn_handle = s_conn_handle;
    *subscribed = s_subscribed;
    if (epoch != NULL) {
        *epoch = s_link_epoch;
    }
    taskEXIT_CRITICAL(&s_link_mux);
}

static bool ble_post_event(const bw_ble_event_t *event)
{
    if (s_event_queue == NULL) {
        return false;
    }
    if (xQueueSend(s_event_queue, event, 0) != pdTRUE) {
        ESP_LOGW(TAG, "event queue full; dropping event %u",
                 (unsigned)event->type);
        return false;
    }
    return true;
}

static int ble_gap_event_cb(struct ble_gap_event *event, void *arg);

static void ble_clear_tx_queues(void)
{
    if (s_response_queue != NULL) {
        (void)xQueueReset(s_response_queue);
    }
    if (s_status_queue != NULL) {
        (void)xQueueReset(s_status_queue);
    }
}

static void ble_advertise(void)
{
    uint16_t conn_handle;
    bool subscribed;
    ble_link_snapshot(&conn_handle, &subscribed, NULL);
    if (conn_handle != BLE_HS_CONN_HANDLE_NONE) {
        return;
    }

    struct ble_hs_adv_fields fields;
    memset(&fields, 0, sizeof(fields));
    fields.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
    fields.uuids128 = &s_service_uuid;
    fields.num_uuids128 = 1u;
    fields.uuids128_is_complete = 1u;
    int rc = ble_gap_adv_set_fields(&fields);
    if (rc != 0) {
        ESP_LOGE(TAG, "adv fields failed rc=%d", rc);
        return;
    }

    struct ble_hs_adv_fields rsp_fields;
    memset(&rsp_fields, 0, sizeof(rsp_fields));
    static const uint8_t name[] = BW_PROTO_DEVICE_NAME;
    rsp_fields.name = name;
    rsp_fields.name_len = (uint8_t)(sizeof(name) - 1u);
    rsp_fields.name_is_complete = 1u;
    rc = ble_gap_adv_rsp_set_fields(&rsp_fields);
    if (rc != 0) {
        ESP_LOGE(TAG, "scan response fields failed rc=%d", rc);
        return;
    }

    struct ble_gap_adv_params adv_params;
    memset(&adv_params, 0, sizeof(adv_params));
    adv_params.conn_mode = BLE_GAP_CONN_MODE_UND;
    adv_params.disc_mode = BLE_GAP_DISC_MODE_GEN;
    rc = ble_gap_adv_start(s_own_addr_type, NULL, BLE_HS_FOREVER,
                           &adv_params, ble_gap_event_cb, NULL);
    if (rc != 0 && rc != BLE_HS_EALREADY) {
        ESP_LOGE(TAG, "adv start failed rc=%d", rc);
    }
}

static int ble_gap_event_cb(struct ble_gap_event *event, void *arg)
{
    (void)arg;
    switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
        if (event->connect.status == 0) {
            taskENTER_CRITICAL(&s_link_mux);
            s_conn_handle = event->connect.conn_handle;
            s_subscribed = false;
            s_link_epoch++;
            taskEXIT_CRITICAL(&s_link_mux);
            bw_proto_reassembler_reset(&s_reassembler);
            ble_clear_tx_queues();
            ESP_LOGI(TAG, "connected handle=%u",
                     (unsigned)event->connect.conn_handle);
        } else {
            ESP_LOGW(TAG, "connect failed status=%d", event->connect.status);
            ble_advertise();
        }
        return 0;

    case BLE_GAP_EVENT_DISCONNECT:
        ESP_LOGI(TAG, "disconnected reason=%d", event->disconnect.reason);
        taskENTER_CRITICAL(&s_link_mux);
        s_conn_handle = BLE_HS_CONN_HANDLE_NONE;
        s_subscribed = false;
        s_link_epoch++;
        taskEXIT_CRITICAL(&s_link_mux);
        bw_proto_reassembler_reset(&s_reassembler);
        ble_clear_tx_queues();
        ble_advertise();
        return 0;

    case BLE_GAP_EVENT_SUBSCRIBE:
        if (event->subscribe.attr_handle == s_tx_val_handle) {
            taskENTER_CRITICAL(&s_link_mux);
            s_subscribed = event->subscribe.cur_notify != 0;
            taskEXIT_CRITICAL(&s_link_mux);
        }
        return 0;

    case BLE_GAP_EVENT_ADV_COMPLETE:
        ble_advertise();
        return 0;

    case BLE_GAP_EVENT_MTU:
        ESP_LOGI(TAG, "mtu=%u", (unsigned)event->mtu.value);
        return 0;

    default:
        return 0;
    }
}

static int ble_rx_access_cb(uint16_t conn_handle, uint16_t attr_handle,
                            struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    (void)conn_handle;
    (void)arg;
    if (attr_handle != s_rx_val_handle ||
        ctxt->op != BLE_GATT_ACCESS_OP_WRITE_CHR) {
        return BLE_ATT_ERR_REQ_NOT_SUPPORTED;
    }

    /*
     * Protocol chunks are 3..20 bytes. Read at most 20 bytes; an oversized
     * write is rejected by the chunk envelope check using length 21 without
     * reading past the local buffer.
     */
    uint8_t chunk[BW_ATT_SAFE_PAYLOAD];
    uint16_t om_len = OS_MBUF_PKTLEN(ctxt->om);
    uint16_t feed_len;
    if (om_len > sizeof(chunk)) {
        feed_len = (uint16_t)(sizeof(chunk) + 1u);
    } else {
        uint16_t flat_len = 0u;
        if (om_len > 0u) {
            int rc = ble_hs_mbuf_to_flat(ctxt->om, chunk, om_len, &flat_len);
            if (rc != 0) {
                return BLE_ATT_ERR_UNLIKELY;
            }
        }
        feed_len = flat_len;
    }

    bw_ble_event_t event;
    memset(&event, 0, sizeof(event));
    event.now_ms = ble_now_ms();
    uint16_t conn_h = BLE_HS_CONN_HANDLE_NONE;
    bool subscribed = false;
    ble_link_snapshot(&conn_h, &subscribed, &event.link_epoch);
    (void)conn_h;
    (void)subscribed;
    uint16_t frame_len = 0u;
    bw_proto_feed_result_t result = bw_proto_reassembler_feed(
        &s_reassembler, chunk, feed_len, event.now_ms, event.frame,
        (uint16_t)sizeof(event.frame), &frame_len);

    if (result.status == BW_PROTO_FEED_COMPLETE) {
        event.type = BW_BLE_EVENT_RX_FRAME;
        event.frame_len = frame_len;
        (void)ble_post_event(&event);
    } else if (result.status == BW_PROTO_FEED_ERROR) {
        event.type = BW_BLE_EVENT_CHUNK_ERROR;
        event.error_code = result.error_code;
        event.has_seq = result.has_seq;
        event.seq = result.seq;
        event.has_opcode = result.has_opcode;
        event.opcode = result.opcode;
        (void)ble_post_event(&event);
    }
    return 0;
}

static int ble_tx_access_cb(uint16_t conn_handle, uint16_t attr_handle,
                            struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    (void)conn_handle;
    (void)attr_handle;
    (void)ctxt;
    (void)arg;
    return BLE_ATT_ERR_REQ_NOT_SUPPORTED;
}

static const struct ble_gatt_svc_def s_gatt_svcs[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = &s_service_uuid.u,
        .characteristics =
            (struct ble_gatt_chr_def[]){
                {
                    .uuid = &s_rx_uuid.u,
                    .access_cb = ble_rx_access_cb,
                    .flags = BLE_GATT_CHR_F_WRITE |
                             BLE_GATT_CHR_F_WRITE_NO_RSP,
                    .val_handle = &s_rx_val_handle,
                },
                {
                    .uuid = &s_tx_uuid.u,
                    .access_cb = ble_tx_access_cb,
                    .flags = BLE_GATT_CHR_F_NOTIFY,
                    .val_handle = &s_tx_val_handle,
                },
                {0},
            },
    },
    {0},
};

static void ble_tx_send_item(const bw_ble_tx_item_t *item)
{
    uint16_t conn_handle;
    bool subscribed;
    ble_link_snapshot(&conn_handle, &subscribed, NULL);
    if (conn_handle == BLE_HS_CONN_HANDLE_NONE || !subscribed ||
        item->len == 0u || item->len > BW_MAX_FRAME_LEN) {
        return;
    }

    uint16_t chunk_count = bw_proto_chunk_count(item->len);
    for (uint16_t i = 0; i < chunk_count; i++) {
        uint16_t current_conn;
        bool current_subscribed;
        ble_link_snapshot(&current_conn, &current_subscribed, NULL);
        if (current_conn != conn_handle || !current_subscribed) {
            return; /* drop remainder on link loss; next frame starts at 0 */
        }
        uint8_t chunk[BW_ATT_SAFE_PAYLOAD];
        uint16_t chunk_len = 0u;
        if (!bw_proto_make_chunk(item->data, item->len, i, chunk,
                                 &chunk_len)) {
            return;
        }
        struct os_mbuf *om =
            ble_hs_mbuf_from_flat(chunk, chunk_len);
        if (om == NULL) {
            ESP_LOGE(TAG, "out of mbufs for notification");
            return;
        }
        int rc = ble_gatts_notify_custom(conn_handle, s_tx_val_handle, om);
        if (rc != 0) {
            ESP_LOGE(TAG, "notify failed rc=%d", rc);
            return;
        }
    }
}

static void ble_tx_task(void *arg)
{
    (void)arg;
    for (;;) {
        (void)ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        for (;;) {
            bw_ble_tx_item_t item;
            if (xQueueReceive(s_response_queue, &item, 0) == pdTRUE) {
                ble_tx_send_item(&item);
                continue;
            }
            if (xQueueReceive(s_status_queue, &item, 0) == pdTRUE) {
                ble_tx_send_item(&item);
                continue;
            }
            break;
        }
    }
}

static void ble_on_reset(int reason)
{
    ESP_LOGE(TAG, "NimBLE host reset reason=%d", reason);
}

static void ble_on_sync(void)
{
    int rc = ble_hs_util_ensure_addr(0);
    if (rc != 0) {
        ESP_LOGE(TAG, "ensure_addr failed rc=%d", rc);
        return;
    }
    rc = ble_hs_id_infer_auto(0, &s_own_addr_type);
    if (rc != 0) {
        ESP_LOGE(TAG, "infer_auto failed rc=%d", rc);
        return;
    }
    ble_advertise();
}

static void ble_host_task(void *param)
{
    (void)param;
    nimble_port_run();
    nimble_port_freertos_deinit();
}

esp_err_t ble_srv_start(void)
{
    s_event_queue =
        xQueueCreate(BW_BLE_EVENT_QUEUE_LEN, sizeof(bw_ble_event_t));
    s_response_queue = xQueueCreate(BW_BLE_RESPONSE_QUEUE_LEN,
                                    sizeof(bw_ble_tx_item_t));
    s_status_queue = xQueueCreate(1, sizeof(bw_ble_tx_item_t));
    if (s_event_queue == NULL || s_response_queue == NULL ||
        s_status_queue == NULL) {
        ESP_LOGE(TAG, "failed to allocate BLE queues");
        return ESP_ERR_NO_MEM;
    }
    if (xTaskCreate(ble_tx_task, "bw_ble_tx", 4096, NULL,
                    configMAX_PRIORITIES - 4, &s_tx_task) != pdPASS) {
        ESP_LOGE(TAG, "failed to create BLE TX task");
        return ESP_ERR_NO_MEM;
    }
    bw_proto_reassembler_reset(&s_reassembler);

    esp_err_t ret = nimble_port_init();
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "nimble_port_init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    /* v0.1: no pairing/bonding/encryption (docs/protocol.md section 2.1). */
    ble_hs_cfg.reset_cb = ble_on_reset;
    ble_hs_cfg.sync_cb = ble_on_sync;
    ble_hs_cfg.store_status_cb = ble_store_util_status_rr;
    ble_hs_cfg.sm_bonding = 0;
    ble_hs_cfg.sm_mitm = 0;
    ble_hs_cfg.sm_sc = 0;
    ble_hs_cfg.sm_io_cap = BLE_SM_IO_CAP_NO_IO;

    int rc = 0;
#if CONFIG_BT_NIMBLE_GAP_SERVICE
    ble_svc_gap_init();
    rc = ble_svc_gap_device_name_set(BW_PROTO_DEVICE_NAME);
    if (rc != 0) {
        ESP_LOGE(TAG, "device_name_set failed rc=%d", rc);
        return ESP_FAIL;
    }
#endif
    ble_svc_gatt_init();
    rc = ble_gatts_count_cfg(s_gatt_svcs);
    if (rc != 0) {
        ESP_LOGE(TAG, "gatts_count_cfg failed rc=%d", rc);
        return ESP_FAIL;
    }
    rc = ble_gatts_add_svcs(s_gatt_svcs);
    if (rc != 0) {
        ESP_LOGE(TAG, "gatts_add_svcs failed rc=%d", rc);
        return ESP_FAIL;
    }
    ble_store_config_init();

    nimble_port_freertos_init(ble_host_task);
    ESP_LOGI(TAG, "GATT service ready; advertising as %s",
             BW_PROTO_DEVICE_NAME);
    return ESP_OK;
}

void ble_srv_get_link_state(bw_ble_link_state_t *state)
{
    if (state == NULL) {
        return;
    }
    taskENTER_CRITICAL(&s_link_mux);
    state->connected = (s_conn_handle != BLE_HS_CONN_HANDLE_NONE);
    state->epoch = s_link_epoch;
    state->notifications_enabled = s_subscribed;
    taskEXIT_CRITICAL(&s_link_mux);
}

bool ble_srv_receive_event(bw_ble_event_t *event, uint32_t timeout_ms)
{
    if (s_event_queue == NULL || event == NULL) {
        return false;
    }
    TickType_t ticks = (timeout_ms == 0u) ? 0 : pdMS_TO_TICKS(timeout_ms);
    return xQueueReceive(s_event_queue, event, ticks) == pdTRUE;
}

bool ble_srv_can_enqueue_response(void)
{
    return s_response_queue != NULL &&
           uxQueueSpacesAvailable(s_response_queue) > 0u;
}

static bool ble_enqueue_tx(QueueHandle_t queue, const uint8_t *frame,
                           size_t len, bool overwrite)
{
    if (queue == NULL || frame == NULL || len == 0u ||
        len > BW_MAX_FRAME_LEN) {
        return false;
    }
    bw_ble_tx_item_t item;
    item.len = (uint16_t)len;
    memcpy(item.data, frame, len);
    BaseType_t ok = overwrite ? xQueueOverwrite(queue, &item)
                              : xQueueSend(queue, &item, 0);
    if (ok != pdTRUE) {
        return false;
    }
    if (s_tx_task != NULL) {
        xTaskNotifyGive(s_tx_task);
    }
    return true;
}

bool ble_srv_enqueue_response(const uint8_t *frame, size_t len)
{
    return ble_enqueue_tx(s_response_queue, frame, len, false);
}

bool ble_srv_enqueue_status(const uint8_t *frame, size_t len)
{
    return ble_enqueue_tx(s_status_queue, frame, len, true);
}
