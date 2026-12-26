# Wellfound Job Apply Agent — Rules

These rules govern how the **Wellfound (`wellfound.com`)** job search and apply agent operates.

## 1. Target Roles (Strict IT Only)
- Software Developer / Software Engineer
- Frontend Developer / UI Developer
- Web Developer
- Full Stack Developer
- Python Developer
- Java Developer
- React Developer / JavaScript Developer
- Software / IT Intern or Apprentice

## 2. Locations (Strict)
- **Bengaluru / Bangalore**
- **Remote** (India / Worldwide eligible)
- *(Skip all other cities and unknown locations.)*

## 3. Experience & Compensation
- **Experience:** `0–1 year` (Fresher / Entry-level / Intern / Trainee)
- **Current CTC:** `2.4 LPA`
- **Expected CTC:** `4 LPA`

## 4. Core Skills
- HTML, CSS, JavaScript, React, Python, Java

## 5. Strict Exclusions (Never Apply)
- **Blocked companies:** `Creative Hands HR` (any name containing `creative hand`)
- **Non-IT roles:** Sales, Marketing, BPO, Voice Process, HR, Recruiter, Finance, Accounting, Taxation, Pharmacist, Warehouse, Fitter, HVAC, Mechanical, Civil, Electrical, Security Guard, Photography, Videography, Operations/Delivery, Field Executive, Business Analyst/Associate, Immigration
- **Senior roles:** Senior, Sr., Lead, Staff, Principal, Architect, Manager, Director, VP, Head of, 3+ / 5+ years required

## 6. Safety & Login Rules
- **Never store passwords in chat, code, or git.** Log in **once manually** via `npm run login`; session persists locally in `./browser-profile`.
- **Never bypass CAPTCHAs, Cloudflare checks, or anti-bot challenges.** If one appears, pause and notify the user to complete it manually in Chrome.
- **Never fabricate answers** to custom founder/hiring-manager questions or "Why do you want to work here?" prompts — log those jobs in `pending_links.md` so the user can send a personal note.
- **No duplicate applications:** Every processed URL is saved in `applied_jobs.csv` and skipped in future runs.
- **Human-friendly pacing:** Wait `2–4s` between actions and cap batch size per run.

## 7. Output & Tracking Files
- `jobs_found.csv` — All matched jobs sorted by skill match
- `applied_jobs.csv` — Full history (`applied`, `needs_note`, `external_site`, `skipped`, `already_applied`)
- `pending_links.md` — Clickable list of applied jobs and jobs needing your personal founder note / manual apply
