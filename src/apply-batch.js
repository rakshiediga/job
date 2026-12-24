import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { appendAppliedLog, loadSeenUrls, normalizeUrl, randomBetween, sleep } from './utils.js';

const ROOT = process.cwd();
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const APPLIED_LOG = path.resolve(ROOT, CONFIG.appliedLogCsv || './applied_jobs.csv');

const TARGET_JOBS = [
  { title: 'Web Developer', company: 'Wodo Digital', location: 'Bengaluru', experience: '1-2 Yrs', posted: 'Just now', matchedSkills: 'HTML; CSS; JavaScript', url: 'https://www.naukri.com/job-listings-web-developer-wodo-bengaluru-1-to-2-years-241226501027' },
  { title: 'IT Fresher', company: 'Creative Hands HR', location: 'Bengaluru, Hyderabad, Chennai', experience: '0-4 Yrs', posted: '1 day ago', matchedSkills: 'JavaScript; Python; Java', url: 'https://www.naukri.com/job-listings-it-fresher-creative-hands-hr-hyderabad-chennai-bengaluru-0-to-4-years-231226010686' },
  { title: 'WordPress Website Developer', company: 'Aero Business Solutions', location: 'Bengaluru', experience: '1-3 Yrs', posted: 'Just now', matchedSkills: 'CSS; JavaScript', url: 'https://www.naukri.com/job-listings-wordpress-website-developer-aero-business-solutions-abs-bengaluru-1-to-3-years-241226500452' },
  { title: 'Prompt Engineer Intern', company: 'Appsynergies', location: 'Remote', experience: '0-3 Yrs', posted: 'Just now', matchedSkills: 'JavaScript; Python', url: 'https://www.naukri.com/job-listings-prompt-engineer-intern-appsynergies-remote-0-to-3-years-241226500676' },
  { title: 'Software Product Developer', company: 'Ubona', location: 'Bengaluru', experience: '1-5 Yrs', posted: '1 day ago', matchedSkills: 'Python; Java', url: 'https://www.naukri.com/job-listings-software-product-developer-ubona-technologies-bengaluru-1-to-5-years-231226500051' },
  { title: 'React Native Developer', company: 'Skildai', location: 'Bengaluru', experience: '1-5 Yrs', posted: '1 day ago', matchedSkills: 'JavaScript; React', url: 'https://www.naukri.com/job-listings-react-native-developer-skildai-bengaluru-1-to-5-years-231226503491' },
  { title: 'Software Engineer 1', company: 'Pramata Knowledge Solutions', location: 'Hybrid - Bengaluru', experience: '1-2 Yrs', posted: 'Few hours ago', matchedSkills: 'Python', url: 'https://www.naukri.com/job-listings-software-engineer-1-pramata-knowledge-solutions-bengaluru-1-to-2-years-241226016147' },
  { title: 'Magento Website Developer', company: 'Aero Business Solutions', location: 'Bengaluru', experience: '1-3 Yrs', posted: 'Just now', matchedSkills: 'CSS', url: 'https://www.naukri.com/job-listings-magento-website-developer-aero-business-solutions-abs-bengaluru-1-to-3-years-241226500509' },
  { title: 'Shopify Website Developer', company: 'Aero Business Solutions', location: 'Bengaluru', experience: '1-3 Yrs', posted: 'Just now', matchedSkills: 'HTML', url: 'https://www.naukri.com/job-listings-shopify-website-developer-aero-business-solutions-abs-bengaluru-1-to-3-years-241226500451' },
  { title: 'Full-Stack Developer', company: 'dazeworks (DW)', location: 'Remote', experience: '1-4 Yrs', posted: 'Just now', matchedSkills: 'CSS', url: 'https://www.naukri.com/job-listings-full-stack-developer-dazeworks-inc-remote-1-to-4-years-241226500654' },
  { title: 'Engineer', company: 'Iflowtech Solutions', location: 'Bengaluru', experience: '1-4 Yrs', posted: 'Just now', matchedSkills: 'Python', url: 'https://www.naukri.com/job-listings-engineer-iflowtech-solutions-private-limited-bengaluru-1-to-4-years-241226502586' },
  { title: 'Research Engineer', company: 'Turing Global India', location: 'Remote', experience: '0-3 Yrs', posted: 'Few hours ago', matchedSkills: 'Python', url: 'https://www.naukri.com/job-listings-research-engineer-turing-remote-0-to-3-years-241226500165' },
  { title: 'Software Development Test Engineer', company: 'Recrosoft', location: 'Bengaluru', experience: '1-3 Yrs', posted: '1 day ago', matchedSkills: 'Java', url: 'https://www.naukri.com/job-listings-software-development-test-engineer-recrosoft-bengaluru-1-to-3-years-231226016974' },
  { title: 'Python Automation Developer', company: 'SPECTRAFORCE', location: 'Bengaluru', experience: '1-4 Yrs', posted: '2 days ago', matchedSkills: 'Python', url: 'https://www.naukri.com/job-listings-python-automation-developer-spectraforce-bengaluru-1-to-4-years-221226019163' },
  { title: 'Full Stack Developer', company: 'Ofunstay', location: 'Remote', experience: '1-3 Yrs', posted: 'Just now', matchedSkills: '', url: 'https://www.naukri.com/job-listings-full-stack-developer-funstay-remote-1-to-3-years-241226500340' },
  { title: 'Web Developer', company: 'Mouser', location: 'Bengaluru', experience: '1-4 Yrs', posted: '1 day ago', matchedSkills: '', url: 'https://www.naukri.com/job-listings-web-developer-mouser-electronics-india-pvt-ltd-bengaluru-1-to-4-years-221226930185' },
  { title: 'Software Developer', company: 'Brickworks Analytics', location: 'Bengaluru', experience: '1-2 Yrs', posted: '2 days ago', matchedSkills: '', url: 'https://www.naukri.com/job-listings-software-developer-brickworks-analytics-bengaluru-1-to-2-years-221226502134' },
  { title: 'FULL STACK DEVELOPER', company: 'Cuvasol Technologies', location: 'Bengaluru', experience: '1-2 Yrs', posted: '2 days ago', matchedSkills: '', url: 'https://www.naukri.com/job-listings-full-stack-developer-cuvasol-technologies-bengaluru-1-to-2-years-221226502880' },
  { title: 'Apprentice', company: 'Swiss Re', location: 'Bengaluru', experience: '0-1 Yrs', posted: '2 days ago', matchedSkills: '', url: 'https://www.naukri.com/job-listings-apprentice-swiss-re-bengaluru-0-to-1-years-221226502306' },
];

