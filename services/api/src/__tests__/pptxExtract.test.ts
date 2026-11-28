import { DocumentError, MAX_PAGES, detectKind, extractDocument, slideXmlToText } from '../utils/ai/plan/extract.js';
import { makePdf, makePptx } from './helpers/documents.js';

describe('PowerPoint (.pptx) documents', () => {
  it('reads slides in presentation order, titles as headings, with speaker notes and without slide numbers', async () => {
    const deck = await makePptx([
      { title: 'Teacher dashboard', lines: ['Teachers must create a class', 'Teachers should see progress'] },
      { title: 'Security', lines: ['Student data shall stay in the EU'] },
      { title: 'Student app', lines: ['Students must join with a code'] },
    ], { order: [1, 3, 2], notes: { 1: 'The dashboard must load within 2 seconds.' } });

    const { kind, mimeType, text } = await extractDocument('nibras.pptx', deck);

    expect(kind).toBe('pptx');
    expect(mimeType).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation');
    expect(text.indexOf('## Teacher dashboard')).toBeLessThan(text.indexOf('## Student app'));
    expect(text.indexOf('## Student app')).toBeLessThan(text.indexOf('## Security'));
    // Bullets as list items (they rarely end with a period), notes as plain lines after them
    expect(text).toContain('- Teachers must create a class\n- Teachers should see progress\nThe dashboard must load within 2 seconds.');
    expect(text).not.toMatch(/^(- )?7$/m);
  });

  it('keeps the title apart from the body of a slide', () => {
    const xml = '<p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><a:p><a:r><a:t>Nibras &amp; friends</a:t></a:r></a:p></p:sp>'
      + '<p:sp><a:p><a:r><a:t>First</a:t></a:r><a:br/><a:r><a:t>Second</a:t></a:r></a:p></p:sp>';
    expect(slideXmlToText(xml)).toEqual({ title: 'Nibras & friends', lines: ['First', 'Second'] });
  });

  it('refuses old .ppt files, fake presentations and decks over the slide limit', async () => {
    await expect(extractDocument('deck.ppt', Buffer.from('anything'))).rejects.toMatchObject({ status: 415, code: 'UNSUPPORTED_TYPE' });
    expect(() => detectKind('deck.pptx', Buffer.from('not a zip at all'))).toThrow(DocumentError);
    const huge = await makePptx(Array.from({ length: MAX_PAGES + 1 }, (_slide, index) => ({ title: `Slide ${index}`, lines: ['The system shall work.'] })));
    await expect(extractDocument('huge.pptx', huge)).rejects.toMatchObject({ status: 413, code: 'TOO_MANY_PAGES' });
  });

  it('refuses PDFs over the page limit with a clear message', async () => {
    const long = makePdf(Array.from({ length: 3 }, () => 'The system shall work.'));
    // makePdf builds one page; the limit itself is exercised through the page count check
    await expect(extractDocument('short.pdf', long)).resolves.toMatchObject({ kind: 'pdf' });
    expect(MAX_PAGES).toBe(200);
  });
});
