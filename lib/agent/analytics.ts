import { randomUUID } from 'crypto';
import prisma from '@/lib/server/prisma';
import { cloudflare, isWorkers } from '@/lib/server/cloudflare';
import { logAgentError } from './log';

/** Every event kind recorded for the external-agent job funnel. */
export const AGENT_EVENT_KINDS = ['draft_created', 'draft_replayed', 'draft_rejected', 'sample_ready', 'approved', 'completed', 'failed', 'expired', 'artifact_served'] as const;
export type AgentEventKind = typeof AGENT_EVENT_KINDS[number];

/** Events older than this are deleted by the existing cleanup sweeps. */
export const AGENT_EVENT_RETENTION_DAYS = 90;

/** Stable token for a rejected draft, from the AgentError status. */
export function rejectionCategory(status: number): string {
  if (status === 429) return 'capacity';
  if (status === 507) return 'storage';
  if (status === 409 || status === 410) return 'conflict';
  return 'validation';
}

export interface AgentEventFields { keyId?: string | null; jobId?: string | null; category?: string | null }

/**
 * Append-only funnel event. Never throws: analytics must not break a tool
 * call, an approval or a worker slice.
 */
export async function recordAgentEvent(ownerId: string, kind: AgentEventKind, fields: AgentEventFields = {}): Promise<void> {
  const { keyId = null, jobId = null, category = null } = fields;
  try {
    if (isWorkers) {
      await cloudflare().env.DB.prepare('INSERT INTO AgentJobEvent (id,ownerId,keyId,jobId,kind,category,createdAt) VALUES (?,?,?,?,?,?,?)')
        .bind(randomUUID(), ownerId, keyId, jobId, kind, category, new Date().toISOString()).run();
    } else {
      await prisma.agentJobEvent.create({ data: { id: randomUUID(), ownerId, keyId, jobId, kind, category } });
    }
  } catch (error) {
    logAgentError('Agent job event could not be recorded', error);
  }
}
