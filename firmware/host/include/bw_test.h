#ifndef BLUEWAVE_HOST_TEST_H
#define BLUEWAVE_HOST_TEST_H

/* Minimal host assertion harness for pure firmware modules (C11, no deps). */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define BW_TEST_ASSERT(condition)                                             \
    do {                                                                      \
        if (!(condition)) {                                                   \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__,           \
                    #condition);                                              \
            exit(EXIT_FAILURE);                                               \
        }                                                                     \
    } while (0)

#define BW_TEST_ASSERT_STR_EQ(expected, actual)                              \
    do {                                                                      \
        const char *bw_expected_ = (expected);                                \
        const char *bw_actual_ = (actual);                                    \
        if (strcmp(bw_expected_, bw_actual_) != 0) {                          \
            fprintf(stderr, "FAIL %s:%d: expected \"%s\", got \"%s\"\n",      \
                    __FILE__, __LINE__, bw_expected_, bw_actual_);            \
            exit(EXIT_FAILURE);                                               \
        }                                                                     \
    } while (0)

#define BW_TEST_PASS(message)                                                 \
    do {                                                                      \
        printf("PASS %s\n", (message));                                       \
    } while (0)

#endif /* BLUEWAVE_HOST_TEST_H */
