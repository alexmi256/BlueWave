#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v idf.py >/dev/null 2>&1; then
    echo "error: idf.py not found on PATH; source the ESP-IDF environment first" >&2
    exit 1
fi

echo "==> Host tests (CMake/CTest)"
cmake -S "$ROOT/firmware/host" -B "$ROOT/firmware/host/build"
cmake --build "$ROOT/firmware/host/build"
ctest --test-dir "$ROOT/firmware/host/build" --output-on-failure

echo "==> Firmware build (esp32s3)"
(
    cd "$ROOT/firmware"
    idf.py set-target esp32s3
    idf.py build
)

echo "==> Web tests (Node)"
node --test "$ROOT/tests/web/"

echo "==> Zigbee2MQTT converter tests (Node)"
node --test "$ROOT/tests/zigbee/"
