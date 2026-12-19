add_executable(test_control
    test_control.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../control.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/ble_srv/ble_exec.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/protocol/protocol.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/synth/synth.c
)

target_include_directories(test_control PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/ble_srv/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/protocol/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../components/synth/include
    ${CMAKE_SOURCE_DIR}/include
)

set(CONTROL_TESTS
    control_fixture_matrix
    control_deferred_and_errors
    control_lease_and_throttle
    control_no_dynamic_allocation
)

foreach(test_name ${CONTROL_TESTS})
    add_test(NAME ${test_name} COMMAND test_control ${test_name})
endforeach()
