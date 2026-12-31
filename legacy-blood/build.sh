#!/bin/sh
# Builds ./fastpgclient (optimized), or with `shots` the screenshot tool ./fastpgclient-shots. Extra arguments go to `blood build`.
set -eu
cd "$(dirname "$0")"
if [ ! -f /usr/local/include/webgpu/wgpu.h ] && [ ! -f /usr/include/webgpu/wgpu.h ]; then
    echo "wgpu-native is missing: run 'sudo tools/install-wgpu.sh' first" >&2
    exit 1
fi
. ./tools/env.sh
if [ "${1:-}" = shots ]; then
    shift
    exec blood build fastpgclient.shots.main -o ./fastpgclient-shots "$@"
fi
exec blood build fastpgclient.main -o ./fastpgclient "$@"
