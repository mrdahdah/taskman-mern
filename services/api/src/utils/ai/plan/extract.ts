import type JSZip from 'jszip';

/** JSZip is loaded with the first Word or PowerPoint upload, not when the API starts. */
const loadZip = async (buffer: Buffer): Promise<JSZip> => (await import('jszip')).default.loadAsync(buffer);
import { pageText, type PdfTextItem } from './pdfText.js';
import { normalizeText } from './text.js';
import { readZipText } from '../../safeText.js';

// Turns an uploaded requirements document into plain text. The file type is decided by its extension AND its first
// bytes (the type the browser declares is never trusted), and nothing is written anywhere: the file stays in memory.

export type DocumentKind = 'pdf' | 'docx' | 'pptx' | 'text';

export const DOCUMENT_MIME: Record<DocumentKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  text: 'text/plain',
};

/** Accepted extensions (a map lookup, not a property read from user input). */
const EXTENSIONS = new Map<string, DocumentKind>([
  ['pdf', 'pdf'], ['docx', 'docx'], ['pptx', 'pptx'], ['txt', 'text'], ['md', 'text'], ['markdown', 'text'],
]);

/** Pages of a PDF or slides of a presentation; longer documents are refused with a clear message. */
export const MAX_PAGES = 200;
/** Stop reading once this many characters are collected (the model never sees more than the configured budget). */
const MAX_COLLECTED_CHARS = 2_000_000;
const MAX_DOCX_ENTRIES = 5000;
/** Sum of the uncompressed sizes a DOCX may declare (guards against zip bombs). */
const MAX_DOCX_UNCOMPRESSED = 60 * 1024 * 1024;
const MAX_DOCX_XML = 40 * 1024 * 1024;

/** A refusal with an HTTP status and a stable code the web app can react to. */
export class DocumentError extends Error {
  constructor(readonly status: 413 | 415 | 422, readonly code: string, message: string) {
    super(message);
    this.name = 'DocumentError';
  }
}

export const extensionOf = (fileName: string): string => {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
};

const startsWith = (buffer: Buffer, bytes: number[]): boolean =>
  buffer.length >= bytes.length && bytes.every((byte, index) => buffer[index] === byte);

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]; // PK\x03\x04
const UTF16_MARKS = [[0xff, 0xfe], [0xfe, 0xff]];

/** Decides the kind from extension and first bytes; both must agree. Throws a 415 `DocumentError` otherwise. */
export const detectKind = (fileName: string, buffer: Buffer): DocumentKind => {
  const extension = extensionOf(fileName);
  if (extension === 'doc') throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'Old .doc files are not supported. Save the document as .docx, PDF or plain text.');
  if (extension === 'ppt') throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'Old .ppt files are not supported. Save the presentation as .pptx or PDF.');
  const kind = EXTENSIONS.get(extension);
  if (!kind) throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'Upload a PDF, Word (.docx), PowerPoint (.pptx), text or Markdown file.');

  if (kind === 'pdf' && !startsWith(buffer, PDF_MAGIC)) throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'This file is not a real PDF.');
  if (kind === 'docx' && !startsWith(buffer, ZIP_MAGIC)) throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'This file is not a real DOCX document.');
  if (kind === 'pptx' && !startsWith(buffer, ZIP_MAGIC)) throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'This file is not a real PowerPoint (.pptx) presentation.');
  if (kind === 'text') {
    if (UTF16_MARKS.some(mark => startsWith(buffer, mark))) throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'Text files must be saved as UTF-8.');
    // A NUL byte never appears in UTF-8 text; it means a binary file with a text name
    if (buffer.subarray(0, 8192).includes(0)) throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'This file is not a text file.');
  }
  return kind;
};

// ----------------------------------------------------------------
// Readers
// ----------------------------------------------------------------
const readText = (buffer: Buffer): string => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'Text files must be saved as UTF-8.');
  }
};

const XML_ENTITIES = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);

const decodeEntities = (text: string): string =>
  text.includes('&')
    ? text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g, (whole, name: string) => {
      if (name.startsWith('#')) {
        const code = name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      }
      return XML_ENTITIES.get(name) ?? whole;
    })
    : text;

/**
 * The text of a Word document body (word/document.xml): paragraphs, line breaks, tabs and table cells. A single linear
 * scan with `indexOf` (no backtracking regular expressions), so a hostile file cannot make it slow.
 */
