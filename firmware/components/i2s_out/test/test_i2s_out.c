#include "bw_test.h"
#include "i2s_board.h"
#include "i2s_frame.h"

#include <stdlib.h>
#include <string.h>

#if defined(BW_BOARD_H2)
#define TEST_BOARD_NAME "h2"
#define TEST_BOARD_TARGET "esp32h2"
#define TEST_EXPECT_WS 10
#define TEST_EXPECT_BCLK 11
#define TEST_EXPECT_DOUT 12
#elif defined(BW_BOARD_S3)
#define TEST_BOARD_NAME "s3"
#define TEST_BOARD_TARGET "esp32s3"
#define TEST_EXPECT_WS 4
#define TEST_EXPECT_BCLK 5
#define TEST_EXPECT_DOUT 6
#else
#error "host test must define BW_BOARD_S3 or BW_BOARD_H2"
#endif

#ifdef BW_TEST_WRAP_ALLOC
static int g_alloc_guard;
static unsigned g_alloc_calls;

extern void *__real_malloc(size_t size);
extern void *__real_calloc(size_t count, size_t size);
extern void *__real_realloc(void *ptr, size_t size);
extern void __real_free(void *ptr);

void *__wrap_malloc(size_t size)
{
    if (g_alloc_guard) {
        g_alloc_calls++;
    }
    return __real_malloc(size);
}

void *__wrap_calloc(size_t count, size_t size)
{
    if (g_alloc_guard) {
        g_alloc_calls++;
    }
    return __real_calloc(count, size);
}

void *__wrap_realloc(void *ptr, size_t size)
{
    if (g_alloc_guard) {
        g_alloc_calls++;
    }
    return __real_realloc(ptr, size);
}

void __wrap_free(void *ptr)
{
    if (g_alloc_guard) {
        g_alloc_calls++;
    }
    __real_free(ptr);
}
#endif

static void test_board_pins_and_profiles(void)
{
    /* Board selection and pin set: S3 WS/LRC=GPIO4, BCLK=GPIO5, DIN=GPIO6;
     * H2 SuperMini WS/LRC=GPIO10, BCLK=GPIO11, DIN=GPIO12. Consecutive
     * left-header pins follow MAX98357A order LRC, BCLK, DIN (no crossed
     * cable). The host CTest suite compiles this file once per board. */
    BW_TEST_ASSERT_STR_EQ(TEST_BOARD_NAME, BW_BOARD_NAME);
    BW_TEST_ASSERT_STR_EQ(TEST_BOARD_TARGET, BW_BOARD_TARGET);
    BW_TEST_ASSERT(BW_BOARD_GPIO_BCLK == TEST_EXPECT_BCLK);
    BW_TEST_ASSERT(BW_BOARD_GPIO_WS == TEST_EXPECT_WS);
    BW_TEST_ASSERT(BW_BOARD_GPIO_DOUT == TEST_EXPECT_DOUT);
    BW_TEST_ASSERT(BW_I2S_GPIO_BCLK == TEST_EXPECT_BCLK);
    BW_TEST_ASSERT(BW_I2S_GPIO_WS == TEST_EXPECT_WS);
    BW_TEST_ASSERT(BW_I2S_GPIO_DOUT == TEST_EXPECT_DOUT);
    BW_TEST_ASSERT(BW_I2S_GPIO_BCLK != BW_I2S_GPIO_WS);
    BW_TEST_ASSERT(BW_I2S_GPIO_BCLK != BW_I2S_GPIO_DOUT);
    BW_TEST_ASSERT(BW_I2S_GPIO_WS != BW_I2S_GPIO_DOUT);
    /* Physical header order matches MAX98357A LRC, BCLK, DIN order. */
    BW_TEST_ASSERT(BW_I2S_GPIO_WS < BW_I2S_GPIO_BCLK);
    BW_TEST_ASSERT(BW_I2S_GPIO_BCLK < BW_I2S_GPIO_DOUT);
    BW_TEST_ASSERT(BW_BOARD_GPIO_WS < BW_BOARD_GPIO_BCLK);
    BW_TEST_ASSERT(BW_BOARD_GPIO_BCLK < BW_BOARD_GPIO_DOUT);
    BW_TEST_ASSERT(BW_I2S_PORT_NUM == 0);

#if defined(BW_BOARD_H2)
    /* H2 SuperMini left-header pins must avoid in-package flash GPIO6/7/15-21,
     * strapping/BOOT/RGB/LED GPIO8/9/13/25, native USB GPIO26/27 and UART0
     * GPIO23/24. */
    const int reserved[] = {6, 7, 8, 9, 13, 15, 16, 17, 18, 19, 20, 21,
                            23, 24, 25, 26, 27};
    const int pins[] = {BW_I2S_GPIO_BCLK, BW_I2S_GPIO_WS, BW_I2S_GPIO_DOUT};
    for (size_t p = 0; p < sizeof(pins) / sizeof(pins[0]); p++) {
        BW_TEST_ASSERT(pins[p] >= 10 && pins[p] <= 14);
        for (size_t r = 0; r < sizeof(reserved) / sizeof(reserved[0]); r++) {
            BW_TEST_ASSERT(pins[p] != reserved[r]);
        }
    }
#else
    BW_TEST_ASSERT(BW_I2S_GPIO_WS == 4);
    BW_TEST_ASSERT(BW_I2S_GPIO_BCLK == 5);
    BW_TEST_ASSERT(BW_I2S_GPIO_DOUT == 6);
#endif

    /* Both output profiles exist on both boards and report the same fitted
     * slot masks; std_bringup = motor 1, tdm8_16 = motors 1-3. */
    const bw_i2s_profile_info_t *std =
        bw_i2s_profile_info(BW_I2S_PROFILE_STD_BRINGUP);
    const bw_i2s_profile_info_t *tdm =
        bw_i2s_profile_info(BW_I2S_PROFILE_TDM8_16);
    BW_TEST_ASSERT(std != NULL);
    BW_TEST_ASSERT(tdm != NULL);
    BW_TEST_ASSERT(std->active_mask == 0x01u);
    BW_TEST_ASSERT(tdm->active_mask == 0x07u);
    BW_TEST_ASSERT(std->sample_rate_hz == BW_I2S_SAMPLE_RATE_HZ);
    BW_TEST_ASSERT(tdm->sample_rate_hz == BW_I2S_SAMPLE_RATE_HZ);
    BW_TEST_ASSERT(std->frame_bits == 2u * BW_I2S_SLOT_BITS);
    BW_TEST_ASSERT(tdm->frame_bits == 8u * BW_I2S_SLOT_BITS);
    BW_TEST_ASSERT(std->total_slots == BW_I2S_STD_TOTAL_SLOTS);
    BW_TEST_ASSERT(tdm->total_slots == BW_I2S_TDM_TOTAL_SLOTS);

    BW_TEST_PASS("board pin set and profile combinations match board table");
}

