cmake_minimum_required(VERSION 3.13)
project(appmodules)

# React Native's own build of the app's library (libappmodules.so), and ours in it. Ours is a folder down: a .cpp
# beside this file would take the place of React Native's OnLoad.cpp.
include(${REACT_ANDROID_DIR}/cmake-utils/ReactNative-application.cmake)
target_sources(${CMAKE_PROJECT_NAME} PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/zone/zone.cpp)
