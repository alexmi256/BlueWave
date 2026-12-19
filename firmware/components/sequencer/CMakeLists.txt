idf_component_register(
    SRCS "sequencer.c"
    INCLUDE_DIRS "include"
    REQUIRES synth
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
