/** @jest-environment node */
import { readFileSync } from 'fs';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import prisma from '@/lib/server/prisma';
import { createWorkerDraft, approveWorkerJob, processWorkerCertificateJobs, expireWorkerJob, cleanupWorkerCertificateJobs, type WorkerCheckpoint } from '@/lib/agent/worker-jobs';
import { digest } from '@/lib/agent/render';
import type { Snapshot, Manifest } from '@/lib/agent/jobs';

let context: any;
jest.mock('@/lib/server/cloudflare', () => ({ cloudflare: () => context, isWorkers: true }));

describe('certificate contract with real D1 and R2', () => {
  let mf: any;
  let db: any;
  let bucket: any;
  const payload = (count = 4) => ({ label: 'Asymmetric recipients',
    rows: Array.from({ length: count }, (_, i) => ({ id: `row-${i}`, fields: { name: ['Ada Lovelace', 'Grace Murray Hopper', 'Alan Turing', 'Katherine Johnson'][i % 4] } })),
    positions: { name: { x: 50, y: 46, width: 70, fontSize: 32, alignment: 'center', fontFamily: 'Poppins' } },
  });
  beforeAll(async () => {
    process.env.AGENT_CERTIFICATES_ENABLED = 'true';
    const { Miniflare } = require('miniflare');
    mf = new Miniflare({ workers: [{ config: {
      name: 'certificate-contract', compatibilityDate: '2026-10-19',
      manifest: { mainModule: 'index.js', modules: { 'index.js': {
        type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }',
      } } },
      env: { DB: { type: 'd1', id: 'certificate-contract' }, FILES: { type: 'r2', name: 'certificate-contract' } },
    }, dev: { unsafeRegisterWorker: false } }] });
    db = await mf.getD1Database('DB', 'certificate-contract');
    bucket = await mf.getR2Bucket('FILES', 'certificate-contract');
    context = { env: { DB: db, FILES: bucket, ASSETS: {
      fetch: async (request: Request) => new Response(new URL(request.url).pathname === '/agent-renderer-version.json'
        ? JSON.stringify('a'.repeat(64)) : readFileSync(`public${new URL(request.url).pathname}`)),
    } } };
    for (const file of ['0001_initial.sql', '0005_maintenance.sql', '0006_agent_certificates.sql', '0008_agent_job_events.sql']) {
      let statement = '';
      for (const line of readFileSync(`prisma/d1-migrations/${file}`, 'utf8').split('\n')) {
        if (!line.trim() || line.trim().startsWith('--')) continue;
        statement += `${line}\n`;
        if (statement.trim().startsWith('CREATE TRIGGER') ? line.trim() === 'END;' : line.trim().endsWith(';')) {
          await db.prepare(statement).run(); statement = '';
        }
      }
    }
    await db.prepare(`INSERT INTO User(id,tier,lastUsageReset) VALUES ('owner','free',?)`).bind(new Date().toISOString()).run();
  }, 30000);
  afterAll(async () => { await prisma.$disconnect(); await mf?.dispose(); });
  beforeEach(async () => {
    await db.prepare('DELETE FROM CertificateJob').run();
    await db.prepare('DELETE FROM AgentJobEvent').run();
    await db.prepare('UPDATE User SET dailyPdfCount=0,lifetimePdfCount=0').run();
  });
  const job = (id: string) => prisma.certificateJob.findUniqueOrThrow({ where: { id } });
  async function prepare(id: string) {
    for (let i = 0; i < 20 && (await job(id)).status === 'preparing'; i++) await processWorkerCertificateJobs(0);
    expect((await job(id)).status).toBe('awaiting_approval');
  }

  it('checkpoints every row, charges concurrent approval once, and publishes identical PDFs and ZIP entries', async () => {
    const { job: draft } = await createWorkerDraft('owner', payload(), 'exact-bytes');
    expect(draft.status).toBe('preparing');
    await Promise.all([processWorkerCertificateJobs(0), processWorkerCertificateJobs(0)]);
    expect((await job(draft.id)).progress).toBeGreaterThan(0);
    expect((await job(draft.id)).approvedAt).toBeNull();
    await prepare(draft.id);
    const ready = await job(draft.id);
    const state = ready.checkpoint as unknown as WorkerCheckpoint;
    const input = ready.input as unknown as Snapshot;
    expect(input.samples).toEqual([0, 1, 3]);
    expect((await PDFDocument.load(await (await bucket.get(state.sampleKey)).arrayBuffer())).getPageCount()).toBe(3);
    await Promise.all([approveWorkerJob('owner', draft.id, draft.inputHash), approveWorkerJob('owner', draft.id, draft.inputHash)]);
    expect(await db.prepare('SELECT dailyPdfCount,lifetimePdfCount FROM User').first()).toEqual({ dailyPdfCount: 1, lifetimePdfCount: 1 });
    await processWorkerCertificateJobs();
    const complete = await job(draft.id);
    expect(complete.status).toBe('completed');
    const manifest = complete.manifest as unknown as Manifest;
    const zipBytes = Buffer.from(await (await bucket.get(manifest.zip.objectKey)).arrayBuffer());
    expect(digest(zipBytes)).toBe(manifest.zip.sha256);
    const zip = await JSZip.loadAsync(zipBytes);
    expect(Object.keys(zip.files).sort()).toEqual([...input.filenames, 'manifest.json'].sort());
    for (let i = 0; i < manifest.files.length; i++) {
      const file = manifest.files[i];
      const output = Buffer.from(await (await bucket.get(file.objectKey)).arrayBuffer());
      expect((await PDFDocument.load(output)).getPageCount()).toBe(1);
      expect(digest(output)).toBe(file.sha256);
      expect(await zip.file(file.filename)!.async('nodebuffer')).toEqual(output);
      if (input.samples.includes(i)) expect(digest(output)).toBe(input.sampleHashes[input.samples.indexOf(i)]);
    }
  }, 30000);

  it('does not queue or partially charge an approval beyond quota, and still replays a prior approval', async () => {
    const { job: draft } = await createWorkerDraft('owner', payload(1), 'quota-boundary');
    await prepare(draft.id);
    await db.prepare('UPDATE User SET dailyPdfCount=10,lifetimePdfCount=20').run();
    await expect(approveWorkerJob('owner', draft.id, draft.inputHash)).rejects.toMatchObject({ status: 403 });
    expect((await job(draft.id)).status).toBe('awaiting_approval');
    expect(await db.prepare('SELECT dailyPdfCount,lifetimePdfCount FROM User').first()).toEqual({ dailyPdfCount: 10, lifetimePdfCount: 20 });
    await db.prepare('UPDATE User SET dailyPdfCount=9').run();
    await approveWorkerJob('owner', draft.id, draft.inputHash);
    await approveWorkerJob('owner', draft.id, draft.inputHash);
    expect(await db.prepare('SELECT dailyPdfCount,lifetimePdfCount FROM User').first()).toEqual({ dailyPdfCount: 10, lifetimePdfCount: 21 });
  });

  it('fails closed when a nonsample object is missing instead of publishing a skip-failed ZIP', async () => {
    const { job: draft } = await createWorkerDraft('owner', payload(), 'missing-object');
    await prepare(draft.id);
    const ready = await job(draft.id);
    await bucket.delete((ready.checkpoint as unknown as WorkerCheckpoint).files[2].objectKey);
    await approveWorkerJob('owner', draft.id, draft.inputHash);
    await processWorkerCertificateJobs();
    const failed = await job(draft.id);
    expect(failed.status).toBe('failed');
    expect(failed.manifest).toBeNull();
    expect(failed.error).toMatch(/missing or changed/);
  }, 15000);

  it('recovers an interrupted lease without browser requests and rejects expired approvals', async () => {
    const { job: draft } = await createWorkerDraft('owner', payload(), 'crash-recovery');
    await processWorkerCertificateJobs(0);
    const before = (await job(draft.id)).progress;
    await db.prepare(`UPDATE CertificateJob SET attemptToken='killed-worker',leaseUntil='2000-01-01T00:00:00Z' WHERE id=?`).bind(draft.id).run();
    await processWorkerCertificateJobs(0);
    expect((await job(draft.id)).progress).toBeGreaterThan(before);
    expect((await job(draft.id)).attempts).toBe(1);
    await prepare(draft.id);
    await db.prepare(`UPDATE CertificateJob SET expiresAt='2000-01-01T00:00:00Z' WHERE id=?`).bind(draft.id).run();
    await expect(approveWorkerJob('owner', draft.id, draft.inputHash)).rejects.toMatchObject({ status: 410 });
    expect(await db.prepare('SELECT dailyPdfCount FROM User').first()).toEqual({ dailyPdfCount: 0 });
  });

  it('stops after three interrupted executions without rendering another batch slice', async () => {
    const { job: draft } = await createWorkerDraft('owner', payload(4), 'exhausted');
    await db.prepare(`UPDATE CertificateJob SET attempts=2,attemptToken='third-interrupted-worker',leaseUntil='2000-01-01T00:00:00Z' WHERE id=?`).bind(draft.id).run();
    await processWorkerCertificateJobs(0);
    const exhausted = await job(draft.id);
    expect(exhausted.status).toBe('failed');
    expect(exhausted.attempts).toBe(3);
    expect(exhausted.progress).toBe(0);
    expect(exhausted.manifest).toBeNull();
    expect(await db.prepare('SELECT kind,category FROM AgentJobEvent WHERE jobId=?').bind(draft.id).first()).toEqual({ kind: 'failed', category: 'budget' });
  });

  it('records cron funnel events exactly once per transition without key attribution', async () => {
    const { job: draft } = await createWorkerDraft('owner', payload(), 'funnel-events');
    await prepare(draft.id);
    await approveWorkerJob('owner', draft.id, draft.inputHash);
    await approveWorkerJob('owner', draft.id, draft.inputHash); // Approval replay must not re-record.
    await processWorkerCertificateJobs();
    await expireWorkerJob('owner', draft.id);
    const rows = ((await db.prepare('SELECT kind,category,keyId,jobId FROM AgentJobEvent ORDER BY createdAt').all()).results as Array<{ kind: string; category: string | null; keyId: string | null; jobId: string | null }>);
    const counts = rows.reduce((acc, row) => ({ ...acc, [row.kind]: (acc[row.kind] ?? 0) + 1 }), {} as Record<string, number>);
    expect(counts).toEqual({ sample_ready: 1, approved: 1, completed: 1, expired: 1 });
    expect(rows.every(row => row.keyId === null && row.jobId === draft.id)).toBe(true);
    expect(rows.find(row => row.kind === 'expired')?.category).toBe('completed');
  });

  it('releases unused reservations so tiny completed and exhausted jobs cannot block another owner', async () => {
    await db.prepare(`INSERT OR IGNORE INTO User(id,tier,lastUsageReset) VALUES ('other-owner','free',?)`).bind(new Date().toISOString()).run();
    const input = payload(1);
    input.positions.name.fontFamily = 'Helvetica';
    // Each draft reserves 660 MiB against a 2 GiB pool, so three leaked
    // reservations of either kind would block the other owner's draft.
    for (let i = 0; i < 3; i++) {
      const { job: draft } = await createWorkerDraft('owner', input, `tiny-complete-${i}`);
      await prepare(draft.id);
      await approveWorkerJob('owner', draft.id, draft.inputHash);
      await processWorkerCertificateJobs();
      expect((await job(draft.id)).status).toBe('completed');
    }
    for (let i = 0; i < 3; i++) {
      const { job: draft } = await createWorkerDraft('owner', input, `tiny-exhausted-${i}`);
      await db.prepare(`UPDATE CertificateJob SET attempts=2,attemptToken='interrupted',leaseUntil='2000-01-01T00:00:00Z' WHERE id=?`).bind(draft.id).run();
      await processWorkerCertificateJobs(0);
      expect((await job(draft.id)).status).toBe('failed');
    }
    expect((await createWorkerDraft('other-owner', input, 'other-owner-draft')).job.status).toBe('preparing');
  }, 30000);

  it('reserves capacity atomically, replays input keys, and revokes access immediately on delete', async () => {
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => createWorkerDraft('owner', payload(1), `admission-${i}`)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(3);
    const first = (results.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof createWorkerDraft>>>).value.job;
    expect((await createWorkerDraft('owner', payload(1), first.idempotencyKey)).created).toBe(false);
    await expect(createWorkerDraft('owner', payload(2), first.idempotencyKey)).rejects.toMatchObject({ status: 409 });
    await expireWorkerJob('owner', first.id);
    await expect(createWorkerDraft('owner', payload(1), first.idempotencyKey)).rejects.toMatchObject({ status: 409 });
    expect((await job(first.id)).input).toEqual({});
  });

  it('expires stale objects but keeps every key a live job references or a live attempt owns', async () => {
    // Earlier tests' objects would otherwise push these keys past one 50-object page.
    for (let page = await bucket.list({ prefix: 'agent/' }); page.objects.length; page = await bucket.list({ prefix: 'agent/' })) {
      await bucket.delete(page.objects.map((o: { key: string }) => o.key));
    }
    await db.prepare('DELETE FROM MaintenanceCursor').run();
    const { job: draft } = await createWorkerDraft('owner', payload(2), 'cleanup-live');
    await prepare(draft.id);
    await approveWorkerJob('owner', draft.id, draft.inputHash);
    await processWorkerCertificateJobs();
    const { job: stale } = await createWorkerDraft('owner', payload(1), 'cleanup-expired');
    await db.prepare(`UPDATE CertificateJob SET expiresAt='2000-01-01T00:00:00Z' WHERE id=?`).bind(stale.id).run();
    await db.prepare(`UPDATE CertificateJob SET attemptToken='live-attempt' WHERE id=?`).bind(draft.id).run();
    const complete = await job(draft.id);
    expect(complete.status).toBe('completed');
    const state = complete.checkpoint as unknown as WorkerCheckpoint;
    const manifest = complete.manifest as unknown as Manifest;
    const referenced = [state.requestKey, state.templateKey, state.sampleKey, manifest.zip.objectKey, ...state.files.map(f => f.objectKey)]
      .filter((key): key is string => !!key);
    const extras = { stray: `agent/${draft.id}/superseded/0001.pdf`, attempt: `agent/${draft.id}/live-attempt/0001.pdf`,
      expired: `agent/${stale.id}/stale/0001.pdf`, orphan: 'agent/no-such-job/recent.pdf' };
    for (const key of Object.values(extras)) await bucket.put(key, 'x');
    // Objects are past the in-flight lease window but younger than the orphan grace period.
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000);
    try { await cleanupWorkerCertificateJobs(); } finally { jest.restoreAllMocks(); }
    const present = new Set(((await bucket.list({ prefix: 'agent/' })).objects as Array<{ key: string }>).map(o => o.key));
    for (const key of [...referenced, extras.attempt, extras.orphan]) expect(present).toContain(key);
    for (const key of [extras.stray, extras.expired]) expect(present).not.toContain(key);
    expect([...present].filter(key => key.startsWith(`agent/${stale.id}/`))).toEqual([]);
    expect((await job(stale.id))).toMatchObject({ status: 'expired', input: {}, storageBytes: 0 });
  }, 30000);
});
