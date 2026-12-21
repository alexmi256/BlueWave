idf_component_register(
    SRCS "i2s_frame.c" "i2s_out.c"
    INCLUDE_DIRS "include"
    REQUIRES esp_driver_i2s
)

if(BW_I2S_PROFILE STREQUAL "tdm8_16")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE
        BW_I2S_CFG_TDM8_16=1
    )
elseif(BW_I2S_PROFILE STREQUAL "std_bringup")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE
        BW_I2S_CFG_STD_BRINGUP=1
    )
else()
    message(FATAL_ERROR
        "BW_I2S_PROFILE must be 'std_bringup' or 'tdm8_16' (got '${BW_I2S_PROFILE}')"
    )
endif()

if(BW_BOARD STREQUAL "h2")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_BOARD_H2=1)
elseif(BW_BOARD STREQUAL "s3")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BW_BOARD_S3=1)
else()
    message(FATAL_ERROR
        "BW_BOARD must be 's3' or 'h2' (got '${BW_BOARD}')"
    )
endif()

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Werror -std=gnu11)
