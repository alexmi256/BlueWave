set(BW_APP_MODE "ble" CACHE STRING "BlueWave app profile: ble or std_bringup")
if(NOT BW_APP_MODE STREQUAL "ble" AND NOT BW_APP_MODE STREQUAL "std_bringup")
    message(FATAL_ERROR "BW_APP_MODE must be 'ble' or 'std_bringup'")
endif()

set(BW_TRANSPORT_EFFECTIVE "${BW_TRANSPORT}")
if(BW_TRANSPORT_EFFECTIVE STREQUAL "" AND DEFINED ENV{BW_TRANSPORT})
    set(BW_TRANSPORT_EFFECTIVE "$ENV{BW_TRANSPORT}")
endif()
if(BW_TRANSPORT_EFFECTIVE STREQUAL "")
    set(BW_TRANSPORT_EFFECTIVE "ble")
endif()
if(NOT BW_TRANSPORT_EFFECTIVE STREQUAL "ble" AND NOT BW_TRANSPORT_EFFECTIVE STREQUAL "zigbee")
    message(FATAL_ERROR
        "BW_TRANSPORT must be 'ble' or 'zigbee' (got '${BW_TRANSPORT_EFFECTIVE}')")
endif()
if(NOT CMAKE_BUILD_EARLY_EXPANSION AND BW_TRANSPORT_EFFECTIVE STREQUAL "zigbee" AND NOT BW_BOARD STREQUAL "h2")
    message(FATAL_ERROR
        "BW_TRANSPORT=zigbee requires BW_BOARD=h2 (got '${BW_BOARD}')")
endif()
if(BW_TRANSPORT_EFFECTIVE STREQUAL "zigbee" AND NOT BW_APP_MODE STREQUAL "ble")
    message(FATAL_ERROR
        "BW_TRANSPORT=zigbee requires BW_APP_MODE=ble (full live-control app)")
endif()

if(BW_APP_MODE STREQUAL "std_bringup" AND NOT BW_I2S_PROFILE STREQUAL "std_bringup")
    message(FATAL_ERROR
        "BW_APP_MODE=std_bringup requires BW_I2S_PROFILE=std_bringup"
    )
endif()

if(BW_TRANSPORT_EFFECTIVE STREQUAL "zigbee")
    set(bw_main_srcs "app_main.c")
    set(bw_main_requires
        protocol synth sequencer presets i2s_out zigbee_srv
        esp_driver_i2s nvs_flash esp_timer
    )
else()
    set(bw_main_srcs "app_main.c" "bringup_synth.c")
    if(BW_APP_MODE STREQUAL "ble")
        list(APPEND bw_main_srcs "control.c" "preset_worker.c")
    endif()
    set(bw_main_requires
        protocol synth sequencer presets i2s_out ble_srv
        esp_driver_i2s nvs_flash esp_timer
    )
endif()

idf_component_register(
    SRCS ${bw_main_srcs}
    INCLUDE_DIRS "include"
    REQUIRES ${bw_main_requires}
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
if(BW_TRANSPORT_EFFECTIVE STREQUAL "zigbee")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_TRANSPORT_ZIGBEE=1)
elseif(BW_TRANSPORT_EFFECTIVE STREQUAL "ble")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_TRANSPORT_BLE=1)
endif()
if(BW_TRANSPORT_EFFECTIVE STREQUAL "ble" AND BW_APP_MODE STREQUAL "ble")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_APP_MODE_BLE=1)
endif()
if(BW_I2S_PROFILE STREQUAL "tdm8_16")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_I2S_CFG_TDM8_16=1)
elseif(BW_I2S_PROFILE STREQUAL "std_bringup")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_I2S_CFG_STD_BRINGUP=1)
else()
    message(FATAL_ERROR
        "BW_I2S_PROFILE must be 'std_bringup' or 'tdm8_16' (got '${BW_I2S_PROFILE}')"
    )
endif()

if(BW_BOARD STREQUAL "h2")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_BOARD_H2=1)
elseif(BW_BOARD STREQUAL "s3")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_BOARD_S3=1)
else()
    message(FATAL_ERROR
        "BW_BOARD must be 's3' or 'h2' (got '${BW_BOARD}')"
    )
endif()
