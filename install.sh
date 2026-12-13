#!/bin/sh
# Installs the standalone `braid` executable from GitHub Releases.
#
#   curl -fsSL https://raw.githubusercontent.com/Hong-Iron/braid/main/install.sh | sh
#
# Options (environment variables):
#   BRAID_VERSION      release tag to install, e.g. v0.2.0 (default: latest)
#   BRAID_INSTALL_DIR  where to put the binary (default: ~/.local/bin)
set -eu

REPO="${BRAID_REPO:-Hong-Iron/braid}"
VERSION="${BRAID_VERSION:-latest}"
INSTALL_DIR="${BRAID_INSTALL_DIR:-$HOME/.local/bin}"

fail() { echo "braid install: $*" >&2; exit 1; }
command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v tar >/dev/null 2>&1 || fail "tar is required"

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "unsupported OS $(uname -s); on Windows download the .tar.gz from the releases page" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "unsupported CPU $(uname -m)" ;;
esac

if [ "$VERSION" = "latest" ]; then
  VERSION=$(curl -fsSL -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/releases/latest" |
    sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1)
  [ -n "$VERSION" ] || fail "could not find the latest release of $REPO"
fi

asset="braid-${VERSION#v}-$os-$arch.tar.gz"
base="https://github.com/$REPO/releases/download/$VERSION"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

echo "Downloading $asset ($VERSION)..."
curl -fSL --progress-bar -o "$tmp/$asset" "$base/$asset" || fail "no build for $os-$arch in $VERSION"
curl -fsSL -o "$tmp/$asset.sha256" "$base/$asset.sha256" || fail "checksum file missing for $asset"

expected=$(cut -d ' ' -f 1 "$tmp/$asset.sha256")
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$tmp/$asset" | cut -d ' ' -f 1)
else
  actual=$(shasum -a 256 "$tmp/$asset" | cut -d ' ' -f 1)
fi
[ "$expected" = "$actual" ] || fail "checksum mismatch for $asset"

tar -xzf "$tmp/$asset" -C "$tmp"
mkdir -p "$INSTALL_DIR"
mv -f "$tmp/braid" "$INSTALL_DIR/braid"
chmod 755 "$INSTALL_DIR/braid"

echo "Installed braid $("$INSTALL_DIR/braid" --version) to $INSTALL_DIR/braid"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) echo "Run: braid" ;;
  *) echo "Add $INSTALL_DIR to your PATH, e.g.:  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.zshrc  then run: braid" ;;
esac
