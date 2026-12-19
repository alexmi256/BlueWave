#ifndef BLUEWAVE_PRESET_WORKER_H
#define BLUEWAVE_PRESET_WORKER_H

/*
 * Off-render preset storage worker (issue #18): Flash/NVS I/O must not run
 * on the audio/render task. The render task submits a prepared job with a
 * non-blocking queue send, keeps rendering, and polls the result at a later
 * render block boundary.
 */

#include <stdbool.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

#include "presets.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    QueueHandle_t req_queue;
    QueueHandle_t res_queue;
    TaskHandle_t task;
    bw_preset_store_t store;
    bw_preset_job_request_t req_scratch;
    bw_preset_job_result_t res_scratch;
} bw_preset_worker_t;

/* Start the worker task with its own preset store over *backend. */
esp_err_t bw_preset_worker_start(bw_preset_worker_t *worker,
                                 const bw_preset_backend_t *backend);

/* Non-blocking render-task callbacks for bw_control_config_t. */
bool bw_preset_worker_submit(void *ctx,
                             const bw_preset_job_request_t *request);
bool bw_preset_worker_poll(void *ctx, bw_preset_job_result_t *result);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_PRESET_WORKER_H */