static void test_profile_constants(void)
{
    /* Hardware pins and engine rate shared by both profiles (docs/05). */
    BW_TEST_ASSERT(BW_I2S_PORT_NUM == 0);
    BW_TEST_ASSERT(BW_I2S_GPIO_BCLK == TEST_EXPECT_BCLK);
    BW_TEST_ASSERT(BW_I2S_GPIO_WS == TEST_EXPECT_WS);
    BW_TEST_ASSERT(BW_I2S_GPIO_DOUT == TEST_EXPECT_DOUT);
    BW_TEST_ASSERT(BW_I2S_SAMPLE_RATE_HZ == 16000u);
    BW_TEST_ASSERT(BW_I2S_DATA_BITS == 16u);
    BW_TEST_ASSERT(BW_I2S_SLOT_BITS == 16u);
    BW_TEST_ASSERT(BW_I2S_VOICES == 3u);

    /* std_bringup: Philips 2 x 16-bit, 16 kHz, mono-left, motor 1 only. */
    const bw_i2s_profile_info_t *std =
        bw_i2s_profile_info(BW_I2S_PROFILE_STD_BRINGUP);
    BW_TEST_ASSERT(std != NULL);
    BW_TEST_ASSERT_STR_EQ("std_bringup", std->name);
    BW_TEST_ASSERT_STR_EQ("philips-2slot-16bit-mono-left", std->format);
    BW_TEST_ASSERT(std->sample_rate_hz == 16000u);
    BW_TEST_ASSERT(std->data_bits == 16u);
    BW_TEST_ASSERT(std->slot_bits == 16u);
    BW_TEST_ASSERT(std->total_slots == 2u);
    BW_TEST_ASSERT(std->active_mask == 0x01u);
    BW_TEST_ASSERT(std->slot_mask == 0x01u);
    BW_TEST_ASSERT(std->frame_bits == 32u);
    BW_TEST_ASSERT(std->bclk_hz == 512000u);
    BW_TEST_ASSERT(std->ws_pulse_bclk == 16u);
    BW_TEST_ASSERT(std->dma_samples_per_frame == 1u);
    BW_TEST_ASSERT(std->skip_mask == false);
    BW_TEST_ASSERT(bw_i2s_profile_active_mask(BW_I2S_PROFILE_STD_BRINGUP) ==
                   0x01u);

    /* tdm8_16: 8 x 16-bit = 128 BCLK/frame, 16 kHz -> 2.048 MHz BCLK,
     * PCM-short 1-BCLK WS pulse, slots 0-2 enabled, skip_mask false. */
    const bw_i2s_profile_info_t *tdm =
        bw_i2s_profile_info(BW_I2S_PROFILE_TDM8_16);
    BW_TEST_ASSERT(tdm != NULL);
    BW_TEST_ASSERT_STR_EQ("tdm8_16", tdm->name);
    BW_TEST_ASSERT_STR_EQ("tdm8x16-pcm-short-slots0-2", tdm->format);
    BW_TEST_ASSERT(tdm->sample_rate_hz == 16000u);
    BW_TEST_ASSERT(tdm->data_bits == 16u);
    BW_TEST_ASSERT(tdm->slot_bits == 16u);
    BW_TEST_ASSERT(tdm->total_slots == 8u);
    BW_TEST_ASSERT(tdm->active_mask == 0x07u);
    BW_TEST_ASSERT(tdm->slot_mask == 0x07u);
    BW_TEST_ASSERT(tdm->slot_mask == (0x01u | 0x02u | 0x04u));
    BW_TEST_ASSERT(tdm->frame_bits == 128u);
    BW_TEST_ASSERT(tdm->frame_bits == 8u * 16u);
    BW_TEST_ASSERT(tdm->bclk_hz == 2048000u);
    BW_TEST_ASSERT(tdm->bclk_hz == tdm->frame_bits * tdm->sample_rate_hz);
    BW_TEST_ASSERT(tdm->ws_pulse_bclk == 1u);
    BW_TEST_ASSERT(tdm->dma_samples_per_frame == 3u);
    BW_TEST_ASSERT(tdm->skip_mask == false);
    BW_TEST_ASSERT(bw_i2s_profile_active_mask(BW_I2S_PROFILE_TDM8_16) ==
                   0x07u);

    /* Macros match the docs/05 section 3.1 table. */
    BW_TEST_ASSERT(BW_I2S_TDM_TOTAL_SLOTS == 8u);
    BW_TEST_ASSERT(BW_I2S_TDM_FRAME_BITS == 128u);
    BW_TEST_ASSERT(BW_I2S_TDM_BCLK_HZ == 2048000u);
    BW_TEST_ASSERT(BW_I2S_TDM_SLOT_MASK == 0x07u);
    BW_TEST_ASSERT(BW_I2S_TDM_ACTIVE_MASK == 0x07u);
    BW_TEST_ASSERT(BW_I2S_STD_ACTIVE_MASK == 0x01u);

    BW_TEST_ASSERT(bw_i2s_profile_info((bw_i2s_profile_t)99) == NULL);
    BW_TEST_ASSERT(bw_i2s_profile_active_mask((bw_i2s_profile_t)99) == 0u);

    BW_TEST_PASS("profile frame constants match docs/05 TDM/std formats");
}

