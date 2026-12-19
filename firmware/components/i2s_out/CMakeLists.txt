idf_component_register(
    SRCS "i2s_out.c"
    INCLUDE_DIRS "include"
    REQUIRES esp_driver_i2s
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
