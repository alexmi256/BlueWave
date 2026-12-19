idf_component_register(
    SRCS "ble_srv.c"
    INCLUDE_DIRS "include"
    REQUIRES bt
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
