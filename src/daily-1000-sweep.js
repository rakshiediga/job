import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import {
  appendAppliedLog,
  buildRemoteSearchUrl,
  getMatchedSkills,
  hasSkipKeyword,
  isExperienceMatch,
  loadSeenUrls,
  normalizeUrl,
  parseDaysAgo,
  randomBetween,
  sleep,
  slugifyRole,
} from './utils.js';

const ROOT = process.cwd();
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const APPLIED_LOG = path.resolve(ROOT, CONFIG.appliedLogCsv || './applied_jobs.csv');
const PENDING_MD = path.resolve(ROOT, './pending_links.md');

const MAX_CARDS_TO_SCAN = 1000;
const CITIES = ['bengaluru', 'mangaluru', 'mysuru'];
const CITY_MATCH_TERMS = ['bengaluru', 'bangalore', 'mangaluru', 'mangalore', 'mysuru', 'mysore', 'remote', 'work from home', 'wfh'];

const ROLES = [
  'software developer',
  'frontend developer',
  'web developer',
  'python developer',
  'java developer',
  'full stack developer',
  'react developer',
  'javascript developer',
  'software engineer',
  'it apprentice',
];

const EXTRA_NON_IT_BLOCKS = [
  'pharmacist', 'pharma', 'finance', 'accounting', 'accountant', 'audit', 'tax',
  'warehouse', 'fitter', 'hvac', 'mechanical', 'civil', 'electrical', 'electronic',
  'production', 'manufacturing', 'turbomachinery', 'sales', 'bpo', 'voice',
  'telecaller', 'marketing', 'immigration', 'hotel', 'hospital', 'nurse',
  'retail', 'logistics', 'supply chain', 'procurement', 'store', 'packing',
  'driver', 'welder', 'machinist', 'carpenter', 'plumber', 'cnc', 'quality inspector',
  'chemical', 'textile', 'garment', 'aviation', 'airline', 'ship management',
  'hr ', 'human resource', 'recruiter', 'payroll', 'admin', 'receptionist',
  'teacher', 'faculty', 'lecturer', 'counselor', 'counsellor', 'delivery',
  'photography', 'videography', 'volunteer', 'business analyst', 'business associate',
  'security supervisor', 'field executive', 'creative hand',
];

const STRICT_IT_TITLE_TERMS = [
  'software', 'developer', 'frontend', 'front-end', 'front end', 'backend',
  'back-end', 'full stack', 'fullstack', 'full-stack', 'web', 'react',
  'javascript', 'python', 'java', 'node', 'sql', 'database', 'cloud', 'aws',
  'azure', 'devops', 'cyber', 'cybersecurity', 'infosec', 'network', 'data science',
  'data analyst', 'data engineer', 'ai ', 'ml ', 'machine learning', 'computer',
  'coding', 'programmer', 'programming', 'qa', 'testing', 'test engineer',
  'automation', 'it apprentice', 'it trainee', 'it intern', 'it support', 'it fresher',
  'information technology', 'tech apprentice', 'technical apprentice', 'application',
  'erp', 'sap', 'dot net', '.net', 'angular', 'vue', 'php', 'flutter', 'android',
];

function buildCityUrl(role, city, page = 1, maxDaysOld = 1) {
  const slug = slugifyRole(role);
  const jobAge = maxDaysOld <= 1 ? 1 : maxDaysOld <= 3 ? 3 : maxDaysOld <= 7 ? 7 : 15;
  const basePath = page > 1
    ? `https://www.naukri.com/${slug}-jobs-in-${city}-${page}`
    : `https://www.naukri.com/${slug}-jobs-in-${city}`;
  const params = new URLSearchParams({
    k: role,
    l: city,
    experience: String(CONFIG.experienceYears ?? 0),
    jobAge: String(jobAge),
  });
  return `${basePath}?${params.toString()}`;
}

function isStrictItRole(card, matchedSkills) {
  const titleLower = (card.title || '').toLowerCase();
  const companyLower = (card.company || '').toLowerCase();
  const combined = `${titleLower} ${companyLower}`;
  if (EXTRA_NON_IT_BLOCKS.some((kw) => combined.includes(kw))) return false;
  if (matchedSkills.length >= 1) return true;
  return STRICT_IT_TITLE_TERMS.some((kw) => titleLower.includes(kw));
}

function isAllowedLocation(locText) {
  const lower = (locText || '').toLowerCase();
  return CITY_MATCH_TERMS.some((c) => lower.includes(c));
}

