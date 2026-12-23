cmake_minimum_required(VERSION 3.20)
project(dwarfbox_streamer CXX)
include("/dockerdata/dwarfbox-native-sdk/webos-react/packages/react-native-webos/sdk/cmake/NativeModule.cmake")
rnwebos_native_module(dwarfbox_streamer DwarfBoxStreamer.cpp)
