idf_component_register(
    SRCS "synth.c" "pattern.c" "pattern_random.c" "waveform.c"
    INCLUDE_DIRS "include"
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
