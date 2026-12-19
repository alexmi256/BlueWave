add_executable(test_presets
    test_presets.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../presets.c
)

target_include_directories(test_presets PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_SOURCE_DIR}/include
)

add_test(NAME presets_placeholder COMMAND test_presets)
