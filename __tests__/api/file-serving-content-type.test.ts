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

  it.each([
    ['temp_images', handlerTemp, 'escape.png', 'secret.png'],
    ['generated', handlerGen, 'escape.pdf', 'secret.pdf'],
  ])('%s rejects symlinks pointing outside storage', async (route, handler, linkName, outsideName) => {
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-outside-'));
    try {
      const outsideFile = path.join(outsideDir, outsideName);
      fs.writeFileSync(outsideFile, 'top-secret-bytes');
      fs.symlinkSync(outsideFile, path.join(storageDir, route, 'u_u1', linkName));

      const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', linkName] } });
      const res = httpMocks.createResponse();
      await handler(req as never, res as never);
      expect(res.statusCode).toBe(403);
      expect(String(res._getData())).not.toContain('top-secret-bytes');
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['temp_images', handlerTemp, 'stolen.png'],
    ['generated', handlerGen, 'stolen.pdf'],
  ])('%s rejects symlinks pointing into another user namespace', async (route, handler, filename) => {
    const otherDir = path.join(storageDir, route, 'u_other');
    fs.mkdirSync(otherDir, { recursive: true });
    const otherFile = path.join(otherDir, filename);
    fs.writeFileSync(otherFile, 'other-user-secret');
    fs.symlinkSync(otherFile, path.join(storageDir, route, 'u_u1', filename));

    const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', filename] } });
    const res = httpMocks.createResponse();
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(403);
    expect(String(res._getData())).not.toContain('other-user-secret');
  });

  it.each([
    ['temp_images', handlerTemp, 'cert.png'],
    ['generated', handlerGen, 'cert.pdf'],
  ])('%s rejects a symlinked user directory pointing at another user', async (route, handler, filename) => {
    const otherDir = path.join(storageDir, route, 'u_other');
    fs.mkdirSync(otherDir, { recursive: true });
    fs.writeFileSync(path.join(otherDir, filename), 'other-dir-secret');
    const userDir = path.join(storageDir, route, 'u_u1');
    fs.rmSync(userDir, { recursive: true, force: true });
    fs.symlinkSync(otherDir, userDir);

    const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', filename] } });
    const res = httpMocks.createResponse();
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(403);
    expect(String(res._getData())).not.toContain('other-dir-secret');
  });

  it.each([
    ['temp_images', handlerTemp, 'dir.png'],
    ['generated', handlerGen, 'dir.pdf'],
  ])('%s returns 404 when the requested path is a directory', async (route, handler, dirName) => {
    fs.mkdirSync(path.join(storageDir, route, 'u_u1', dirName));
    const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', dirName] } });
    const res = httpMocks.createResponse();
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(404);
  });

  it.each([
    ['temp_images', handlerTemp, 'cert.png', Buffer.from([0x89, 0x50, 0x4e, 0x47])],
    ['generated', handlerGen, 'cert.pdf', Buffer.from('%PDF-1.4\nsymlink-root')],
  ])('%s serves files when LOCAL_STORAGE_DIR itself is a symlink', async (route, handler, filename, payload) => {
    fs.writeFileSync(path.join(storageDir, route, 'u_u1', filename), payload);
    const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-storage-link-'));
    try {
      const storageLink = path.join(linkParent, 'storage');
      fs.symlinkSync(storageDir, storageLink);
      process.env.LOCAL_STORAGE_DIR = storageLink;

      const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', filename] } });
      const res = httpMocks.createResponse();
      await handler(req as never, res as never);
      expect(res.statusCode).toBe(200);
      expect(res._getData()).toEqual(payload);
    } finally {
      process.env.LOCAL_STORAGE_DIR = storageDir;
      fs.rmSync(linkParent, { recursive: true, force: true });
    }
  });
});
