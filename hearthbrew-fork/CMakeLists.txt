cmake_minimum_required(VERSION 3.24)
project(Hearthbrew VERSION 0.1.30 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

# ---- CommonLibSSE-NG (git submodule: alandtse/CommonLibSSE-NG)
set(ENABLE_SKYRIM_SE ON CACHE BOOL "" FORCE)
set(ENABLE_SKYRIM_AE ON CACHE BOOL "" FORCE)
set(ENABLE_SKYRIM_VR OFF CACHE BOOL "" FORCE)
set(BUILD_TESTS OFF CACHE BOOL "" FORCE)
add_subdirectory(extern/CommonLibSSE-NG EXCLUDE_FROM_ALL)
include(extern/CommonLibSSE-NG/cmake/CommonLibSSE.cmake)

find_package(nlohmann_json CONFIG REQUIRED)

if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/extern/imgui/imgui.cpp")
    add_library(hearthbrew_imgui STATIC
        extern/imgui/imgui.cpp
        extern/imgui/imgui_draw.cpp
        extern/imgui/imgui_tables.cpp
        extern/imgui/imgui_widgets.cpp
        extern/imgui/backends/imgui_impl_dx11.cpp
    )
    target_include_directories(hearthbrew_imgui PUBLIC
        extern/imgui
        extern/imgui/backends
    )
    target_compile_definitions(hearthbrew_imgui PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
    add_library(imgui::imgui ALIAS hearthbrew_imgui)
else()
    find_package(imgui CONFIG REQUIRED)
endif()

add_commonlibsse_plugin(${PROJECT_NAME}
    AUTHOR "evodube / Aetherius Fork"
    USE_ADDRESS_LIBRARY
    SOURCES src/plugin/main.cpp src/plugin/Config.cpp src/plugin/Overlay.cpp src/plugin/Scene.cpp src/plugin/Brew.cpp src/plugin/Potions.cpp src/plugin/Kit.cpp
            src/plugin/Audio.cpp src/plugin/Menu.cpp src/plugin/SteamOverlay.cpp src/plugin/Render3D.cpp src/plugin/Ui.cpp src/plugin/Lang.cpp
            src/plugin/AetheriusBridge.cpp
            src/sim/Lab.cpp)

target_include_directories(${PROJECT_NAME} PRIVATE src/plugin extern/SKSEMenuFramework)
target_precompile_headers(${PROJECT_NAME} PRIVATE src/plugin/PCH.h)
target_compile_definitions(${PROJECT_NAME} PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
target_link_libraries(${PROJECT_NAME} PRIVATE imgui::imgui nlohmann_json::nlohmann_json d3d11 dxgi d3dcompiler ole32)

if (MSVC)
    target_compile_options(${PROJECT_NAME} PRIVATE /utf-8 /permissive- /Zc:preprocessor)
    target_link_options(${PROJECT_NAME} PRIVATE "$<$<CONFIG:Release>:/DEBUG:FULL;/OPT:REF;/OPT:ICF>")
    # the lab's rules are plain C++ with no PCH of their own
    set_source_files_properties(src/sim/Lab.cpp PROPERTIES SKIP_PRECOMPILE_HEADERS ON)
endif()
