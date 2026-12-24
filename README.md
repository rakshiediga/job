# Naukri Job Apply Agent (Confirm Mode)

Local Node.js + Playwright agent that searches Naukri.com for entry-level jobs posted in the last **2 days**, matches your skills, and lets you **confirm every application** before applying.

No password is ever stored in code or chat — you log in **once manually** in Chrome, and the session stays safely inside `./browser-profile`.

## Pre-configured Preferences (`config.json`)
- **Roles:** Software Developer, Frontend Developer, Web Developer, Apprentice
- **Locations:** Bengaluru, Remote
- **Experience:** 0–1 year
- **Posted:** Last 2 days (`maxDaysOld: 2`)
- **Skills:** HTML, CSS, JavaScript, React, Python, Java
- **Mode:** Confirm before apply (`y` / `o` / `s` / `q`)

Edit `config.json` anytime to add/remove roles, skills, locations, or skip keywords.

## Quick Start

Open PowerShell inside `c:\Users\Rakshith\Downloads\agent` and run:

### 1. Log in once (saves your session locally)
```powershell
npm run login
```
Log in to Naukri manually in the Chrome window that opens, then press **Enter** in the terminal.

### 2. Search only (Dry Run — no applying)
```powershell
npm run search
```
Saves matching jobs to `jobs_found.csv` sorted by skill match and recency.

### 3. Run in Confirm-Before-Apply mode
```powershell
npm start
```
For each matching job, choose:
- `y` — Open job page and apply (pauses for CAPTCHA, external company site, or recruiter questions)
- `o` — Open job page only for manual apply
- `s` — Skip (won't show again in future runs)
- `q` — Quit and save progress

All actions are logged to `applied_jobs.csv`.
