# Career Hub — Mobile PWA & Free API Hosting

Combines your **Naukri** + **Wellfound** jobs into a **mobile-friendly dashboard + REST API (`/api/jobs`)**!

## Local Run (Desktop or Same Wi-Fi Mobile)

```powershell
cd c:\Users\Rakshith\Downloads\agent\career-hub
node build-data.js
node server.js
```
- Dashboard: `http://localhost:3000`
- API endpoint: `http://localhost:3000/api/jobs` (supports `?platform=`, `?status=`, `?city=`, `?q=`)

## Free Hosting on Vercel (Recommended — Mobile App Experience!)
1. Go to https://vercel.com and sign in with **GitHub**.
2. Click **Add New → Project** and select **`rakshiediga/job`**.
3. Set **Root Directory** to `career-hub`.
4. Click **Deploy** — you'll get a free HTTPS URL like `https://career-hub-xxx.vercel.app`!
5. Open that URL on your phone → browser menu → **Add to Home Screen** (installs like an app via `manifest.json`!).

> **Privacy note:** Keep `data/` out of public repos if you don't want personal job history public (use a **Private GitHub repo** on Vercel Free plan to deploy your real `data/jobs.json` privately!).

## Other Free Options
- **Render.com** (Free Web Service) — Run `node server.js`
- **GitHub Pages** — Free static hosting for `index.html` (no live `/api/jobs`)
