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

const ROLES_TO_SCAN = [
  'software developer',
  'frontend developer',
  'web developer',
  'react developer',
  'python developer',
  'java developer',
  'apprentice',
];

const DEV_TITLE_KEYWORDS = [
  'developer',
  'engineer',
  'software',
  'frontend',
  'front end',
  'front-end',
  'web',
  'react',
  'javascript',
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

async function main() {
  const seen = loadSeenUrls(APPLIED_LOG);
  const userDataDir = path.resolve(ROOT, CONFIG.profileDir || './browser-profile');
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    channel: CONFIG.browserChannel || 'chrome',
    headless: false,
    viewport: { width: 1366, height: 820 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const candidates = [];
  const dedupe = new Set();
  const appliedList = [];
  const questionList = [];
  const summary = { scannedCards: 0, newCandidates: 0, applied: 0, already_applied: 0, external_site: 0, needs_questions: 0, errors: 0 };

  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto('https://www.naukri.com/mnjuser/homepage', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(2500);
    if (page.url().includes('nlogin') || page.url().includes('login')) {
      console.log('STATUS: NOT_LOGGED_IN');
      return;
    }

    // Scan pages 1..3 for expanded dev roles, skipping everything already seen in applied_jobs.csv
    for (const role of ROLES_TO_SCAN) {
      for (const pageNum of [1, 2, 3]) {
        const urls = [
          buildNaukriSearchUrl({ role, experienceYears: 1, maxDaysOld: 2, page: pageNum }),
          buildRemoteSearchUrl({ role, experienceYears: 1, maxDaysOld: 2, page: pageNum }),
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
            if (daysAgo !== null && daysAgo > 2) continue;
            if (!isExperienceMatch(card.experience, 1)) continue;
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

    // Prioritize highest skill matches first
    candidates.sort((a, b) => b.skillScore - a.skillScore);
    summary.newCandidates = candidates.length;
    console.log(`\nScanned ${summary.scannedCards} cards -> ${candidates.length} NEW relevant tech jobs to try.`);

    // Cap at 35 checks per run to stay friendly and safe on Naukri
    const batch = candidates.slice(0, 35);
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
          console.log('  -> Recruiter questionnaire popped up (saved for you)');
          summary.needs_questions++;
          questionList.push(job);
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'needs_questions', notes: 'Recruiter questionnaire popped up' });
          continue;
        }

        const confirmed = await page
          .locator('text=/applied successfully|you have successfully applied|already applied/i')
          .first()
          .isVisible({ timeout: 2200 })
          .catch(() => false);

        if (confirmed || page.url().includes('saveApply')) {
          console.log('  -> APPLIED SUCCESSFULLY!');
          summary.applied++;
          appliedList.push(job);
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'applied', notes: 'Direct Naukri apply confirmed' });
        } else {
          console.log('  -> Apply clicked');
          summary.applied++;
          appliedList.push(job);
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'applied_clicked', notes: `Post-click URL: ${page.url()}` });
        }
      } catch (err) {
        summary.errors++;
        appendAppliedLog(APPLIED_LOG, { ...job, status: 'error', notes: err.message });
      }
    }

    console.log('\n=== DEEP SCAN & APPLY SUMMARY ===');
    console.log(JSON.stringify(summary, null, 2));
    console.log('APPLIED_JOBS:', JSON.stringify(appliedList, null, 2));
    console.log('QUESTIONNAIRE_JOBS:', JSON.stringify(questionList, null, 2));
  } finally {
    await ctx.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
