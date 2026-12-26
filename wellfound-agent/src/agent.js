import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const APPLIED_LOG = path.resolve(ROOT, CONFIG.appliedLogCsv || './applied_jobs.csv');
const FOUND_LOG = path.resolve(ROOT, CONFIG.foundLogCsv || './jobs_found.csv');
const PENDING_MD = path.resolve(ROOT, CONFIG.pendingMd || './pending_links.md');

const args = new Set(process.argv.slice(2));
const IS_LOGIN = args.has('--login');
const IS_DRY_RUN = args.has('--dry-run');
const IS_AUTO = args.has('--auto');

const STRICT_IT_TITLE_TERMS = [
  'software', 'developer', 'frontend', 'front-end', 'front end', 'backend',
  'back-end', 'full stack', 'fullstack', 'full-stack', 'web', 'react',
  'javascript', 'python', 'java', 'node', 'ui', 'intern', 'apprentice',
  'trainee', 'engineer', 'sde', 'swe', 'qa', 'testing', 'programmer',
];

const APPLIED_HEADERS = ['timestamp', 'status', 'title', 'company', 'location', 'compensation', 'matchedSkills', 'url', 'notes'];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function createPrompt() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return {
    ask(q) {
      return new Promise((resolve) => rl.question(q, (ans) => resolve(ans.trim())));
    },
    close() {
      rl.close();
    },
  };
}

