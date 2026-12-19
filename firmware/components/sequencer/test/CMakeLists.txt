add_executable(test_sequencer
    test_sequencer.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../sequencer.c
)

target_include_directories(test_sequencer PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_SOURCE_DIR}/include
)

add_test(NAME sequencer_placeholder COMMAND test_sequencer)
