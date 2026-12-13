#!/bin/sh
# Installs Braid from GitHub Releases.
#
#   curl -fsSL https://raw.githubusercontent.com/Hong-Iron/braid/main/install.sh | sh
#
# macOS: installs the Braid desktop app to ~/Applications.
# Linux: installs the standalone `braid` command to ~/.local/bin.
#
# Options (environment variables):
#   BRAID_VERSION      release tag to install, e.g. v0.3.0 (default: latest)
#   BRAID_CLI=1        on macOS, install the `braid` command instead of the app
#   BRAID_APP_DIR      where to put Braid.app (default: ~/Applications)
#   BRAID_INSTALL_DIR  where to put the `braid` command (default: ~/.local/bin)
set -eu

REPO="${BRAID_REPO:-Hong-Iron/braid}"
VERSION="${BRAID_VERSION:-latest}"
INSTALL_DIR="${BRAID_INSTALL_DIR:-$HOME/.local/bin}"
APP_DIR="${BRAID_APP_DIR:-$HOME/Applications}"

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

base="https://github.com/$REPO/releases/download/$VERSION"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

download() {
  echo "Downloading $1 ($VERSION)..."
  curl -fSL --progress-bar -o "$tmp/$1" "$base/$1" || fail "no $1 in $VERSION"
  curl -fsSL -o "$tmp/$1.sha256" "$base/$1.sha256" || fail "checksum file missing for $1"
  expected=$(cut -d ' ' -f 1 "$tmp/$1.sha256")
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$tmp/$1" | cut -d ' ' -f 1)
  else
    actual=$(shasum -a 256 "$tmp/$1" | cut -d ' ' -f 1)
  fi
  [ "$expected" = "$actual" ] || fail "checksum mismatch for $1"
}

if [ "$os" = "darwin" ] && [ "${BRAID_CLI:-0}" != "1" ]; then
  asset="Braid-app-${VERSION#v}-$os-$arch.zip"
  download "$asset"
  ditto -x -k "$tmp/$asset" "$tmp/app"
  [ -d "$tmp/app/Braid.app" ] || fail "Braid.app missing from $asset"
  mkdir -p "$APP_DIR"
  if [ -d "$APP_DIR/Braid.app" ]; then
    osascript -e 'quit app "Braid"' >/dev/null 2>&1 || true
    rm -rf "$APP_DIR/Braid.app"
  fi
  ditto "$tmp/app/Braid.app" "$APP_DIR/Braid.app"
  echo "Installed Braid ${VERSION#v} to $APP_DIR/Braid.app"
  echo "Open it from Launchpad or Spotlight, or run: open -a Braid"
  exit 0
fi

asset="braid-${VERSION#v}-$os-$arch.tar.gz"
download "$asset"
tar -xzf "$tmp/$asset" -C "$tmp"
mkdir -p "$INSTALL_DIR"
mv -f "$tmp/braid" "$INSTALL_DIR/braid"
chmod 755 "$INSTALL_DIR/braid"

echo "Installed braid $("$INSTALL_DIR/braid" --version) to $INSTALL_DIR/braid"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) echo "Run: braid" ;;
  *) echo "Add $INSTALL_DIR to your PATH, e.g.:  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.zshrc  then run: braid" ;;
esac
