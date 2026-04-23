#!/usr/bin/env bash
# setup.sh — Mac/Linux/Git Bash 向けワンコマンドセットアップ
# Usage: ./scripts/setup.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SRC_DIR="$REPO_ROOT/src"

echo "==== tldv-knowledge-sync setup ===="

# Node.js check
if ! command -v node >/dev/null 2>&1; then
    echo "❌ Node.js not found. Install from https://nodejs.org/ (v20 LTS or later)"
    exit 1
fi
NODE_VER=$(node --version | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VER" -lt 20 ]; then
    echo "⚠️ Node.js $NODE_VER detected. v20+ recommended."
fi
echo "✓ Node.js $(node --version)"

# clasp check
if ! command -v clasp >/dev/null 2>&1; then
    echo "Installing @google/clasp..."
    npm install -g @google/clasp
fi
echo "✓ clasp $(clasp --version)"

# openssl check
if ! command -v openssl >/dev/null 2>&1; then
    echo "⚠️ openssl not found (optional for Webhook secret generation)"
else
    echo "✓ openssl $(openssl version | head -1)"
fi

# Workdir check
if [ ! -f "$SRC_DIR/appsscript.json" ]; then
    echo "❌ $SRC_DIR/appsscript.json not found. Is the repository structure correct?"
    exit 1
fi

cd "$SRC_DIR"
echo "Working directory: $(pwd)"

# clasp login check
if ! clasp status >/dev/null 2>&1; then
    echo "📝 Not logged in to clasp. Running clasp login..."
    clasp login
fi

# Config.gs placeholder check
if grep -q 'NOTION_PARENT_PAGE_ID: .xxxxxxxx' Config.gs; then
    echo ""
    echo "🔴 Config.gs still has placeholder IDs."
    echo "   Edit src/Config.gs and replace the 4 NOTION_*_ID values with your own."
    echo "   See docs/IMPLEMENTATION_MANUAL.md Phase 3 for ID retrieval."
    echo ""
    echo "After editing, run:"
    echo "   cd $SRC_DIR && clasp create --type standalone --title 'tldv_notion_sync' && clasp push --force"
    exit 1
fi

# Webhook secret suggestion
if command -v openssl >/dev/null 2>&1; then
    echo ""
    echo "📝 Your Webhook secret (save this somewhere safe, use in Phase 5):"
    openssl rand -hex 32
fi

echo ""
echo "✓ Pre-flight check passed."
echo ""
echo "Next steps (see docs/IMPLEMENTATION_MANUAL.md):"
echo "  1. Phase 1: Get tl:dv API key"
echo "  2. Phase 2: Create Notion Integration"
echo "  3. Phase 3: Create Notion DB schema"
echo "  4. Phase 4: Connect Integration to DBs"
echo "  5. Back here: clasp create + clasp push --force"
echo "  6. Phase 8-13: Continue in GAS editor"
