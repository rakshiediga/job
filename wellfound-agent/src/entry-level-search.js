import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const OUT_CSV = path.resolve(ROOT, './entry_level_jobs.csv');

const ENTRY_URLS = [
  'https://wellfound.com/role/l/software-engineer/bengaluru',
  'https://wellfound.com/role/l/frontend-engineer/bengaluru',
  'https://wellfound.com/role/l/full-stack-engineer/bengaluru',
  'https://wellfound.com/role/l/software-engineer-intern/bengaluru',
  'https://wellfound.com/role/l/web-developer/bengaluru',
  'https://wellfound.com/role/r/software-engineer',
  'https://wellfound.com/role/r/frontend-engineer',
  'https://wellfound.com/role/r/software-engineer-intern',
];

const SENIOR_BLOCKS = [
  'senior', 'sr.', 'sr ', 'lead', 'staff', 'principal', 'architect',
  'manager', 'director', 'vp ', 'head of', 'engineer ii', 'engineer iii',
  'sde ii', 'sde iii', 'sde-2', 'sde 2', 'sde-3', 'sde 3', 'l2', 'l3',
  '2+ year', '3+ year', '4+ year', '5+ year', '6+ year', '7+ year', '8+ year',
  '2+ yr', '3+ yr', '4+ yr', '5+ yr', '2-4', '2-5', '3-5', '3-6', '4-6', '5-8',
];

const ENTRY_SIGNALS = [
  'intern', 'fresher', 'entry', 'junior', 'jr.', 'jr ', 'associate',
  'graduate', 'trainee', 'apprentice', '0-1', '0 - 1', '0–1', '1 yr', '1+ yr',
  '1 year', 'sde i', 'sde-1', 'sde 1', 'engineer i', 'new grad',
];

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function escapeCsvCell(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function getMatchedSkills(text) {
  const lower = (text || '').toLowerCase();
  return (CONFIG.skills || []).filter((skill) => {
    const esc = skill.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (esc === 'java') return /\bjava\b/i.test(lower);
    return new RegExp(`\\b${esc}\\b`, 'i').test(lower) || (skill.length >= 4 && lower.includes(esc));
  });
}

async function detectChallenge(page) {
  try {
    const t = (await page.locator('body').innerText({ timeout: 2500 })).toLowerCase();
    return t.includes('verify you are human') || t.includes('just a moment') || t.includes('captcha') || t.includes('datadome') || t.includes('cloudflare');
  } catch { return false; }
}

async function extractJobs(page) {
  return page.evaluate(() => {
    const results = [];
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href*="/jobs/"]')) {
      const href = a.getAttribute('href') || '';
      if (!href || href.includes('/jobs/home') || href.endsWith('/jobs') || href.endsWith('/jobs/')) continue;
      if (!/\/jobs\/\d+/.test(href) && !/\/jobs\/[^/]+-/.test(href)) continue;
      const fullUrl = new URL(href, 'https://wellfound.com').href;
      if (seen.has(fullUrl)) continue;
      const title = a.textContent?.trim() || '';
      if (!title || title.length < 3 || title.length > 100) continue;
      const card = a.closest('div[data-test*="JobListing"], div[class*="JobListing"], article, li') || a.parentElement?.parentElement;
      const cardText = card?.innerText?.trim() || '';
      const companyEl = card?.querySelector('a[href*="/company/"], h2, h4');
      seen.add(fullUrl);
      results.push({ title, company: companyEl?.textContent?.trim() || '', cardText, url: fullUrl });
    }
    return results;
  });
}

async function main() {
  const ctx = await chromium.launchPersistentContext(path.resolve(ROOT, CONFIG.profileDir || './browser-profile'), {
    channel: CONFIG.browserChannel || 'chrome',
    headless: false,
    viewport: { width: 1366, height: 820 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const found = [];
  const dedupe = new Set();

  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    for (const url of ENTRY_URLS) {
      console.log(`Scanning: ${url}`);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      await sleep(2600);
      if (await detectChallenge(page)) {
        console.log('[PAUSED] Anti-bot / CAPTCHA detected. Stopping cleanly.');
        break;
      }
      await page.mouse.wheel(0, 1600).catch(() => {});
      await sleep(1400);

      const raw = await extractJobs(page);
      console.log(`  Extracted ${raw.length} links.`);
      for (const item of raw) {
        const cleanUrl = `${new URL(item.url).origin}${new URL(item.url).pathname}`;
        if (dedupe.has(cleanUrl)) continue;
        const lowerAll = `${item.title} ${item.company} ${item.cardText}`.toLowerCase();

        if (SENIOR_BLOCKS.some((kw) => lowerAll.includes(kw))) continue;
        if (lowerAll.includes('creative hand')) continue;

        const locMatch = item.cardText.match(/(bengaluru|bangalore|remote[^|\n]*|work from home)/i);
        if (!locMatch) continue;
        const location = locMatch[0].trim();

        const isExplicitEntry = ENTRY_SIGNALS.some((kw) => lowerAll.includes(kw));
        if (!isExplicitEntry && !url.includes('intern')) continue;

        const matchedSkills = getMatchedSkills(`${item.title} ${item.cardText}`);
        const compMatch = item.cardText.match(/([₹$][\d.,]+[kKmMlL]?(\s*[-–]\s*[₹$]?[\d.,]+[kKmMlL]?)?)/);

        dedupe.add(cleanUrl);
        found.push({
          title: item.title,
          company: item.company || 'Startup',
          location,
          compensation: compMatch ? compMatch[0].trim() : '',
          matchedSkills,
          url: cleanUrl,
        });
      }
    }

    const headers = ['title', 'company', 'location', 'compensation', 'matchedSkills', 'url'];
    const lines = [headers.join(',')];
    for (const j of found) {
      lines.push(headers.map((h) => escapeCsvCell(Array.isArray(j[h]) ? j[h].join('; ') : j[h])).join(','));
    }
    fs.writeFileSync(OUT_CSV, `${lines.join('\n')}\n`, 'utf8');

    console.log(`\n=== ENTRY-LEVEL / 0-1 YR WELLFOUND RESULTS (${found.length}) ===`);
    found.forEach((j, i) => {
      console.log(`${i + 1}. ${j.title} | ${j.company} | ${j.location} | ${j.compensation || 'N/A'} | Skills: ${j.matchedSkills.join(', ') || 'IT'}\n   ${j.url}`);
    });
  } finally {
    await ctx.close().catch(() => {});
  }
}

main().catch((err) => { console.error(err.message); process.exit(1); });
