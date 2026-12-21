#ifndef BLUEWAVE_I2S_BOARD_H
#define BLUEWAVE_I2S_BOARD_H

/*
 * Compile-time board selection for BlueWave firmware.
 *
 * The CMake cache variable BW_BOARD=s3|h2 (default s3) selects one of:
 *   - s3: WeAct Studio ESP32-S3 Core N16R8 (target esp32s3, 16 MB flash,
 *     8 MB octal PSRAM). I2S WS/LRC, BCLK, DIN = GPIO4/5/6 on left header
 *     pins 4/5/6 (docs/05-hardware.md section 2.2), matching the MAX98357A
 *     breakout order LRC, BCLK, DIN.
 *   - h2: ESP32-H2 SuperMini (ESP32-H2FH4S, target esp32h2, 4 MB in-package
 *     flash, 320 KB SRAM, no PSRAM, native USB Serial/JTAG). I2S
 *     WS/LRC, BCLK, DIN = GPIO10/11/12 on left header pins 2/3/4 (safe LP
 *     GPIOs; avoids flash GPIO6/7/15-21, strapping GPIO8/9/25, BOOT GPIO9,
 *     blue LED GPIO13, RGB LED GPIO8, USB GPIO26/27 and UART0 GPIO23/24),
 *     matching the MAX98357A breakout order LRC, BCLK, DIN.
 *
 * firmware/CMakeLists.txt rejects a board/target mismatch (s3 requires
 * esp32s3, h2 requires esp32h2) and defines BW_BOARD_S3 or BW_BOARD_H2 for
 * the components that compile this header. Host tests compile it under both
 * definitions to pin both pin sets.
 */

#ifdef __cplusplus
extern "C" {
#endif

#if defined(BW_BOARD_H2)
#define BW_BOARD_NAME "h2"
#define BW_BOARD_TARGET "esp32h2"
#define BW_BOARD_GPIO_WS 10
#define BW_BOARD_GPIO_BCLK 11
#define BW_BOARD_GPIO_DOUT 12
#elif defined(BW_BOARD_S3)
#define BW_BOARD_NAME "s3"
#define BW_BOARD_TARGET "esp32s3"
#define BW_BOARD_GPIO_WS 4
#define BW_BOARD_GPIO_BCLK 5
#define BW_BOARD_GPIO_DOUT 6
#else
#error "BW_BOARD must select s3 (BW_BOARD_S3) or h2 (BW_BOARD_H2)"
#endif

#ifdef __cplusplus
}
#endif

#endif /* BLUEWAVE_I2S_BOARD_H */
