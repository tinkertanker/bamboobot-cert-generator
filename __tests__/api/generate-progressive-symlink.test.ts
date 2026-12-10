/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PDFDocument } from 'pdf-lib';
import httpMocks from 'node-mocks-http';

jest.mock('@/lib/auth/requireAuth', () => ({ requireAuth: jest.fn(async () => ({ user: { id: 'u1' } })) }));
jest.mock('@/lib/rate-limit', () => ({ enforceRateLimit: jest.fn(() => ({ allowed: true })) }));
jest.mock('@/lib/server/tiers', () => ({ reservePdfUsage: jest.fn(async () => true) }));
jest.mock('@/lib/storage-config', () => ({
  __esModule: true,
  default: { isR2Enabled: false, isS3Enabled: false, getFileUrl: jest.fn((p: string) => `/api/files/${p}`) },
}));
jest.mock('@/lib/r2-client', () => ({ uploadToR2: jest.fn() }));
jest.mock('@/lib/s3-client', () => ({ uploadToS3: jest.fn() }));

import handler from '@/pages/api/generate-progressive';
import { PdfSessionManager } from '@/lib/pdf/session-manager';

async function waitForTerminalProgress(sessionId: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let lastProgress: Record<string, unknown> | undefined;
  while (Date.now() < deadline) {
    const req = httpMocks.createRequest({ method: 'GET', query: { sessionId } });
    const res = httpMocks.createResponse();
    await handler(req as never, res as never);
    lastProgress = res._getJSONData();
    if (lastProgress?.status === 'completed' || lastProgress?.status === 'failed') {
      return lastProgress;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for progressive session; last progress: ${JSON.stringify(lastProgress)}`);
}

describe('/api/generate-progressive realpath symlink confinement', () => {
  let storageDir: string;
  let outsideDir: string;

  beforeEach(() => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-prog-symlink-'));
    outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-prog-outside-'));
    process.env.LOCAL_STORAGE_DIR = storageDir;
    fs.mkdirSync(path.join(storageDir, 'temp_images', 'u_u1'), { recursive: true });
    const manager = PdfSessionManager.getInstance();
    for (const id of manager.getActiveSessions()) manager.removeSession(id);
  });

  afterEach(() => {
    delete process.env.LOCAL_STORAGE_DIR;
    const manager = PdfSessionManager.getInstance();
    for (const id of manager.getActiveSessions()) manager.removeSession(id);
    fs.rmSync(storageDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  afterAll(() => {
    PdfSessionManager.getInstance().destroy();
  });

  it('rejects a symlinked template pointing outside storage without generating any PDF', async () => {
    const outsidePdf = await PDFDocument.create();
    outsidePdf.addPage([400, 300]);
    const outsidePath = path.join(outsideDir, 'secret.pdf');
    fs.writeFileSync(outsidePath, await outsidePdf.save());
    fs.symlinkSync(outsidePath, path.join(storageDir, 'temp_images', 'u_u1', 'escape.pdf'));

    const postReq = httpMocks.createRequest({
      method: 'POST',
      body: {
        templateFilename: 'u_u1/escape.pdf',
        data: [{ name: { text: 'Ada' } }],
        positions: { name: { x: 0.5, y: 0.5 } },
        uiContainerDimensions: { width: 800, height: 600 },
      },
    });
    const postRes = httpMocks.createResponse();
    await handler(postReq as never, postRes as never);
    expect(postRes.statusCode).toBe(200);
    const { sessionId } = postRes._getJSONData();

    const progress = await waitForTerminalProgress(sessionId);
    expect(progress).toMatchObject({
      processed: 0,
      failed: 1,
    });
    const errors = (progress.errors as Array<{ error?: string }>) ?? [];
    expect(errors.some(e => e.error?.includes('Template does not belong to the current user'))).toBe(true);

    const generatedUserDir = path.join(storageDir, 'generated', 'u_u1');
    const generatedFiles = fs.existsSync(generatedUserDir)
      ? fs.readdirSync(generatedUserDir, { recursive: true })
      : [];
    expect(generatedFiles.filter(f => String(f).endsWith('.pdf'))).toHaveLength(0);
  });
});
