#!/bin/sh
# Installs wgpu-native, the renderer Blood's `ui` package needs on Linux, into /usr/local.
# Blood only accepts headers for a fetched package from the package itself or the system, so a
# per-user prefix does not work. Run with sudo. Undo: tools/install-wgpu.sh --remove
set -eu
version=v29.0.1.1
sha=95a4d90c071005a98d03eab348beaa6b07e16eb00d1dcdb9f8348f75eb97ec5a
root=/usr/local
[ "$(id -u)" = 0 ] || { echo "run with sudo: it writes to $root" >&2; exit 1; }
if [ "${1:-}" = --remove ]; then
    rm -f "$root/include/webgpu/webgpu.h" "$root/include/webgpu/wgpu.h" "$root/lib/libwgpu_native.so"
    rmdir "$root/include/webgpu" 2>/dev/null || true
    ldconfig
    exit 0
fi
[ "$(uname -m)" = x86_64 ] || { echo "only x86_64 is pinned here" >&2; exit 1; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --proto '=https' -o "$tmp/wgpu.zip" \
    "https://github.com/gfx-rs/wgpu-native/releases/download/$version/wgpu-linux-x86_64-release.zip"
echo "$sha  $tmp/wgpu.zip" | sha256sum -c -
unzip -q "$tmp/wgpu.zip" -d "$tmp/wgpu"
install -Dm644 -t "$root/include/webgpu" "$tmp/wgpu/include/webgpu/webgpu.h" "$tmp/wgpu/include/webgpu/wgpu.h"
install -Dm755 -t "$root/lib" "$tmp/wgpu/lib/libwgpu_native.so"
ldconfig
echo "installed wgpu-native $version in $root"