static void test_tdm_slot_mapping(void)
{
    enum { FRAMES = 5 };
    int16_t v0[FRAMES] = {101, 102, 103, 104, 105};
    int16_t v1[FRAMES] = {-201, -202, -203, -204, -205};
    int16_t v2[FRAMES] = {301, 302, 303, 304, 305};
    int16_t *voices[BW_I2S_VOICES] = {v0, v1, v2};
    int16_t slots[BW_I2S_MAX_SLOTS];

    for (size_t f = 0; f < FRAMES; f++) {
        memset(slots, 0x55, sizeof(slots));
        BW_TEST_ASSERT(bw_i2s_pack_logical_frame(
            BW_I2S_PROFILE_TDM8_16, voices, f, slots, BW_I2S_MAX_SLOTS));
        /* Motors 1/2/3 -> TDM slots 0/1/2. */
        BW_TEST_ASSERT(slots[0] == v0[f]);
        BW_TEST_ASSERT(slots[1] == v1[f]);
        BW_TEST_ASSERT(slots[2] == v2[f]);
        /* Inactive TDM slots 3-7 are exact zero. */
        for (size_t s = 3; s < BW_I2S_MAX_SLOTS; s++) {
            BW_TEST_ASSERT(slots[s] == 0);
        }
    }

    /* A missing voice buffer contributes exact zero, never stale data. */
    int16_t *partial[BW_I2S_VOICES] = {v0, NULL, v2};
    BW_TEST_ASSERT(bw_i2s_pack_logical_frame(
        BW_I2S_PROFILE_TDM8_16, partial, 1u, slots, BW_I2S_MAX_SLOTS));
    BW_TEST_ASSERT(slots[0] == 102);
    BW_TEST_ASSERT(slots[1] == 0);
    BW_TEST_ASSERT(slots[2] == 302);
    for (size_t s = 3; s < BW_I2S_MAX_SLOTS; s++) {
        BW_TEST_ASSERT(slots[s] == 0);
    }

    /* Too-small output capacity is rejected (needs 8 slots for TDM). */
    BW_TEST_ASSERT(!bw_i2s_pack_logical_frame(
        BW_I2S_PROFILE_TDM8_16, voices, 0u, slots, BW_I2S_MAX_SLOTS - 1u));

    /* std_bringup logical frame: slot 0 = motor 1, slot 1 zero. */
    int16_t std_slots[2] = {0x7777, 0x7777};
    BW_TEST_ASSERT(bw_i2s_pack_logical_frame(
        BW_I2S_PROFILE_STD_BRINGUP, voices, 2u, std_slots, 2u));
    BW_TEST_ASSERT(std_slots[0] == v0[2]);
    BW_TEST_ASSERT(std_slots[1] == 0);

    BW_TEST_PASS("tdm8_16 maps motors 1-3 to slots 0-2 with zeros in 3-7");
}

