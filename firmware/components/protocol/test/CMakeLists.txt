add_executable(test_protocol
    test_protocol.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../protocol.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern_random.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/waveform.c
)

target_include_directories(test_protocol PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/include
    ${CMAKE_SOURCE_DIR}/include
)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(test_protocol PRIVATE BW_TEST_WRAP_ALLOC=1)
    target_link_options(test_protocol PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
    )
endif()

set(PROTOCOL_TESTS
    protocol_crc_and_frames
    protocol_reassembly_and_chunks
    protocol_reassembly_errors
    protocol_parameter_ranges
    protocol_lengths_and_commands
    protocol_sequence_status_encoding
    protocol_pattern_commands_and_fixtures
    protocol_random_pattern_and_features
    protocol_fuzz_lengths
    protocol_no_dynamic_allocation
)

foreach(test_name ${PROTOCOL_TESTS})
    add_test(NAME ${test_name} COMMAND test_protocol ${test_name})
endforeach()
