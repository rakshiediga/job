# Wellfound Job Apply Agent

Separate local agent for **Wellfound (`wellfound.com`)** IT fresher/entry-level jobs.
Follows all rules defined in [RULES.md](./RULES.md).

## Quick Start

```powershell
cd c:\Users\Rakshith\Downloads\agent\wellfound-agent

# 1. Log in once manually (session saved in ./browser-profile)
npm run login

# 2. Search only (Dry run -> saves jobs_found.csv)
npm run search

# 3. Interactive confirm-before-apply mode
npm start

# 4. Semi-auto apply mode (never fabricates founder notes)
npm run auto
```
