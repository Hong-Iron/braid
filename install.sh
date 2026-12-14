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

# Releases cover macOS arm64, Linux x64, Linux arm64 and Windows x64.
from_source="Run Braid from source instead (Node 22.13+):
  git clone https://github.com/$REPO.git && cd braid && npm install && npm run build && npm start"
if [ "$os-$arch" = "darwin-x64" ]; then
  fail "there is no build for Intel Macs yet. $from_source"
fi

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
  if ! curl -fSL --progress-bar -o "$tmp/$1" "$base/$1"; then
    # Linux arm64 builds start with the release after v0.4.0.
    [ "$os-$arch" = "linux-arm64" ] && fail "no $1 in $VERSION: this release has no Linux ARM build. $from_source"
    fail "no $1 in $VERSION"
  fi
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

if ! installed=$("$INSTALL_DIR/braid" --version 2>&1); then
  echo "Installed $INSTALL_DIR/braid, but it does not start:" >&2
  echo "  $installed" >&2
  case "$installed" in
    *libatomic*)
      echo "Install the missing library, then run braid again:" >&2
      echo "  Debian/Ubuntu: sudo apt-get install libatomic1" >&2
      echo "  Fedora/RHEL:   sudo dnf install libatomic" >&2
      ;;
  esac
  exit 1
fi
echo "Installed braid $installed to $INSTALL_DIR/braid"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) echo "Run: braid" ;;
  *)
    case "${SHELL:-}" in
      */zsh) rc="~/.zshrc" ;;
      */bash) rc="~/.bashrc" ;;
      *) rc="your shell's startup file" ;;
    esac
    echo "Add $INSTALL_DIR to your PATH (for example in $rc):"
    echo "  export PATH=\"$INSTALL_DIR:\$PATH\""
    echo "Then run: braid"
    ;;
esac
