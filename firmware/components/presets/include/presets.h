#ifndef BLUEWAVE_PRESETS_H
#define BLUEWAVE_PRESETS_H

/*
 * Preset serialization and named-preset store (docs/protocol.md section 7.4,
 * docs/02-architecture.md section 3.5, issue #18).
 *
 * This module is pure: no ESP-IDF calls, no heap allocation and no NVS access
 * directly. Serialization uses the exact BWP1 blob envelope of protocol
 * section 7.4.6. The named store talks only through a thin backend interface
 * (16 slot blobs + one autoplay metadata blob); the NVS adapter lives in
 * presets_nvs.c and hosts inject a RAM backend in tests.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "safety_limits.h"
#include "sequencer.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BW_PRESET_BLOB_MAGIC_0 0x42u /* 'B' */
#define BW_PRESET_BLOB_MAGIC_1 0x57u /* 'W' */
#define BW_PRESET_BLOB_MAGIC_2 0x50u /* 'P' */
#define BW_PRESET_BLOB_MAGIC_3 0x31u /* '1' */
#define BW_PRESET_BLOB_VERSION 1u
#define BW_PRESET_BLOB_HEADER_LEN 36u
#define BW_PRESET_BLOB_OVERHEAD 38u /* header 36 + CRC 16 2 */
#define BW_PRESET_BLOB_STEPS_OFFSET 36u
#define BW_PRESET_BLOB_MAX_LEN \
    (BW_PRESET_BLOB_OVERHEAD + \
     (BW_MAX_SEQUENCE_STEPS * BW_SEQUENCER_WIRE_STEP_SIZE)) /* 3366 B */

/* Result codes match docs/protocol.md section 8 result bytes. */
typedef enum {
    BW_PRESET_OK = 0x00,
    BW_PRESET_ERR_BAD_FRAME = 0x01,
    BW_PRESET_ERR_BAD_ARGUMENT = 0x05,
    BW_PRESET_ERR_INVALID_STATE = 0x06,
    BW_PRESET_ERR_PRESET_NOT_FOUND = 0x0B,
    BW_PRESET_ERR_PRESET_INVALID = 0x0C,
    BW_PRESET_ERR_STORAGE_FULL = 0x0D,
    BW_PRESET_ERR_STORAGE_IO = 0x0E
} bw_preset_result_t;

/* Backend raw-storage result. */
typedef enum {
    BW_PRESET_IO_OK = 0,
    BW_PRESET_IO_NOT_FOUND = 1,
    BW_PRESET_IO_ERROR = 2,
    BW_PRESET_IO_INVALID = 3
} bw_preset_io_result_t;

/*
 * Thin storage backend contract. Slots are 0..BW_MAX_PRESETS-1 and each
 * holds one complete BWP1 blob. The autoplay metadata is one separate record
 * (enabled flag + 0..24 byte name). Implementations must persist before
 * returning IO_OK and must leave any previous value intact on error.
 */
typedef struct {
    void *ctx;
    bw_preset_io_result_t (*read_slot)(
        void *ctx, uint8_t slot, uint8_t *out, size_t out_cap, size_t *out_len);
    bw_preset_io_result_t (*write_slot)(
        void *ctx, uint8_t slot, const uint8_t *data, size_t len);
    bw_preset_io_result_t (*erase_slot)(void *ctx, uint8_t slot);
    bw_preset_io_result_t (*read_autoplay)(
        void *ctx, uint8_t *enabled, char name[BW_MAX_PRESET_NAME_LEN + 1u],
        uint8_t *name_len);
    bw_preset_io_result_t (*write_autoplay)(
        void *ctx, uint8_t enabled, const char *name, uint8_t name_len);
} bw_preset_backend_t;

/* Store context: backend pointer + one scratch buffer sized for max blob. */
typedef struct {
    const bw_preset_backend_t *backend;
    uint8_t scratch[BW_PRESET_BLOB_MAX_LEN];
} bw_preset_store_t;

typedef struct {
    uint8_t count;
    uint8_t autoplay_enabled;
    uint8_t autoplay_name_len;
    char autoplay_name[BW_MAX_PRESET_NAME_LEN + 1u];
    uint8_t name_len[BW_MAX_PRESETS];
    char names[BW_MAX_PRESETS][BW_MAX_PRESET_NAME_LEN + 1u];
} bw_preset_list_t;

#define BW_PRESET_LIST_MAX_DATA 427u

/*
 * Off-render preset job for the app's NVS worker task: the render/control
 * task prepares one request without touching NVS, a worker executes it via
 * bw_preset_job_execute() against its own store, and the render/control task
 * applies the result at a block boundary.
 */
typedef enum {
    BW_PRESET_JOB_SAVE = 1,
    BW_PRESET_JOB_LOAD = 2,
    BW_PRESET_JOB_DELETE = 3,
    BW_PRESET_JOB_LIST = 4,
    BW_PRESET_JOB_SET_AUTOPLAY = 5
} bw_preset_job_kind_t;

