add_executable(test_i2s_out
    test_i2s_out.c
    ${CMAKE_CURRENT_SOURCE_DIR}/../i2s_frame.c
)

target_include_directories(test_i2s_out PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../include
    ${CMAKE_SOURCE_DIR}/include
)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(test_i2s_out PRIVATE BW_TEST_WRAP_ALLOC=1)
    target_link_options(test_i2s_out PRIVATE
        -Wl,--wrap=malloc
        -Wl,--wrap=calloc
        -Wl,--wrap=realloc
        -Wl,--wrap=free
    )
endif()

set(I2S_OUT_TESTS
    i2s_profile_constants
    i2s_tdm_slot_mapping
    i2s_dma_packing_and_seam
    i2s_no_dynamic_allocation
)

foreach(test_name ${I2S_OUT_TESTS})
    add_test(NAME ${test_name} COMMAND test_i2s_out ${test_name})
endforeach()
