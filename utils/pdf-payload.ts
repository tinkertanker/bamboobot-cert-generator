import { DEFAULT_FONT_SIZE } from "@/utils/constants";
import type { TableData, Positions, FontFamily } from "@/types/certificate";

export interface PdfEntryField {
  text: string;
  color?: [number, number, number];
  font?: FontFamily;
  bold?: boolean;
  oblique?: boolean;
}

function hexToRgb(hex: string): [number, number, number] {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result
    ? [
        parseInt(result[1], 16) / 255,
        parseInt(result[2], 16) / 255,
        parseInt(result[3], 16) / 255
      ]
    : [0, 0, 0]; // Default to black if parsing fails
}

/**
 * Rows for the PDF generators, skipping hidden fields. With `withFontStyle`,
 * each field also carries its font, bold and oblique settings (client worker).
 */
export function toPdfEntries(
  tableData: TableData[],
  positions: Positions,
  withFontStyle = false
): Record<string, PdfEntryField>[] {
  return tableData.map((row) => {
    const entry: Record<string, PdfEntryField> = {};
    Object.keys(row).forEach((key) => {
      const position = positions[key];
      if (position?.isVisible === false) return;
      entry[key] = {
        text: row[key],
        color: hexToRgb(position?.color || "#000000"),
        ...(withFontStyle && {
          font: position?.fontFamily,
          bold: position?.bold,
          oblique: position?.italic
        })
      };
    });
    return entry;
  });
}

/** Visible field positions as fractions of the page, with layout defaults applied. */
export function toPdfPositions(positions: Positions) {
  return Object.fromEntries(
    Object.entries(positions)
      .filter(([, pos]) => pos.isVisible !== false)
      .map(([key, pos]) => [
        key,
        {
          x: pos.x / 100,
          y: pos.y / 100,
          fontSize: pos.fontSize || DEFAULT_FONT_SIZE,
          font: pos.fontFamily || "Helvetica",
          bold: pos.bold || false,
          oblique: pos.italic || false,
          alignment: pos.alignment || "left",
          textMode: pos.textMode || "shrink",
          width: pos.width || 90,
          lineHeight: pos.lineHeight || 1.2
        }
      ])
  );
}
