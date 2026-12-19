#!/usr/bin/env bash
set -euo pipefail

# Super Mega Pump - macOS Installer
# Note: Because Super Mega Pump is not a notarized Mac App Store bundle,
# run this installer directly via bash:
#   bash installer/install-mac.sh

REPO_URL="${SMP_REPO_URL:-https://github.com/MichaelKatic/super-mega-pump.git}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PARENT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ -f "$PARENT_DIR/package.json" && -f "$PARENT_DIR/apps/desktop/package.json" ]]; then
  INSTALL_DIR="${1:-$PARENT_DIR}"
else
  INSTALL_DIR="${1:-$HOME/super-mega-pump}"
fi

echo ""
echo "========================================="
echo "    Super Mega Pump - macOS Installer    "
echo "========================================="
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js is required. Install it from https://nodejs.org/ or via 'brew install node'."
  exit 1
fi

if [[ ! -f "$INSTALL_DIR/package.json" ]]; then
  if ! command -v git >/dev/null 2>&1; then
    echo "Error: git is required. Run 'xcode-select --install' first."
    exit 1
  fi
  echo "Cloning Super Mega Pump (preserving full .git workspace) into $INSTALL_DIR..."
  git clone "$REPO_URL" "$INSTALL_DIR"
else
  echo "Using local project workspace: $INSTALL_DIR"
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm not found; enabling via corepack..."
  if command -v corepack >/dev/null 2>&1; then
    corepack enable
    corepack prepare pnpm@latest --activate
  else
    npm install -g pnpm
  fi
fi

cd "$INSTALL_DIR"
echo "Installing dependencies (pnpm install)..."
pnpm install

echo "Building workspace packages (pnpm build)..."
pnpm build

# Create executable launcher in the project root
LAUNCHER="$INSTALL_DIR/SuperMegaPump.command"
cat > "$LAUNCHER" <<EOF
#!/usr/bin/env bash
cd "$INSTALL_DIR"
mkdir -p "\$HOME/.super-mega-pump"
nohup pnpm --filter @pump/desktop start >> "\$HOME/.super-mega-pump/launcher.log" 2>&1 &
EOF
chmod +x "$LAUNCHER"

# Remove macOS quarantine attribute if present
xattr -d com.apple.quarantine "$LAUNCHER" 2>/dev/null || true

# Create Desktop shortcut pointing to the launcher in the project directory
if [[ -d "$HOME/Desktop" ]]; then
  ln -sf "$LAUNCHER" "$HOME/Desktop/SuperMegaPump.command"
  echo "Created Desktop shortcut: $HOME/Desktop/SuperMegaPump.command"
fi

echo ""
echo "Super Mega Pump is installed and ready!"
echo "  Project directory : $INSTALL_DIR"
echo "  macOS launcher    : $LAUNCHER"
echo ""
echo "To launch Super Mega Pump on macOS (since it is not a notarized Mac app):"
echo "  bash \"$LAUNCHER\""
echo ""
