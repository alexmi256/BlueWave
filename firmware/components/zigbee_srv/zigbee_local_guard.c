#include "zigbee_local_guard.h"

_Static_assert(ATOMIC_POINTER_LOCK_FREE == 2,
               "Zigbee local update guard requires lock-free pointer atomics");

void bw_zb_local_guard_init(bw_zb_local_guard_t *guard)
{
    if (guard != NULL) {
        atomic_init(&guard->owner, (uintptr_t)0u);
    }
}

bool bw_zb_local_guard_enter(bw_zb_local_guard_t *guard, uintptr_t token)
{
    if (guard == NULL || token == (uintptr_t)0u) {
        return false;
    }
    uintptr_t expected = (uintptr_t)0u;
    return atomic_compare_exchange_strong_explicit(
        &guard->owner, &expected, token, memory_order_acq_rel,
        memory_order_acquire);
}

void bw_zb_local_guard_leave(bw_zb_local_guard_t *guard, uintptr_t token)
{
    if (guard == NULL || token == (uintptr_t)0u) {
        return;
    }
    uintptr_t expected = token;
    (void)atomic_compare_exchange_strong_explicit(
        &guard->owner, &expected, (uintptr_t)0u, memory_order_release,
        memory_order_relaxed);
}

bool bw_zb_local_guard_is_local(const bw_zb_local_guard_t *guard,
                                uintptr_t token)
{
    if (guard == NULL || token == (uintptr_t)0u) {
        return false;
    }
    return atomic_load_explicit(&guard->owner, memory_order_acquire) == token;
}
