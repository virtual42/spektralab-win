# spektralab-host: the engine as a child process (desktop/HOST-PROTOCOL.md).
include("${CMAKE_CURRENT_SOURCE_DIR}/../cmake/Codecs.cmake")
include("${CMAKE_CURRENT_SOURCE_DIR}/../cmake/InputCodecs.cmake")
include("${CMAKE_CURRENT_SOURCE_DIR}/../cmake/LensCorrection.cmake")
set(SPEKTRALAB_HDR_CODEC_DLL "" CACHE FILEPATH "Locally built HDR codec DLL")
add_executable(spektralab-host
    main.cpp
    pair_source.cpp
    image_io.cpp
    input_formats.cpp
    lens_correction.cpp
    lens_profiles.cpp
    output.cpp
    output_codecs.cpp
    platform.cpp
    stb_impl.cpp
    tiff_ifd.cpp
    white_balance.cpp
    watermarks.cpp
    segmentation.cpp
    smart_masks.cpp
    hdr_viewer.cpp
)
target_compile_features(spektralab-host PRIVATE cxx_std_20)
if(MINGW)
    target_link_options(spektralab-host PRIVATE "$<$<CONFIG:Release>:-s>")
endif()
target_include_directories(spektralab-host PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}"
    "${CMAKE_CURRENT_SOURCE_DIR}/../include"
    "${CMAKE_CURRENT_SOURCE_DIR}/../src"
    "${CMAKE_CURRENT_SOURCE_DIR}/../third_party/stb")
target_link_libraries(spektralab-host PRIVATE spk_image_io spk_libraw spektralab_engine spektralab_core spk_codec_jpeg spk_codec_png spk_input_codecs spk_lens)
if(DEFINED SPEKTRALAB_HOST_VERSION)
    target_compile_definitions(spektralab-host PRIVATE SPEKTRALAB_HOST_VERSION="${SPEKTRALAB_HOST_VERSION}")
endif()

