/** @jest-environment node */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { toPdfEntries, toPdfPositions } from '@/utils/pdf-payload';
import { renderRow } from '@/lib/agent/render';
import { embedCustomFonts, renderSinglePdf } from '@/lib/pdf-generator';
import { collectUsedFontKeys, embedStandardFonts } from '@/lib/pdf/shared/pdf-generation-core';
import { resolveCustomFontVariants } from '@/lib/pdf/shared/worker-font-variants';
import { FontManager } from '@/lib/pdf/client/font-manager';
import { FONT_CAPABILITIES } from '@/utils/constants';
import type { FontFamily, Positions } from '@/types/certificate';

type AgentInput = Parameters<typeof renderRow>[1];

/**
 * Extract inflated page drawing streams with each `/FontResource size Tf`
 * rewritten to its real `/BaseFont` name (stripping only pdf-lib's random
 * 6-letter subset prefix), preserving font identity while ignoring random IDs.
 */
async function extractNormalisedPageStream(pdfBytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(pdfBytes);
  const page = doc.getPage(0);

  const fontResourceToBaseFont = new Map<string, string>();
  const resources = page.node.lookup(PDFName.of('Resources'), PDFDict);
  const fontDict = resources?.lookupMaybe(PDFName.of('Font'), PDFDict);
  if (fontDict) {
    for (const [key, val] of fontDict.entries()) {
      const resourceName = key.decodeText();
      const fontObj = doc.context.lookupMaybe(val, PDFDict);
      const baseFont = fontObj?.lookupMaybe(PDFName.of('BaseFont'), PDFName)?.decodeText();
      if (baseFont) {
        fontResourceToBaseFont.set(resourceName, baseFont.replace(/^[A-Z]{6}\+/, ''));
      }
    }
  }

  const contents = page.node.get(PDFName.of('Contents'));
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents];

  const stream = refs
    .map(ref => {
      const obj = doc.context.lookup(ref);
      if (!(obj instanceof PDFRawStream)) return '';
      const filter = obj.dict.get(PDFName.of('Filter'));
      const raw = Buffer.from(obj.contents);
      return filter === PDFName.of('FlateDecode')
        ? zlib.inflateSync(raw).toString('latin1')
        : raw.toString('latin1');
    })
    .join('\n');

  return stream.replace(/\/([A-Za-z0-9_+-]+)\s+(\d+(?:\.\d+)?)\s+Tf\b/g, (_match, name: string, size: string) => {
    const resolved = (fontResourceToBaseFont.get(name) ?? name).replace(/-\d+$/, '');
    return `/${resolved} ${size} Tf`;
  });
}

