import type JSZip from 'jszip';

// Small text helpers written as linear scans, used where a regular expression could backtrack on long or crafted
// input (SonarJS slow-regex), and a zip reader that stops inflating at a hard limit (no-unsafe-unzip).

/** Removes a Markdown code fence around a model answer (```json ... ```), without a backtracking pattern. */
export const stripCodeFence = (raw: string): string => {
  const text = raw.trim();
  // Same contract as /^```(?:json)?\s*([\s\S]*?)\s*```$/i: both fences present, optional "json" tag
  if (text.length < 6 || !text.startsWith('```') || !text.endsWith('```')) return text;
  let inner = text.slice(3, -3);
  if (inner.slice(0, 4).toLowerCase() === 'json') inner = inner.slice(4);
  return inner.trim();
};

/** "https://host/api///" -> "https://host/api" */
export const trimTrailingSlashes = (value: string): string => {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
};

const isBlank = (char: string): boolean => char === ' ' || char === '\t';

/** Removes spaces and tabs at the end of every line. */
export const trimLineEnds = (text: string): string =>
  text.split('\n').map(line => {
    let end = line.length;
    while (end > 0 && isBlank(line[end - 1])) end -= 1;
    return line.slice(0, end);
  }).join('\n');

const hasWhitespace = (value: string): boolean => {
  for (const char of value) if (char.trim() === '') return true;
  return false;
};

/** name@domain.tld shape: one @, no whitespace, a dot inside the domain. Not a full RFC 5322 check. */
export const looksLikeEmailAddress = (value: string): boolean => {
  if (value.length > 254 || hasWhitespace(value)) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const domain = value.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return dot > 0 && dot < domain.length - 1;
};

/** Thrown when an archive entry inflates past its limit (a zip bomb, or a file far larger than a document). */
export class InflateLimitError extends Error {
  constructor() {
    super('archive entry too large');
    this.name = 'InflateLimitError';
  }
}

interface ZipStream {
  on(event: 'data', listener: (chunk: Uint8Array) => void): ZipStream;
  on(event: 'error', listener: (error: Error) => void): ZipStream;
  on(event: 'end', listener: () => void): ZipStream;
  pause(): ZipStream;
  resume(): ZipStream;
}

/**
 * Reads one zip entry as UTF-8 text, inflating it as a stream and stopping at `maxBytes` of actual output. The sizes
 * an archive declares can be forged, so they are only a first filter; this is the limit that holds.
 */
export const readZipText = (entry: JSZip.JSZipObject, maxBytes: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let settled = false;
    // internalStream is public JSZip API (v3) but missing from its type definitions
    const stream = (entry as unknown as { internalStream: (type: 'uint8array') => ZipStream }).internalStream('uint8array');
    stream
      .on('data', (chunk: Uint8Array) => {
        if (settled) return;
        total += chunk.length;
        if (total > maxBytes) {
          settled = true;
          stream.pause();
          reject(new InflateLimitError());
          return;
        }
        chunks.push(chunk);
      })
      .on('error', (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      })
      .on('end', () => {
        if (settled) return;
        settled = true;
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        resolve(new TextDecoder('utf-8').decode(bytes));
      })
      .resume();
  });
