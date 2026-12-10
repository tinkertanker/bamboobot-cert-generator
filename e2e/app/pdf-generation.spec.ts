import fs from 'fs';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { test, expect } from '@playwright/test';
import { attachErrorTracker, enableDevMode, openApp } from './helpers';

test.describe('/app client-side PDF generation', () => {
  test('generates a single combined PDF in the browser worker with one page per row', async ({ page }) => {
    const errors = attachErrorTracker(page);
    await openApp(page);
    await enableDevMode(page);

    // Keep batch small for deterministic speed (Dev Mode enables CSV mode).
    const dataTextarea = page.getByRole('textbox', { name: 'Certificate data' });
    await dataTextarea.fill('Name,Course\nAda Lovelace,Computing\nGrace Hopper,Compilers');
    await expect(page.getByRole('button', { name: /^Name text field\./ })).toHaveText('Ada Lovelace');

    await page.getByRole('button', { name: 'More generate options' }).click();
    await page.getByRole('menuitem', { name: 'Single PDF', exact: true }).click();

    const pdfDialog = page.getByRole('dialog');
    await expect(page.getByText('PDF Generated')).toBeVisible({ timeout: 30_000 });
    const previewFrame = pdfDialog.locator('iframe[title="Generated PDF preview"]');
    await expect(previewFrame).toBeVisible();

    const blobUrl = await previewFrame.getAttribute('src');
    expect(blobUrl).toMatch(/^blob:/);

    const pdfBytesArray = await page.evaluate(async (url) => {
      const response = await fetch(url!);
      return Array.from(new Uint8Array(await response.arrayBuffer()));
    }, blobUrl);

    const pdfBytes = Uint8Array.from(pdfBytesArray);
    expect(Buffer.from(pdfBytes.subarray(0, 5)).toString('ascii')).toBe('%PDF-');
    const pdfDoc = await PDFDocument.load(pdfBytes);
    expect(pdfDoc.getPageCount()).toBe(2);

    errors.assertClean();
  });

  test('generates individual PDFs in the browser worker and downloads a valid ZIP archive', async ({ page }) => {
    const errors = attachErrorTracker(page);
    await openApp(page);
    await enableDevMode(page);

    const dataTextarea = page.getByRole('textbox', { name: 'Certificate data' });
    await dataTextarea.fill('Name,Course\nAda Lovelace,Computing\nGrace Hopper,Compilers');
    await expect(page.getByRole('button', { name: /^Name text field\./ })).toHaveText('Ada Lovelace');

    await page.getByRole('banner').getByRole('button', { name: 'Generate', exact: true }).click();

    await expect(page.getByText('Generated 2 Individual Certificates')).toBeVisible({ timeout: 30_000 });
    const downloadZipButton = page.getByRole('button', { name: 'Download All (ZIP)' });
    await expect(downloadZipButton).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      downloadZipButton.click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.zip$/i);
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();

    const zipBytes = fs.readFileSync(downloadPath!);
    const zip = await JSZip.loadAsync(zipBytes);
    const pdfEntries = Object.values(zip.files).filter(
      (entry) => !entry.dir && entry.name.toLowerCase().endsWith('.pdf')
    );
    expect(pdfEntries).toHaveLength(2);

    for (const entry of pdfEntries) {
      const entryBytes = await entry.async('uint8array');
      expect(Buffer.from(entryBytes.subarray(0, 5)).toString('ascii')).toBe('%PDF-');
      const entryDoc = await PDFDocument.load(entryBytes);
      expect(entryDoc.getPageCount()).toBe(1);
    }

    errors.assertClean();
  });
});
