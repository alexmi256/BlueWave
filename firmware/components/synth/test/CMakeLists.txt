add_executable(test_synth
    test_synth.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../synth.c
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
)

foreach(test_name ${SYNTH_TESTS})
    add_test(NAME ${test_name} COMMAND test_synth ${test_name})
endforeach()