export const wordXmlToText = (xml: string): string => {
  let out = '';
  let inText = false;
  let position = 0;
  while (position < xml.length) {
    const open = xml.indexOf('<', position);
    if (open === -1) {
      if (inText) out += decodeEntities(xml.slice(position));
      break;
    }
    if (inText && open > position) out += decodeEntities(xml.slice(position, open));
    const close = xml.indexOf('>', open + 1);
    if (close === -1) break;
    const raw = xml.slice(open + 1, close);
    position = close + 1;

    const closing = raw.startsWith('/');
    const selfClosing = raw.endsWith('/');
    const body = closing ? raw.slice(1) : raw;
    let end = 0;
    while (end < body.length && body[end] !== ' ' && body[end] !== '/' && body[end] !== '\n' && body[end] !== '\t') end += 1;
    const name = body.slice(0, end);

    if (name === 'w:t') inText = !closing && !selfClosing;
    else if (closing && name === 'w:p') out += '\n';
    else if (!closing && (name === 'w:br' || name === 'w:cr')) out += '\n';
    else if (!closing && name === 'w:tab') out += '\t';
    else if (closing && name === 'w:tc') out += '\t';
    else if (closing && name === 'w:tr') out += '\n';
  }
  return out;
};

const readDocx = async (buffer: Buffer): Promise<string> => {
  let zip: JSZip;
  try {
    zip = await loadZip(buffer); // NOSONAR: entry count, declared sizes and readZipText's hard inflate cap bound the expansion
  } catch {
    throw new DocumentError(422, 'UNREADABLE', 'This DOCX file is damaged and could not be read.');
  }
  const entries = Object.values(zip.files);
  if (entries.length > MAX_DOCX_ENTRIES) throw new DocumentError(422, 'UNREADABLE', 'This DOCX file is not a normal document.');
  const sizeOf = (entry: JSZip.JSZipObject): number => (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  const total = entries.reduce((sum, entry) => sum + sizeOf(entry), 0);
  const body = zip.file('word/document.xml');
  if (!body) throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'This file is not a real DOCX document.');
  if (total > MAX_DOCX_UNCOMPRESSED || sizeOf(body) > MAX_DOCX_XML) {
    throw new DocumentError(422, 'UNREADABLE', 'This DOCX file expands to far more than a normal document.');
  }
  try {
    return wordXmlToText(await readZipText(body, MAX_DOCX_XML));
  } catch {
    throw new DocumentError(422, 'UNREADABLE', 'This DOCX file could not be read.');
  }
};

// ----------------------------------------------------------------
// PowerPoint (.pptx)
// ----------------------------------------------------------------
/** Placeholders that hold no content worth planning from (slide number, date, footer, the slide picture in notes). */
const SKIPPED_PLACEHOLDERS = new Set(['sldNum', 'dt', 'ftr', 'hdr', 'sldImg']);
const TITLE_PLACEHOLDERS = new Set(['title', 'ctrTitle']);

export interface SlideText {
  title: string;
  lines: string[];
}

/** Value of `name="..."` in the attributes of one tag (a fixed-string search, no regular expression). */
const attribute = (tag: string, name: string): string => {
  const marker = `${name}="`;
  const start = tag.indexOf(marker);
  if (start === -1) return '';
  const end = tag.indexOf('"', start + marker.length);
  return end === -1 ? '' : tag.slice(start + marker.length, end);
};

/**
 * The text of one slide (or notes page): the title placeholder apart, the other shapes as lines, one per paragraph.
 * A single linear scan like `wordXmlToText`.
 */
export const slideXmlToText = (xml: string): SlideText => {
  const title: string[] = [];
  const lines: string[] = [];
  let shape: 'title' | 'skip' | 'body' = 'body';
  let paragraph = '';
  let inText = false;
  let position = 0;
  const endParagraph = () => {
    const text = paragraph.replace(/\s+/g, ' ').trim();
    if (text && shape === 'title') title.push(text);
    else if (text && shape === 'body') lines.push(text);
    paragraph = '';
  };
  while (position < xml.length) {
    const open = xml.indexOf('<', position);
    if (open === -1) break;
    if (inText && open > position) paragraph += decodeEntities(xml.slice(position, open));
    const close = xml.indexOf('>', open + 1);
    if (close === -1) break;
    const raw = xml.slice(open + 1, close);
    position = close + 1;
    const closing = raw.startsWith('/');
    const body = closing ? raw.slice(1) : raw;
    let end = 0;
    while (end < body.length && body[end] !== ' ' && body[end] !== '/' && body[end] !== '\n' && body[end] !== '\t') end += 1;
    const name = body.slice(0, end);

    if (name === 'a:t') inText = !closing && !raw.endsWith('/');
    else if (name === 'p:sp' && !closing) shape = 'body';
    else if (name === 'p:ph' && !closing) {
      const type = attribute(raw, 'type');
      if (TITLE_PLACEHOLDERS.has(type)) shape = 'title';
      else if (SKIPPED_PLACEHOLDERS.has(type)) shape = 'skip';
    } else if ((name === 'a:p' && closing) || (name === 'a:br' && !closing)) endParagraph();
  }
  endParagraph();
  return { title: title.join(' '), lines };
};

