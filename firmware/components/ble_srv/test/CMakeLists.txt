add_executable(test_ble_exec
    test_ble_exec.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../ble_exec.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../protocol/protocol.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/synth.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern_random.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/waveform.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../sequencer/sequencer.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../presets/presets.c
)

target_include_directories(test_ble_exec PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../protocol/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../sequencer/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../presets/include
    ${CMAKE_SOURCE_DIR}/include
)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(test_ble_exec PRIVATE BW_TEST_WRAP_ALLOC=1)
    target_link_options(test_ble_exec PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
    )
endif()

set(BLE_EXEC_TESTS
    ble_exec_status_info_fixtures
    ble_exec_live_commands
    ble_exec_preset_commands
    ble_exec_autoplay_boot_fail_safe
    ble_exec_sequence_executor_state_machine
    ble_exec_sequence_capacity_and_atomic_commit
    ble_exec_sequence_render_timing_and_natural_end
    ble_exec_sequence_preemption_executor
    ble_exec_sequence_lease_exemption_executor
    ble_exec_pattern_commands_and_lease
    ble_exec_pattern_preemption_state_machine
    ble_exec_random_pattern_and_features
    ble_exec_lease_and_disconnect
    ble_exec_no_dynamic_allocation
    ble_exec_limiter_live_sequence_pattern_autoplay
)

foreach(test_name ${BLE_EXEC_TESTS})
    add_test(NAME ${test_name} COMMAND test_ble_exec ${test_name})
endforeach()
