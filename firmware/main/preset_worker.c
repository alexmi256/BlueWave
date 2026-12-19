#include "preset_worker.h"

#include <string.h>

static void preset_worker_task(void *arg)
{
    bw_preset_worker_t *worker = (bw_preset_worker_t *)arg;
    for (;;) {
        if (xQueueReceive(worker->req_queue, &worker->req_scratch,
                          portMAX_DELAY) != pdTRUE) {
            continue;
        }
        bw_preset_job_execute(&worker->store, &worker->req_scratch,
                              &worker->res_scratch);
        (void)xQueueSend(worker->res_queue, &worker->res_scratch,
                         portMAX_DELAY);
    }
}

esp_err_t bw_preset_worker_start(bw_preset_worker_t *worker,
                                 const bw_preset_backend_t *backend)
{
    if (worker == NULL || backend == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    memset(worker, 0, sizeof(*worker));
    bw_preset_store_init(&worker->store, backend);
    worker->req_queue =
        xQueueCreate(1, sizeof(bw_preset_job_request_t));
    worker->res_queue =
        xQueueCreate(1, sizeof(bw_preset_job_result_t));
    if (worker->req_queue == NULL || worker->res_queue == NULL) {
        if (worker->req_queue != NULL) {
            vQueueDelete(worker->req_queue);
        }
        if (worker->res_queue != NULL) {
            vQueueDelete(worker->res_queue);
        }
        memset(worker, 0, sizeof(*worker));
        return ESP_ERR_NO_MEM;
    }
    if (xTaskCreate(preset_worker_task, "bw_presets", 6144, worker,
                    configMAX_PRIORITIES - 3, &worker->task) != pdPASS) {
        vQueueDelete(worker->req_queue);
        vQueueDelete(worker->res_queue);
        memset(worker, 0, sizeof(*worker));
        return ESP_ERR_NO_MEM;
    }
    return ESP_OK;
}

bool bw_preset_worker_submit(void *ctx,
                             const bw_preset_job_request_t *request)
{
    bw_preset_worker_t *worker = (bw_preset_worker_t *)ctx;
    if (worker == NULL || worker->req_queue == NULL || request == NULL) {
        return false;
    }
    return xQueueSend(worker->req_queue, request, 0) == pdTRUE;
}

bool bw_preset_worker_poll(void *ctx, bw_preset_job_result_t *result)
{
    bw_preset_worker_t *worker = (bw_preset_worker_t *)ctx;
    if (worker == NULL || worker->res_queue == NULL || result == NULL) {
        return false;
    }
    return xQueueReceive(worker->res_queue, result, 0) == pdTRUE;
}
