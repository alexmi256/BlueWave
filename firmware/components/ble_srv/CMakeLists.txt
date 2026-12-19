idf_component_register(
    SRCS "ble_srv.c" "ble_exec.c"
    INCLUDE_DIRS "include"
    REQUIRES bt protocol synth sequencer presets esp_timer
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
