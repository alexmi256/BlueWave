set(I2S_OUT_TESTS
    i2s_board_pins_and_profiles
    i2s_profile_constants
    i2s_tdm_slot_mapping
    i2s_dma_packing_and_seam
    i2s_no_dynamic_allocation
)

# Compile the same pure frame/board tests once per board pin set so both
# S3 (WS/LRC=GPIO4, BCLK=GPIO5, DIN=GPIO6) and H2 SuperMini
# (WS/LRC=GPIO10, BCLK=GPIO11, DIN=GPIO12) are pinned by CTest.
foreach(board s3 h2)
    if("${board}" STREQUAL "h2")
        set(board_define BW_BOARD_H2=1)
    else()
        set(board_define BW_BOARD_S3=1)
    endif()
    set(test_target test_i2s_out_${board})
    add_executable(${test_target}
        test_i2s_out.c
        ${CMAKE_CURRENT_SOURCE_DIR}/../i2s_frame.c
    )

    target_include_directories(${test_target} PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/../include
        ${CMAKE_SOURCE_DIR}/include
    )
    target_compile_definitions(${test_target} PRIVATE ${board_define})

    if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
        target_compile_definitions(${test_target} PRIVATE BW_TEST_WRAP_ALLOC=1)
        target_link_options(${test_target} PRIVATE
            -Wl,--wrap=malloc
            -Wl,--wrap=calloc
            -Wl,--wrap=realloc
            -Wl,--wrap=free
        )
    endif()

    foreach(test_name ${I2S_OUT_TESTS})
        add_test(NAME ${test_name}_${board} COMMAND ${test_target} ${test_name})
    endforeach()
endforeach()

# The ESP-IDF adapter must consume the board-selected macros, never stale
# hardcoded GPIO numbers.
add_test(NAME i2s_out_uses_board_pin_macros
    COMMAND ${CMAKE_COMMAND}
        -DADAPTER=${CMAKE_CURRENT_SOURCE_DIR}/../i2s_out.c
        -P ${CMAKE_CURRENT_SOURCE_DIR}/check_pin_macros.cmake
)
