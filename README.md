# TestEngine — Autonomous QA Framework

## What It Does
Automatically tests any web application using Playwright.  
Upload your XLSX test cases → it logs in, runs every test, and gives you an HTML report.

---

## Quick Start (Windows)

```
1. Double-click start.bat
2. Wait for "Server starting at http://127.0.0.1:8000"
3. Open http://127.0.0.1:8000 in your browser
```

## Quick Start (Mac / Linux)

```bash
chmod +x start.sh
./start.sh
# Then open http://127.0.0.1:8000
```

## Manual Start

```bash
npm install
npx playwright install chromium
npm start
```

---

## How To Run Your XLSX Test Cases

1. Open `http://127.0.0.1:8000`
2. Paste your target URL (e.g. `http://10.10.9.123:5173/admin`)
3. Enter username and password
4. Drop your `admin_test_cases.xlsx` onto the upload zone
5. Click **Upload to Server**
6. Click **Run Suite from XLSX**
7. Watch live logs — Step 1 → 2 → 3
8. Click the report link when done

> **OTP Note:** If your app requires a one-time password, type it in the **terminal window** (where `npm start` is running) when prompted — not in the browser.

---

## Two Run Modes

| Button | What It Does | When To Use |
|--------|-------------|-------------|
| **Run Suite from XLSX** | Runs all your XLSX test cases (3-step pipeline) | Your main testing workflow |
| **Quick Crawl + Test** | Auto-discovers and tests the site, no XLSX needed | First look / sanity check |

---

## Project Structure

```
testengine/
├── server.js              ← Express API server (the bridge)
├── package.json           ← Dependencies
├── .env                   ← Your API keys and config
├── start.bat              ← Windows launcher
├── start.sh               ← Mac/Linux launcher
├── frontend/
│   ├── index.html         ← Main dashboard
│   ├── history.html       ← Report history
│   └── main.js            ← Frontend logic
├── src/                   ← Playwright agents (untouched)
├── configs/               ← JSON test configs
├── test_suites/admin/     ← Your XLSX files go here
└── reports/               ← Generated HTML reports appear here
```

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| Red "Server Offline" pill | Run `npm start` in terminal |
| `npm install` fails | Check internet connection |
| No tests run | Upload XLSX first, then click "Run Suite from XLSX" |
| OTP prompt hangs | Type the OTP code in your terminal, not the browser |
| Playwright crash | Run `npx playwright install chromium` |
| Port 8000 in use | Set `SERVER_PORT=8001` in `.env` |
| No report generated | Check terminal for red `[ERROR]` lines |
