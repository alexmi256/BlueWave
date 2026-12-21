set(BW_TRANSPORT_EFFECTIVE "${BW_TRANSPORT}")
if(BW_TRANSPORT_EFFECTIVE STREQUAL "" AND DEFINED ENV{BW_TRANSPORT})
    set(BW_TRANSPORT_EFFECTIVE "$ENV{BW_TRANSPORT}")
endif()
if(BW_TRANSPORT_EFFECTIVE STREQUAL "")
    set(BW_TRANSPORT_EFFECTIVE "ble")
endif()

if(BW_TRANSPORT_EFFECTIVE STREQUAL "zigbee")
    idf_component_register(
        SRCS "zigbee_bridge.c" "zigbee_patterns.c" "zigbee_local_guard.c" "zigbee_srv.c"
        INCLUDE_DIRS "include"
        REQUIRES ble_srv protocol synth sequencer presets esp_timer nvs_flash
    )
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_TRANSPORT_ZIGBEE=1)
else()
    idf_component_register(
        SRCS "zigbee_bridge.c" "zigbee_patterns.c"
        INCLUDE_DIRS "include"
        REQUIRES ble_srv protocol synth sequencer presets esp_timer
    )
endif()

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
