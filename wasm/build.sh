#!/bin/sh
# Links the JSBSim static library (built with emcmake into vendor/jsbsim/build-wasm) with our wrapper.
set -e
cd "$(dirname "$0")/.."
J=vendor/jsbsim
mkdir -p public/wasm src/wasm
em++ -O3 -std=c++17 wasm/jsbsim_wrapper.cpp \
  -I$J/src -I$J/build-wasm/src -I$J/src/simgear/xml \
  $J/build-wasm/src/libJSBSim.a \
  -lembind -fexceptions \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createJSBSim -sENVIRONMENT=web,node \
  -sALLOW_MEMORY_GROWTH=1 -sEXPORTED_RUNTIME_METHODS=FS \
  -o src/wasm/jsbsim.mjs
mv src/wasm/jsbsim.wasm public/wasm/jsbsim.wasm
ls -la public/wasm src/wasm