describe('differential checks for PDF payload normalisers and custom font loaders', () => {
  it('renders identical page drawing streams from editor normalisers (utils/pdf-payload) and agent normaliser (lib/agent/render)', async () => {
    const templateDoc = await PDFDocument.create();
    templateDoc.addPage([842, 595]);
    const templateBytes = await templateDoc.save();

    const sharedPositions: Positions = {
      name: {
        x: 27.5,
        y: 38.25,
        fontSize: 32,
        fontFamily: 'Montserrat',
        bold: true,
        italic: false,
        color: '#2D6A4F',
        alignment: 'right',
        textMode: 'shrink',
        width: 45,
        lineHeight: 1.2,
      },
      course: {
        x: 52.5,
        y: 61.5,
        fontSize: 20,
        fontFamily: 'GreatVibes',
        bold: false,
        italic: false,
        color: '#1B4332',
        alignment: 'center',
        textMode: 'multiline',
        width: 60,
        lineHeight: 1.35,
      },
      // Omit optional properties to verify both normalisers apply identical defaults.
      date: {
        x: 15,
        y: 80,
      },
    };

    const row = {
      name: 'Ada Lovelace',
      course: 'Analytical Engine Workshop 2026',
      date: '10 Dec 2026',
    };

    const editorEntries = toPdfEntries([row], sharedPositions);
    const editorPositions = toPdfPositions(sharedPositions);
    const editorTemplate = await PDFDocument.load(templateBytes);
    const editorPdf = await renderSinglePdf(
      editorTemplate,
      editorEntries[0],
      editorPositions,
      { width: 800, height: 600 },
      true
    );

    const agentInput: AgentInput = {
      label: 'Workshop 2026',
      positions: sharedPositions,
      rows: [{ id: 'row-1', fields: row }],
    };
    const agentTemplate = await PDFDocument.load(templateBytes);
    const agentPdf = await renderRow(agentTemplate, agentInput, 0);

    const editorStream = await extractNormalisedPageStream(editorPdf);
    const agentStream = await extractNormalisedPageStream(agentPdf);

    expect(editorStream).toContain('/Helvetica ');
    expect(editorStream).toContain('/Montserrat-Bold ');
    expect(editorStream).toContain('/GreatVibes-Regular ');
    expect(agentStream).toBe(editorStream);
  });

  it('embeds matching custom font metrics in server embedCustomFonts, client worker resolver, and FontManager for every supported style', async () => {
    const fontsDir = path.join(process.cwd(), 'public', 'fonts');
    const originalFetch = global.fetch;
    const originalWindow = (globalThis as { window?: unknown }).window;

    // Provide minimal browser-like globals for FontManager without IndexedDB.
    (globalThis as { window?: unknown }).window = {};
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const filename = url.replace(/^\/fonts\//, '');
      const fullPath = path.join(fontsDir, filename);
      if (!fs.existsSync(fullPath)) {
        return { ok: false, status: 404 } as Response;
      }
      const buf = fs.readFileSync(fullPath);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      } as Response;
    }) as unknown as typeof fetch;

    try {
      const standardFontExpected: Array<[FontFamily, boolean, boolean, StandardFonts]> = [
        ['Helvetica', false, false, StandardFonts.Helvetica],
        ['Helvetica', true, false, StandardFonts.HelveticaBold],
        ['Helvetica', false, true, StandardFonts.HelveticaOblique],
        ['Helvetica', true, true, StandardFonts.HelveticaBoldOblique],
        ['Times', false, false, StandardFonts.TimesRoman],
        ['Times', true, false, StandardFonts.TimesRomanBold],
        ['Times', false, true, StandardFonts.TimesRomanItalic],
        ['Times', true, true, StandardFonts.TimesRomanBoldItalic],
        ['Courier', false, false, StandardFonts.Courier],
        ['Courier', true, false, StandardFonts.CourierBold],
        ['Courier', false, true, StandardFonts.CourierOblique],
        ['Courier', true, true, StandardFonts.CourierBoldOblique],
      ];
      const standardFonts = new Set<FontFamily>(['Helvetica', 'Times', 'Courier']);
      const customFamilies = (Object.keys(FONT_CAPABILITIES) as FontFamily[]).filter(
        family => !standardFonts.has(family)
      );
      expect(customFamilies.length).toBeGreaterThan(0);

      const serverDoc = await PDFDocument.create();
      serverDoc.registerFontkit(fontkit);
      const serverStandard = await embedStandardFonts(serverDoc);
      const serverCustom = await embedCustomFonts(serverDoc, customFamilies);
      const serverFontSet = { ...serverStandard, ...serverCustom };

      const workerDoc = await PDFDocument.create();
      workerDoc.registerFontkit(fontkit);
      const clientDoc = await PDFDocument.create();
      clientDoc.registerFontkit(fontkit);
      const fontManager = FontManager.getInstance();
      const sample = 'Certificate 2026';

      for (const [family, bold, italic, expected] of standardFontExpected) {
        await expect(fontManager.loadFont(family, bold, italic)).resolves.toBe(expected);
      }

      for (const family of customFamilies) {
        const cap = FONT_CAPABILITIES[family];
        const variants: Array<[boolean, boolean]> = [[false, false]];
        if (cap.bold) variants.push([true, false]);
        if (cap.italic) variants.push([false, true]);
        if (cap.bold && cap.italic) variants.push([true, true]);

        for (const [bold, italic] of variants) {
          const usedKeys = collectUsedFontKeys(
            [{ sample: { text: sample } }],
            { sample: { x: 0.5, y: 0.5, font: family, bold, oblique: italic } }
          );
          const usedKeyList = Array.from(usedKeys);
          expect(usedKeyList).toHaveLength(1);
          const serverFont = serverFontSet[usedKeyList[0] as keyof typeof serverFontSet];
          // Must resolve to the custom font, never silently falling back to Helvetica.
          expect(serverFont).toBeDefined();
          expect(serverFont).not.toBe(serverStandard.helvetica);
          const serverWidth = serverFont!.widthOfTextAtSize(sample, 24);
          const serverFontName = serverFont!.name.replace(/^[A-Z]{6}\+/, '');

          // Real client Web Worker variant resolver (bundled into public/pdf-worker.js).
          const workerVariants = resolveCustomFontVariants(usedKeys, 'https://example.test');
          expect(workerVariants).toHaveLength(1);
          expect(workerVariants[0].key).toBe(usedKeyList[0]);
          const workerFile = workerVariants[0].url.replace('https://example.test/fonts/', '');
          const workerFont = await workerDoc.embedFont(fs.readFileSync(path.join(fontsDir, workerFile)));
          expect({
            source: 'worker',
            family,
            bold,
            italic,
            fontName: workerFont.name.replace(/^[A-Z]{6}\+/, ''),
            width: workerFont.widthOfTextAtSize(sample, 24),
          }).toEqual({
            source: 'worker',
            family,
            bold,
            italic,
            fontName: serverFontName,
            width: serverWidth,
          });

          // Client FontManager lookup parity.
          const clientBytes = await fontManager.loadFont(family, bold, italic);
          expect(clientBytes).toBeInstanceOf(ArrayBuffer);
          const clientFont = await clientDoc.embedFont(clientBytes as ArrayBuffer);
          expect({
            source: 'font-manager',
            family,
            bold,
            italic,
            fontName: clientFont.name.replace(/^[A-Z]{6}\+/, ''),
            width: clientFont.widthOfTextAtSize(sample, 24),
          }).toEqual({
            source: 'font-manager',
            family,
            bold,
            italic,
            fontName: serverFontName,
            width: serverWidth,
          });
        }
      }
    } finally {
      global.fetch = originalFetch;
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });
});
