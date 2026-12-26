import { careerAgent, AGENT_MODEL } from '../lib/career-agent.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST /api/chat.' });
  }

  const prompt = String(req.body?.message || req.body?.prompt || '').trim();
  if (!prompt) {
    return res.status(400).json({ error: 'Missing "message" in request body.' });
  }

  if (!process.env.AI_GATEWAY_API_KEY && !process.env.VERCEL_OIDC_TOKEN) {
    return res.status(503).json({
      error: 'AI Gateway credentials not configured. Set AI_GATEWAY_API_KEY locally or deploy on Vercel with AI Gateway/OIDC enabled.',
      model: AGENT_MODEL,
    });
  }

  try {
    const result = await careerAgent.generate({ prompt });
    return res.status(200).json({
      reply: result.text,
      model: AGENT_MODEL,
      steps: result.steps?.length || 1,
      stoppedBy: result.stoppedBy,
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Agent generation failed.' });
  }
}
