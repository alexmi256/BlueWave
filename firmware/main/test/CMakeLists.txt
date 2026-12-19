add_executable(test_control
    test_control.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../control.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/ble_srv/ble_exec.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/protocol/protocol.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/synth/synth.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/synth/pattern.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/synth/pattern_random.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/synth/waveform.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/sequencer/sequencer.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/presets/presets.c
)

target_include_directories(test_control PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/ble_srv/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/protocol/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/synth/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/sequencer/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/presets/include
    ${CMAKE_SOURCE_DIR}/include
)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(test_control PRIVATE BW_TEST_WRAP_ALLOC=1)
    target_link_options(test_control PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
    )
endif()

set(CONTROL_TESTS
    control_fixture_matrix
    control_preset_and_errors
    control_preset_offload_render_path
    control_boot_autoplay_no_ble
    control_sequence_command_fixtures
    control_sequence_upload_errors_and_atomic_commit
    control_sequence_chunk_transport_errors
    control_sequence_notifications_and_lease_exemption
    control_sequence_natural_end_notification
    control_sequence_preemption_transitions
    control_pattern_dispatch_and_notifications
    control_lease_and_throttle
    control_sync_link_epoch
    control_no_dynamic_allocation
)

foreach(test_name ${CONTROL_TESTS})
    add_test(NAME ${test_name} COMMAND test_control ${test_name})
endforeach()
