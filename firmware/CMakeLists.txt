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

# Compile-time transport variant (main, ble_srv and zigbee_srv consume it).
#   ble (default): NimBLE GATT + binary protocol (S3 and H2).
#   zigbee: ESP-Zigbee-SDK on ESP32-H2 only, no NimBLE/BT host linked.
set(BW_TRANSPORT "ble" CACHE STRING
    "BlueWave transport variant: ble or zigbee (zigbee requires BW_BOARD=h2)")
if(NOT BW_TRANSPORT STREQUAL "ble" AND NOT BW_TRANSPORT STREQUAL "zigbee")
    message(FATAL_ERROR
        "BW_TRANSPORT must be 'ble' or 'zigbee' (got '${BW_TRANSPORT}')")
endif()
if(BW_TRANSPORT STREQUAL "zigbee" AND NOT BW_BOARD STREQUAL "h2")
    message(FATAL_ERROR
        "BW_TRANSPORT=zigbee is supported only on BW_BOARD=h2 (ESP32-H2 "
        "SuperMini with 802.15.4); got BW_BOARD='${BW_BOARD}'. Use "
        "BW_TRANSPORT=ble for the S3 build.")
endif()

if(BW_TRANSPORT STREQUAL "zigbee")
    if("$ENV{IDF_COMPONENT_MANAGER}" STREQUAL "0")
        message(FATAL_ERROR
            "BW_TRANSPORT=zigbee requires the ESP-IDF Component Manager to "
            "resolve espressif/esp-zigbee-lib 2.1.1; do not set "
            "IDF_COMPONENT_MANAGER=0.")
    endif()
else()
    # Keep the ESP-Zigbee component and its ~206 MB registry component out of
    # S3/H2 BLE builds; the BLE build has no managed component dependencies.
    list(APPEND EXCLUDE_COMPONENTS zigbee_srv)
    set(ENV{IDF_COMPONENT_MANAGER} "0")
endif()
# ESP-IDF evaluates component CMakeLists once in scripting mode (without the
# CMake cache) to collect requirements; expose the transport through the
# inherited environment so that pass sees the same variant.
set(ENV{BW_TRANSPORT} "${BW_TRANSPORT}")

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
