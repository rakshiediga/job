import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';

const PORT = Number(process.env.PORT || 3000);
const ROOT = process.cwd();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function handleApiJobs(searchParams, res) {
  const dataPath = path.join(ROOT, 'data', 'jobs.json');
  const payload = fs.existsSync(dataPath)
    ? JSON.parse(fs.readFileSync(dataPath, 'utf8'))
    : { stats: { total: 0, applied: 0, naukriApplied: 0, wellfoundApplied: 0, needsQuestions: 0, needsNote: 0, externalSite: 0 }, jobs: [] };

  const platform = searchParams.get('platform') || 'all';
  const status = searchParams.get('status') || 'all';
  const city = searchParams.get('city') || 'all';
  const q = (searchParams.get('q') || '').trim().toLowerCase();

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
    if (q && !`${j.title} ${j.company} ${j.location} ${j.skills}`.toLowerCase().includes(q)) return false;
    return true;
  });

  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify({ stats: payload.stats, count: filtered.length, jobs: filtered }));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  if (url.pathname === '/api/jobs') {
    return handleApiJobs(url.searchParams, res);
  }
  if (url.pathname === '/api/chat') {
    let body = '';
    for await (const chunk of req) body += chunk;
    try { req.body = body ? JSON.parse(body) : {}; } catch { req.body = {}; }
    const { default: chatHandler } = await import('./api/chat.js');
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (obj) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(obj));
    };
    return chatHandler(req, res);
  }

  let filePath = path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not Found');
  }

  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Career Hub API server running at http://localhost:${PORT}`);
  console.log(`API endpoint: http://localhost:${PORT}/api/jobs`);
});
