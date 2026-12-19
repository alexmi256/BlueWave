idf_component_register(
    SRCS "presets.c"
    INCLUDE_DIRS "include"
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