async function isCaptchaPresent(page) {
  try {
    const t = (await page.locator('body').innerText({ timeout: 2500 })).toLowerCase();
    return t.includes('verify you are human') || t.includes('recaptcha') || t.includes('access denied');
  } catch {
    return false;
  }
}

async function main() {
  const userDataDir = path.resolve(ROOT, CONFIG.profileDir || './browser-profile');
  const seen = loadSeenUrls(APPLIED_LOG);
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    channel: CONFIG.browserChannel || 'chrome',
    headless: false,
    viewport: { width: 1366, height: 820 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const summary = { applied: 0, already_applied: 0, external_site: 0, needs_questions: 0, skipped: 0, errors: 0 };

  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto('https://www.naukri.com/mnjuser/homepage', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(3000);

    const currentUrl = page.url();
    console.log('Homepage check URL:', currentUrl);
    if (currentUrl.includes('nlogin') || currentUrl.includes('login')) {
      console.log('STATUS: NOT_LOGGED_IN');
      console.log('Please log in to Naukri manually first.');
      return;
    }

    for (let i = 0; i < TARGET_JOBS.length; i++) {
      const job = TARGET_JOBS[i];
      const cleanUrl = normalizeUrl(job.url);
      if (seen.has(cleanUrl)) {
        console.log(`[${i + 1}/${TARGET_JOBS.length}] SKIP (already logged): ${job.title} | ${job.company}`);
        summary.skipped++;
        continue;
      }

      console.log(`\n[${i + 1}/${TARGET_JOBS.length}] Checking: ${job.title} | ${job.company}`);
      try {
        await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await sleep(randomBetween(2000, 3500));

        if (await isCaptchaPresent(page)) {
          console.log('  -> CAPTCHA detected. Stopping batch safely.');
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'captcha_stopped', notes: 'Stopped due to CAPTCHA' });
          break;
        }

        const alreadyApplied = await page
          .locator('button:has-text("Already applied"), span:has-text("Already applied")')
          .first()
          .isVisible({ timeout: 1200 })
          .catch(() => false);

        if (alreadyApplied) {
          console.log('  -> Already applied');
          summary.already_applied++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'already_applied', notes: 'Already applied on Naukri' });
          continue;
        }

        const externalBtn = page
          .locator('button:has-text("Apply on company site"), a:has-text("Apply on company site")')
          .first();

        if (await externalBtn.isVisible({ timeout: 1200 }).catch(() => false)) {
          console.log('  -> External company site (saved to CSV for manual apply)');
          summary.external_site++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'external_site', notes: 'Apply on company site' });
          continue;
        }

        const applyBtn = page.locator('button#apply-button').first();
        const fallbackBtn = page.locator('button:has-text("Apply")').first();
        const btn = (await applyBtn.isVisible({ timeout: 1500 }).catch(() => false)) ? applyBtn : fallbackBtn;

        if (!(await btn.isVisible({ timeout: 1500 }).catch(() => false))) {
          const txt = (await page.locator('body').innerText({ timeout: 1500 }).catch(() => '')).toLowerCase();
          if (txt.includes('no longer accepting') || txt.includes('job is expired')) {
            console.log('  -> Job expired / closed');
            appendAppliedLog(APPLIED_LOG, { ...job, status: 'expired', notes: 'Job no longer accepting applications' });
          } else {
            console.log('  -> Apply button not found');
            appendAppliedLog(APPLIED_LOG, { ...job, status: 'no_button', notes: 'Apply button not found' });
          }
          summary.skipped++;
          continue;
        }

        // Check button text isn't "Apply on company site" or "Login to apply"
        const btnText = (await btn.innerText().catch(() => '')).trim().toLowerCase();
        if (btnText.includes('login')) {
          console.log('  -> STATUS: NOT_LOGGED_IN (Login to apply button shown)');
          break;
        }
        if (btnText.includes('company site')) {
          console.log('  -> External company site');
          summary.external_site++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'external_site', notes: btnText });
          continue;
        }

        await btn.click();
        await sleep(3000);

        const hasDrawer = await page
          .locator('.chatbot_DrawerContentWrapper, [class*="chatbot_Drawer"]')
          .first()
          .isVisible({ timeout: 2000 })
          .catch(() => false);

        if (hasDrawer) {
          console.log('  -> Recruiter questionnaire popped up (skipped guessing, saved to CSV)');
          summary.needs_questions++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'needs_questions', notes: 'Recruiter questionnaire popped up' });
          continue;
        }

        const confirmed = await page
          .locator('text=/applied successfully|you have successfully applied|already applied/i')
          .first()
          .isVisible({ timeout: 2500 })
          .catch(() => false);

        if (confirmed || page.url().includes('saveApply')) {
          console.log('  -> APPLIED SUCCESSFULLY!');
          summary.applied++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'applied', notes: 'Direct Naukri apply confirmed' });
        } else {
          console.log('  -> Apply clicked (check Naukri Applied Jobs tab to verify)');
          summary.applied++;
          appendAppliedLog(APPLIED_LOG, { ...job, status: 'applied_clicked', notes: `Post-click URL: ${page.url()}` });
        }
      } catch (err) {
        console.log(`  -> Error: ${err.message}`);
        summary.errors++;
        appendAppliedLog(APPLIED_LOG, { ...job, status: 'error', notes: err.message });
      }
    }

    console.log('\n=== BATCH APPLY SUMMARY ===');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await ctx.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
