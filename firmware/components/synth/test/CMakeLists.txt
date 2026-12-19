add_executable(test_synth
    test_synth.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../synth.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../pattern.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../pattern_random.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../waveform.c
)

target_include_directories(test_synth PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_SOURCE_DIR}/include
)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(test_synth PRIVATE BW_TEST_WRAP_ALLOC=1)
    target_link_options(test_synth PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
    )
endif()

set(SYNTH_TESTS
    synth_contract_normalization
    synth_waveform_frequency
    synth_amplitude_bounds
    synth_phase_continuity
    synth_ramp_block_boundary
    synth_soft_start_stop_global
    synth_stopped_store_resume
    synth_I1_continuity
    synth_I2_independence
    synth_I3_inactive_zero_state
    synth_I5_safety_clamps
    synth_no_dynamic_allocation
    synth_pattern_gate_mask
    synth_pattern_beat_ceiling
    synth_pattern_ramps_and_stop
    synth_pattern_stop_no_live_leak
    synth_pattern_amplitude_switch
    synth_pattern_restart_during_stop_ramp
    synth_limiter_live_timing_and_click
    synth_limiter_threshold_variants
    synth_limiter_independence_and_reset
    synth_limiter_pattern_envelope_interaction
    synth_random_pattern_lifecycle
    synth_random_safety_limiter
)

foreach(test_name ${SYNTH_TESTS})
    add_test(NAME ${test_name} COMMAND test_synth ${test_name})
endforeach()

add_executable(test_pattern
    test_pattern.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../pattern.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../pattern_random.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../waveform.c
)

target_include_directories(test_pattern PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_SOURCE_DIR}/include
)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(test_pattern PRIVATE BW_TEST_WRAP_ALLOC=1)
    target_link_options(test_pattern PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
    )
endif()

set(PATTERN_TESTS
    pattern_normalization
    pattern_gate_envelope
    pattern_ping_envelope
    pattern_swell_shapes
    pattern_beat_two_tone
    pattern_phase_mask_continuity
    pattern_safety_bounds
    pattern_no_dynamic_allocation
    pattern_random_validation
    pattern_random_generation_bounds_distribution
    pattern_random_ping_beat_gate_edges
)

foreach(test_name ${PATTERN_TESTS})
    add_test(NAME ${test_name} COMMAND test_pattern ${test_name})
endforeach()
