add_executable(test_ble_exec
    test_ble_exec.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../ble_exec.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../protocol/protocol.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/synth.c
)

target_include_directories(test_ble_exec PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../protocol/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../synth/include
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
    ble_exec_deferred_no_state_change
    ble_exec_lease_and_disconnect
    ble_exec_no_dynamic_allocation
)

foreach(test_name ${BLE_EXEC_TESTS})
    add_test(NAME ${test_name} COMMAND test_ble_exec ${test_name})
endforeach()
