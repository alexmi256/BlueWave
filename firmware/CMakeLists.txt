cmake_minimum_required(VERSION 3.16)

# Compile-time I2S output profile (components/i2s_out and main consume it).
# Must be defined before project() so component CMakeLists see the cache value.
set(BW_I2S_PROFILE "std_bringup" CACHE STRING
    "BlueWave I2S output profile: std_bringup or tdm8_16")
if(NOT BW_I2S_PROFILE STREQUAL "std_bringup" AND NOT BW_I2S_PROFILE STREQUAL "tdm8_16")
    message(FATAL_ERROR "BW_I2S_PROFILE must be 'std_bringup' or 'tdm8_16'")
endif()

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(bluewave)

option(BW_TEST_CORRUPT_AUTOPLAY_BLOB
       "Test hook: flip stored preset CRC on NVS read (never for release)" OFF)
