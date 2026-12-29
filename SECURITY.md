# Security checklist (owner actions)

The code in v30 hardens the backend, bridge and site. These steps are the part only you can do.

## Do today, in this order
1. **Make the GitHub repo private.** GitHub > repo > Settings > General > Danger Zone > Change visibility > Private. Vercel and Render keep deploying; if one asks, re-authorise its GitHub access.
2. **Create a new bridge key** (do NOT paste it in chat). In PowerShell this copies a 48-character random key to your clipboard without showing it:
   ```powershell
   $b = New-Object byte[] 36; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ([Convert]::ToBase64String($b) -replace '[+/=]','') | Set-Clipboard
   ```
   Paste it into **Render > backend > Environment > SCANNER_INGEST_KEY**, then into `SCANNER_INGEST_KEY=` in `C:\Users\HP\Downloads\discipline-trading-app\edgeflo-mvp\python-bridge\.env`. Save both, restart the bridge. (v30 refuses the old leaked key on purpose.)
3. **Render environment**, add:
   - `ALLOWED_EMAILS` = the email you sign in with
   - `FRONTEND_ORIGIN` = `https://discipline-trading-app.vercel.app`
4. **Supabase > Authentication**: turn OFF "Allow new users to sign up", keep "Confirm email" ON, set minimum password length 12 or more, and enable TOTP multi-factor for your account.
5. **Turn on 2-step verification** (authenticator app, not SMS) for: GitHub, Render, Vercel, Supabase, your email, Telegram, and your XM account. Use a password manager, one unique password per site.
6. In the repo folder run once: `git config core.hooksPath .githooks` (blocks commits containing .env files or keys).

## Windows PC (where MT5 and the bridge run)
- Keep Microsoft Defender and Windows Update on. Run a full scan after installing anything.
- Only run MT5 from your broker's official installer. Do not install cracked EAs/indicators on this PC.
- Make the bridge `.env` readable by you only:
  `icacls "C:\Users\HP\Downloads\discipline-trading-app\edgeflo-mvp\python-bridge\.env" /inheritance:r /grant:r "$($env:USERNAME):(R,W)"`
- Keep `ALLOW_LIVE` unset until you deliberately trade real money. Set `MAX_LOTS` in the bridge `.env` to the largest order you would ever intend.

## Broker (XM)
- Use the MT5 **investor (read-only) password** anywhere you only need to look.
- Keep withdrawals restricted to your own verified method. Never share the trading password with any website.

## Emergency stops
- Stop every order instantly: Render > Environment > `DISABLE_EXECUTION` = `1` (paper trading keeps working). Clear it to resume.
- Suspected key leak: replace the key (step 2), then Supabase > Authentication > sign out all sessions, then change passwords.
- Telegram bot token exposed: BotFather > `/revoke`, put the new token in Render only.

## Monthly
- `npm audit --omit=dev` in `backend` and `frontend`. Turn on GitHub Dependabot (Settings > Code security).
- Supabase has no automatic backup on the free plan: export your tables (Table editor > Export) once a month.
