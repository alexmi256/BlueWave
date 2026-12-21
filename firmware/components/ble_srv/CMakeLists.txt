set(BW_TRANSPORT_EFFECTIVE "${BW_TRANSPORT}")
if(BW_TRANSPORT_EFFECTIVE STREQUAL "" AND DEFINED ENV{BW_TRANSPORT})
    set(BW_TRANSPORT_EFFECTIVE "$ENV{BW_TRANSPORT}")
endif()
if(BW_TRANSPORT_EFFECTIVE STREQUAL "")
    set(BW_TRANSPORT_EFFECTIVE "ble")
endif()

if(BW_TRANSPORT_EFFECTIVE STREQUAL "zigbee")
    # Zigbee build reuses only the pure executor/lease state machine; the
    # NimBLE adapter and BT host dependency are excluded.
    idf_component_register(
        SRCS "ble_exec.c"
        INCLUDE_DIRS "include"
        REQUIRES protocol synth sequencer presets esp_timer
    )
else()
    idf_component_register(
        SRCS "ble_srv.c" "ble_exec.c"
        INCLUDE_DIRS "include"
        REQUIRES bt protocol synth sequencer presets esp_timer
    )
endif()

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
