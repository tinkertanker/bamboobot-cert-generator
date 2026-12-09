import path from 'path';
import fs from 'fs';

/**
 * Get the base directory for the application
 * In Docker production environments, this is /app
 * In development, this is process.cwd()
 */
function getBaseDir(): string {
  return process.env.NODE_ENV === 'production' ? '/app' : process.cwd();
}

/**
 * Get the public directory path
 */
export function getPublicDir(): string {
  return path.join(getBaseDir(), 'public');
}

/**
 * Private local storage. Persisted user files must never be placed under
 * Next.js' public directory, where they bypass API authorization entirely.
 */
export function getLocalStorageDir(): string {
  const configuredDir = process.env.LOCAL_STORAGE_DIR;
  if (configuredDir) {
    return path.isAbsolute(configuredDir)
      ? configuredDir
      : path.resolve(process.cwd(), configuredDir);
  }
  return path.join(process.cwd(), 'storage');
}

/**
 * Get the temp images directory path
 */
export function getTempImagesDir(): string {
  return path.join(getLocalStorageDir(), 'temp_images');
}

/**
 * Get the template images directory path
 */
export function getTemplateImagesDir(): string {
  return path.join(getLocalStorageDir(), 'template_images');
}

/**
 * Get the generated files directory path
 */
export function getGeneratedDir(): string {
  return path.join(getLocalStorageDir(), 'generated');
}

export function resolvePathWithin(baseDir: string, relativePath: string): string | null {
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, relativePath);
  const relative = path.relative(resolvedBase, candidate);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return candidate;
}

/**
 * Resolve an existing file inside `<baseDir>/<userPrefix>` after following
 * symlinks, rejecting any target that escapes either the storage base or the
 * user's own namespace directory.
 */
export function resolveRealFileWithinUserDir(
  baseDir: string,
  userPrefix: string,
  fullPath: string
): { status: 'ok'; realPath: string } | { status: 'forbidden' } | { status: 'not_found' } {
  if (!userPrefix || userPrefix === '.' || userPrefix === '..' || path.basename(userPrefix) !== userPrefix) {
    return { status: 'forbidden' };
  }

  let realBaseDir: string;
  let realUserDir: string;
  let realFile: string;
  let isFile: boolean;
  try {
    realBaseDir = fs.realpathSync(baseDir);
    realUserDir = fs.realpathSync(path.join(baseDir, userPrefix));
    realFile = fs.realpathSync(fullPath);
    isFile = fs.statSync(realFile).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') {
      return { status: 'not_found' };
    }
    throw error;
  }

  if (realUserDir !== path.join(realBaseDir, userPrefix)) {
    return { status: 'forbidden' };
  }
  const relative = path.relative(realUserDir, realFile);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return { status: 'forbidden' };
  }
  if (!isFile) {
    return { status: 'not_found' };
  }
  return { status: 'ok', realPath: realFile };
}

/**
 * Ensure a directory exists, creating it if necessary
 */
export function ensureDirectoryExists(dirPath: string): void {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  } catch (error) {
    console.error(`Error creating directory ${dirPath}:`, error);
    throw error;
  }
}

/**
 * Ensure all required directories exist
 */
export function ensureAllDirectoriesExist(): void {
  ensureDirectoryExists(getTempImagesDir());
  ensureDirectoryExists(getTemplateImagesDir());
  ensureDirectoryExists(getGeneratedDir());
}