typedef struct {
    uint8_t kind;    /* bw_preset_job_kind_t */
    uint8_t enabled; /* SET_AUTOPLAY */
    uint8_t name_len;
    char name[BW_MAX_PRESET_NAME_LEN + 1u];
    bw_seq_table_t table; /* SAVE snapshot of the active table */
} bw_preset_job_request_t;

typedef struct {
    bw_preset_result_t result;
    uint8_t has_table;
    uint8_t autoplay_enabled;
    uint16_t data_len;
    union {
        bw_seq_table_t table; /* LOAD decoded active table */
        uint8_t data[BW_PRESET_LIST_MAX_DATA]; /* LIST response data */
    } payload;
} bw_preset_job_result_t;

/* CRC-16/CCITT-FALSE (same parameters as protocol section 3). */
uint16_t bw_preset_crc16(const uint8_t *data, size_t len);

/* Printable ASCII 0x20..0x7E, length 1..24, no NUL (protocol section 7.4). */
bool bw_preset_name_valid(const char *name, uint8_t name_len);

/* Exact blob length for a valid step count (1..128), or 0 if invalid. */
uint16_t bw_preset_blob_length(uint16_t step_count);

/*
 * Serialize a named active-table snapshot into the BWP1 blob envelope.
 * Validates name, loop mode/count, step count and every step field
 * (already-normalized step records per section 7.4.6). Returns OK only when
 * the complete blob including CRC was written.
 */
bw_preset_result_t bw_preset_blob_encode(
    const char *name, uint8_t name_len, const bw_seq_table_t *table,
    uint8_t *out, size_t out_cap, size_t *out_len);

/*
 * Validate and decode a complete BWP1 blob. Any magic/version/length/CRC/
 * field/step error returns BW_PRESET_ERR_PRESET_INVALID and leaves outputs
 * unchanged (never partially applied). On success fills *table_out and the
 * optional name outputs.
 */
bw_preset_result_t bw_preset_blob_decode(
    const uint8_t *blob, size_t blob_len, bw_seq_table_t *table_out,
    char name_out[BW_MAX_PRESET_NAME_LEN + 1u], uint8_t *name_len_out);

/* Initialize a store with a backend (NULL backend => STORAGE_IO errors). */
void bw_preset_store_init(bw_preset_store_t *store,
                          const bw_preset_backend_t *backend);

/* Save/overwrite a named snapshot of table (active sequence). */
bw_preset_result_t bw_preset_store_save(
    bw_preset_store_t *store, const char *name, uint8_t name_len,
    const bw_seq_table_t *table);

/* Load a named snapshot into *table_out (atomic on success). */
bw_preset_result_t bw_preset_store_load(
    bw_preset_store_t *store, const char *name, uint8_t name_len,
    bw_seq_table_t *table_out);

/*
 * Delete a named preset. If it was the autoplay preset, autoplay is disabled
 * and the optional *autoplay_enabled_after reflects the resulting stored flag.
 */
bw_preset_result_t bw_preset_store_delete(
    bw_preset_store_t *store, const char *name, uint8_t name_len,
    uint8_t *autoplay_enabled_after);

/* Read stored autoplay setting (NOT_FOUND/no metadata => disabled, OK). */
bw_preset_result_t bw_preset_store_get_autoplay(
    bw_preset_store_t *store, uint8_t *enabled,
    char name[BW_MAX_PRESET_NAME_LEN + 1u], uint8_t *name_len);

/* Persist autoplay flag+name; enabled=1 requires an existing named preset. */
bw_preset_result_t bw_preset_store_set_autoplay(
    bw_preset_store_t *store, uint8_t enabled, const char *name,
    uint8_t name_len);

/* List all stored preset names sorted ascending by raw ASCII bytes. */
bw_preset_result_t bw_preset_store_list(
    bw_preset_store_t *store, bw_preset_list_t *out);

/* Encode LIST_PRESETS response data (protocol section 7.4.4, max 427 B). */
bool bw_preset_list_encode(const bw_preset_list_t *list, uint8_t *out,
                           size_t out_cap, size_t *out_len);

/*
 * Boot/autoplay load: never partially applies. If autoplay is disabled the
 * result is OK and *table_out is untouched. If enabled, a valid preset is
 * decoded into *table_out (result OK); missing returns PRESET_NOT_FOUND and
 * corrupt/wrong-version/invalid returns PRESET_INVALID. *autoplay_enabled_out
 * reports the stored flag (so status can show it even when boot fails).
 */
bw_preset_result_t bw_preset_store_boot(
    bw_preset_store_t *store, bw_seq_table_t *table_out,
    uint8_t *autoplay_enabled_out);

/*
 * Execute one prepared preset job against *store. Intended for a dedicated
 * storage worker task (NVS I/O must stay off the audio/render task).
 */
void bw_preset_job_execute(bw_preset_store_t *store,
                           const bw_preset_job_request_t *request,
                           bw_preset_job_result_t *result);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_PRESETS_H */
