import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = process.cwd();
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const APPLIED_LOG = path.resolve(ROOT, CONFIG.appliedLogCsv || './applied_jobs.csv');
const PENDING_MD = path.resolve(ROOT, CONFIG.pendingMd || './pending_links.md');

const APPROVED_NOTE =
  "Hi! I'm a fresher/entry-level developer skilled in HTML, CSS, JavaScript, React, Python, and Java. I recently built automated Playwright job-search agents and a tracking dashboard (GitHub: https://github.com/rakshiediga). I'd love to contribute to your team and learn fast. Happy to share a quick demo or connect anytime!";

const PRIORITY_TERMS = ['india', 'bengaluru', 'bangalore', 'mumbai', 'everywhere'];

const APPLIED_HEADERS = ['timestamp', 'status', 'title', 'company', 'location', 'compensation', 'matchedSkills', 'url', 'notes'];

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function randomBetween(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function escapeCsv(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function appendLog(entry) {
  const exists = fs.existsSync(APPLIED_LOG);
  const lines = exists ? [] : [APPLIED_HEADERS.join(',')];
  const row = { timestamp: new Date().toISOString(), ...entry };
  lines.push(APPLIED_HEADERS.map((h) => escapeCsv(row[h])).join(','));
  fs.appendFileSync(APPLIED_LOG, `${lines.join('\n')}\n`, 'utf8');
}

function parsePendingPriority() {
  if (!fs.existsSync(PENDING_MD)) return [];
  const text = fs.readFileSync(PENDING_MD, 'utf8');
  const section = text.split('## Needs Personal Founder Note / Questions')[1] || '';
  const body = section.split('## External Company Site')[0] || '';
  const lines = body.split(/\r?\n/).filter((l) => /^\d+\.\s+\[/.test(l));
  const out = [];
  for (const line of lines) {
    const m = line.match(/^\d+\.\s+\[([^\]]+?)\s+—\s+([^\]]+)\]\((https?:\/\/[^)]+)\)\s+\(([^|)]+)/);
    if (!m) continue;
    const [, title, company, url, location] = m;
    const locLower = location.toLowerCase();
    if (!PRIORITY_TERMS.some((t) => locLower.includes(t))) continue;
    out.push({ title: title.trim(), company: company.trim(), url: url.trim(), location: location.trim() });
  }
  return out;
}

async function detectChallenge(page) {
  try {
    const t = (await page.locator('body').innerText({ timeout: 2500 })).toLowerCase();
    return t.includes('verify you are human') || t.includes('just a moment') || t.includes('captcha') || t.includes('datadome') || t.includes('cloudflare');
  } catch { return false; }
}

async function main() {
  const targets = parsePendingPriority();
  console.log(`Found ${targets.length} priority India/Bangalore/Everywhere pending Wellfound jobs.`);
  if (targets.length === 0) return;

  const ctx = await chromium.launchPersistentContext(path.resolve(ROOT, CONFIG.profileDir || './browser-profile'), {
    channel: CONFIG.browserChannel || 'chrome',
    headless: false,
    viewport: { width: 1366, height: 820 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const stats = { applied: 0, already_applied: 0, skipped_extra_questions: 0, errors: 0 };

  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    for (let i = 0; i < targets.length; i++) {
      const job = targets[i];
      console.log(`\n[${i + 1}/${targets.length}] ${job.title} | ${job.location}`);
      console.log(`  URL: ${job.url}`);

      try {
        await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await sleep(randomBetween(2200, 3600));

        if (await detectChallenge(page)) {
          console.log('  -> [PAUSED] Anti-bot / CAPTCHA detected. Stopping cleanly.');
          break;
        }

        const already = await page
          .locator('button:has-text("Applied"), span:has-text("Already applied"), div:has-text("Application sent")')
          .first()
          .isVisible({ timeout: 1200 })
          .catch(() => false);
        if (already) {
          console.log('  -> Already applied.');
          stats.already_applied++;
          appendLog({ ...job, compensation: '', matchedSkills: 'IT', status: 'already_applied', notes: 'Already applied' });
          continue;
        }

        const applyBtn = page
          .locator('button:has-text("Apply Now"), button:has-text("Apply"), a:has-text("Apply Now")')
          .first();
        if (!(await applyBtn.isVisible({ timeout: 2500 }).catch(() => false))) {
          console.log('  -> Apply button not found; skipping.');
          stats.errors++;
          continue;
        }

        await applyBtn.click();
        await sleep(2500);

        const modal = page.locator('.ReactModalPortal, [role="dialog"]').last();
        const modalVisible = await modal.isVisible({ timeout: 2500 }).catch(() => false);
        const scope = modalVisible ? modal : page;

        const textareas = scope.locator('textarea');
        const taCount = await textareas.count();
        const extraRadios = await scope.locator('input[type="radio"]:visible').count().catch(() => 0);

        if (extraRadios > 0) {
          console.log('  -> Extra custom radio questions present; skipping safely.');
          stats.skipped_extra_questions++;
          continue;
        }

        if (taCount === 1) {
          const ta = textareas.first();
          await ta.fill(APPROVED_NOTE);
          await sleep(800);
          const sendBtn = scope
            .locator('button:has-text("Send application"), button:has-text("Send Application"), button[type="submit"], button:has-text("Submit"), button:has-text("Apply")')
            .first();
          if (await sendBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
            await sendBtn.click();
            await sleep(2500);
            console.log('  -> APPLIED WITH APPROVED FOUNDER NOTE!');
            stats.applied++;
            appendLog({ ...job, compensation: '', matchedSkills: 'IT', status: 'applied', notes: 'Applied with approved founder note' });
          } else {
            console.log('  -> Submit button not visible inside modal; skipping.');
            stats.skipped_extra_questions++;
          }
        } else if (taCount > 1) {
          console.log(`  -> Multiple (${taCount}) custom question fields present; skipping safely.`);
          stats.skipped_extra_questions++;
        } else {
          // No textarea at all — check if applied directly
          const sent = await page
            .locator('text=/applied|application sent|thank you for applying/i')
            .first()
            .isVisible({ timeout: 2200 })
            .catch(() => false);
          if (sent) {
            console.log('  -> APPLIED DIRECTLY!');
            stats.applied++;
            appendLog({ ...job, compensation: '', matchedSkills: 'IT', status: 'applied', notes: 'Direct apply' });
          } else {
            console.log('  -> No note field / unconfirmed; skipping.');
            stats.skipped_extra_questions++;
          }
        }
      } catch (err) {
        console.log(`  -> Error: ${err.message}`);
        stats.errors++;
      }
    }

    console.log('\n=== PRIORITY WELLFOUND NOTE APPLY SUMMARY ===');
    console.log(JSON.stringify(stats, null, 2));
  } finally {
    await ctx.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
