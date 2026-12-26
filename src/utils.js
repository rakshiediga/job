import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

export function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createPrompt() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return {
    ask(question) {
      return new Promise((resolve) => rl.question(question, (ans) => resolve(ans.trim())));
    },
    close() {
      rl.close();
    },
  };
}

/**
 * Parse Naukri "posted" strings like:
 * - "Just now", "Few hours ago", "Today", "3 hours ago" -> 0
 * - "1 day ago", "Yesterday" -> 1
 * - "2 days ago" -> 2
 * - "30+ days ago" -> 30
 * Returns null if unknown.
 */
export function parseDaysAgo(text) {
  if (!text) return null;
  const s = text.toLowerCase().trim();
  if (
    s.includes('just now') ||
    s.includes('few hours') ||
    s.includes('today') ||
    s.includes('hour ago') ||
    s.includes('hours ago') ||
    s.includes('minute ago') ||
    s.includes('minutes ago') ||
    s.includes('min ago') ||
    s.includes('mins ago')
  ) {
    return 0;
  }
  if (s.includes('yesterday')) return 1;

  const dayMatch = s.match(/(\d+)\s*\+?\s*day/);
  if (dayMatch) return Number(dayMatch[1]);

  const weekMatch = s.match(/(\d+)\s*\+?\s*week/);
  if (weekMatch) return Number(weekMatch[1]) * 7;

  const monthMatch = s.match(/(\d+)\s*\+?\s*month/);
  if (monthMatch) return Number(monthMatch[1]) * 30;

  return null;
}

/**
 * Parse experience range like "0-1 Yrs", "0 - 2 Yrs", "1-3 Yrs", "Fresher".
 * Returns { min, max } or null.
 */
export function parseExperienceRange(text) {
  if (!text) return null;
  const s = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (s.includes('fresher')) return { min: 0, max: 0 };

  const rangeMatch = s.match(/(\d+)\s*[-to]+\s*(\d+)/);
  if (rangeMatch) {
    return { min: Number(rangeMatch[1]), max: Number(rangeMatch[2]) };
  }
  const singleMatch = s.match(/(\d+)\s*(?:yr|year)/);
  if (singleMatch) {
    const n = Number(singleMatch[1]);
    return { min: n, max: n };
  }
  return null;
}

export function isExperienceMatch(expText, targetMaxYears) {
  const range = parseExperienceRange(expText);
  if (!range) return true; // Keep if Naukri didn't show a clear range
  return range.min <= targetMaxYears;
}

export function isLocationMatch(locationText, allowedLocations) {
  if (!allowedLocations || allowedLocations.length === 0) return true;
  if (!locationText) return true;
  const lower = locationText.toLowerCase();
  return allowedLocations.some((loc) => lower.includes(loc.toLowerCase()));
}

export function hasSkipKeyword(text, skipKeywords) {
  if (!skipKeywords || skipKeywords.length === 0) return null;
  const lower = (text || '').toLowerCase();
  return skipKeywords.find((kw) => lower.includes(kw.toLowerCase())) || null;
}

export function getMatchedSkills(text, skills) {
  const lower = (text || '').toLowerCase();
  return skills.filter((skill) => {
    const escaped = skill.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Match "java" as a whole word so it doesn't falsely match "javascript"
    if (escaped === 'java') {
      return /\bjava\b/i.test(lower);
    }
    return new RegExp(`\\b${escaped}\\b`, 'i').test(lower) || (skill.length >= 4 && lower.includes(escaped));
  });
}

export function slugifyRole(role) {
  return role
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Build a Naukri search URL for a role, location, experience, and freshness.
 * Note: jobAge=3 asks Naukri for jobs posted within last 3 days, then we
 * strictly filter to config.maxDaysOld (2 days) in code.
 */
export function buildNaukriSearchUrl({ role, experienceYears = 1, maxDaysOld = 2, page = 1 }) {
  const slug = slugifyRole(role);
  const jobAge = maxDaysOld <= 1 ? 1 : maxDaysOld <= 3 ? 3 : maxDaysOld <= 7 ? 7 : 15;
  const basePath = page > 1 ? `https://www.naukri.com/${slug}-jobs-in-bengaluru-${page}` : `https://www.naukri.com/${slug}-jobs-in-bengaluru`;
  const params = new URLSearchParams({
    k: role,
    l: 'bengaluru, remote',
    experience: String(experienceYears),
    jobAge: String(jobAge),
  });
  return `${basePath}?${params.toString()}`;
}

export function buildRemoteSearchUrl({ role, experienceYears = 1, maxDaysOld = 2, page = 1 }) {
  const slug = slugifyRole(role);
  const jobAge = maxDaysOld <= 1 ? 1 : maxDaysOld <= 3 ? 3 : maxDaysOld <= 7 ? 7 : 15;
  const basePath = page > 1 ? `https://www.naukri.com/${slug}-jobs-${page}` : `https://www.naukri.com/${slug}-jobs`;
  const params = new URLSearchParams({
    k: role,
    l: 'remote',
    wfhType: '2', // Work from home / remote filter on Naukri
    experience: String(experienceYears),
    jobAge: String(jobAge),
  });
  return `${basePath}?${params.toString()}`;
}

export function normalizeUrl(rawUrl) {
  try {
    const u = new URL(rawUrl, 'https://www.naukri.com');
    return `${u.origin}${u.pathname}`;
  } catch {
    return rawUrl;
  }
}

export function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const APPLIED_HEADERS = ['timestamp', 'status', 'title', 'company', 'location', 'experience', 'posted', 'matchedSkills', 'url', 'notes'];

export function loadSeenUrls(csvPath) {
  const seen = new Set();
  if (!fs.existsSync(csvPath)) return seen;

  const content = fs.readFileSync(csvPath, 'utf8');
  const lines = content.split(/\r?\n/).filter(Boolean);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(/https?:\/\/[^",\s]+/);
    if (match) {
      seen.add(normalizeUrl(match[0]));
    }
  }
  return seen;
}

export function appendCsvRow(csvPath, headers, rowObj) {
  const dir = path.dirname(path.resolve(csvPath));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const exists = fs.existsSync(csvPath);
  const lines = [];
  if (!exists) {
    lines.push(headers.join(','));
  }
  lines.push(headers.map((h) => escapeCsvCell(rowObj[h])).join(','));
  fs.appendFileSync(csvPath, `${lines.join('\n')}\n`, 'utf8');
}

export function appendAppliedLog(csvPath, entry) {
  appendCsvRow(csvPath, APPLIED_HEADERS, {
    timestamp: new Date().toISOString(),
    ...entry,
  });
}

export function writeFoundJobsCsv(csvPath, jobs) {
  const headers = ['title', 'company', 'location', 'experience', 'posted', 'daysAgo', 'matchedSkills', 'skillScore', 'sourceRole', 'url'];
  const lines = [headers.join(',')];
  for (const job of jobs) {
    lines.push(headers.map((h) => escapeCsvCell(Array.isArray(job[h]) ? job[h].join('; ') : job[h])).join(','));
  }
  fs.writeFileSync(csvPath, `${lines.join('\n')}\n`, 'utf8');
}
