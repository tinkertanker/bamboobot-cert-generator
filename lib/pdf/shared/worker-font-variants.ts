export type FontVariant = 'Regular' | 'Bold' | 'Italic' | 'BoldItalic';

export interface CustomFontVariant {
  /** FontSet key, as read by selectFont (e.g. "PoppinsBold") */
  key: string;
  url: string;
}

export const WORKER_FONT_VARIANT_FILES: Record<string, Partial<Record<FontVariant, string>>> = {
  Montserrat: { Regular: 'Montserrat-Regular.ttf', Bold: 'Montserrat-Bold.ttf' },
  Poppins: {
    Regular: 'Poppins-Regular.ttf',
    Bold: 'Poppins-Bold.ttf',
    Italic: 'Poppins-Italic.ttf',
    BoldItalic: 'Poppins-BoldItalic.ttf',
  },
  SourceSansPro: {
    Regular: 'SourceSansPro-Regular.ttf',
    Bold: 'SourceSansPro-Bold.ttf',
    Italic: 'SourceSansPro-Italic.ttf',
    BoldItalic: 'SourceSansPro-BoldItalic.ttf',
  },
  Nunito: {
    Regular: 'Nunito-Regular.ttf',
    Bold: 'Nunito-Bold.ttf',
    Italic: 'Nunito-Italic.ttf',
    BoldItalic: 'Nunito-BoldItalic.ttf',
  },
  GreatVibes: { Regular: 'GreatVibes-Regular.ttf' },
  Archivo: {
    Regular: 'Archivo-Regular.ttf',
    Bold: 'Archivo-Bold.ttf',
    Italic: 'Archivo-Italic.ttf',
    BoldItalic: 'Archivo-BoldItalic.ttf',
  },
  Rubik: {
    Regular: 'Rubik-Regular.ttf',
    Bold: 'Rubik-Bold.ttf',
    Italic: 'Rubik-Italic.ttf',
    BoldItalic: 'Rubik-BoldItalic.ttf',
  },
};

/**
 * Map the FontSet keys addTextToPage will read to the custom font files that
 * provide them. Standard-font keys are ignored.
 */
export function resolveCustomFontVariants(
  usedFontKeys: Set<string>,
  baseUrl: string
): CustomFontVariant[] {
  const variants: CustomFontVariant[] = [];
  for (const [family, files] of Object.entries(WORKER_FONT_VARIANT_FILES)) {
    for (const [variant, file] of Object.entries(files) as [FontVariant, string][]) {
      const key = variant === 'Regular' ? family : `${family}${variant}`;
      if (usedFontKeys.has(key)) {
        variants.push({ key, url: `${baseUrl}/fonts/${file}` });
      }
    }
  }
  return variants;
}
