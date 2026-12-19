add_executable(test_protocol
    test_protocol.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../protocol.c
)

target_include_directories(test_protocol PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_SOURCE_DIR}/include
)

add_test(NAME protocol_placeholder COMMAND test_protocol)