function normalizeUrl(rawUrl) {
  try {
    const u = new URL(rawUrl, CONFIG.baseUrl || 'https://wellfound.com');
    return `${u.origin}${u.pathname}`;
  } catch {
    return rawUrl;
  }
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function loadSeenUrls(csvPath) {
  const seen = new Set();
  if (!fs.existsSync(csvPath)) return seen;
  const lines = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).filter(Boolean);
  for (let i = 1; i < lines.length; i++) {
    const m = lines[i].match(/https?:\/\/[^",\s]+/);
    if (m) seen.add(normalizeUrl(m[0]));
  }
  return seen;
}

function appendAppliedLog(entry) {
  const exists = fs.existsSync(APPLIED_LOG);
  const lines = [];
  if (!exists) lines.push(APPLIED_HEADERS.join(','));
  const row = { timestamp: new Date().toISOString(), ...entry };
  lines.push(APPLIED_HEADERS.map((h) => escapeCsvCell(row[h])).join(','));
  fs.appendFileSync(APPLIED_LOG, `${lines.join('\n')}\n`, 'utf8');
}

function writeFoundCsv(jobs) {
  const headers = ['title', 'company', 'location', 'compensation', 'matchedSkills', 'skillScore', 'url'];
  const lines = [headers.join(',')];
  for (const j of jobs) {
    lines.push(headers.map((h) => escapeCsvCell(Array.isArray(j[h]) ? j[h].join('; ') : j[h])).join(','));
  }
  fs.writeFileSync(FOUND_LOG, `${lines.join('\n')}\n`, 'utf8');
}

function writePendingReport() {
  if (!fs.existsSync(APPLIED_LOG)) return { applied: [], needsNote: [], external: [] };
  const lines = fs.readFileSync(APPLIED_LOG, 'utf8').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { applied: [], needsNote: [], external: [] };
  const headers = parseCsvLine(lines[0]);
  const rows = lines.slice(1).map((l) => {
    const vals = parseCsvLine(l);
    const obj = {};
    headers.forEach((h, i) => (obj[h] = vals[i] || ''));
    return obj;
  });

  const applied = [], needsNote = [], external = [], seen = new Set();
  for (const r of rows) {
    if (!r.url || seen.has(r.url)) continue;
    seen.add(r.url);
    if (r.status === 'applied') applied.push(r);
    else if (r.status === 'needs_note') needsNote.push(r);
    else if (r.status === 'external_site') external.push(r);
  }

  const md = [
    '# Wellfound Job Links Report',
    '',
    `Generated: ${new Date().toISOString()}`,
    `Rules: [RULES.md](./RULES.md) | CTC: Current **${CONFIG.currentCtcLpa} LPA** | Expected **${CONFIG.expectedCtcLpa} LPA**`,
    '',
    `## Applied Directly (${applied.length})`,
    ...applied.map((r, i) => `${i + 1}. [${r.title} — ${r.company}](${r.url}) (${r.location})`),
    '',
    `## Needs Personal Founder Note / Questions (${needsNote.length})`,
    ...needsNote.map((r, i) => `${i + 1}. [${r.title} — ${r.company}](${r.url}) (${r.location} | ${r.matchedSkills || 'IT'})`),
    '',
    `## External Company Site (${external.length})`,
    ...external.map((r, i) => `${i + 1}. [${r.title} — ${r.company}](${r.url}) (${r.location})`),
    '',
  ].join('\n');

  fs.writeFileSync(PENDING_MD, md, 'utf8');
  return { applied, needsNote, external };
}

function getMatchedSkills(text) {
  const lower = (text || '').toLowerCase();
  return (CONFIG.skills || []).filter((skill) => {
    const escaped = skill.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (escaped === 'java') return /\bjava\b/i.test(lower);
    return new RegExp(`\\b${escaped}\\b`, 'i').test(lower) || (skill.length >= 4 && lower.includes(escaped));
  });
}

function isBlockedOrSkipped(text) {
  const lower = (text || '').toLowerCase();
  const blocked = [...(CONFIG.blockedCompanies || []), ...(CONFIG.skipKeywords || [])];
  return blocked.find((kw) => lower.includes(kw.toLowerCase())) || null;
}

function isAllowedLocation(locText) {
  if (!locText) return false;
  const lower = locText.toLowerCase();
  return (CONFIG.locations || []).some((l) => lower.includes(l.toLowerCase()));
}

function isStrictIt(title, matchedSkills) {
  if (matchedSkills.length >= 1) return true;
  const lower = (title || '').toLowerCase();
  return STRICT_IT_TITLE_TERMS.some((kw) => lower.includes(kw));
}

async function detectChallenge(page) {
  try {
    const text = (await page.locator('body').innerText({ timeout: 2500 })).toLowerCase();
    return (
      text.includes('verify you are human') ||
      text.includes('just a moment') ||
      text.includes('captcha') ||
      text.includes('datadome') ||
      text.includes('access denied') ||
      text.includes('cloudflare')
    );
  } catch {
    return false;
  }
}

async function extractJobs(page) {
  return page.evaluate(() => {
    const results = [];
    const seen = new Set();
    const links = Array.from(document.querySelectorAll('a[href*="/jobs/"]'));

    for (const a of links) {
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
      const company = companyEl?.textContent?.trim() || '';

      seen.add(fullUrl);
      results.push({
        title,
        company,
        cardText,
        url: fullUrl,
      });
    }
    return results;
  });
}

async function launchBrowser() {
  const userDataDir = path.resolve(ROOT, CONFIG.profileDir || './browser-profile');
  if (!fs.existsSync(userDataDir)) fs.mkdirSync(userDataDir, { recursive: true });
  return chromium.launchPersistentContext(userDataDir, {
    channel: CONFIG.browserChannel || 'chrome',
    headless: false,
    viewport: { width: 1366, height: 820 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
}

async function main() {
  const prompt = createPrompt();
  let ctx;

  try {
    ctx = await launchBrowser();
    const page = ctx.pages()[0] || (await ctx.newPage());

    if (IS_LOGIN) {
      console.log('\nOpening Wellfound login page in Chrome...');
      console.log('Please log in manually (never share your password in chat or code).');
      await page.goto('https://wellfound.com/login', { waitUntil: 'domcontentloaded' });
      await prompt.ask('Once logged in to Wellfound, press ENTER to save session and exit...');
      console.log('Session saved in ./browser-profile!');
      return;
    }

    const seenUrls = loadSeenUrls(APPLIED_LOG);
    const searchPages = [
      'https://wellfound.com/role/l/software-engineer/bengaluru',
      'https://wellfound.com/role/l/frontend-engineer/bengaluru',
      'https://wellfound.com/role/l/full-stack-engineer/bengaluru',
      'https://wellfound.com/role/r/software-engineer',
      'https://wellfound.com/role/r/frontend-engineer',
      'https://wellfound.com/jobs',
    ];

    console.log('=== Wellfound IT Job Agent ===');
    console.log(`Rules  : RULES.md`);
    console.log(`Skills : ${CONFIG.skills.join(', ')}`);
    console.log(`Mode   : ${IS_DRY_RUN ? 'DRY RUN (search only)' : IS_AUTO ? 'SEMI-AUTO APPLY' : 'CONFIRM BEFORE APPLY'}`);

    const jobs = [];
    const dedupe = new Set();

    for (const url of searchPages) {
      console.log(`\nScanning: ${url}`);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((err) => {
        console.log(`  Warning: ${err.message}`);
      });
      await sleep(randomBetween(CONFIG.delayMinMs || 2200, CONFIG.delayMaxMs || 4200));

      if (await detectChallenge(page)) {
        console.log('\n[PAUSED] Cloudflare / CAPTCHA / anti-bot check detected on Wellfound.');
        console.log('Stopping safely without bypassing. Complete it manually in Chrome and re-run.');
        break;
      }

      if (page.url().includes('/login')) {
        console.log('\nSTATUS: NOT_LOGGED_IN — run `npm run login` first.');
        break;
      }

      // Light scroll to load additional cards
      await page.mouse.wheel(0, 1200).catch(() => {});
      await sleep(1500);

      const raw = await extractJobs(page);
      console.log(`  Extracted ${raw.length} job links.`);

      for (const item of raw) {
        const cleanUrl = normalizeUrl(item.url);
        if (seenUrls.has(cleanUrl) || dedupe.has(cleanUrl)) continue;
        if (isBlockedOrSkipped(`${item.title} ${item.company}`)) continue;

        const matchedSkills = getMatchedSkills(`${item.title} ${item.cardText}`, CONFIG.skills);
        if (!isStrictIt(item.title, matchedSkills)) continue;

        const locMatch = item.cardText.match(/(bengaluru|bangalore|remote[^|\n]*|work from home)/i);
        if (!locMatch) continue; // Strict: skip unknown/other locations
        const location = locMatch[0].trim();
        if (!isAllowedLocation(location)) continue;

        const compMatch = item.cardText.match(/([₹$][\d.,]+[kKmMlL]?(\s*[-–]\s*[₹$]?[\d.,]+[kKmMlL]?)?)/);
        const compensation = compMatch ? compMatch[0].trim() : '';

        dedupe.add(cleanUrl);
        jobs.push({
          title: item.title,
          company: item.company || 'Startup',
          location,
          compensation,
          matchedSkills,
          skillScore: matchedSkills.length,
          url: cleanUrl,
        });
      }
    }

    jobs.sort((a, b) => b.skillScore - a.skillScore);
    writeFoundCsv(jobs);

    console.log(`\n========================================`);
    console.log(`Found ${jobs.length} NEW matching Wellfound IT jobs (saved to jobs_found.csv)`);
    console.log(`========================================`);

    if (IS_DRY_RUN || jobs.length === 0) {
      jobs.slice(0, 25).forEach((j, idx) => {
        console.log(`${idx + 1}. ${j.title} | ${j.company} | ${j.location} | Skills: ${j.matchedSkills.join(', ') || 'IT'}\n   ${j.url}`);
      });
      writePendingReport();
      return;
    }

    const maxApps = CONFIG.maxApplicationsPerRun || 20;
    let appliedCount = 0;

    for (let i = 0; i < Math.min(jobs.length, maxApps); i++) {
      const job = jobs[i];
      console.log(`\n[${i + 1}/${Math.min(jobs.length, maxApps)}] ${job.title} | ${job.company} | ${job.location}`);
      console.log(`  URL: ${job.url}`);

      if (!IS_AUTO) {
        const choice = (await prompt.ask('  Action? [y = Apply, o = Open only, s = Skip, q = Quit]: ')).toLowerCase();
        if (choice === 'q') break;
        if (choice === 'o') {
          await page.goto(job.url, { waitUntil: 'domcontentloaded' });
          await prompt.ask('  Opened in Chrome. Press ENTER when done...');
          appendAppliedLog({ ...job, matchedSkills: job.matchedSkills.join('; '), status: 'opened_manual', notes: 'Opened manually' });
          continue;
        }
        if (choice !== 'y') {
          appendAppliedLog({ ...job, matchedSkills: job.matchedSkills.join('; '), status: 'skipped', notes: 'User skipped' });
          continue;
        }
      }

      await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      await sleep(randomBetween(CONFIG.delayMinMs || 2200, CONFIG.delayMaxMs || 4200));

      if (await detectChallenge(page)) {
        console.log('  -> [PAUSED] Anti-bot / CAPTCHA detected. Stopping cleanly.');
        appendAppliedLog({ ...job, matchedSkills: job.matchedSkills.join('; '), status: 'captcha_stopped', notes: 'Anti-bot challenge detected' });
        break;
      }

      const alreadyApplied = await page
        .locator('button:has-text("Applied"), span:has-text("Already applied")')
        .first()
        .isVisible({ timeout: 1200 })
        .catch(() => false);
      if (alreadyApplied) {
        console.log('  -> Already applied.');
        appendAppliedLog({ ...job, matchedSkills: job.matchedSkills.join('; '), status: 'already_applied', notes: 'Already applied' });
        continue;
      }

      const applyBtn = page.locator('button:has-text("Apply")').first();
      if (!(await applyBtn.isVisible({ timeout: 2000 }).catch(() => false))) {
        console.log('  -> Apply button not found / external site.');
        appendAppliedLog({ ...job, matchedSkills: job.matchedSkills.join('; '), status: 'external_site', notes: 'No direct Apply button' });
        continue;
      }

      await applyBtn.click();
      await sleep(2200);

      // Wellfound typically opens a modal asking for a personal note to the founder / hiring manager.
      // Per RULES.md, do NOT fabricate founder notes automatically!
      const hasNoteTextarea = await page
        .locator('textarea, input[type="text"][required]')
        .first()
        .isVisible({ timeout: 1800 })
        .catch(() => false);

      if (hasNoteTextarea) {
        console.log('  -> Personal founder note / question required (saved to pending_links.md per RULES.md).');
        appendAppliedLog({ ...job, matchedSkills: job.matchedSkills.join('; '), status: 'needs_note', notes: 'Personal note / custom question required' });
        continue;
      }

      const confirmed = await page
        .locator('text=/applied|application sent|application submitted/i')
        .first()
        .isVisible({ timeout: 2200 })
        .catch(() => false);

      if (confirmed) {
        console.log('  -> APPLIED SUCCESSFULLY!');
        appliedCount++;
        appendAppliedLog({ ...job, matchedSkills: job.matchedSkills.join('; '), status: 'applied', notes: 'Direct Wellfound apply confirmed' });
      } else {
        appendAppliedLog({ ...job, matchedSkills: job.matchedSkills.join('; '), status: 'needs_note', notes: 'Verify application in Wellfound dashboard' });
      }
    }

    const report = writePendingReport();
    console.log('\n=== WELLFOUND RUN SUMMARY ===');
    console.log(`Applied this run: ${appliedCount}`);
    console.log(`Total Applied: ${report.applied.length} | Needs Note: ${report.needsNote.length} | External: ${report.external.length}`);
    console.log(`Report saved to: ${PENDING_MD}`);
  } finally {
    prompt.close();
    if (ctx) await ctx.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error('\nWellfound agent error:', err.message);
  process.exit(1);
});
