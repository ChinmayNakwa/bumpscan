#!/usr/bin/env bash
# Install bumpscan from a release tarball (macOS and Linux).
# Usage: install.sh [path/to/bumpscan-<version>.tgz]
set -euo pipefail

REPO="ChinmayNakwa/bumpscan"
RELEASES_URL="https://github.com/$REPO/releases"

die() { echo "error: $*" >&2; exit 1; }

# 1. Node 20 or newer
if ! command -v node >/dev/null 2>&1; then
  die "Node.js is not installed. Install Node 20 or newer from https://nodejs.org and run this script again."
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  die "Node $(node -v) is too old. Install Node 20 or newer from https://nodejs.org and run this script again."
fi
command -v npm >/dev/null 2>&1 || die "npm was not found. Reinstall Node from https://nodejs.org."
echo "Node $(node -v) found."

# 2. Find the package
newest() { # newest bumpscan-*.tgz in directory $1, or nothing
  local dir="$1" f
  [ -d "$dir" ] || return 0
  # shellcheck disable=SC2012
  f="$(ls -t "$dir"/bumpscan-*.tgz 2>/dev/null | head -n 1 || true)"
  [ -n "$f" ] && printf '%s\n' "$f"
  return 0
}

PKG=""
if [ "${1:-}" != "" ]; then
  PKG="$1"
  [ -f "$PKG" ] || die "package not found: $PKG"
else
  PKG="$(newest "$PWD")"
  [ -n "$PKG" ] || PKG="$(newest "$HOME/Downloads")"
  if [ -z "$PKG" ] && command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    TMP="$(mktemp -d)"
    echo "Downloading the latest release with gh..."
    if gh release download --repo "$REPO" --pattern 'bumpscan-*.tgz' --dir "$TMP"; then
      PKG="$(newest "$TMP")"
    fi
  fi
  if [ -z "$PKG" ]; then
    echo "error: no bumpscan-*.tgz found in the current folder or in ~/Downloads." >&2
    echo "Download bumpscan-<version>.tgz from $RELEASES_URL" >&2
    echo "then run: $0 <path-to-tgz>" >&2
    exit 1
  fi
fi
echo "Installing $PKG"

# 3. Install
npm install -g "$PKG"
if ! command -v bumpscan >/dev/null 2>&1; then
  echo "Installed, but 'bumpscan' is not on PATH. Add the output of 'npm prefix -g'/bin to PATH." >&2
else
  bumpscan --version
fi

# 4. Optional: uv, for PyPI scans
if ! command -v uv >/dev/null 2>&1; then
  echo
  echo "uv was not found. It is only needed for PyPI scans. To install it:"
  echo "  curl -LsSf https://astral.sh/uv/install.sh | sh"
fi

# 5. Next steps
cat <<'NEXT'

Next steps:
  1. Set your SubQ API key for this shell:
       export SUBQ_API_KEY=...
  2. See which dependencies have newer releases:
       bumpscan outdated
  3. Try a dry run (no API call):
       bumpscan scan <pkg> --dry-run
NEXT
