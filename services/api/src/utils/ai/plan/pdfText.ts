// Turns PDF.js text items into readable lines. PDF.js gives the items of a line in the order they were
// drawn, which for right-to-left scripts is often left to right on the page, and it splits Arabic text
// into one item per letter group. Joining every item with a space (the old behaviour) produced reversed,
// letter-spaced text ("ت ﺎ ﻋ ﺎ ﻣ ﺗ ﺟ ﻻ") that neither the AI nor the rules engine can read.

export interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
  /** [scaleX, skewY, skewX, scaleY, x, y] */
  transform?: number[];
  width?: number;
}

const RTL_CHAR = /[֐-ࣿיִ-﷿ﹰ-﻿]/g;
const LTR_CHAR = /[A-Za-zÀ-ɏ]/g;
/**
 * A gap wider than this share of the font size is a space between words. Right-to-left lines carry their word
 * spaces as items of their own and their glyph groups can sit up to half a font size apart inside a word
 * (measured on Chromium PDFs), so only a clearly larger gap counts there.
 */
const SPACE_GAP = 0.15;
const RTL_SPACE_GAP = 1;

/**
 * NFKC turns Arabic presentation forms into the Persian yeh and heh (ی, ھ) for some glyphs; the documents
 * TaskMan reads are Arabic, so use the Arabic letters (ي, ه) that searches and the rules engine expect.
 */
const arabicLetters = (text: string): string => text.replace(/ی/g, 'ي').replace(/ھ/g, 'ه');

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

/** Whether a line is mostly written right to left (Arabic, Hebrew...). */
export const isRtlLine = (text: string): boolean => {
  const rtl = count(text, RTL_CHAR);
  return rtl > 0 && rtl >= count(text, LTR_CHAR);
};

interface Placed {
  text: string;
  x: number;
  width: number;
  size: number;
}

const placedOf = (item: PdfTextItem): Placed | null => {
  const transform = item.transform;
  if (!Array.isArray(transform) || transform.length < 6 || typeof item.width !== 'number') return null;
  return { text: item.str ?? '', x: transform[4], width: item.width, size: Math.hypot(transform[2], transform[3]) || 1 };
};

/** One line of text from its items, in reading order, with spaces only where the page has gaps. */
export const joinLine = (items: PdfTextItem[]): string => {
  const strings = items.map(item => item.str ?? '');
  const placed = items.map(placedOf);
  // Without positions (older PDF.js, unusual fonts) keep the order and separate items with spaces
  if (placed.some(entry => entry === null)) return strings.join(' ').replace(/ {2,}/g, ' ').trim();
  const parts = placed as Placed[];
  const rtl = isRtlLine(strings.join(''));
  // Reading order: right to left for RTL lines, left to right otherwise
  const ordered = [...parts].sort((a, b) => (rtl ? b.x - a.x : a.x - b.x));
  let line = '';
  ordered.forEach((part, index) => {
    if (index > 0) {
      const previous = ordered[index - 1];
      const gap = rtl ? previous.x - (part.x + part.width) : part.x - (previous.x + previous.width);
      const spaced = /\s$/.test(line) || /^\s/.test(part.text);
      if (!spaced && gap > (rtl ? RTL_SPACE_GAP : SPACE_GAP) * Math.max(part.size, previous.size)) line += ' ';
    }
    line += part.text;
  });
  return line.replace(/ {2,}/g, ' ').trim();
};

/**
 * The text of one page: items are grouped into lines at `hasEOL`, each line is put in reading order, and
 * compatibility forms are folded (NFKC turns Arabic presentation forms such as "ﺎ" back into letters and
 * ligatures such as "ﬁ" into "fi").
 */
export const pageText = (items: PdfTextItem[]): string => {
  const lines: string[] = [];
  let current: PdfTextItem[] = [];
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    current.push(item);
    if (item.hasEOL) {
      lines.push(joinLine(current));
      current = [];
    }
  }
  if (current.length > 0) lines.push(joinLine(current));
  return arabicLetters(lines.join('\n').normalize('NFKC'));
};