/** Targets of a relationships file by id (`rId3` -> `slides/slide2.xml`). */
const relationsOf = (xml: string): Map<string, string> => {
  const map = new Map<string, string>();
  let position = 0;
  for (;;) {
    const start = xml.indexOf('<Relationship ', position);
    if (start === -1) break;
    const end = xml.indexOf('>', start);
    if (end === -1) break;
    const tag = xml.slice(start, end);
    map.set(attribute(tag, 'Id'), attribute(tag, 'Target'));
    position = end + 1;
  }
  return map;
};

/** Resolves a relationship target against the folder of the part that refers to it. */
const resolvePart = (folder: string, target: string): string => {
  const parts = `${folder}/${target}`.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
};

/** Slides in presentation order (not file name order: decks are often reordered). */
const slidePaths = (presentationXml: string, relations: Map<string, string>): string[] => {
  const paths: string[] = [];
  let position = 0;
  for (;;) {
    const start = presentationXml.indexOf('<p:sldId ', position);
    if (start === -1) break;
    const end = presentationXml.indexOf('>', start);
    if (end === -1) break;
    const target = relations.get(attribute(presentationXml.slice(start, end), 'r:id'));
    if (target) paths.push(resolvePart('ppt', target));
    position = end + 1;
  }
  return paths;
};

/** Every slide as a Markdown section: its title as a heading, its text, then its speaker notes. */
const readPptx = async (buffer: Buffer): Promise<string> => {
  let zip: JSZip;
  try {
    zip = await loadZip(buffer); // NOSONAR: entry count, declared sizes and readZipText's hard inflate cap bound the expansion
  } catch {
    throw new DocumentError(422, 'UNREADABLE', 'This PowerPoint file is damaged and could not be read.');
  }
  const entries = Object.values(zip.files);
  if (entries.length > MAX_DOCX_ENTRIES) throw new DocumentError(422, 'UNREADABLE', 'This PowerPoint file is not a normal presentation.');
  const sizeOf = (entry: JSZip.JSZipObject): number => (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  if (entries.reduce((sum, entry) => sum + sizeOf(entry), 0) > MAX_DOCX_UNCOMPRESSED) {
    throw new DocumentError(422, 'UNREADABLE', 'This PowerPoint file expands to far more than a normal presentation.');
  }
  const presentation = zip.file('ppt/presentation.xml');
  const presentationRels = zip.file('ppt/_rels/presentation.xml.rels');
  if (!presentation || !presentationRels) throw new DocumentError(415, 'UNSUPPORTED_TYPE', 'This file is not a real PowerPoint (.pptx) presentation.');

  try {
    const paths = slidePaths(await readZipText(presentation, MAX_DOCX_XML), relationsOf(await readZipText(presentationRels, MAX_DOCX_XML)));
    if (paths.length > MAX_PAGES) {
      throw new DocumentError(413, 'TOO_MANY_PAGES', `This presentation has ${paths.length} slides. The limit is ${MAX_PAGES}; split it and upload the parts.`);
    }
    const sections: string[] = [];
    let collected = 0;
    for (const [index, path] of paths.entries()) {
      if (collected >= MAX_COLLECTED_CHARS) break;
      const slide = zip.file(path);
      if (!slide || sizeOf(slide) > MAX_DOCX_XML) continue;
      const { title, lines } = slideXmlToText(await readZipText(slide, MAX_DOCX_XML));

      // Speaker notes often hold the detail behind a slide's bullets
      const folder = path.slice(0, path.lastIndexOf('/'));
      const rels = zip.file(`${folder}/_rels/${path.slice(folder.length + 1)}.rels`);
      let notes: string[] = [];
      if (rels) {
        const notesTarget = [...relationsOf(await readZipText(rels, MAX_DOCX_XML)).values()].find(target => target.includes('notesSlide'));
        const notesPart = notesTarget ? zip.file(resolvePart(folder, notesTarget)) : null;
        if (notesPart && sizeOf(notesPart) <= MAX_DOCX_XML) notes = slideXmlToText(await readZipText(notesPart, MAX_DOCX_XML)).lines;
      }

      if (!title && lines.length === 0 && notes.length === 0) continue;
      // Bullets as Markdown list items: slide bullets rarely end with a period, and without the marker a reader
      // cannot tell two bullets from one wrapped sentence. Speaker notes stay plain lines after them.
      const section = [`## ${title || `Slide ${index + 1}`}`, ...lines.map(line => `- ${line}`), ...notes].join('\n');
      sections.push(section);
      collected += section.length;
    }
    return sections.join('\n\n');
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    throw new DocumentError(422, 'UNREADABLE', 'This PowerPoint file could not be read.');
  }
};

const readPdf = async (buffer: Buffer): Promise<string> => {
  // Loaded on first use: the PDF reader is large and most requests never need it
  const { getDocumentProxy } = await import('unpdf');
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  // isEvalSupported: false keeps PDF.js from compiling fonts with eval (untrusted uploads). unpdf's types omit this
  // real PDF.js option, hence the intersection (SonarQube S4335 flags it; it is needed, not an empty type).
  const options: NonNullable<Parameters<typeof getDocumentProxy>[1]> & { isEvalSupported: boolean } = { isEvalSupported: false, useSystemFonts: false, verbosity: 0 };
  try {
    // A copy: PDF.js takes ownership of the array it is given
    pdf = await getDocumentProxy(new Uint8Array(buffer), options);
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'PasswordException') {
      throw new DocumentError(422, 'UNREADABLE', 'This PDF is password protected. Remove the password and upload it again.');
    }
    throw new DocumentError(422, 'UNREADABLE', 'This PDF is damaged and could not be read.');
  }
  try {
    const pages: string[] = [];
    let collected = 0;
    if (pdf.numPages > MAX_PAGES) {
      throw new DocumentError(413, 'TOO_MANY_PAGES', `This PDF has ${pdf.numPages} pages. The limit is ${MAX_PAGES}; split it and upload the parts.`);
    }
    const last = pdf.numPages;
    for (let number = 1; number <= last && collected < MAX_COLLECTED_CHARS; number += 1) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      // Lines in reading order (right-to-left scripts included), see pdfText.ts
      const text = pageText(content.items as PdfTextItem[]);
      pages.push(text);
      collected += text.length;
      page.cleanup();
    }
    return pages.join('\n\n');
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    throw new DocumentError(422, 'UNREADABLE', 'This PDF could not be read.');
  } finally {
    await pdf.loadingTask.destroy().catch(() => undefined);
  }
};

