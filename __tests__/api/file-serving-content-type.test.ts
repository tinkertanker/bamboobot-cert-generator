/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('@/lib/auth/requireAuth', () => ({ requireAuth: jest.fn(async () => ({ user: { id: 'u1' } })) }));
jest.mock('@/lib/storage-config', () => ({
  __esModule: true,
  default: { isR2Enabled: false, isS3Enabled: false },
}));
jest.mock('@/lib/r2-client', () => ({ getPublicUrl: jest.fn() }));
jest.mock('@/lib/s3-client', () => ({ getS3SignedUrl: jest.fn() }));

import httpMocks from 'node-mocks-http';
import handlerTemp from '@/pages/api/files/temp_images/[...path]';
import handlerGen from '@/pages/api/files/generated/[...path]';

describe('private file serving content types', () => {
  let storageDir: string;

  beforeEach(() => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-content-type-'));
    process.env.LOCAL_STORAGE_DIR = storageDir;
    fs.mkdirSync(path.join(storageDir, 'temp_images', 'u_u1'), { recursive: true });
    fs.mkdirSync(path.join(storageDir, 'generated', 'u_u1'), { recursive: true });
  });

  afterEach(() => {
    delete process.env.LOCAL_STORAGE_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
  });

  it.each([
    ['temp_images', handlerTemp, 'evil.html'],
    ['temp_images', handlerTemp, 'evil.svg'],
    ['temp_images', handlerTemp, 'noextension'],
    ['generated', handlerGen, 'evil.html'],
    ['generated', handlerGen, 'evil.svg'],
  ])('%s refuses to serve %s even when present on disk', async (route, handler, filename) => {
    fs.writeFileSync(path.join(storageDir, route, 'u_u1', filename), '<script>alert(1)</script>');
    const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', filename] } });
    const res = httpMocks.createResponse();
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(404);
    expect(res._getData()).not.toContain('<script>');
  });

  it.each([
    ['temp_images', handlerTemp, 'cert.png', 'image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47])],
    ['temp_images', handlerTemp, 'cert.JPG', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ['temp_images', handlerTemp, 'cert.pdf', 'application/pdf', Buffer.from('%PDF-1.4\ntemp')],
    ['generated', handlerGen, 'certificates_1.pdf', 'application/pdf', Buffer.from('%PDF-1.4\ngenerated')],
  ])('%s serves %s as %s with nosniff', async (route, handler, filename, type, payload) => {
    fs.writeFileSync(path.join(storageDir, route, 'u_u1', filename), payload);
    const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', filename] } });
    const res = httpMocks.createResponse();
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(res.getHeader('Content-Type')).toBe(type);
    expect(res.getHeader('X-Content-Type-Options')).toBe('nosniff');
    expect(res.getHeader('Cache-Control')).toBe('private, no-store');
    expect(res._getData()).toEqual(payload);
  });

  it('rejects null bytes in path segments', async () => {
    const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', 'a\0.png'] } });
    const res = httpMocks.createResponse();
    await handlerTemp(req as never, res as never);
    expect(res.statusCode).toBe(403);
  });
});
