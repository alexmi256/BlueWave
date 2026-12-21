find_package(Threads REQUIRED)

add_executable(test_zigbee_bridge
    test_zigbee_bridge.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../zigbee_bridge.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../zigbee_patterns.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../zigbee_local_guard.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../ble_srv/ble_exec.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../protocol/protocol.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/synth.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/pattern_random.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/waveform.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../sequencer/sequencer.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../presets/presets.c
)

target_include_directories(test_zigbee_bridge PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../ble_srv/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../protocol/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../sequencer/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../presets/include
    ${CMAKE_SOURCE_DIR}/include
)

target_link_libraries(test_zigbee_bridge PRIVATE Threads::Threads)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(test_zigbee_bridge PRIVATE BW_TEST_WRAP_ALLOC=1)
    target_link_options(test_zigbee_bridge PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
    )
endif()

set(ZIGBEE_TESTS
    zigbee_attr_table_and_validation
    zigbee_boot_state_and_silent_target_writes
    zigbee_live_controls_mute_master_all_stop
    zigbee_precedence_and_phase_normalisation
    zigbee_fitted_mask
    zigbee_watchdog_fail_safe
    zigbee_network_loss_fail_safe
    zigbee_h5_limiter
    zigbee_no_blocking_handoff
    zigbee_no_dynamic_allocation
    zigbee_pattern_preset_table_and_random_defaults
    zigbee_pattern_attrs_validation_and_random_bounds
    zigbee_pattern_lifecycle_precedence_and_controls
    zigbee_random_pattern_active_apply_fitted_and_limiter
    zigbee_pattern_watchdog_and_network_loss
    zigbee_persistence_encode_restore_and_corruption
    zigbee_local_guard_isolates_tasks
)

foreach(test_name ${ZIGBEE_TESTS})
    add_test(NAME ${test_name} COMMAND test_zigbee_bridge ${test_name})
endforeach()