/** Pages checked for pictures: a scan or an infographic shows them on its first pages. */
const PICTURE_SCAN_PAGES = 10;

/**
 * Whether a PDF draws any picture (a scan, an infographic, a photo) on its first pages. Used for PDFs without a text
 * layer: those with pictures can be read by the AI engine, a blank one is refused without spending a request.
 */
export const pdfHasPictures = async (buffer: Buffer): Promise<boolean> => {
  const { getDocumentProxy, getResolvedPDFJS } = await import('unpdf');
  const { OPS } = await getResolvedPDFJS();
  const pictures = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat]);
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer), { isEvalSupported: false, useSystemFonts: false, verbosity: 0 } as never);
    for (let number = 1; number <= Math.min(pdf.numPages, PICTURE_SCAN_PAGES); number += 1) {
      const page = await pdf.getPage(number);
      const operators = await page.getOperatorList();
      page.cleanup();
      if (operators.fnArray.some(op => pictures.has(op))) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    await pdf?.loadingTask.destroy().catch(() => undefined);
  }
};

export interface ExtractedDocument {
  kind: DocumentKind;
  mimeType: string;
  /** Cleaned text of the whole document (not yet shortened for the model). */
  text: string;
}

/** Extracts the cleaned text of an uploaded file. Throws `DocumentError` (415 wrong type, 413 too many pages, 422 unreadable or empty). */
export const extractDocument = async (fileName: string, buffer: Buffer): Promise<ExtractedDocument> => {
  const kind = detectKind(fileName, buffer);
  const readers: Record<DocumentKind, () => Promise<string> | string> = {
    pdf: () => readPdf(buffer),
    docx: () => readDocx(buffer),
    pptx: () => readPptx(buffer),
    text: () => readText(buffer),
  };
  const raw = await readers[kind]();
  const text = normalizeText(raw.slice(0, MAX_COLLECTED_CHARS));
  if (text.replace(/\s/g, '').length < 20) {
    throw new DocumentError(422, 'EMPTY_DOCUMENT', kind === 'pdf'
      ? 'No readable text was found in this PDF. If it is a scan, run it through text recognition (OCR) first.'
      : 'This document has no readable text.');
  }
  return { kind, mimeType: DOCUMENT_MIME[kind], text };
};
