idf_component_register(
    SRCS "app_main.c" "bringup_synth.c"
    INCLUDE_DIRS "include"
    REQUIRES protocol synth sequencer presets i2s_out ble_srv esp_driver_i2s
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
