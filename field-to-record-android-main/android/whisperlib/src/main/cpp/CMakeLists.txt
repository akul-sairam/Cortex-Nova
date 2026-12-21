cmake_minimum_required(VERSION 3.18)
project(whisper_jni LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

set(WHISPER_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../third_party/whisper.cpp")
if(NOT EXISTS "${WHISPER_DIR}/src/whisper.cpp")
    message(FATAL_ERROR "whisper.cpp source not found at ${WHISPER_DIR}")
endif()

# Disable unused backends/features for minimal Android footprint & fast build
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_CUDA OFF CACHE BOOL "" FORCE)
set(GGML_METAL OFF CACHE BOOL "" FORCE)
set(GGML_VULKAN OFF CACHE BOOL "" FORCE)
set(GGML_SYCL OFF CACHE BOOL "" FORCE)
set(GGML_BLAS OFF CACHE BOOL "" FORCE)
set(GGML_LLAMAFILE OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_BACKEND_DL OFF CACHE BOOL "" FORCE)
set(GGML_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(GGML_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

add_subdirectory("${WHISPER_DIR}/ggml" "${CMAKE_CURRENT_BINARY_DIR}/ggml")

set(WHISPER_SRCS
    "${WHISPER_DIR}/src/whisper.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/whisper_jni.cpp"
)
if(EXISTS "${WHISPER_DIR}/src/aneforge/whisper-aneforge.cpp")
    list(APPEND WHISPER_SRCS "${WHISPER_DIR}/src/aneforge/whisper-aneforge.cpp")
endif()

add_library(whisper_jni SHARED ${WHISPER_SRCS})

target_compile_definitions(whisper_jni PRIVATE
    GGML_USE_CPU
    WHISPER_VERSION="1.9.6"
)
target_compile_options(whisper_jni PRIVATE -O3 -ffunction-sections -fdata-sections)
target_link_options(whisper_jni PRIVATE -Wl,--gc-sections)

target_include_directories(whisper_jni PRIVATE
    "${WHISPER_DIR}"
    "${WHISPER_DIR}/include"
    "${WHISPER_DIR}/src"
    "${WHISPER_DIR}/ggml/include"
    "${WHISPER_DIR}/ggml/src"
    "${WHISPER_DIR}/ggml/src/ggml-cpu"
)

find_library(LOG_LIB log)
target_link_libraries(whisper_jni PRIVATE ggml android ${LOG_LIB})
