#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════
# TestEngine — Mac/Linux Quick Start
# Run: chmod +x start.sh && ./start.sh
# ══════════════════════════════════════════════════════════
set -e

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

echo ""
echo "╔═══════════════════════════════════════════════╗"
echo "║         TestEngine QA Framework               ║"
echo "║         Starting up...                        ║"
echo "╚═══════════════════════════════════════════════╝"
echo ""

# Check Node
if ! command -v node &>/dev/null; then
    echo "ERROR: Node.js is not installed."
    echo "Install from: https://nodejs.org/"
    exit 1
fi

echo "Installing dependencies..."
npm install

echo ""
echo "Checking Playwright browsers..."
npx playwright install chromium --quiet 2>/dev/null || true

echo ""
echo "══════════════════════════════════════════════════"
echo "  Server starting at http://127.0.0.1:8000"
echo "  Open that URL in your browser."
echo "  Press Ctrl+C to stop."
echo "══════════════════════════════════════════════════"
echo ""

node server.js
