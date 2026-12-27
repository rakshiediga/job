import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.dirname(__filename);
const DATA_DIR = path.join(ROOT, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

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

function readCsv(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const vals = parseCsvLine(line);
    const obj = {};
    headers.forEach((h, i) => (obj[h.trim()] = (vals[i] || '').trim()));
    return obj;
  });
}

function normalizeStatus(status) {
  const s = (status || '').toLowerCase();
  if (['applied', 'applied_clicked', 'applied_with_questions'].includes(s)) return 'applied';
  if (s === 'needs_questions') return 'needs_questions';
  if (s === 'needs_note') return 'needs_note';
  if (s === 'external_site') return 'external_site';
  return 'other';
}

const naukriRows = readCsv(path.resolve(ROOT, '../applied_jobs.csv'));
const wellfoundRows = readCsv(path.resolve(ROOT, '../wellfound-agent/applied_jobs.csv'));
const wellfoundEntryRows = readCsv(path.resolve(ROOT, '../wellfound-agent/entry_level_jobs.csv'));

const jobMap = new Map();
const STATUS_PRIORITY = { applied: 3, needs_questions: 2, needs_note: 2, external_site: 1 };

function upsertJob(job) {
  const existing = jobMap.get(job.url);
  if (!existing || (STATUS_PRIORITY[job.status] || 0) > (STATUS_PRIORITY[existing.status] || 0)) {
    jobMap.set(job.url, job);
  }
}

for (const r of naukriRows) {
  const st = normalizeStatus(r.status);
  if (!r.url || st === 'other') continue;
  upsertJob({
    platform: 'Naukri',
    status: st,
    title: r.title || 'IT Role',
    company: r.company || 'Company',
    location: r.location || 'Bengaluru',
    experience: r.experience || '0-1 Yrs',
    skills: r.matchedSkills || 'IT',
    url: r.url,
    timestamp: r.timestamp || '',
  });
}

for (const r of wellfoundRows) {
  const st = normalizeStatus(r.status);
  if (!r.url || st === 'other') continue;
  upsertJob({
    platform: 'Wellfound',
    status: st,
    title: r.title || 'Software Engineer',
    company: r.company || 'Startup',
    location: r.location || 'Remote',
    experience: '0-1 Yrs',
    skills: r.matchedSkills || 'IT',
    url: r.url,
    timestamp: r.timestamp || '',
  });
}

for (const r of wellfoundEntryRows) {
  if (!r.url || jobMap.has(r.url)) continue;
  const loc = (r.location || '').toLowerCase();
  if (!loc.includes('bengaluru') && !loc.includes('bangalore') && !loc.includes('india') && !loc.includes('everywhere')) continue;
  upsertJob({
    platform: 'Wellfound',
    status: 'needs_note',
    title: r.title || 'Entry Level Dev',
    company: r.company || 'Startup',
    location: r.location || 'Remote',
    experience: 'Entry / 0-1 Yrs',
    skills: r.matchedSkills || 'IT',
    url: r.url,
    timestamp: new Date().toISOString(),
  });
}

const jobs = Array.from(jobMap.values());

const stats = {
  generatedAt: new Date().toISOString(),
  total: jobs.length,
  applied: jobs.filter((j) => j.status === 'applied').length,
  naukriApplied: jobs.filter((j) => j.platform === 'Naukri' && j.status === 'applied').length,
  wellfoundApplied: jobs.filter((j) => j.platform === 'Wellfound' && j.status === 'applied').length,
  needsQuestions: jobs.filter((j) => j.status === 'needs_questions').length,
  needsNote: jobs.filter((j) => j.status === 'needs_note').length,
  externalSite: jobs.filter((j) => j.status === 'external_site').length,
};

const lastRunPath = path.join(DATA_DIR, 'last-run.json');
let lastRun = null;
if (fs.existsSync(lastRunPath)) {
  try {
    lastRun = JSON.parse(fs.readFileSync(lastRunPath, 'utf8'));
  } catch {
    lastRun = null;
  }
}

const payload = { stats, lastRun, jobs };
fs.writeFileSync(path.join(DATA_DIR, 'jobs.json'), JSON.stringify(payload, null, 2), 'utf8');
fs.writeFileSync(path.join(DATA_DIR, 'jobs-data.js'), `window.CAREER_HUB_DATA = ${JSON.stringify(payload)};\n`, 'utf8');

console.log('Synced Career Hub data:', stats);
