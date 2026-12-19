idf_component_register(
    SRCS "presets.c" "presets_nvs.c"
    INCLUDE_DIRS "include"
    REQUIRES sequencer nvs_flash
)

if(BW_TEST_CORRUPT_AUTOPLAY_BLOB)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_TEST_CORRUPT_AUTOPLAY_BLOB=1)
endif()

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
if(BW_TEST_CORRUPT_AUTOPLAY_BLOB)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE
        BW_TEST_CORRUPT_AUTOPLAY_BLOB=1)
endif()
