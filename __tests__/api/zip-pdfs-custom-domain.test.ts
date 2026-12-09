/** @jest-environment node */
import { EventEmitter } from 'events';
import JSZip from 'jszip';
import { createMocks } from 'node-mocks-http';
import handler from '@/pages/api/zip-pdfs';
import { silenceConsole } from '../helpers/silence-console';

jest.mock('@/pages/api/auth/[...nextauth]', () => ({
  __esModule: true,
  authOptions: {},
  default: jest.fn(),
}));

jest.mock('@/lib/auth/requireAuth', () => ({
  requireAuth: jest.fn(async () => ({ user: { id: 'u1' } })),
}));

jest.mock('@/lib/rate-limit', () => ({
  buildKey: jest.fn(() => 'zip:custom-domain'),
  rateLimit: jest.fn(() => ({
    allowed: true,
    limit: 5,
    remaining: 4,
    resetAt: Date.now() + 60_000,
  })),
}));

const originalEnv = process.env;
const originalFetch = global.fetch;

function pdfResponse(pdf: Buffer): Response {
  let consumed = false;
  return {
    ok: true,
    status: 200,
    headers: { get: () => String(pdf.length) },
    body: {
      getReader: () => ({
        read: jest.fn(async () => {
          if (consumed) return { done: true, value: undefined };
          consumed = true;
          return { done: false, value: new Uint8Array(pdf) };
        }),
        cancel: jest.fn(async () => undefined),
        releaseLock: jest.fn(),
      }),
    },
  } as unknown as Response;
}

async function runZipRequest(files: Array<{ url: string; filename: string }>) {
  const { req, res } = createMocks(
    { method: 'POST', body: { files } },
    { eventEmitter: EventEmitter }
  );
  const finished = new Promise<void>((resolve) => {
    if (res.writableEnded) resolve();
    else res.once('end', resolve);
  });
  await handler(req, res);
  await finished;
  const zip = await JSZip.loadAsync(res._getBuffer());
  return { res, zip };
}

describe('/api/zip-pdfs trusted remote storage integration', () => {
  silenceConsole();

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
      R2_PUBLIC_URL: 'https://certs.example.com',
    };
    global.fetch = jest.fn();
  });

  afterEach(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it('fetches an exact custom-domain URL and streams a valid ZIP with sanitized entry names', async () => {
    const pdf = Buffer.from('%PDF-1.4\ncustom domain');
    (global.fetch as jest.Mock).mockResolvedValue(pdfResponse(pdf));
    const url = 'https://certs.example.com/generated/a.pdf';

    const { res, zip } = await runZipRequest([
      { url, filename: '../../custom\r\n.pdf' },
    ]);

    expect(global.fetch).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ redirect: 'error', signal: expect.anything() })
    );
    expect(res._getStatusCode()).toBe(200);
    expect(res.getHeader('Content-Type')).toBe('application/zip');
    expect(res.getHeader('Cache-Control')).toBe('private, no-store');
    expect(Object.keys(zip.files)).toEqual(['custom__.pdf']);
    const entry = zip.file('custom__.pdf') as JSZip.JSZipObject & { unsafeOriginalName?: string };
    expect(entry.unsafeOriginalName).toBe('custom__.pdf');
    expect(await entry.async('nodebuffer')).toEqual(pdf);
  });

  it('supports signed URLs on the configured R2 endpoint', async () => {
    const pdf = Buffer.from('%PDF-1.4\nsigned');
    (global.fetch as jest.Mock).mockResolvedValue(pdfResponse(pdf));
    const url = 'https://account.r2.cloudflarestorage.com/bucket/generated/a.pdf?X-Amz-Signature=test';

    const { res, zip } = await runZipRequest([{ url, filename: 'signed.pdf' }]);

    expect(res._getStatusCode()).toBe(200);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(Object.keys(zip.files)).toEqual(['signed.pdf']);
    expect(await zip.file('signed.pdf')!.async('nodebuffer')).toEqual(pdf);
  });

  it('rejects hostname-prefix tricks without making a request and returns an empty ZIP', async () => {
    const { res, zip } = await runZipRequest([{
      url: 'https://certs.example.com.attacker.test/internal.pdf',
      filename: 'bad.pdf',
    }]);

    expect(res._getStatusCode()).toBe(200);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(Object.keys(zip.files)).toEqual([]);
  });
});
