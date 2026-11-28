import { isRtlLine, joinLine, pageText, type PdfTextItem } from '../utils/ai/plan/pdfText.js';

// An item at x with a width, font size 12
const at = (str: string, x: number, width: number, hasEOL = false): PdfTextItem => ({ str, transform: [12, 0, 0, 12, x, 700], width, hasEOL });

describe('PDF text lines', () => {
  it('keeps left-to-right lines in page order and adds a space only at real gaps', () => {
    expect(joinLine([at('The system', 10, 60), at('shall', 72, 25), at('work.', 100, 30)])).toBe('The system shall work.');
    // Touching items (a font change inside a word) are not split
    expect(joinLine([at('auto', 10, 24), at('save', 34, 24)])).toBe('autosave');
  });

  it('reads right-to-left lines from right to left and does not split words at small glyph gaps', () => {
    // "يجب أن" drawn as glyph groups from left to right, with an explicit space item between the words
    const items = [at('أن', 10, 12), at(' ', 22, 3), at('ب', 25, 6), at('يج', 32, 10)];
    expect(joinLine(items)).toBe('يجب أن');
    // A gap of half a font size inside a word stays joined
    expect(joinLine([at('ركة', 10, 15), at('الش', 31, 15)])).toBe('الشركة');
  });

  it('folds Arabic presentation forms and ligatures, and uses Arabic yeh and heh', () => {
    // ﻳﺠﺐ (presentation forms) -> يجب; ﬁ -> fi; Persian yeh/heh from NFKC -> Arabic letters
    expect(pageText([at('ﻳﺠﺐ', 10, 20, true)])).toBe('يجب');
    expect(pageText([at('ﬁle', 10, 20, true)])).toBe('file');
    expect(pageText([at('ﯾﮬ', 10, 20, true)])).toBe('يه');
  });

  it('splits lines at hasEOL and falls back to spaces without positions', () => {
    expect(pageText([at('One', 10, 20, true), at('Two', 10, 20, true)])).toBe('One\nTwo');
    expect(joinLine([{ str: 'no' }, { str: 'positions' }])).toBe('no positions');
  });

  it('tells right-to-left lines apart', () => {
    expect(isRtlLine('يجب أن يتمكن الموظف')).toBe(true);
    expect(isRtlLine('Version 2 of the API')).toBe(false);
  });
});
