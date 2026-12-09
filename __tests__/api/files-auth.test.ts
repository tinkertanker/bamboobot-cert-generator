/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('@/pages/api/auth/[...nextauth]', () => ({ __esModule: true, authOptions: {}, default: jest.fn() }));
jest.mock('@/lib/auth/requireAuth', () => ({ requireAuth: jest.fn(async () => ({ user: { id: 'u1' } })) }));
jest.mock('@/lib/storage-config', () => ({
  __esModule: true,
  default: { isR2Enabled: true, isS3Enabled: false },
}));
jest.mock('@/lib/r2-client', () => ({ getPublicUrl: jest.fn(async () => 'https://bucket.example/file') }));
import handlerTemp from '@/pages/api/files/temp_images/[...path]';
import handlerGen from '@/pages/api/files/generated/[...path]';
import handlerTempFlat from '@/pages/api/files/temp_images/[filename]';
import handlerGenFlat from '@/pages/api/files/generated/[filename]';
import handlerTemplate from '@/pages/api/files/template_images/[filename]';
import httpMocks from 'node-mocks-http';

const { requireAuth } = require('@/lib/auth/requireAuth');
const { getPublicUrl } = require('@/lib/r2-client');

describe('file serving auth', () => {
  let storageDir: string;

  beforeEach(() => {
    jest.resetAllMocks();
    getPublicUrl.mockResolvedValue('https://bucket.example/file');
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-files-auth-'));
    process.env.LOCAL_STORAGE_DIR = storageDir;
    fs.mkdirSync(path.join(storageDir, 'temp_images', 'u_u1'), { recursive: true });
    fs.mkdirSync(path.join(storageDir, 'generated', 'u_u1'), { recursive: true });
  });

  afterEach(() => {
    delete process.env.LOCAL_STORAGE_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
  });

  it('requires auth for generated files', async () => {
    requireAuth.mockImplementation(async (_req: any, res: any) => { res.status(401).json({ message: 'Unauthorized' }); return null; });
    const req = httpMocks.createRequest({ method: 'GET', query: { path: ['foo.pdf'] } });
    const res = httpMocks.createResponse();
    await handlerGen(req as any, res as any);
    expect(res.statusCode).toBe(401);
  });

  it('rejects another user generated-file namespace', async () => {
    requireAuth.mockResolvedValue({ user: { id: 'u1' } });
    const req = httpMocks.createRequest({
      method: 'GET',
      query: { path: ['u_other', 'session', 'foo.pdf'] },
    });
    const res = httpMocks.createResponse();

    await handlerGen(req as any, res as any);

    expect(res.statusCode).toBe(403);
  });

  it('does not serve unscoped legacy generated filenames', async () => {
    requireAuth.mockResolvedValue({ user: { id: 'u1' } });
    const req = httpMocks.createRequest({ method: 'GET', query: { filename: 'foo.pdf' } });
    const res = httpMocks.createResponse();

    await handlerGenFlat(req as any, res as any);

    expect(res.statusCode).toBe(404);
  });

  it.each([
    ['flat generated files', handlerGenFlat, { filename: 'foo.pdf' }],
    ['flat temporary images', handlerTempFlat, { filename: 'foo.jpg' }],
    ['template images', handlerTemplate, { filename: 'foo.jpg' }],
  ])('requires auth for %s', async (_name, handler, query) => {
    requireAuth.mockImplementation(async (_req: any, res: any) => {
      res.status(401).json({ message: 'Unauthorized' });
      return null;
    });
    const req = httpMocks.createRequest({ method: 'GET', query });
    const res = httpMocks.createResponse();

    await handler(req as any, res as any);

    expect(res.statusCode).toBe(401);
  });

  it('enforces user prefix for temp images', async () => {
    requireAuth.mockResolvedValue({ user: { id: 'u1' } });
    // Wrong user prefix
    const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_other', 'img.jpg'] } });
    const res = httpMocks.createResponse();
    await handlerTemp(req as any, res as any);
    expect(res.statusCode).toBe(403);
  });

  it('serves the same-origin local temp image in cloud mode when available, and redirects when missing', async () => {
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    fs.writeFileSync(path.join(storageDir, 'temp_images', 'u_u1', 'img.jpg'), jpegBytes);
    requireAuth.mockResolvedValue({ user: { id: 'u1' } });
    const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', 'img.jpg'] } });
    const res = httpMocks.createResponse();
    await handlerTemp(req as any, res as any);
    expect(res.statusCode).toBe(200);
    expect(res.getHeader('Location')).toBeUndefined();
    expect(res._getData()).toEqual(jpegBytes);

    const missingReq = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', 'remote-only.jpg'] } });
    const missingRes = httpMocks.createResponse();
    await handlerTemp(missingReq as any, missingRes as any);
    expect(missingRes.statusCode).toBe(302);
    expect(getPublicUrl).toHaveBeenCalledWith('temp_images/u_u1/remote-only.jpg');
    expect(missingRes._getRedirectUrl()).toBe('https://bucket.example/file');
  });

  it('rejects traversal after a valid user prefix', async () => {
    requireAuth.mockResolvedValue({ user: { id: 'u1' } });
    const req = httpMocks.createRequest({
      method: 'GET',
      query: { path: ['u_u1', '..', '..', 'temp_images-elsewhere', 'img.jpg'] },
    });
    const res = httpMocks.createResponse();

    await handlerTemp(req as any, res as any);

    expect(res.statusCode).toBe(403);
  });

  it('rejects a local temp-image symlink escaping storage even in cloud mode', async () => {
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-files-auth-outside-'));
    try {
      const outsideFile = path.join(outsideDir, 'secret.jpg');
      fs.writeFileSync(outsideFile, 'outside-secret');
      fs.symlinkSync(outsideFile, path.join(storageDir, 'temp_images', 'u_u1', 'escape.jpg'));
      requireAuth.mockResolvedValue({ user: { id: 'u1' } });

      const req = httpMocks.createRequest({ method: 'GET', query: { path: ['u_u1', 'escape.jpg'] } });
      const res = httpMocks.createResponse();
      await handlerTemp(req as any, res as any);

      expect(res.statusCode).toBe(403);
      expect(String(res._getData())).not.toContain('outside-secret');
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
