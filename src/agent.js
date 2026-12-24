import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import {
  appendAppliedLog,
  buildNaukriSearchUrl,
  buildRemoteSearchUrl,
  createPrompt,
  getMatchedSkills,
  hasSkipKeyword,
  isExperienceMatch,
  isLocationMatch,
  loadSeenUrls,
  normalizeUrl,
  parseDaysAgo,
  randomBetween,
  sleep,
  writeFoundJobsCsv,
} from './utils.js';

const ROOT = process.cwd();
const CONFIG_PATH = path.join(ROOT, 'config.json');

const args = new Set(process.argv.slice(2));
const IS_LOGIN_MODE = args.has('--login');
const IS_DRY_RUN = args.has('--dry-run');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`Missing config.json at ${CONFIG_PATH}`);
  }
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

async function launchBrowser(config) {
  const userDataDir = path.resolve(ROOT, config.profileDir || './browser-profile');
  if (!fs.existsSync(userDataDir)) {
    fs.mkdirSync(userDataDir, { recursive: true });
  }

  return chromium.launchPersistentContext(userDataDir, {
    channel: config.browserChannel || 'chrome',
    headless: false,
    viewport: { width: 1366, height: 820 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
}

async function detectChallengeOrBlock(page) {
  try {
    const bodyText = await page.locator('body').innerText({ timeout: 2500 });
    const lower = bodyText.toLowerCase();
    return (
      lower.includes('verify you are human') ||
      lower.includes('access denied') ||
      lower.includes('recaptcha') ||
      lower.includes('captcha') ||
      lower.includes('unusual traffic')
    );
  } catch {
    return false;
  }
}

async function extractJobCards(page) {
  return page.evaluate(() => {
    const selectors = [
      '.srp-jobtuple-wrapper',
      '.cust-job-tuple',
      'article.jobTuple',
      'div[data-job-id]',
    ];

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

async function runLoginMode(context, prompt) {
  const page = context.pages()[0] || (await context.newPage());
  console.log('\nOpening Naukri login page in Chrome...');
  console.log('Please log in manually (email/password or OTP/Google).');
  console.log('Your login session will stay saved locally inside ./browser-profile\n');

  await page.goto('https://www.naukri.com/nlogin/login', { waitUntil: 'domcontentloaded' });
  await prompt.ask('Once you are fully logged in to Naukri, press ENTER to save session and exit...');
  console.log('Session saved! Now run: npm run search  (or)  npm start');
}

async function collectMatchingJobs(page, config, seenUrls, prompt) {
  const results = [];
  const dedupe = new Set();

  for (const role of config.roles) {
    for (let pageNum = 1; pageNum <= (config.maxPagesPerRole || 2); pageNum++) {
      const urlsToCheck = [
        buildNaukriSearchUrl({
          role,
          experienceYears: config.experienceYears,
          maxDaysOld: config.maxDaysOld,
          page: pageNum,
        }),
        buildRemoteSearchUrl({
          role,
          experienceYears: config.experienceYears,
          maxDaysOld: config.maxDaysOld,
          page: pageNum,
        }),
      ];

      for (const searchUrl of urlsToCheck) {
        console.log(`\nScanning: ${role} (page ${pageNum}) -> ${searchUrl}`);
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((err) => {
          console.log(`  Warning: page load timed out or failed: ${err.message}`);
        });

        await sleep(randomBetween(config.delayMinMs || 2000, config.delayMaxMs || 4500));

        if (await detectChallengeOrBlock(page)) {
          console.log('\n[PAUSED] CAPTCHA or verification page detected in Chrome.');
          const ans = await prompt.ask('Complete it manually in Chrome, then press ENTER to retry (or type "s" to skip): ');
          if (ans.toLowerCase() === 's') continue;
          await sleep(1500);
        }

        const rawCards = await extractJobCards(page);
        console.log(`  Found ${rawCards.length} job cards on page.`);

        for (const card of rawCards) {
          if (!card.title || !card.url) continue;
          const cleanUrl = normalizeUrl(card.url);
          if (dedupe.has(cleanUrl) || seenUrls.has(cleanUrl)) continue;

          const skipHit = hasSkipKeyword(`${card.title} ${card.company}`, config.skipKeywords);
          if (skipHit) continue;

          const daysAgo = parseDaysAgo(card.posted);
          if (daysAgo !== null && daysAgo > config.maxDaysOld) continue;

          if (!isExperienceMatch(card.experience, config.experienceYears)) continue;
          if (!isLocationMatch(card.location, config.locations)) continue;

          const combinedText = `${card.title} ${card.snippet} ${card.tags.join(' ')}`;
          const matchedSkills = getMatchedSkills(combinedText, config.skills);

          dedupe.add(cleanUrl);
          results.push({
            title: card.title,
            company: card.company || 'Unknown',
            location: card.location || 'Not listed',
            experience: card.experience || 'Not listed',
            posted: card.posted || 'Unknown',
            daysAgo: daysAgo ?? '',
            matchedSkills,
            skillScore: matchedSkills.length,
            sourceRole: role,
            url: cleanUrl,
          });
        }
      }
    }
  }

  // Sort by highest skill match first, then newest posted date
  results.sort((a, b) => {
    if (b.skillScore !== a.skillScore) return b.skillScore - a.skillScore;
    const da = a.daysAgo === '' ? 99 : Number(a.daysAgo);
    const db = b.daysAgo === '' ? 99 : Number(b.daysAgo);
    return da - db;
  });

  return results;
}

async function tryApplyOnJobPage(page, job, prompt) {
  await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(randomBetween(1800, 3200));

  if (await detectChallengeOrBlock(page)) {
    console.log('  [PAUSED] CAPTCHA/verification detected on job page.');
    await prompt.ask('  Please complete it manually in Chrome, then press ENTER to continue...');
  }

  // Check if already applied
  const alreadyApplied = await page
    .locator('button:has-text("Already applied"), span:has-text("Already applied")')
    .first()
    .isVisible({ timeout: 1500 })
    .catch(() => false);

  if (alreadyApplied) {
    console.log('  -> Already applied on Naukri.');
    return { status: 'already_applied', notes: 'Detected Already applied badge' };
  }

  // Check for external company site apply button
  const externalBtn = page
    .locator('button:has-text("Apply on company site"), a:has-text("Apply on company site")')
    .first();

  if (await externalBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
    console.log('  -> External company site job. Opening manually is safer.');
    await prompt.ask('  Finish applying in Chrome if you want, then press ENTER to move to the next job...');
    return { status: 'external_site', notes: 'Apply on company site button detected' };
  }

  // Try direct Naukri Apply button
  const applyBtn = page.locator('button#apply-button, button:has-text("Apply")').first();
  if (!(await applyBtn.isVisible({ timeout: 2500 }).catch(() => false))) {
    console.log('  -> Apply button not found automatically. Please review Chrome tab.');
    await prompt.ask('  Press ENTER after checking/applying manually...');
    return { status: 'manual_review', notes: 'Apply button not found' };
  }

  await applyBtn.click();
  await sleep(2500);

  // Detect if Naukri opened a chatbot / recruiter questionnaire
  const hasQuestionDrawer = await page
    .locator('.chatbot_DrawerContentWrapper, [class*="chatbot"], textarea, input[type="radio"]')
    .first()
    .isVisible({ timeout: 2000 })
    .catch(() => false);

  if (hasQuestionDrawer) {
    console.log('  -> Recruiter questionnaire/chatbot popped up!');
    await prompt.ask('  Answer the questions in Chrome and submit, then press ENTER to continue...');
    return { status: 'applied_with_questions', notes: 'User answered recruiter questions' };
  }

  const appliedConfirm = await page
    .locator('text=/applied successfully|you have successfully applied|already applied/i')
    .first()
    .isVisible({ timeout: 2500 })
    .catch(() => false);

  if (appliedConfirm) {
    console.log('  -> Applied successfully!');
    return { status: 'applied', notes: 'Confirmed on page' };
  }

  await prompt.ask('  Clicked Apply. Confirm in Chrome, then press ENTER to log and continue...');
  return { status: 'applied_clicked', notes: 'Clicked Apply; user confirmed' };
}

async function main() {
  const config = loadConfig();
  const prompt = createPrompt();
  let context;

  try {
    context = await launchBrowser(config);
    const page = context.pages()[0] || (await context.newPage());

    if (IS_LOGIN_MODE) {
      await runLoginMode(context, prompt);
      return;
    }

    const appliedLogPath = path.resolve(ROOT, config.appliedLogCsv || './applied_jobs.csv');
    const foundLogPath = path.resolve(ROOT, config.foundLogCsv || './jobs_found.csv');
    const seenUrls = loadSeenUrls(appliedLogPath);

    console.log('=== Naukri Job Apply Agent ===');
    console.log(`Roles      : ${config.roles.join(', ')}`);
    console.log(`Locations  : ${config.locations.join(', ')}`);
    console.log(`Experience : 0-${config.experienceYears} yrs`);
    console.log(`Posted     : Last ${config.maxDaysOld} days`);
    console.log(`Skills     : ${config.skills.join(', ')}`);
    console.log(`Mode       : ${IS_DRY_RUN ? 'DRY RUN (search only)' : 'CONFIRM BEFORE APPLY'}`);
    console.log(`Seen URLs  : ${seenUrls.size} already logged`);

    const jobs = await collectMatchingJobs(page, config, seenUrls, prompt);
    writeFoundJobsCsv(foundLogPath, jobs);

    console.log(`\n========================================`);
    console.log(`Found ${jobs.length} NEW matching jobs (saved to ${path.basename(foundLogPath)})`);
    console.log(`========================================`);

    if (jobs.length === 0) {
      console.log('No new matching jobs found right now. Try increasing maxDaysOld or maxPagesPerRole in config.json.');
      return;
    }

    if (IS_DRY_RUN) {
      jobs.slice(0, 30).forEach((j, idx) => {
        console.log(
          `${idx + 1}. ${j.title} | ${j.company} | ${j.location} | ${j.experience} | ${j.posted} | Skills: ${j.matchedSkills.join(', ') || 'none'}\n   ${j.url}`
        );
      });
      console.log('\nReview jobs_found.csv. When ready to apply interactively, run: npm start');
      return;
    }

    let appliedCount = 0;
    const maxApps = config.maxApplicationsPerRun || 25;

    for (let i = 0; i < jobs.length; i++) {
      if (appliedCount >= maxApps) {
        console.log(`\nReached maxApplicationsPerRun (${maxApps}). Stopping cleanly.`);
        break;
      }

      const job = jobs[i];
      console.log(`\n----------------------------------------`);
      console.log(`[${i + 1}/${jobs.length}] ${job.title}`);
      console.log(`Company    : ${job.company}`);
      console.log(`Location   : ${job.location}`);
      console.log(`Experience : ${job.experience}`);
      console.log(`Posted     : ${job.posted}`);
      console.log(`Skills hit : ${job.matchedSkills.length ? job.matchedSkills.join(', ') : '(general match)'}`);
      console.log(`URL        : ${job.url}`);

      const choice = (await prompt.ask('Action? [y = Apply, o = Open only, s = Skip, q = Quit]: ')).toLowerCase();

      if (choice === 'q') {
        console.log('Stopping agent and saving progress...');
        break;
      }

      if (choice === 'o') {
        await page.goto(job.url, { waitUntil: 'domcontentloaded' });
        await prompt.ask('Opened in Chrome. Press ENTER when done to continue...');
        appendAppliedLog(appliedLogPath, {
          status: 'opened_manual',
          title: job.title,
          company: job.company,
          location: job.location,
          experience: job.experience,
          posted: job.posted,
          matchedSkills: job.matchedSkills.join('; '),
          url: job.url,
          notes: 'Opened for manual review',
        });
        continue;
      }

      if (choice !== 'y') {
        console.log('  -> Skipped.');
        appendAppliedLog(appliedLogPath, {
          status: 'skipped',
          title: job.title,
          company: job.company,
          location: job.location,
          experience: job.experience,
          posted: job.posted,
          matchedSkills: job.matchedSkills.join('; '),
          url: job.url,
          notes: 'User skipped',
        });
        continue;
      }

      const result = await tryApplyOnJobPage(page, job, prompt);
      appendAppliedLog(appliedLogPath, {
        status: result.status,
        title: job.title,
        company: job.company,
        location: job.location,
        experience: job.experience,
        posted: job.posted,
        matchedSkills: job.matchedSkills.join('; '),
        url: job.url,
        notes: result.notes,
      });

      if (['applied', 'applied_with_questions', 'applied_clicked'].includes(result.status)) {
        appliedCount++;
      }

      await sleep(randomBetween(config.delayMinMs || 2000, config.delayMaxMs || 4500));
    }

    console.log(`\nDone! Applied/processed this run: ${appliedCount}. Logs saved to ${path.basename(appliedLogPath)}`);
  } finally {
    prompt.close();
    if (context) {
      await context.close().catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('\nAgent error:', err.message);
  process.exit(1);
});
