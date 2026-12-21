cmake_minimum_required(VERSION 3.16)

# Compile-time board variant (components/i2s_out and main consume it).
#   s3 (default): WeAct ESP32-S3 N16R8, target esp32s3,
#                 I2S WS/LRC GPIO4, BCLK GPIO5, DIN GPIO6.
#   h2: ESP32-H2 SuperMini, target esp32h2,
#       I2S WS/LRC GPIO10, BCLK GPIO11, DIN GPIO12.
# Must be defined before project() so component CMakeLists see the cache value.
set(BW_BOARD "s3" CACHE STRING
    "BlueWave board variant: s3 (WeAct ESP32-S3 N16R8) or h2 (ESP32-H2 SuperMini)")
if(NOT BW_BOARD STREQUAL "s3" AND NOT BW_BOARD STREQUAL "h2")
    message(FATAL_ERROR "BW_BOARD must be 's3' or 'h2' (got '${BW_BOARD}')")
endif()

# Compile-time I2S output profile (components/i2s_out and main consume it).
# Must be defined before project() so component CMakeLists see the cache value.
set(BW_I2S_PROFILE "std_bringup" CACHE STRING
    "BlueWave I2S output profile: std_bringup or tdm8_16")
if(NOT BW_I2S_PROFILE STREQUAL "std_bringup" AND NOT BW_I2S_PROFILE STREQUAL "tdm8_16")
    message(FATAL_ERROR "BW_I2S_PROFILE must be 'std_bringup' or 'tdm8_16'")
endif()

include($ENV{IDF_PATH}/tools/cmake/project.cmake)

# project.cmake resolves IDF_TARGET from the environment, sdkconfig and
# SDKCONFIG_DEFAULTS during target init; reject a board/target mismatch before
# any component is configured.
if(BW_BOARD STREQUAL "s3" AND NOT IDF_TARGET STREQUAL "esp32s3")
    message(FATAL_ERROR
        "BW_BOARD=s3 targets the WeAct ESP32-S3 N16R8 and requires "
        "IDF_TARGET=esp32s3 (got '${IDF_TARGET}'). Use BW_BOARD=h2 for the "
        "ESP32-H2 SuperMini.")
endif()
if(BW_BOARD STREQUAL "h2" AND NOT IDF_TARGET STREQUAL "esp32h2")
    message(FATAL_ERROR
        "BW_BOARD=h2 targets the ESP32-H2 SuperMini and requires "
        "IDF_TARGET=esp32h2 (got '${IDF_TARGET}'). Use BW_BOARD=s3 for the "
        "WeAct ESP32-S3 N16R8.")
endif()

project(bluewave)

option(BW_TEST_CORRUPT_AUTOPLAY_BLOB
       "Test hook: flip stored preset CRC on NVS read (never for release)" OFF)
