add_executable(test_presets
    test_presets.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../presets.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../sequencer/sequencer.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/synth.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern_random.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/waveform.c
)

target_include_directories(test_presets PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../sequencer/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/include
    ${CMAKE_SOURCE_DIR}/include
)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(test_presets PRIVATE BW_TEST_WRAP_ALLOC=1)
    target_link_options(test_presets PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
    )
endif()

set(PRESETS_TESTS
    presets_serialization_roundtrip
    presets_crc_corruption
    presets_version_mismatch
    presets_truncation_oversize
    presets_name_validation
    presets_capacity_limits
    presets_delete_list_logic
    presets_autoplay_boot
    presets_storage_failures
    presets_no_dynamic_allocation
)

foreach(test_name ${PRESETS_TESTS})
    add_test(NAME ${test_name} COMMAND test_presets ${test_name})
endforeach()
