#ifndef BLUEWAVE_ZIGBEE_LOCAL_GUARD_H
#define BLUEWAVE_ZIGBEE_LOCAL_GUARD_H

/*
 * Task-scoped guard for local ZCL attribute updates (issue #109).
 *
 * ESP-Zigbee-SDK 2.1.1 invokes the registered custom-cluster write callback
 * from ezb_zcl_set_attr_value() as well as from remote ZCL writes. The sync
 * task enters this guard with its own task token around local attribute sync
 * so write_attr_cb can tell a local descriptor update from a remote write.
 * Only the task that entered the guard matches; callbacks running on any
 * other task (including the Zigbee mainloop handling coordinator writes)
 * remain unaffected even while the guard is held.
 *
 * Pure C11 atomics; host-testable and lock-free on 32-bit targets.
 */

#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    atomic_uintptr_t owner;
} bw_zb_local_guard_t;

void bw_zb_local_guard_init(bw_zb_local_guard_t *guard);

/* Claim the guard for `token` (a non-zero, stable task/context token).
 * Returns false when the guard is invalid, the token is zero, or another
 * owner already holds it. */
bool bw_zb_local_guard_enter(bw_zb_local_guard_t *guard, uintptr_t token);

/* Release the guard only if `token` still owns it. */
void bw_zb_local_guard_leave(bw_zb_local_guard_t *guard, uintptr_t token);

/* True only when `token` currently holds the guard. */
bool bw_zb_local_guard_is_local(const bw_zb_local_guard_t *guard,
                                uintptr_t token);

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_ZIGBEE_LOCAL_GUARD_H */
