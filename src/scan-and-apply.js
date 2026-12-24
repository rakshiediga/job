import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import {
  appendAppliedLog,
  buildNaukriSearchUrl,
  buildRemoteSearchUrl,
  getMatchedSkills,
  hasSkipKeyword,
  isExperienceMatch,
  isLocationMatch,
  loadSeenUrls,
  normalizeUrl,
  parseDaysAgo,
  randomBetween,
  sleep,
} from './utils.js';

const ROOT = process.cwd();
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const APPLIED_LOG = path.resolve(ROOT, CONFIG.appliedLogCsv || './applied_jobs.csv');
const PENDING_MD = path.resolve(ROOT, './pending_links.md');

const DEV_TITLE_KEYWORDS = [
  'developer',
  'engineer',
  'software',
  'frontend',
  'front end',
  'front-end',
  'web',
  'react',
  'python',
  'java',
  'full stack',
  'fullstack',
  'full-stack',
  'apprentice',
  'intern',
  'trainee',
  'programmer',
  'coder',
  'sde',
  'swe',
  'ui',
  'fresher',
];

async function extractJobCards(page) {
  return page.evaluate(() => {
    const selectors = ['.srp-jobtuple-wrapper', '.cust-job-tuple', 'article.jobTuple', 'div[data-job-id]'];
    let cards = [];
    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel));
      if (found.length > 0) {
        cards = found;
        break;
      }
    }
    return cards.map((card) => {
      const titleEl = card.querySelector('a.title, a[class*="title"], h2 a');
      const companyEl = card.querySelector('a.comp-name, a[class*="comp-name"], a[class*="subTitle"]');
      const expEl = card.querySelector('.expwdth, .exp-wrap, span[title*="Yrs"], li.experience');
      const locEl = card.querySelector('.locWdth, .loc-wrap, li.location');
      const postedEl = card.querySelector('.job-post-day, span[class*="post-day"], .type');
      const snippetEl = card.querySelector('.job-desc, .job-description');
      const tags = Array.from(card.querySelectorAll('.tags-gt li, .tag-li, ul.has-description li'))
        .map((el) => el.textContent?.trim())
        .filter(Boolean);
      return {
        title: titleEl?.textContent?.trim() || '',
        url: titleEl?.getAttribute('href') || '',
        company: companyEl?.textContent?.trim() || '',
        experience: expEl?.textContent?.trim() || '',
        location: locEl?.textContent?.trim() || '',
        posted: postedEl?.textContent?.trim() || '',
        snippet: snippetEl?.textContent?.trim() || '',
        tags,
      };
    });
  });
}

async function isCaptchaPresent(page) {
  try {
    const t = (await page.locator('body').innerText({ timeout: 2500 })).toLowerCase();
    return t.includes('verify you are human') || t.includes('recaptcha') || t.includes('access denied');
  } catch {
    return false;
  }
}

function isLikelyTechJob(title, matchedSkills) {
  const lower = (title || '').toLowerCase();
  if (matchedSkills.length >= 1) return true;
  return DEV_TITLE_KEYWORDS.some((kw) => lower.includes(kw));
}

/**
 * Try answering ONLY unambiguous Current CTC / Expected CTC prompts in Naukri's chatbot drawer.
 * Returns { answeredAll: boolean, note: string }.
 */
