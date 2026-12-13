#!/bin/sh
# Packs release/braid-<version>-<platform>-<arch>[.exe] into a .tar.gz holding a single
# `braid` (or `braid.exe`) plus a `.sha256` file. Prints the two paths.
set -eu
cd "$(dirname "$0")/../release"
bin=$(ls braid-* | grep -v -e '\.tar\.gz' -e '\.sha256' | head -n 1)
[ -n "$bin" ] || { echo "no executable in release/" >&2; exit 1; }
name=${bin%.exe}
inner=braid
case "$bin" in *.exe) inner=braid.exe ;; esac
rm -rf pkg && mkdir pkg && cp "$bin" "pkg/$inner"
tar -czf "$name.tar.gz" -C pkg "$inner"
rm -rf pkg
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$name.tar.gz" > "$name.tar.gz.sha256"
else
  shasum -a 256 "$name.tar.gz" > "$name.tar.gz.sha256"
fi
echo "release/$name.tar.gz"
echo "release/$name.tar.gz.sha256"
