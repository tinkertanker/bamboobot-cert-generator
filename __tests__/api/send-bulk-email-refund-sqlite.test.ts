/** @jest-environment node */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import httpMocks from 'node-mocks-http';
import type { PrismaClient } from '@prisma/client';
import type { EmailParams } from '@/lib/email/types';

const mockSendEmail = jest.fn();

jest.mock('@/lib/auth/requireAuth', () => ({
  requireAuth: jest.fn(async () => ({ user: { id: 'u1' } })),
}));
jest.mock('@/lib/rate-limit', () => ({
  enforceRateLimit: jest.fn(async () => ({ allowed: true })),
}));
jest.mock('@/lib/storage/mark-generated', () => ({
  markGeneratedFileAsEmailed: jest.fn(async () => undefined),
}));
jest.mock('@/lib/email/provider-factory', () => ({
  getEmailProvider: jest.fn(() => ({
    name: 'ses',
    sendEmail: mockSendEmail,
    getRateLimit: () => ({ limit: 1000, remaining: 1000, reset: new Date(Date.now() + 60_000) }),
    isConfigured: () => true,
  })),
}));

async function waitForCondition(
  check: () => Promise<boolean>,
  describeState?: () => Promise<string>,
  timeoutMs = 3000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const detail = describeState ? ` (last state: ${await describeState()})` : '';
  throw new Error(`Timed out waiting for condition${detail}`);
}

