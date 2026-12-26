# Terminal update - setup (about 10 minutes)

Unzip over your project folder (C:\Users\HP\Downloads\discipline-trading-app\edgeflo-mvp). It only ADDS files,
plus replaces python-bridge\fetch_and_push.py. None of your other files are overwritten.

1. Supabase -> SQL Editor -> paste backend\db\schema_terminal.sql -> Run.
2. PowerShell, from the repo root (edgeflo-mvp):
       node tools\apply_terminal.js        # wires server.js, App.jsx, Nav.jsx, package.json - prints OK/FAIL per file
       cd frontend ; npm install ; cd ..
3. git add . ; git commit -m "Add live Terminal with paper trading" ; git push
   (wait for Render and Vercel to finish deploying)
4. Restart the bridge from the Desktop shortcut. You should see "Connected to MT5" then "Backfill done".
5. Open the app -> Terminal in the left menu.

Paper trading only: orders fill at your live MT5 bid/ask but nothing is sent to your broker.