if(BUILD_TESTING)
    find_package(Python3 QUIET COMPONENTS Interpreter)
    if(Python3_Interpreter_FOUND)
        if(WIN32)
            add_test(NAME spk_host_preview_workload COMMAND "${Python3_EXECUTABLE}"
                "${CMAKE_CURRENT_SOURCE_DIR}/../tests/host_preview_workload.py"
                --host "$<TARGET_FILE:spektralab-host>" --resources "${CMAKE_CURRENT_BINARY_DIR}/../resources")
            set_tests_properties(spk_host_preview_workload PROPERTIES TIMEOUT 120 RESOURCE_LOCK spektralab_gpu)
        endif()
        foreach(workflow source proof cineon film_edge pair dng_neutral no_film no_film_upstream exposure_hold watermark local_edit sheet double lens_profiles edit_reuse)
            add_test(NAME spk_host_${workflow}_workflow COMMAND "${Python3_EXECUTABLE}"
                "${CMAKE_CURRENT_SOURCE_DIR}/../tests/host_${workflow}.py"
                --host "$<TARGET_FILE:spektralab-host>" --resources "${CMAKE_CURRENT_BINARY_DIR}/../resources")
            set_tests_properties(spk_host_${workflow}_workflow PROPERTIES TIMEOUT 180 RESOURCE_LOCK spektralab_gpu
                ENVIRONMENT "PYTHONIOENCODING=utf-8")
        endforeach()
        set(hdr_test_args)
        if(NOT WIN32 OR NOT SPEKTRALAB_HDR_CODEC_DLL)
            list(APPEND hdr_test_args --expect-no-codec)
        endif()
        add_test(NAME spk_host_hdr_workflow COMMAND "${Python3_EXECUTABLE}"
            "${CMAKE_CURRENT_SOURCE_DIR}/../tests/host_hdr.py"
            --host "$<TARGET_FILE:spektralab-host>" --resources "${CMAKE_CURRENT_BINARY_DIR}/../resources" ${hdr_test_args})
        set_tests_properties(spk_host_hdr_workflow PROPERTIES TIMEOUT 180 RESOURCE_LOCK spektralab_gpu
            ENVIRONMENT "PYTHONIOENCODING=utf-8")
    endif()
    add_executable(spk_host_lens ../tests/host_lens.cpp lens_correction.cpp lens_profiles.cpp platform.cpp)
    target_compile_features(spk_host_lens PRIVATE cxx_std_20)
    target_include_directories(spk_host_lens PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/../src")
    target_link_libraries(spk_host_lens PRIVATE spk_lens spektralab_core)
    if(WIN32)
        target_link_libraries(spk_host_lens PRIVATE shell32)
    endif()
    if(MINGW AND SPEKTRALAB_STATIC_RUNTIME)
        target_link_options(spk_host_lens PRIVATE -static)
    endif()
    add_test(NAME spk_host_lens COMMAND spk_host_lens "${CMAKE_CURRENT_BINARY_DIR}/lens-tests")
    add_executable(spk_host_inputs ../tests/host_inputs.cpp image_io.cpp input_formats.cpp lens_correction.cpp lens_profiles.cpp platform.cpp
        stb_impl.cpp tiff_ifd.cpp white_balance.cpp)
    target_compile_features(spk_host_inputs PRIVATE cxx_std_20)
    target_include_directories(spk_host_inputs PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/../src"
        "${CMAKE_CURRENT_SOURCE_DIR}/../third_party/stb")
    target_link_libraries(spk_host_inputs PRIVATE spk_image_io spk_libraw spk_input_codecs spk_lens spektralab_core)
    if(WIN32)
        target_link_libraries(spk_host_inputs PRIVATE shell32 ole32 propsys)
    endif()
    if(MINGW AND SPEKTRALAB_STATIC_RUNTIME)
        target_link_options(spk_host_inputs PRIVATE -static)
    endif()
    add_test(NAME spk_host_inputs COMMAND spk_host_inputs "${CMAKE_CURRENT_BINARY_DIR}/input-tests"
        "${SPEKTRALAB_INPUT_CODEC_PREFIX}/share/spektralab-input-codecs/tests/with-alpha-512x512.heic")
    add_executable(spk_host_neutral ../tests/host_neutral.cpp white_balance.cpp)
    target_compile_features(spk_host_neutral PRIVATE cxx_std_20)
    target_include_directories(spk_host_neutral PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/../src")
    target_link_libraries(spk_host_neutral PRIVATE spk_libraw)
    if(MINGW AND SPEKTRALAB_STATIC_RUNTIME)
        target_link_options(spk_host_neutral PRIVATE -static)
    endif()
    add_test(NAME spk_host_neutral COMMAND spk_host_neutral)
    add_executable(spk_host_pair_source ../tests/host_pair_source.cpp pair_source.cpp platform.cpp)
    target_compile_features(spk_host_pair_source PRIVATE cxx_std_20)
    target_include_directories(spk_host_pair_source PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/../src")
    target_link_libraries(spk_host_pair_source PRIVATE spektralab_core)
    if(WIN32)
        target_link_libraries(spk_host_pair_source PRIVATE shell32)
    endif()
    if(SPEKTRALAB_STATIC_RUNTIME AND CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
        target_link_options(spk_host_pair_source PRIVATE -static-libstdc++ -static-libgcc)
        if(MINGW)
            target_link_options(spk_host_pair_source PRIVATE -static)
        endif()
    endif()
    add_test(NAME spk_host_pair_source COMMAND spk_host_pair_source)
    add_executable(spk_host_codecs ../tests/host_codecs.cpp output.cpp output_codecs.cpp platform.cpp stb_impl.cpp
        image_io.cpp input_formats.cpp lens_correction.cpp lens_profiles.cpp tiff_ifd.cpp white_balance.cpp)
    target_compile_features(spk_host_codecs PRIVATE cxx_std_20)
    target_include_directories(spk_host_codecs PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/../include"
        "${CMAKE_CURRENT_SOURCE_DIR}/../src" "${CMAKE_CURRENT_SOURCE_DIR}/../third_party/stb")
    target_link_libraries(spk_host_codecs PRIVATE spk_image_io spk_libraw spektralab_engine spektralab_core spk_codec_jpeg spk_codec_png spk_input_codecs spk_lens)
    if(WIN32)
        target_link_libraries(spk_host_codecs PRIVATE shell32 ole32 propsys)
    endif()
    if(SPEKTRALAB_STATIC_RUNTIME AND CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
        target_link_options(spk_host_codecs PRIVATE -static-libstdc++ -static-libgcc)
        if(MINGW)
            target_link_options(spk_host_codecs PRIVATE -static)
        endif()
    endif()
    add_test(NAME spk_host_codecs COMMAND spk_host_codecs "${CMAKE_CURRENT_SOURCE_DIR}/../resources"
        "${CMAKE_CURRENT_BINARY_DIR}/codec-test-output")
endif()
if(WIN32)
    target_link_libraries(spektralab-host PRIVATE ws2_32 shell32 ole32 propsys d3d11 dxgi d3dcompiler)
endif()
if(BUILD_TESTING)
    add_executable(spk_host_sheet ../tests/host_sheet.cpp)
    target_compile_features(spk_host_sheet PRIVATE cxx_std_20)
    if(MINGW AND SPEKTRALAB_STATIC_RUNTIME)
        target_link_options(spk_host_sheet PRIVATE -static)
    endif()
    add_test(NAME spk_host_sheet COMMAND spk_host_sheet)
endif()
if(SPEKTRALAB_STATIC_RUNTIME AND CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
    target_link_options(spektralab-host PRIVATE -static-libstdc++ -static-libgcc)
    if(MINGW)
        target_link_options(spektralab-host PRIVATE -static)
    endif()
endif()

# Builds accept a runtime-only directory or the full offline inputs.
set(SPEKTRALAB_INFERENCE_DIR "" CACHE PATH "Directory containing verified local inference DLL/model")
if(WIN32 AND SPEKTRALAB_INFERENCE_DIR)
    set(inference_assets onnxruntime.dll)
    set(inference_test_args)
    if(EXISTS "${SPEKTRALAB_INFERENCE_DIR}/MaskRCNN-12.onnx")
        list(APPEND inference_assets MaskRCNN-12.onnx)
    else()
        set(inference_test_args --expect-missing)
        file(REMOVE "${CMAKE_CURRENT_BINARY_DIR}/../resources/inference/MaskRCNN-12.onnx")
    endif()
    if(BUILD_TESTING AND Python3_Interpreter_FOUND)
        add_test(NAME spk_host_darkroom_workflow COMMAND "${Python3_EXECUTABLE}"
            "${CMAKE_CURRENT_SOURCE_DIR}/../tests/host_darkroom.py"
            --host "$<TARGET_FILE:spektralab-host>" --resources "${CMAKE_CURRENT_BINARY_DIR}/../resources")
        set_tests_properties(spk_host_darkroom_workflow PROPERTIES TIMEOUT 180 RESOURCE_LOCK spektralab_gpu)
        add_test(NAME spk_host_inference_workflow COMMAND "${Python3_EXECUTABLE}"
            "${CMAKE_CURRENT_SOURCE_DIR}/../tests/host_inference.py"
            --host "$<TARGET_FILE:spektralab-host>" --resources "${CMAKE_CURRENT_BINARY_DIR}/../resources" ${inference_test_args})
        set_tests_properties(spk_host_inference_workflow PROPERTIES TIMEOUT 180 RESOURCE_LOCK spektralab_gpu
            ENVIRONMENT "PYTHONIOENCODING=utf-8")
    endif()
    foreach(asset IN LISTS inference_assets)
        if(NOT EXISTS "${SPEKTRALAB_INFERENCE_DIR}/${asset}")
            message(FATAL_ERROR "Missing local inference asset: ${asset}")
        endif()
        configure_file("${SPEKTRALAB_INFERENCE_DIR}/${asset}" "${CMAKE_CURRENT_BINARY_DIR}/../resources/inference/${asset}" COPYONLY)
    endforeach()
    foreach(runtime msvcp140.dll msvcp140_1.dll vcruntime140.dll vcruntime140_1.dll)
        if(EXISTS "${SPEKTRALAB_INFERENCE_DIR}/${runtime}")
            configure_file("${SPEKTRALAB_INFERENCE_DIR}/${runtime}" "${CMAKE_CURRENT_BINARY_DIR}/../resources/inference/${runtime}" COPYONLY)
        endif()
    endforeach()

endif()

if(WIN32 AND SPEKTRALAB_HDR_CODEC_DLL)
    file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/../resources/codecs")
    configure_file("${SPEKTRALAB_HDR_CODEC_DLL}" "${CMAKE_CURRENT_BINARY_DIR}/../resources/codecs/spk_hdr_codecs.dll" COPYONLY)
else()
    file(REMOVE "${CMAKE_CURRENT_BINARY_DIR}/../resources/codecs/spk_hdr_codecs.dll")
endif()
