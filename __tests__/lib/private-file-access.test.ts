/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  getAuthorizedTemplateCandidates,
  PrivateFileAccessError,
  readAuthorizedTemplate,
} from '@/lib/security/private-file-access';

describe('private template access', () => {
  it('confines templates to the current user namespace', () => {
    expect(getAuthorizedTemplateCandidates('u_user-1/template.pdf', 'user-1'))
      .toEqual(expect.arrayContaining([
        expect.stringContaining(path.join('temp_images', 'u_user-1', 'template.pdf')),
      ]));
    expect(() => getAuthorizedTemplateCandidates('u_victim/template.pdf', 'attacker'))
      .toThrow(PrivateFileAccessError);
    expect(() => getAuthorizedTemplateCandidates('u_user-1/../../secret.pdf', 'user-1'))
      .toThrow(PrivateFileAccessError);
    expect(() => getAuthorizedTemplateCandidates('u_user-1/../u_victim/secret.pdf', 'user-1'))
      .toThrow(PrivateFileAccessError);
  });

  it('rejects namespace-directory, null-byte, backslash, and non-normalized paths', () => {
    // Regression: a trailing slash used to resolve to the user's whole
    // namespace directory, and null bytes reached the filesystem layer.
    expect(() => getAuthorizedTemplateCandidates('u_user-1/', 'user-1'))
      .toThrow(PrivateFileAccessError);
    expect(() => getAuthorizedTemplateCandidates('u_user-1/template.pdf/', 'user-1'))
      .toThrow(PrivateFileAccessError);
    expect(() => getAuthorizedTemplateCandidates('u_user-1/tem\0plate.pdf', 'user-1'))
      .toThrow(PrivateFileAccessError);
    expect(() => getAuthorizedTemplateCandidates('u_user-1\\template.pdf', 'user-1'))
      .toThrow(PrivateFileAccessError);
    expect(() => getAuthorizedTemplateCandidates('u_user-1/./template.pdf', 'user-1'))
      .toThrow(PrivateFileAccessError);
    expect(() => getAuthorizedTemplateCandidates('', 'user-1'))
      .toThrow(PrivateFileAccessError);
    expect(() => getAuthorizedTemplateCandidates(undefined as unknown as string, 'user-1'))
      .toThrow(PrivateFileAccessError);
  });

  it('does not authorize a sibling user whose id is a prefix of the owner', () => {
    expect(() => getAuthorizedTemplateCandidates('u_user-12/template.pdf', 'user-1'))
      .toThrow(PrivateFileAccessError);
    expect(getAuthorizedTemplateCandidates('u_user-12/template.pdf', 'user-12').length)
      .toBeGreaterThan(0);
  });

  it('allows only the bundled development template outside a user namespace', () => {
    expect(getAuthorizedTemplateCandidates('dev-mode-template.pdf', 'user-1')[0])
      .toContain(path.join('public', 'template_images', 'dev-mode-template.pdf'));
    expect(() => getAuthorizedTemplateCandidates('other-template.pdf', 'user-1'))
      .toThrow(PrivateFileAccessError);
  });

  describe('readAuthorizedTemplate realpath confinement', () => {
    let storageDir: string;

    beforeEach(() => {
      storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-template-access-'));
      process.env.LOCAL_STORAGE_DIR = storageDir;
      fs.mkdirSync(path.join(storageDir, 'temp_images', 'u_user-1'), { recursive: true });
      fs.mkdirSync(path.join(storageDir, 'template_images', 'u_user-1'), { recursive: true });
    });

    afterEach(() => {
      delete process.env.LOCAL_STORAGE_DIR;
      fs.rmSync(storageDir, { recursive: true, force: true });
    });

    it.each(['template_images', 'temp_images'])(
      'reads a user template from %s and returns null when missing or a directory',
      async (bucket) => {
        const bytes = Buffer.from(`%PDF-1.4\n${bucket}`);
        fs.writeFileSync(path.join(storageDir, bucket, 'u_user-1', 'cert.pdf'), bytes);
        fs.mkdirSync(path.join(storageDir, bucket, 'u_user-1', 'dir.pdf'));

        await expect(readAuthorizedTemplate('u_user-1/cert.pdf', 'user-1')).resolves.toEqual(bytes);
        await expect(readAuthorizedTemplate('u_user-1/missing.pdf', 'user-1')).resolves.toBeNull();
        await expect(readAuthorizedTemplate('u_user-1/dir.pdf', 'user-1')).resolves.toBeNull();
      }
    );

    it.each(['template_images', 'temp_images'])(
      'rejects a symlink in %s pointing outside storage with 403',
      async (bucket) => {
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-template-outside-'));
        try {
          const secretFile = path.join(outsideDir, 'secret.pdf');
          fs.writeFileSync(secretFile, '%PDF-1.4\nsecret');
          fs.symlinkSync(secretFile, path.join(storageDir, bucket, 'u_user-1', 'escape.pdf'));

          await expect(readAuthorizedTemplate('u_user-1/escape.pdf', 'user-1'))
            .rejects.toMatchObject({ name: 'PrivateFileAccessError', statusCode: 403 });
        } finally {
          fs.rmSync(outsideDir, { recursive: true, force: true });
        }
      }
    );

    it.each(['template_images', 'temp_images'])(
      'rejects a cross-user symlink in %s pointing into another user namespace',
      async (bucket) => {
        const victimDir = path.join(storageDir, bucket, 'u_victim');
        fs.mkdirSync(victimDir, { recursive: true });
        const victimFile = path.join(victimDir, 'secret.pdf');
        fs.writeFileSync(victimFile, '%PDF-1.4\nvictim');
        fs.symlinkSync(victimFile, path.join(storageDir, bucket, 'u_user-1', 'stolen.pdf'));

        await expect(readAuthorizedTemplate('u_user-1/stolen.pdf', 'user-1'))
          .rejects.toMatchObject({ name: 'PrivateFileAccessError', statusCode: 403 });
      }
    );

    it('rejects a symlinked user directory pointing at another user', async () => {
      const victimDir = path.join(storageDir, 'temp_images', 'u_victim');
      fs.mkdirSync(victimDir, { recursive: true });
      fs.writeFileSync(path.join(victimDir, 'cert.pdf'), '%PDF-1.4\nvictim');
      const userDir = path.join(storageDir, 'temp_images', 'u_user-1');
      fs.rmSync(userDir, { recursive: true, force: true });
      fs.symlinkSync(victimDir, userDir);

      await expect(readAuthorizedTemplate('u_user-1/cert.pdf', 'user-1'))
        .rejects.toMatchObject({ name: 'PrivateFileAccessError', statusCode: 403 });
    });

    it('falls through to temp_images when template_images/u_<id> does not exist', async () => {
      fs.rmSync(path.join(storageDir, 'template_images'), { recursive: true, force: true });
      const bytes = Buffer.from('%PDF-1.4\ntemp-only');
      fs.writeFileSync(path.join(storageDir, 'temp_images', 'u_user-1', 'only-temp.pdf'), bytes);

      await expect(readAuthorizedTemplate('u_user-1/only-temp.pdf', 'user-1')).resolves.toEqual(bytes);
    });

    it('reads user templates when LOCAL_STORAGE_DIR itself is a symlink', async () => {
      const bytes = Buffer.from('%PDF-1.4\nsymlink-root');
      fs.writeFileSync(path.join(storageDir, 'temp_images', 'u_user-1', 'cert.pdf'), bytes);
      const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboobot-template-link-'));
      try {
        const storageLink = path.join(linkParent, 'storage');
        fs.symlinkSync(storageDir, storageLink);
        process.env.LOCAL_STORAGE_DIR = storageLink;

        await expect(readAuthorizedTemplate('u_user-1/cert.pdf', 'user-1')).resolves.toEqual(bytes);
      } finally {
        process.env.LOCAL_STORAGE_DIR = storageDir;
        fs.rmSync(linkParent, { recursive: true, force: true });
      }
    });
  });
});
