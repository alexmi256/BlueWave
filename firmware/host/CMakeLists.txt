cmake_minimum_required(VERSION 3.16)

project(bluewave_host_tests C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS OFF)

add_compile_options(-Wall -Werror)

enable_testing()

add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../components/protocol/test protocol)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../components/ble_srv/test ble_exec)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../components/synth/test synth)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../components/sequencer/test sequencer)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../components/presets/test presets)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../components/i2s_out/test i2s_out)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../components/zigbee_srv/test zigbee_srv)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../main/test control)
