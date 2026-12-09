/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  assertPdfBuffer,
  getMaxPdfSourceBytes,
  loadTrustedPdf,
  PdfSourceError,
  resolveManagedLocalPdfPath,
  sanitizePdfFilename,
  validateTrustedRemotePdfUrl,
} from '@/lib/security/trusted-pdf-source';
import { createSignedGeneratedFileUrl } from '@/lib/security/signed-generated-url';

const originalEnv = process.env;
const originalFetch = global.fetch;

function mockResponse(
  body: Buffer,
  options: { status?: number; contentLength?: string } = {}
): Response {
  const status = options.status ?? 200;
  let consumed = false;

  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => name.toLowerCase() === 'content-length'
        ? options.contentLength ?? null
        : null,
    },
    body: {
      getReader: () => ({
        read: jest.fn(async () => {
          if (consumed) return { done: true, value: undefined };
          consumed = true;
          return { done: false, value: new Uint8Array(body) };
        }),
        cancel: jest.fn(async () => undefined),
        releaseLock: jest.fn(),
      }),
    },
  } as unknown as Response;
}

describe('trusted PDF source loading', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
      R2_PUBLIC_URL: 'https://certs.example.com',
      S3_BUCKET_NAME: 'certificate-bucket',
      S3_REGION: 'ap-southeast-1',
      NEXTAUTH_SECRET: 'test-signing-secret',
    };
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it('allows only the exact configured storage origin', () => {
    expect(validateTrustedRemotePdfUrl('https://certs.example.com/generated/a.pdf').origin)
      .toBe('https://certs.example.com');

    expect(() => validateTrustedRemotePdfUrl('https://certs.example.com.attacker.test/a.pdf'))
      .toThrow(PdfSourceError);
    expect(() => validateTrustedRemotePdfUrl('https://127.0.0.1/a.pdf?x=.r2.cloudflarestorage.com'))
      .toThrow(PdfSourceError);
  });

  it('honors a configured storage path prefix', () => {
    process.env.R2_PUBLIC_URL = 'https://certs.example.com/private-certs';

    expect(validateTrustedRemotePdfUrl(
      'https://certs.example.com/private-certs/generated/a.pdf'
    ).pathname).toBe('/private-certs/generated/a.pdf');
    expect(() => validateTrustedRemotePdfUrl(
      'https://certs.example.com/private-certs-attacker/a.pdf'
    )).toThrow(PdfSourceError);
  });

  it('rejects URL userinfo tricks before making a request', async () => {
    await expect(loadTrustedPdf(
      'https://account.r2.cloudflarestorage.com@127.0.0.1/internal.pdf'
    )).rejects.toMatchObject({ code: 'INVALID_SOURCE' });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('fetches an approved URL without following redirects', async () => {
    const pdf = Buffer.from('%PDF-1.4\ntrusted');
    (global.fetch as jest.Mock).mockResolvedValue(mockResponse(pdf));

    await expect(loadTrustedPdf('https://certs.example.com/generated/a.pdf'))
      .resolves.toMatchObject({ buffer: pdf, source: 'remote' });
    expect(global.fetch).toHaveBeenCalledWith(
      'https://certs.example.com/generated/a.pdf',
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) })
    );
  });

  it('rejects a declared response that exceeds the byte limit', async () => {
    const pdf = Buffer.from('%PDF-1.4\nlarge');
    (global.fetch as jest.Mock).mockResolvedValue(mockResponse(pdf, { contentLength: '1000' }));

    await expect(loadTrustedPdf('https://certs.example.com/generated/a.pdf', 32))
      .rejects.toMatchObject({ code: 'PDF_TOO_LARGE', statusCode: 413 });
  });

  it('enforces the byte limit even without Content-Length', async () => {
    const pdf = Buffer.from('%PDF-1.4\nthis response is too large');
    (global.fetch as jest.Mock).mockResolvedValue(mockResponse(pdf));

    await expect(loadTrustedPdf('https://certs.example.com/generated/a.pdf', 12))
      .rejects.toMatchObject({ code: 'PDF_TOO_LARGE', statusCode: 413 });
  });

  it('does not let a caller raise the configured byte ceiling', async () => {
    process.env.MAX_PDF_SOURCE_SIZE_BYTES = '12';
    const pdf = Buffer.from('%PDF-1.4\nthis response is too large');
    (global.fetch as jest.Mock).mockResolvedValue(mockResponse(pdf));

    await expect(loadTrustedPdf(
      'https://certs.example.com/generated/a.pdf',
      1024
    )).rejects.toMatchObject({ code: 'PDF_TOO_LARGE', statusCode: 413 });
  });

  it('rejects non-PDF content from an approved origin', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(mockResponse(Buffer.from('<html>not a pdf</html>')));

    await expect(loadTrustedPdf('https://certs.example.com/generated/a.pdf'))
      .rejects.toMatchObject({ code: 'INVALID_PDF', statusCode: 415 });
  });

  it('confines local sources to generated PDF paths', () => {
    const signedUrl = createSignedGeneratedFileUrl('session/cert.pdf');
    expect(resolveManagedLocalPdfPath(signedUrl)).toContain('storage/generated/session/cert.pdf');
    expect(() => resolveManagedLocalPdfPath('/generated/session/cert.pdf'))
      .toThrow(PdfSourceError);
    expect(() => resolveManagedLocalPdfPath('/generated/../../package.pdf'))
      .toThrow(PdfSourceError);
    expect(() => resolveManagedLocalPdfPath('/api/files/temp_images/u_1/cert.pdf'))
      .toThrow(PdfSourceError);

    const tamperedUrl = signedUrl.replace('session%2Fcert.pdf', 'session%2Fother.pdf');
    expect(() => resolveManagedLocalPdfPath(tamperedUrl)).toThrow(PdfSourceError);
  });

  it('rejects local symlinks that resolve outside generated storage', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-trusted-storage-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-trusted-outside-'));
    process.env.LOCAL_STORAGE_DIR = storageDir;
    try {
      const generatedDir = path.join(storageDir, 'generated');
      fs.mkdirSync(generatedDir, { recursive: true });
      const outsideFile = path.join(outsideDir, 'outside.pdf');
      fs.writeFileSync(outsideFile, '%PDF-1.4\noutside');
      fs.symlinkSync(outsideFile, path.join(generatedDir, 'link.pdf'));
      const readFile = jest.spyOn(fs, 'readFileSync');

      await expect(loadTrustedPdf(createSignedGeneratedFileUrl('link.pdf')))
        .rejects.toMatchObject({ code: 'INVALID_SOURCE', statusCode: 403 });
      expect(readFile).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(storageDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('reads a real local PDF only after confinement and size checks', async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-trusted-storage-'));
    process.env.LOCAL_STORAGE_DIR = storageDir;
    try {
      const sessionDir = path.join(storageDir, 'generated', 'session');
      fs.mkdirSync(sessionDir, { recursive: true });
      const pdf = Buffer.from('%PDF-1.4\nlocal');
      fs.writeFileSync(path.join(sessionDir, 'certificate.pdf'), pdf);

      await expect(loadTrustedPdf(createSignedGeneratedFileUrl('session/certificate.pdf')))
        .resolves.toEqual({ buffer: pdf, source: 'local' });
      await expect(loadTrustedPdf(createSignedGeneratedFileUrl('session/certificate.pdf'), 4))
        .rejects.toMatchObject({ code: 'PDF_TOO_LARGE', statusCode: 413 });
    } finally {
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it('falls back to the default size limit when the env value has trailing garbage', () => {
    // Regression: parseInt('10MB') used to truncate to a 10-byte ceiling,
    // silently breaking every PDF load.
    process.env.MAX_PDF_SOURCE_SIZE_BYTES = '10MB';
    expect(getMaxPdfSourceBytes()).toBe(25 * 1024 * 1024);
    process.env.MAX_PDF_SOURCE_SIZE_BYTES = '12';
    expect(getMaxPdfSourceBytes()).toBe(12);
    for (const bad of ['-1', '0', 'NaN', '1.5', '']) {
      process.env.MAX_PDF_SOURCE_SIZE_BYTES = bad;
      expect(getMaxPdfSourceBytes()).toBe(25 * 1024 * 1024);
    }
  });

  it('accepts a PDF header anywhere within the first 1024 bytes and nowhere later', () => {
    // Pins the documented header window (the PDF spec allows leading junk).
    expect(() => assertPdfBuffer(
      Buffer.concat([Buffer.alloc(1019, 0x20), Buffer.from('%PDF-1.4')])
    )).not.toThrow();
    expect(() => assertPdfBuffer(
      Buffer.concat([Buffer.alloc(1020, 0x20), Buffer.from('%PDF-1.4')])
    )).toThrow(PdfSourceError);
    expect(() => assertPdfBuffer(Buffer.alloc(0))).toThrow(PdfSourceError);
  });

  it('rejects oversized source URLs before parsing or fetching', async () => {
    const longUrl = `https://certs.example.com/${'a'.repeat(8_192)}.pdf`;
    await expect(loadTrustedPdf(longUrl))
      .rejects.toMatchObject({ code: 'INVALID_SOURCE', statusCode: 400 });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('rejects http sources and drops http-configured bases in production', async () => {
    Object.defineProperty(process.env, 'NODE_ENV', { configurable: true, value: 'production' });
    process.env.R2_PUBLIC_URL = 'http://certs.example.com';

    expect(() => validateTrustedRemotePdfUrl('http://certs.example.com/generated/a.pdf'))
      .toThrow(PdfSourceError);
    expect(() => validateTrustedRemotePdfUrl('https://certs.example.com/generated/a.pdf'))
      .toThrow(PdfSourceError);
  });

  it('rejects incomplete or empty signed local sources without touching disk', async () => {
    await expect(loadTrustedPdf('/api/files/download?path=session%2Fcert.pdf&expires=1'))
      .rejects.toMatchObject({ code: 'INVALID_SOURCE', statusCode: 400 });
    await expect(loadTrustedPdf('')).rejects.toMatchObject({ code: 'INVALID_SOURCE' });
    await expect(loadTrustedPdf(123 as unknown as string))
      .rejects.toMatchObject({ code: 'INVALID_SOURCE' });
    await expect(loadTrustedPdf('https://certs.example.com/generated/a.pdf', Number.NaN))
      .rejects.toMatchObject({ code: 'INVALID_SOURCE', statusCode: 500 });
  });

  it('sanitizes download and archive filenames', () => {
    expect(sanitizePdfFilename('../../evil\r\nname".pdf')).toBe('evil__name_.pdf');
    expect(sanitizePdfFilename('certificate')).toBe('certificate.pdf');
    expect(sanitizePdfFilename(`${'a'.repeat(300)}.pdf`)).toMatch(/^a{176}\.pdf$/);
    expect(sanitizePdfFilename(undefined)).toBe('download.pdf');
    expect(sanitizePdfFilename(42)).toBe('download.pdf');
    expect(sanitizePdfFilename('...')).toBe('download.pdf');
    expect(sanitizePdfFilename(null, '../fall\r\nback.pdf')).toBe('fall__back.pdf');
  });
});
