import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

export default function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');

  const dataPath = path.join(APP_ROOT, 'data', 'jobs.json');
  if (!fs.existsSync(dataPath)) {
    return res.status(200).json({
      stats: { total: 0, applied: 0, naukriApplied: 0, wellfoundApplied: 0, needsQuestions: 0, needsNote: 0, externalSite: 0 },
      jobs: [],
      note: 'Run node build-data.js to populate data/jobs.json',
    });
  }

  const payload = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  const { platform = 'all', status = 'all', city = 'all', q = '' } = req.query || {};
  const query = String(q).trim().toLowerCase();

  const filtered = (payload.jobs || []).filter((j) => {
    if (platform !== 'all' && j.platform !== platform) return false;
    if (status !== 'all' && j.status !== status) return false;
    if (city !== 'all') {
      const loc = (j.location || '').toLowerCase();
      if (city === 'bengaluru' && !loc.includes('bengaluru') && !loc.includes('bangalore')) return false;
      if (city === 'remote' && !loc.includes('remote') && !loc.includes('work from home')) return false;
      if (city === 'mangaluru' && !loc.includes('mangaluru') && !loc.includes('mangalore')) return false;
      if (city === 'mysuru' && !loc.includes('mysuru') && !loc.includes('mysore')) return false;
    }
    if (query) {
      const hay = `${j.title} ${j.company} ${j.location} ${j.skills}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  return res.status(200).json({
    stats: payload.stats,
    count: filtered.length,
    jobs: filtered,
  });
}
