import { NextApiRequest, NextApiResponse } from 'next';
import fs from 'fs';
import path from 'path';
import storageConfig from '@/lib/storage-config';
import { requireAuth } from '@/lib/auth/requireAuth';
import { getPublicUrl as getR2SignedUrl } from '@/lib/r2-client';
import { getS3SignedUrl } from '@/lib/s3-client';
import { getGeneratedDir, resolvePathWithin, resolveRealFileWithinUserDir } from '@/lib/paths';
import { isWorkers } from '@/lib/server/cloudflare';
import { serveWorkerObject } from '@/lib/server/worker-files';

const SERVED_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
};

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  // Require auth for local serving and signed URL issuance
  const session = await requireAuth(req, res);
  if (!session) return;
  const userId = session.user.id;
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const { path: filePath } = req.query;
  
  if (!filePath || !Array.isArray(filePath)) {
    res.status(400).json({ error: 'Invalid file path' });
    return;
  }

  if (filePath[0] !== `u_${userId}`) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  // Join the path segments
  const relativePath = filePath.join('/');
  if (
    path.posix.normalize(relativePath) !== relativePath ||
    relativePath.includes('\\') ||
    relativePath.includes('\0')
  ) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  // Generated storage only ever holds PDFs (plus ZIP archives); never serve
  // anything a browser could render as same-origin active content.
  const mimeType = SERVED_TYPES[path.posix.extname(relativePath).toLowerCase()];
  if (!mimeType) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  
  try {
    if (isWorkers) {
      await serveWorkerObject(`generated/${relativePath}`, mimeType, res);
      return;
    }
    // Check if we're using cloud storage
    if (storageConfig.isR2Enabled) {
      // For R2, generate a signed URL and redirect
      const key = `generated/${relativePath}`;
      const signedUrl = await getR2SignedUrl(key);
      res.redirect(302, signedUrl);
      return;
    }
    
    if (storageConfig.isS3Enabled) {
      // For S3, generate a signed URL and redirect
      const key = `generated/${relativePath}`;
      const signedUrl = await getS3SignedUrl(key);
      res.redirect(302, signedUrl);
      return;
    }
    
    // For local storage, serve from filesystem
    const generatedDir = getGeneratedDir();
    const fullPath = resolvePathWithin(generatedDir, relativePath);
    if (!fullPath) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const resolved = resolveRealFileWithinUserDir(generatedDir, `u_${userId}`, fullPath);
    if (resolved.status !== 'ok') {
      res.status(resolved.status === 'forbidden' ? 403 : 404).json({
        error: resolved.status === 'forbidden' ? 'Access denied' : 'File not found',
      });
      return;
    }

    const fileBuffer = fs.readFileSync(resolved.realPath);

    res.setHeader('Content-Type', mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(fileBuffer);
  } catch (error) {
    console.error('Error serving file:', error);
    res.status(500).json({ error: 'Error serving file' });
    return;
  }
}