async function extractJobCards(page) {
  return page.evaluate(() => {
    const selectors = ['.srp-jobtuple-wrapper', '.cust-job-tuple', 'article.jobTuple', 'div[data-job-id]'];
    let cards = [];
    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel));
      if (found.length > 0) { cards = found; break; }
    }
    return cards.map((card) => {
      const titleEl = card.querySelector('a.title, a[class*="title"], h2 a');
      const companyEl = card.querySelector('a.comp-name, a[class*="comp-name"], a[class*="subTitle"]');
      const expEl = card.querySelector('.expwdth, .exp-wrap, span[title*="Yrs"], li.experience');
      const locEl = card.querySelector('.locWdth, .loc-wrap, li.location');
      const postedEl = card.querySelector('.job-post-day, span[class*="post-day"], .type');
      const snippetEl = card.querySelector('.job-desc, .job-description');
      const tags = Array.from(card.querySelectorAll('.tags-gt li, .tag-li, ul.has-description li'))
        .map((el) => el.textContent?.trim()).filter(Boolean);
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

async function tryAnswerCtcOnlyQuestions(page, config) {
  const currentCtc = String(config.currentCtcLpa ?? '');
  const expectedCtc = String(config.expectedCtcLpa ?? '');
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
    if (text.includes('current ctc') || text.includes('current salary') || text.includes('present ctc')) answer = currentCtc;
    else if (text.includes('expected ctc') || text.includes('expected salary')) answer = expectedCtc;
    if (!answer || !(await input.isVisible({ timeout: 1000 }).catch(() => false))) {
      return { answeredAll: false, note: 'Non-CTC recruiter question appeared' };
    }
    await input.click();
    await input.fill(answer).catch(async () => { await page.keyboard.type(answer); });
    await sleep(600);
    if (await saveBtn.isVisible({ timeout: 1000 }).catch(() => false)) await saveBtn.click();
    else await page.keyboard.press('Enter');
    await sleep(1800);
  }
  return { answeredAll: false, note: 'Additional recruiter questions remain' };
}

function parseCsvLine(line) {
  const out = []; let cur = ''; let inQuotes = false;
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
  out.push(cur); return out;
}

function writePendingLinksReport(csvPath, outPath) {
  if (!fs.existsSync(csvPath)) return { questions: [], external: [], applied: [] };
  const lines = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { questions: [], external: [], applied: [] };
  const headers = parseCsvLine(lines[0]);
  const rows = lines.slice(1).map((line) => {
    const vals = parseCsvLine(line); const obj = {};
    headers.forEach((h, idx) => (obj[h] = vals[idx] || '')); return obj;
  });
  const questions = [], external = [], applied = [], seen = new Set();
  for (const r of rows) {
    if (!r.url || seen.has(r.url)) continue; seen.add(r.url);
    if (r.status === 'needs_questions') questions.push(r);
    else if (r.status === 'external_site') external.push(r);
    else if (['applied', 'applied_clicked', 'applied_with_questions'].includes(r.status)) applied.push(r);
  }
  const md = [
    '# Naukri Pending Job Links', '',
    `Generated: ${new Date().toISOString()}`,
    `Configured CTC: Current **${CONFIG.currentCtcLpa} LPA** | Expected **${CONFIG.expectedCtcLpa} LPA**`, '',
    `## Applied Directly (${applied.length})`,
    ...applied.map((r, i) => `${i + 1}. [${r.title} — ${r.company}](${r.url}) (${r.location} | ${r.experience})`), '',
    `## Recruiter Questions Needed (${questions.length})`,
    ...questions.map((r, i) => `${i + 1}. [${r.title} — ${r.company}](${r.url}) (${r.location} | ${r.experience} | ${r.matchedSkills || 'IT'})`), '',
    `## External Company Site (${external.length})`,
    ...external.map((r, i) => `${i + 1}. [${r.title} — ${r.company}](${r.url}) (${r.location} | ${r.experience} | ${r.matchedSkills || 'IT'})`), '',
  ].join('\n');
  fs.writeFileSync(outPath, md, 'utf8');
  return { questions, external, applied };
}

async function main() {
  const seen = loadSeenUrls(APPLIED_LOG);
  const maxDaysOld = CONFIG.maxDaysOld ?? 1;
  const targetExp = CONFIG.experienceYears ?? 0;

  const ctx = await chromium.launchPersistentContext(path.resolve(ROOT, CONFIG.profileDir || './browser-profile'), {
    channel: CONFIG.browserChannel || 'chrome',
    headless: false,
    viewport: { width: 1366, height: 820 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const candidates = [];
  const dedupe = new Set();
  const appliedList = [];
  const questionList = [];
  const externalList = [];
  const summary = { scannedCards: 0, newCandidates: 0, applied: 0, already_applied: 0, external_site: 0, needs_questions: 0, errors: 0 };

  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto('https://www.naukri.com/mnjuser/homepage', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(2500);
    if (page.url().includes('nlogin') || page.url().includes('login')) {
      console.log('STATUS: NOT_LOGGED_IN');
      return;
    }

    // Build URL list covering Bengaluru, Mangaluru, Mysuru + Remote up to ~1000 cards
    const searchUrls = [];
    for (const role of ROLES) {
      for (const pageNum of [1, 2]) {
        for (const city of CITIES) {
          searchUrls.push(buildCityUrl(role, city, pageNum, maxDaysOld));
        }
        searchUrls.push(buildRemoteSearchUrl({ role, experienceYears: targetExp, maxDaysOld, page: pageNum }));
      }
    }

    let captchaHit = false;
    for (const url of searchUrls) {
      if (summary.scannedCards >= MAX_CARDS_TO_SCAN || captchaHit) break;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      await sleep(randomBetween(1200, 1900));
      if (await isCaptchaPresent(page)) {
        console.log('CAPTCHA detected during scan. Stopping scan and processing collected candidates.');
        captchaHit = true;
        break;
      }

      const cards = await extractJobCards(page);
      summary.scannedCards += cards.length;
      for (const card of cards) {
        if (!card.title || !card.url) continue;
        const cleanUrl = normalizeUrl(card.url);
        if (seen.has(cleanUrl) || dedupe.has(cleanUrl)) continue;
        if (hasSkipKeyword(`${card.title} ${card.company}`, CONFIG.skipKeywords)) continue;

        const daysAgo = parseDaysAgo(card.posted);
        if (daysAgo !== null && daysAgo > maxDaysOld) continue;
        if (!isExperienceMatch(card.experience, targetExp)) continue;
        if (!isAllowedLocation(card.location)) continue;

        const matchedSkills = getMatchedSkills(`${card.title} ${card.snippet} ${card.tags.join(' ')}`, CONFIG.skills);
        if (!isStrictItRole(card, matchedSkills)) continue;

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

    candidates.sort((a, b) => b.skillScore - a.skillScore);
    summary.newCandidates = candidates.length;
    console.log(`\nScanned ${summary.scannedCards} cards -> ${candidates.length} NEW IT jobs (Bengaluru, Mangaluru, Mysuru, Remote).`);

    const batch = candidates.slice(0, CONFIG.maxApplicationsPerRun || 30);
    for (let i = 0; i < batch.length; i++) {
      const job = batch[i];
      console.log(`[${i + 1}/${batch.length}] ${job.title} | ${job.company} | ${job.location}`);
      try {
        await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await sleep(randomBetween(1800, 2800));
        if (await isCaptchaPresent(page)) {
          console.log('  -> CAPTCHA detected. Stopping cleanly.');
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'captcha_stopped', notes: 'Stopped due to CAPTCHA' });
          break;
        }
        const alreadyApplied = await page
          .locator('button:has-text("Already applied"), span:has-text("Already applied")')
          .first().isVisible({ timeout: 1000 }).catch(() => false);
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
          externalList.push(job);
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
          externalList.push(job);
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'external_site', notes: btnText });
          continue;
        }
        if (btnText.includes('login')) {
          console.log('  -> Session expired. Stopping.');
          break;
        }

        await btn.click();
        await sleep(2600);

        const hasDrawer = await page
          .locator('.chatbot_DrawerContentWrapper, [class*="chatbot_Drawer"]')
          .first().isVisible({ timeout: 1800 }).catch(() => false);
        if (hasDrawer) {
          const ctcResult = await tryAnswerCtcOnlyQuestions(page, CONFIG);
          if (!ctcResult.answeredAll) {
            console.log(`  -> Recruiter questions remain (${ctcResult.note})`);
            summary.needs_questions++;
            questionList.push(job);
            appendAppliedLog(APPLIED_LOG, { ...job, status: 'needs_questions', notes: ctcResult.note });
            continue;
          }
        }

        const confirmed = await page
          .locator('text=/applied successfully|you have successfully applied|already applied/i')
          .first().isVisible({ timeout: 2200 }).catch(() => false);
        if (confirmed || page.url().includes('saveApply')) {
          console.log('  -> APPLIED SUCCESSFULLY!');
          summary.applied++;
          appliedList.push(job);
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'applied', notes: `Daily 1000 sweep confirmed (CTC ${CONFIG.currentCtcLpa}/${CONFIG.expectedCtcLpa})` });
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

    const report = writePendingLinksReport(APPLIED_LOG, PENDING_MD);
    console.log('\n=== DAILY 1000 IT SWEEP SUMMARY ===');
    console.log(JSON.stringify(summary, null, 2));
    console.log('APPLIED:', JSON.stringify(appliedList, null, 2));
    console.log('QUESTIONS:', JSON.stringify(questionList, null, 2));
    console.log('EXTERNAL:', JSON.stringify(externalList, null, 2));
    console.log(`Total Applied: ${report.applied.length} | Questions: ${report.questions.length} | External: ${report.external.length}`);
  } finally {
    await ctx.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