async function tryAnswerCtcOnlyQuestions(page, config) {
  const currentCtc = String(config.currentCtcLpa ?? '');
  const expectedCtc = String(config.expectedCtcLpa ?? '');
  if (!currentCtc && !expectedCtc) {
    return { answeredAll: false, note: 'No CTC configured' };
  }

  let steps = 0;
  while (steps < 4) {
    steps++;
    const drawer = page.locator('.chatbot_DrawerContentWrapper, [class*="chatbot_Drawer"]').first();
    if (!(await drawer.isVisible({ timeout: 1500 }).catch(() => false))) {
      return { answeredAll: true, note: 'Drawer closed after CTC answers' };
    }

    const text = (await drawer.innerText().catch(() => '')).toLowerCase();
    const input = drawer.locator('div[contenteditable="true"], input[type="text"], textarea').last();
    const saveBtn = drawer.locator('button:has-text("Save"), .sendMsgbtn_container, button:has-text("Submit")').first();

    let answer = null;
    if (text.includes('current ctc') || text.includes('current salary') || text.includes('present ctc')) {
      answer = currentCtc;
    } else if (text.includes('expected ctc') || text.includes('expected salary')) {
      answer = expectedCtc;
    }

    if (!answer || !(await input.isVisible({ timeout: 1000 }).catch(() => false))) {
      return { answeredAll: false, note: 'Non-CTC recruiter question appeared' };
    }

    await input.click();
    await input.fill(answer).catch(async () => {
      await page.keyboard.type(answer);
    });
    await sleep(600);
    if (await saveBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
      await saveBtn.click();
    } else {
      await page.keyboard.press('Enter');
    }
    await sleep(1800);
  }

  return { answeredAll: false, note: 'Additional recruiter questions remain' };
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function writePendingLinksReport(csvPath, outPath) {
  if (!fs.existsSync(csvPath)) return { questions: [], external: [], applied: [] };
  const lines = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { questions: [], external: [], applied: [] };

  const headers = parseCsvLine(lines[0]);
  const rows = lines.slice(1).map((line) => {
    const vals = parseCsvLine(line);
    const obj = {};
    headers.forEach((h, idx) => (obj[h] = vals[idx] || ''));
    return obj;
  });

  const questions = [];
  const external = [];
  const applied = [];
  const seen = new Set();

  for (const r of rows) {
    if (!r.url || seen.has(r.url)) continue;
    seen.add(r.url);
    if (r.status === 'needs_questions') questions.push(r);
    else if (r.status === 'external_site') external.push(r);
    else if (['applied', 'applied_clicked', 'applied_with_questions'].includes(r.status)) applied.push(r);
  }

  const md = [
    '# Naukri Pending Job Links',
    '',
    `Generated: ${new Date().toISOString()}`,
    `Configured CTC: Current **${CONFIG.currentCtcLpa} LPA** | Expected **${CONFIG.expectedCtcLpa} LPA**`,
    '',
    `## Applied Directly (${applied.length})`,
    ...applied.map((r, i) => `${i + 1}. [${r.title} — ${r.company}](${r.url}) (${r.location} | ${r.experience})`),
    '',
    `## Recruiter Questions Needed (${questions.length})`,
    ...questions.map((r, i) => `${i + 1}. [${r.title} — ${r.company}](${r.url}) (${r.location} | ${r.experience} | ${r.matchedSkills || 'general dev'})`),
    '',
    `## External Company Site (${external.length})`,
    ...external.map((r, i) => `${i + 1}. [${r.title} — ${r.company}](${r.url}) (${r.location} | ${r.experience} | ${r.matchedSkills || 'general dev'})`),
    '',
  ].join('\n');

  fs.writeFileSync(outPath, md, 'utf8');
  return { questions, external, applied };
}

async function main() {
  const seen = loadSeenUrls(APPLIED_LOG);
  const rolesToScan = CONFIG.roles || ['software developer', 'frontend developer', 'web developer', 'python developer', 'full stack developer', 'apprentice'];
  const userDataDir = path.resolve(ROOT, CONFIG.profileDir || './browser-profile');

  const ctx = await chromium.launchPersistentContext(userDataDir, {
    channel: CONFIG.browserChannel || 'chrome',
    headless: false,
    viewport: { width: 1366, height: 820 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const candidates = [];
  const dedupe = new Set();
  const summary = {
    rolesScanned: rolesToScan.length,
    scannedCards: 0,
    newCandidates: 0,
    applied: 0,
    already_applied: 0,
    external_site: 0,
    needs_questions: 0,
    errors: 0,
  };

  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto('https://www.naukri.com/mnjuser/homepage', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(2500);
    if (page.url().includes('nlogin') || page.url().includes('login')) {
      console.log('STATUS: NOT_LOGGED_IN');
      return;
    }

    // Focus scan on python developer and full stack developer (plus any new jobs in other roles)
    const maxPages = CONFIG.maxPagesPerRole || 2;
    for (const role of rolesToScan) {
      for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
        const urls = [
          buildNaukriSearchUrl({ role, experienceYears: CONFIG.experienceYears || 1, maxDaysOld: CONFIG.maxDaysOld || 2, page: pageNum }),
          buildRemoteSearchUrl({ role, experienceYears: CONFIG.experienceYears || 1, maxDaysOld: CONFIG.maxDaysOld || 2, page: pageNum }),
        ];

        for (const url of urls) {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
          await sleep(randomBetween(1500, 2600));
          if (await isCaptchaPresent(page)) {
            console.log('CAPTCHA detected during scan. Moving to apply collected candidates.');
            break;
          }

          const cards = await extractJobCards(page);
          summary.scannedCards += cards.length;
          if (cards.length === 0) continue;

          for (const card of cards) {
            if (!card.title || !card.url) continue;
            const cleanUrl = normalizeUrl(card.url);
            if (seen.has(cleanUrl) || dedupe.has(cleanUrl)) continue;
            if (hasSkipKeyword(`${card.title} ${card.company}`, CONFIG.skipKeywords)) continue;

            const daysAgo = parseDaysAgo(card.posted);
            if (daysAgo !== null && daysAgo > (CONFIG.maxDaysOld || 2)) continue;
            if (!isExperienceMatch(card.experience, CONFIG.experienceYears || 1)) continue;
            if (!isLocationMatch(card.location, CONFIG.locations)) continue;

            const matchedSkills = getMatchedSkills(`${card.title} ${card.snippet} ${card.tags.join(' ')}`, CONFIG.skills);
            if (!isLikelyTechJob(card.title, matchedSkills)) continue;

            dedupe.add(cleanUrl);
            candidates.push({
              title: card.title,
              company: card.company || 'Unknown',
              location: card.location || 'Not listed',
              experience: card.experience || 'Not listed',
              posted: card.posted || 'Unknown',
              matchedSkills: matchedSkills.join('; '),
              skillScore: matchedSkills.length,
              url: cleanUrl,
            });
          }
        }
      }
    }

    candidates.sort((a, b) => b.skillScore - a.skillScore);
    summary.newCandidates = candidates.length;
    console.log(`\nScanned ${summary.scannedCards} cards -> ${candidates.length} NEW relevant tech jobs.`);

    const maxApps = CONFIG.maxApplicationsPerRun || 25;
    const batch = candidates.slice(0, maxApps);

    for (let i = 0; i < batch.length; i++) {
      const job = batch[i];
      console.log(`[${i + 1}/${batch.length}] ${job.title} | ${job.company} (${job.matchedSkills || 'general dev'})`);
      try {
        await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await sleep(randomBetween(1800, 3000));

        if (await isCaptchaPresent(page)) {
          console.log('  -> CAPTCHA detected. Stopping cleanly.');
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'captcha_stopped', notes: 'Stopped due to CAPTCHA' });
          break;
        }

        const alreadyApplied = await page
          .locator('button:has-text("Already applied"), span:has-text("Already applied")')
          .first()
          .isVisible({ timeout: 1000 })
          .catch(() => false);
        if (alreadyApplied) {
          summary.already_applied++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'already_applied', notes: 'Already applied on Naukri' });
          continue;
        }

        const externalBtn = page
          .locator('button:has-text("Apply on company site"), a:has-text("Apply on company site")')
          .first();
        if (await externalBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          summary.external_site++;
          console.log('  -> External company site (added to pending_links.md)');
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'external_site', notes: 'Apply on company site' });
          continue;
        }

        const applyBtn = page.locator('button#apply-button').first();
        const fallbackBtn = page.locator('button:has-text("Apply")').first();
        const btn = (await applyBtn.isVisible({ timeout: 1200 }).catch(() => false)) ? applyBtn : fallbackBtn;
        if (!(await btn.isVisible({ timeout: 1200 }).catch(() => false))) {
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'no_button', notes: 'Apply button not found' });
          continue;
        }

        const btnText = (await btn.innerText().catch(() => '')).trim().toLowerCase();
        if (btnText.includes('company site')) {
          summary.external_site++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'external_site', notes: btnText });
          continue;
        }
        if (btnText.includes('login')) {
          console.log('  -> Session expired / Login prompt shown. Stopping.');
          break;
        }

        await btn.click();
        await sleep(2800);

        const hasDrawer = await page
          .locator('.chatbot_DrawerContentWrapper, [class*="chatbot_Drawer"]')
          .first()
          .isVisible({ timeout: 1800 })
          .catch(() => false);

        if (hasDrawer) {
          const ctcResult = await tryAnswerCtcOnlyQuestions(page, CONFIG);
          if (!ctcResult.answeredAll) {
            console.log(`  -> Recruiter questions remain (${ctcResult.note}); added to pending_links.md`);
            summary.needs_questions++;
            appendAppliedLog(APPLIED_LOG, { ...job, status: 'needs_questions', notes: ctcResult.note });
            continue;
          }
        }

        const confirmed = await page
          .locator('text=/applied successfully|you have successfully applied|already applied/i')
          .first()
          .isVisible({ timeout: 2200 })
          .catch(() => false);

        if (confirmed || page.url().includes('saveApply')) {
          console.log('  -> APPLIED SUCCESSFULLY!');
          summary.applied++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'applied', notes: `Direct apply confirmed (CTC ${CONFIG.currentCtcLpa}/${CONFIG.expectedCtcLpa})` });
        } else {
          console.log('  -> Apply clicked');
          summary.applied++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'applied_clicked', notes: `Post-click URL: ${page.url()}` });
        }
      } catch (err) {
        summary.errors++;
        appendAppliedLog(APPLIED_LOG, { ...job, status: 'error', notes: err.message });
      }
    }

    const report = writePendingLinksReport(APPLIED_LOG, PENDING_MD);
    console.log('\n=== SUMMARY ===');
    console.log(JSON.stringify(summary, null, 2));
    console.log(`Pending report saved to: ${PENDING_MD}`);
    console.log(`Total Applied: ${report.applied.length} | Questions: ${report.questions.length} | External: ${report.external.length}`);
  } finally {
    await ctx.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