static void test_dma_packing_and_seam(void)
{
    enum { FRAMES = 4 };
    int16_t v0[FRAMES] = {1000, 1001, 1002, 1003};
    int16_t v1[FRAMES] = {-2000, -2001, -2002, -2003};
    int16_t v2[FRAMES] = {3000, 3001, 3002, 3003};
    int16_t *voices[BW_I2S_VOICES] = {v0, v1, v2};
    int16_t dma[BW_I2S_MAX_DMA_SAMPLES_PER_FRAME * FRAMES];
    size_t count = 123u;

    /* Same three-voice seam feeds both profiles; TDM DMA stream carries
     * only enabled slots 0-2 (skip_mask false), 3 samples/frame = 6 B. */
    BW_TEST_ASSERT(bw_i2s_pack_dma(BW_I2S_PROFILE_TDM8_16, voices, FRAMES,
                                   dma, sizeof(dma) / sizeof(dma[0]),
                                   &count));
    BW_TEST_ASSERT(count == FRAMES * 3u);
    for (size_t f = 0; f < FRAMES; f++) {
        BW_TEST_ASSERT(dma[f * 3u + 0u] == v0[f]);
        BW_TEST_ASSERT(dma[f * 3u + 1u] == v1[f]);
        BW_TEST_ASSERT(dma[f * 3u + 2u] == v2[f]);
    }

    /* std_bringup shares the seam: DMA stream carries voice 0 only
     * (mono-left, 1 sample/frame = 2 B); voices 1/2 are rendered in state
     * but not transmitted under active_mask 0x01. */
    size_t std_count = 123u;
    BW_TEST_ASSERT(bw_i2s_pack_dma(BW_I2S_PROFILE_STD_BRINGUP, voices,
                                   FRAMES, dma,
                                   sizeof(dma) / sizeof(dma[0]), &std_count));
    BW_TEST_ASSERT(std_count == FRAMES);
    for (size_t f = 0; f < FRAMES; f++) {
        BW_TEST_ASSERT(dma[f] == v0[f]);
    }

    /* Input voice buffers are not modified by either profile's packing. */
    for (size_t f = 0; f < FRAMES; f++) {
        BW_TEST_ASSERT(v0[f] == (int16_t)(1000 + f));
        BW_TEST_ASSERT(v1[f] == (int16_t)(-2000 - (int)f));
        BW_TEST_ASSERT(v2[f] == (int16_t)(3000 + f));
    }

    /* Capacity and argument errors are reported without partial output. */
    count = 999u;
    BW_TEST_ASSERT(!bw_i2s_pack_dma(BW_I2S_PROFILE_TDM8_16, voices, FRAMES,
                                    dma, FRAMES * 3u - 1u, &count));
    BW_TEST_ASSERT(count == 0u);
    count = 999u;
    BW_TEST_ASSERT(!bw_i2s_pack_dma((bw_i2s_profile_t)77, voices, FRAMES,
                                    dma, sizeof(dma) / sizeof(dma[0]),
                                    &count));
    BW_TEST_ASSERT(count == 0u);
    count = 999u;
    BW_TEST_ASSERT(!bw_i2s_pack_dma(BW_I2S_PROFILE_TDM8_16, voices, 1u, NULL,
                                    3u, &count));
    BW_TEST_ASSERT(count == 0u);
    count = 999u;
    BW_TEST_ASSERT(bw_i2s_pack_dma(BW_I2S_PROFILE_TDM8_16, voices, 0u, NULL,
                                   0u, &count));
    BW_TEST_ASSERT(count == 0u);

    /* NULL voice buffers in TDM packing produce exact zero slots. */
    int16_t *partial[BW_I2S_VOICES] = {NULL, v1, NULL};
    BW_TEST_ASSERT(bw_i2s_pack_dma(BW_I2S_PROFILE_TDM8_16, partial, 2u, dma,
                                   sizeof(dma) / sizeof(dma[0]), &count));
    BW_TEST_ASSERT(count == 6u);
    BW_TEST_ASSERT(dma[0] == 0 && dma[1] == v1[0] && dma[2] == 0);
    BW_TEST_ASSERT(dma[3] == 0 && dma[4] == v1[1] && dma[5] == 0);

    BW_TEST_PASS("shared synth seam packs std_bringup and tdm8_16 DMA streams");
}

