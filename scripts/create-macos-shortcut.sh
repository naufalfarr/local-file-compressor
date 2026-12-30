#!/usr/bin/env bash
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "This script must be run on macOS." >&2
  exit 1
fi

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="Local File Compressor"
SHORTCUT_PATH="$HOME/Desktop/$APP_NAME.app"
PNG_SOURCE="$APP_DIR/assets/app-icon.png"

if [ ! -f "$PNG_SOURCE" ]; then
  echo "Icon file not found: $PNG_SOURCE" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

TMP_SCPT="$TMP_DIR/launcher.applescript"
cat > "$TMP_SCPT" <<'EOF'
set launcherScript to quoted form of (POSIX path of (path to resource "launcher.sh"))
do shell script "/bin/bash " & launcherScript & " </dev/null >/dev/null 2>&1 &"
EOF

rm -rf "$SHORTCUT_PATH"
osacompile -o "$SHORTCUT_PATH" "$TMP_SCPT"

RESOURCES_DIR="$SHORTCUT_PATH/Contents/Resources"
{
  printf '#!/usr/bin/env bash\nset -e\nAPP_DIR=%q\n' "$APP_DIR"
  cat <<'EOF'
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.local/share/fnm:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi
if command -v fnm >/dev/null 2>&1; then
  eval "$(fnm env)" >/dev/null 2>&1 || true
fi
cd "$APP_DIR"
NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  osascript -e 'display alert "Node.js not found" message "Install Node.js 18+ or make sure node is in your PATH."' >/dev/null 2>&1 || true
  exit 1
fi
nohup "$NODE_BIN" server.js --auto-exit --open </dev/null >/tmp/local-file-compressor.log 2>&1 &
EOF
} > "$RESOURCES_DIR/launcher.sh"
chmod +x "$RESOURCES_DIR/launcher.sh"

ICONSET_DIR="$TMP_DIR/AppIcon.iconset"
mkdir -p "$ICONSET_DIR"
sips -z 16 16 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_16x16.png" >/dev/null
sips -z 32 32 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_16x16@2x.png" >/dev/null
sips -z 32 32 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_32x32.png" >/dev/null
sips -z 64 64 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_32x32@2x.png" >/dev/null
sips -z 128 128 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_128x128.png" >/dev/null
sips -z 256 256 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_128x128@2x.png" >/dev/null
sips -z 256 256 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_256x256.png" >/dev/null
sips -z 512 512 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_256x256@2x.png" >/dev/null
sips -z 512 512 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_512x512.png" >/dev/null
sips -z 1024 1024 "$PNG_SOURCE" --out "$ICONSET_DIR/icon_512x512@2x.png" >/dev/null

iconutil -c icns "$ICONSET_DIR" -o "$RESOURCES_DIR/applet.icns"

if [ -x /usr/libexec/PlistBuddy ]; then
  /usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$SHORTCUT_PATH/Contents/Info.plist" >/dev/null 2>&1 || \
    /usr/libexec/PlistBuddy -c "Set :LSUIElement true" "$SHORTCUT_PATH/Contents/Info.plist" >/dev/null 2>&1 || true
fi

if command -v codesign >/dev/null 2>&1; then
  codesign --force --deep --sign - "$SHORTCUT_PATH" >/dev/null 2>&1 || true
fi

touch "$SHORTCUT_PATH"
echo "Created Desktop shortcut: $SHORTCUT_PATH"
