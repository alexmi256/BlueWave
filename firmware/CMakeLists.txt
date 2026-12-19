cmake_minimum_required(VERSION 3.16)

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(bluewave)

option(BW_TEST_CORRUPT_AUTOPLAY_BLOB
       "Test hook: flip stored preset CRC on NVS read (never for release)" OFF)