static void test_no_dynamic_allocation(void)
{
    enum { FRAMES = 32 };
    static int16_t v[BW_I2S_VOICES][FRAMES];
    static int16_t dma[BW_I2S_MAX_DMA_SAMPLES_PER_FRAME * FRAMES];
    static int16_t slots[BW_I2S_MAX_SLOTS];
    int16_t *voices[BW_I2S_VOICES] = {v[0], v[1], v[2]};
    for (size_t f = 0; f < FRAMES; f++) {
        v[0][f] = (int16_t)(f * 3);
        v[1][f] = (int16_t)(-f * 5);
        v[2][f] = (int16_t)(f * 7);
    }

#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 1;
    g_alloc_calls = 0;
#endif
    size_t count = 0u;
    BW_TEST_ASSERT(bw_i2s_pack_dma(BW_I2S_PROFILE_TDM8_16, voices, FRAMES,
                                   dma, sizeof(dma) / sizeof(dma[0]),
                                   &count));
    BW_TEST_ASSERT(count == FRAMES * 3u);
    BW_TEST_ASSERT(bw_i2s_pack_logical_frame(BW_I2S_PROFILE_TDM8_16, voices,
                                             FRAMES - 1u, slots,
                                             BW_I2S_MAX_SLOTS));
    BW_TEST_ASSERT(bw_i2s_pack_dma(BW_I2S_PROFILE_STD_BRINGUP, voices, FRAMES,
                                   dma, sizeof(dma) / sizeof(dma[0]),
                                   &count));
    BW_TEST_ASSERT(count == FRAMES);
#ifdef BW_TEST_WRAP_ALLOC
    g_alloc_guard = 0;
    BW_TEST_ASSERT(g_alloc_calls == 0u);
#endif

    BW_TEST_PASS("I2S frame packing performs no dynamic allocation");
}

typedef struct {
    const char *name;
    void (*fn)(void);
} test_case_t;

static const test_case_t tests[] = {
    {"i2s_board_pins_and_profiles", test_board_pins_and_profiles},
    {"i2s_profile_constants", test_profile_constants},
    {"i2s_tdm_slot_mapping", test_tdm_slot_mapping},
    {"i2s_dma_packing_and_seam", test_dma_packing_and_seam},
    {"i2s_no_dynamic_allocation", test_no_dynamic_allocation},
};

int main(int argc, char **argv)
{
    if (argc > 1) {
        for (size_t i = 0; i < sizeof(tests) / sizeof(tests[0]); i++) {
            if (strcmp(argv[1], tests[i].name) == 0) {
                tests[i].fn();
                return 0;
            }
        }
        fprintf(stderr, "unknown test: %s\n", argv[1]);
        return 1;
    }
    for (size_t i = 0; i < sizeof(tests) / sizeof(tests[0]); i++) {
        tests[i].fn();
    }
    return 0;
}
