import type { NextApiRequest, NextApiResponse } from 'next';
import prisma from '@/lib/server/prisma';
import { principal, respondError } from '@/lib/agent/auth';
import { AGENT_EVENT_KINDS, type AgentEventKind } from '@/lib/agent/analytics';

const STATS_DAYS = 30;
// Batch outputs count as collected; sample/template/input review does not.
const COLLECTED_CATEGORIES = ['zip', 'manifest', 'file'];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const { ownerId } = await principal(req, res, 'certificates:read');
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).json({ error: 'Method not allowed' }); }
    const viewer = await prisma.user.findUnique({ where: { id: ownerId }, select: { tier: true } });
    const globalScope = viewer?.tier === 'super_admin';
    const events = await prisma.agentJobEvent.findMany({
      where: { createdAt: { gte: new Date(Date.now() - STATS_DAYS * 86400000) }, ...(globalScope ? {} : { ownerId }) },
      orderBy: { createdAt: 'asc' },
      select: { kind: true, category: true, jobId: true, createdAt: true },
    });
    const counts = Object.fromEntries(AGENT_EVENT_KINDS.map(kind => [kind, 0])) as Record<AgentEventKind, number>;
    const draftedAt = new Map<string, number>();
    let approveSumMs = 0;
    let approvePairs = 0;
    const collected = new Set<string>();
    for (const event of events) {
      counts[event.kind as AgentEventKind] += 1;
      if (!event.jobId) continue;
      if (event.kind === 'draft_created') draftedAt.set(event.jobId, event.createdAt.getTime());
      else if (event.kind === 'approved' && draftedAt.has(event.jobId)) {
        approveSumMs += event.createdAt.getTime() - draftedAt.get(event.jobId)!;
        approvePairs++;
      } else if (event.kind === 'artifact_served' && COLLECTED_CATEGORIES.includes(String(event.category))) collected.add(event.jobId);
    }
    return res.json({
      scope: globalScope ? 'global' : 'owner',
      days: STATS_DAYS,
      counts,
      collected: collected.size,
      avgApproveMinutes: approvePairs ? Math.round(approveSumMs / approvePairs / 60000) : null,
    });
  } catch (e) { respondError(res, e); }
}
