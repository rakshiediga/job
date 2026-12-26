import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ToolLoopAgent, tool, isStepCount } from 'ai';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

const DEFAULT_MODEL = process.env.AI_MODEL || 'anthropic/claude-haiku-4.5';

function loadJobsData() {
  const dataPath = path.join(APP_ROOT, 'data', 'jobs.json');
  if (!fs.existsSync(dataPath)) {
    return {
      stats: {
        total: 0,
        applied: 0,
        naukriApplied: 0,
        wellfoundApplied: 0,
        needsQuestions: 0,
        needsNote: 0,
        externalSite: 0,
      },
      jobs: [],
    };
  }
  return JSON.parse(fs.readFileSync(dataPath, 'utf8'));
}

export const careerAgent = new ToolLoopAgent({
  model: DEFAULT_MODEL,
  stopWhen: isStepCount(5),
  instructions: `You are Career Hub Assistant, a concise, practical AI career agent built with the Vercel AI SDK for an entry-level / 0–1 year IT developer in India (GitHub: https://github.com/rakshiediga).
Candidate profile:
- Skills: HTML, CSS, JavaScript, React, Python, Java, Node.js, Playwright
- Locations: Bengaluru, Mangaluru, Mysuru, Remote
- Compensation: Current CTC 2.4 LPA, Expected CTC 4 LPA
- Goal: Land a software/web/frontend/full-stack/python/java job within 60 days.
- Never mention or recommend Creative Hands HR (blocked by candidate).

Always call tools to look up real numbers and job links instead of guessing. Reply concisely with clickable markdown links when listing jobs. If the user writes in Kanglish/Kannada or English, match their language naturally.`,
  tools: {
    getJobStats: tool({
      description: 'Get live summary counts of tracked Naukri and Wellfound job applications.',
      inputSchema: z.object({}),
      execute: async () => {
        const { stats } = loadJobsData();
        return stats;
      },
    }),
    searchJobs: tool({
      description: 'Search tracked Naukri and Wellfound jobs by platform, status, city, or keyword.',
      inputSchema: z.object({
        platform: z.enum(['all', 'Naukri', 'Wellfound']).optional(),
        status: z.enum(['all', 'applied', 'needs_questions', 'needs_note', 'external_site']).optional(),
        city: z.string().optional().describe('e.g. bengaluru, remote, mangaluru, mysuru'),
        keyword: z.string().optional().describe('Role, company, or skill keyword'),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      execute: async ({ platform = 'all', status = 'all', city = '', keyword = '', limit = 10 }) => {
        const { jobs } = loadJobsData();
        const cityQ = city.trim().toLowerCase();
        const kw = keyword.trim().toLowerCase();

        const matches = jobs.filter((j) => {
          if (platform !== 'all' && j.platform !== platform) return false;
          if (status !== 'all' && j.status !== status) return false;
          if (cityQ && !(j.location || '').toLowerCase().includes(cityQ)) return false;
          if (kw && !`${j.title} ${j.company} ${j.skills} ${j.location}`.toLowerCase().includes(kw)) return false;
          return true;
        });

        return {
          totalMatches: matches.length,
          jobs: matches.slice(0, limit).map((j) => ({
            platform: j.platform,
            status: j.status,
            title: j.title,
            company: j.company,
            location: j.location,
            skills: j.skills,
            url: j.url,
          })),
        };
      },
    }),
    getOutreachContext: tool({
      description: 'Return candidate profile context to draft a tailored Wellfound founder note, LinkedIn DM, referral request, or follow-up message.',
      inputSchema: z.object({
        company: z.string().describe('Target company name'),
        role: z.string().describe('Target job role'),
        type: z.enum(['founder_note', 'linkedin_dm', 'referral', 'followup']),
      }),
      execute: async ({ company, role, type }) => ({
        company,
        role,
        messageType: type,
        github: 'https://github.com/rakshiediga',
        skills: ['HTML', 'CSS', 'JavaScript', 'React', 'Python', 'Java', 'Node.js', 'Playwright'],
        highlightProject: 'Built automated Naukri & Wellfound Playwright job-search agents and a mobile PWA Career Hub dashboard.',
        experience: '0-1 year / fresher',
        locations: ['Bengaluru', 'Remote'],
        expectedCtc: '4 LPA',
      }),
    }),
  },
});

export const AGENT_MODEL = DEFAULT_MODEL;
