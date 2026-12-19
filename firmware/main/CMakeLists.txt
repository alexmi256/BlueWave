set(BW_APP_MODE "ble" CACHE STRING "BlueWave app profile: ble or std_bringup")
if(NOT BW_APP_MODE STREQUAL "ble" AND NOT BW_APP_MODE STREQUAL "std_bringup")
    message(FATAL_ERROR "BW_APP_MODE must be 'ble' or 'std_bringup'")
endif()

set(bw_main_srcs "app_main.c" "bringup_synth.c")
if(BW_APP_MODE STREQUAL "ble")
    list(APPEND bw_main_srcs "control.c" "preset_worker.c")
endif()

idf_component_register(
    SRCS ${bw_main_srcs}
    INCLUDE_DIRS "include"
    REQUIRES protocol synth sequencer presets i2s_out ble_srv esp_driver_i2s nvs_flash esp_timer
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
if(BW_APP_MODE STREQUAL "ble")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_APP_MODE_BLE=1)
endif()