describe('bulk email queue to SQLite quota refund seam', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bulk-email-refund-sqlite-'));
  const previousUrl = process.env.DATABASE_URL;
  let prisma: PrismaClient;
  let handler: typeof import('@/pages/api/send-bulk-email').default;
  let cleanupEmailQueueInterval: typeof import('@/pages/api/send-bulk-email').cleanupEmailQueueInterval;
  let createSignedGeneratedFileUrl: typeof import('@/lib/security/signed-generated-url').createSignedGeneratedFileUrl;

  beforeAll(async () => {
    process.env.DATABASE_URL = `file:${join(directory, 'test.db')}`;
    process.env.FILE_URL_SIGNING_SECRET = 'test-bulk-refund-secret';
    execFileSync('node_modules/.bin/prisma', ['db', 'push', '--skip-generate'], { env: process.env, stdio: 'pipe' });
    prisma = require('@/lib/server/prisma').default;
    ({ default: handler, cleanupEmailQueueInterval } = require('@/pages/api/send-bulk-email'));
    ({ createSignedGeneratedFileUrl } = require('@/lib/security/signed-generated-url'));
  }, 30000);

  beforeEach(async () => {
    jest.clearAllMocks();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    cleanupEmailQueueInterval?.();
    await prisma?.$disconnect();
    delete process.env.FILE_URL_SIGNING_SECRET;
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    rmSync(directory, { recursive: true, force: true });
  });

  function todayUtc() {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12, 0, 0));
  }

  async function seedPlusUser(dailyEmailCount: number, lifetimeEmailCount: number) {
    return prisma.user.create({
      data: {
        id: 'u1',
        email: 'trainer@example.test',
        tier: 'plus',
        tierSource: 'manual',
        dailyEmailCount,
        lifetimeEmailCount,
        dailyPdfCount: 0,
        lifetimePdfCount: 0,
        lastUsageReset: todayUtc(),
      },
    });
  }

  it('refunds only definitely-unsent provider rejections in SQLite and never refunds sent or ambiguous outcomes', async () => {
    await seedPlusUser(10, 25);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation();
    const logSpy = jest.spyOn(console, 'log').mockImplementation();

    mockSendEmail.mockImplementation(async (params: EmailParams) => {
      const recipients = Array.isArray(params.to) ? params.to : [params.to];
      if (recipients.includes('sent@example.com')) {
        return { success: true, messageId: 'msg-1' };
      }
      if (recipients.includes('rejected1@example.com')) {
        return { success: false, error: 'PROVIDER_REJECTED: invalid recipient' };
      }
      return { success: false, error: 'ETIMEDOUT: socket hang up' };
    });

    try {
      const sessionId = 'seam-mixed-outcomes';
      const post = httpMocks.createMocks({
        method: 'POST',
        body: {
          emails: [
            // Distinct recipient weights (1 sent, 2 rejected, 4 ambiguous) so only
            // refunding the rejected item produces +5 (15 daily / 30 lifetime).
            { to: 'sent@example.com', certificateUrl: createSignedGeneratedFileUrl('u_u1/sent.pdf') },
            {
              to: 'rejected1@example.com,rejected2@example.com',
              certificateUrl: createSignedGeneratedFileUrl('u_u1/rejected.pdf'),
            },
            {
              to: 'ambiguous1@example.com,ambiguous2@example.com,ambiguous3@example.com,ambiguous4@example.com',
              certificateUrl: createSignedGeneratedFileUrl('u_u1/ambiguous.pdf'),
            },
          ],
          config: { senderName: 'Trainer', subject: 'Certificate', message: 'Hello' },
          sessionId,
        },
      });
      await handler(post.req, post.res);
      expect(post.res.statusCode).toBe(200);

      // Poll real queue status until all 3 items reach a terminal state.
      await waitForCondition(async () => {
        const poll = httpMocks.createMocks({ method: 'GET', query: { sessionId } });
        await handler(poll.req, poll.res);
        return poll.res._getJSONData().status === 'completed';
      });

      // Wait for the microtask-flushed SQLite refund of the 2 rejected recipients (10+7-2=15, 25+7-2=30).
      await waitForCondition(
        async () => {
          const row = await prisma.user.findUniqueOrThrow({
            where: { id: 'u1' },
            select: { dailyEmailCount: true, lifetimeEmailCount: true },
          });
          return row.dailyEmailCount === 15 && row.lifetimeEmailCount === 30;
        },
        async () => JSON.stringify(await prisma.user.findUnique({
          where: { id: 'u1' },
          select: { dailyEmailCount: true, lifetimeEmailCount: true },
        }))
      );

      // Let any stray async callbacks settle, then re-verify ambiguous delivery was never refunded.
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(await prisma.user.findUniqueOrThrow({
        where: { id: 'u1' },
        select: { dailyEmailCount: true, lifetimeEmailCount: true },
      })).toEqual({ dailyEmailCount: 15, lifetimeEmailCount: 30 });
      expect(mockSendEmail).toHaveBeenCalledTimes(3);
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it('refunds all pending recipients in SQLite when a deferred queue is cancelled before dispatch', async () => {
    await seedPlusUser(5, 15);
    const sessionId = 'seam-cancel-deferred';

    const post = httpMocks.createMocks({
      method: 'POST',
      body: {
        emails: [
          { to: 'a@example.com', certificateUrl: createSignedGeneratedFileUrl('u_u1/a.pdf') },
          { to: 'b@example.com,c@example.com', certificateUrl: createSignedGeneratedFileUrl('u_u1/bc.pdf') },
        ],
        config: { senderName: 'Trainer', subject: 'Certificate', message: 'Hello' },
        sessionId,
        deferProcessing: true,
      },
    });
    await handler(post.req, post.res);
    expect(post.res.statusCode).toBe(200);

    // Reservation must be persisted in SQLite immediately upon enqueue.
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: 'u1' },
      select: { dailyEmailCount: true, lifetimeEmailCount: true },
    })).toEqual({ dailyEmailCount: 8, lifetimeEmailCount: 18 });

    const cancel = httpMocks.createMocks({
      method: 'PUT',
      body: { action: 'cancel', sessionId },
    });
    await handler(cancel.req, cancel.res);
    expect(cancel.res.statusCode).toBe(200);

    await waitForCondition(
      async () => {
        const row = await prisma.user.findUniqueOrThrow({
          where: { id: 'u1' },
          select: { dailyEmailCount: true, lifetimeEmailCount: true },
        });
        return row.dailyEmailCount === 5 && row.lifetimeEmailCount === 15;
      },
      async () => JSON.stringify(await prisma.user.findUnique({
        where: { id: 'u1' },
        select: { dailyEmailCount: true, lifetimeEmailCount: true },
      }))
    );

    expect(mockSendEmail).not.toHaveBeenCalled();
  });
});
