add_executable(test_sequencer
    test_sequencer.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../sequencer.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/synth.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern_random.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/waveform.c
)

target_include_directories(test_sequencer PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/include
    ${CMAKE_SOURCE_DIR}/include
)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(test_sequencer PRIVATE BW_TEST_WRAP_ALLOC=1)
    target_link_options(test_sequencer PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
    )
endif()

set(SEQUENCER_TESTS
    sequencer_step_wire_format
    sequencer_timing_total_duration
    sequencer_deterministic_stepping
    sequencer_loop_modes
    sequencer_128_step_capacity
    sequencer_atomic_commit
    sequencer_step_ramps_and_continuity
    sequencer_loop_seam_continuity
    sequencer_start_stop_latency
    sequencer_status_snapshot
    sequencer_preserves_live_targets
    sequencer_preempt
    sequencer_natural_end_fade
    sequencer_no_dynamic_allocation
)

foreach(test_name ${SEQUENCER_TESTS})
    add_test(NAME ${test_name} COMMAND test_sequencer ${test_name})
endforeach()
