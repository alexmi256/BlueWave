add_executable(test_synth
    test_synth.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../synth.c
)

target_include_directories(test_synth PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_SOURCE_DIR}/include
)

add_test(NAME synth_placeholder COMMAND test_synth)
