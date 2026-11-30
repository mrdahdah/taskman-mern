import JSZip from 'jszip';
import {
  InflateLimitError,
  looksLikeEmailAddress,
  readZipText,
  stripCodeFence,
  trimLineEnds,
  trimTrailingSlashes,
} from '../utils/safeText.js';

describe('stripCodeFence', () => {
  it('unwraps a fenced JSON answer, with or without the json tag', () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('  ```JSON {"a":1} ```  ')).toBe('{"a":1}');
    expect(stripCodeFence('```\n[1,2]\n```')).toBe('[1,2]');
  });

  it('leaves unfenced or half-fenced text as it is (trimmed)', () => {
    expect(stripCodeFence('  {"a":1} ')).toBe('{"a":1}');
    expect(stripCodeFence('```json\n{"a":1}')).toBe('```json\n{"a":1}');
    expect(stripCodeFence('```')).toBe('```');
  });

  it('stays fast on a long hostile input', () => {
    const hostile = '```' + ' '.repeat(200_000) + 'x';
    const started = Date.now();
    stripCodeFence(hostile);
    expect(Date.now() - started).toBeLessThan(100);
  });
});

describe('trimTrailingSlashes', () => {
  it('removes every trailing slash and nothing else', () => {
    expect(trimTrailingSlashes('https://host/api///')).toBe('https://host/api');
    expect(trimTrailingSlashes('/')).toBe('');
    expect(trimTrailingSlashes('a/b')).toBe('a/b');
    expect(trimTrailingSlashes('')).toBe('');
  });
});

describe('trimLineEnds', () => {
  it('removes spaces and tabs at line ends only', () => {
    expect(trimLineEnds('a  \n\tb\t\nc')).toBe('a\n\tb\nc');
    expect(trimLineEnds('x \t ')).toBe('x');
  });
});

describe('looksLikeEmailAddress', () => {
  it.each([
    ['dev@taskman.test', true],
    ['first.last@sub.example.org', true],
    ['no-at.example.com', false],
    ['two@@example.com', false],
    ['a@b@example.com', false],
    ['@example.com', false],
    ['name@domain', false],
    ['name@.com', false],
    ['name@domain.', false],
    ['spa ce@example.com', false],
    [`${'a'.repeat(250)}@x.io`, false],
  ])('%s -> %s', (value, expected) => {
    expect(looksLikeEmailAddress(value)).toBe(expected);
  });
});

describe('readZipText', () => {
  const zipWith = async (content: string): Promise<JSZip.JSZipObject> => {
    const zip = new JSZip();
    zip.file('part.xml', content);
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const loaded = await JSZip.loadAsync(bytes);
    return loaded.file('part.xml') as JSZip.JSZipObject;
  };

  it('reads an entry under the limit as UTF-8 text', async () => {
    const entry = await zipWith('<p>مرحبا — hello</p>');
    await expect(readZipText(entry, 1024)).resolves.toBe('<p>مرحبا — hello</p>');
  });

  it('stops inflating past the limit', async () => {
    const entry = await zipWith('x'.repeat(200_000));
    await expect(readZipText(entry, 10_000)).rejects.toBeInstanceOf(InflateLimitError);
  });

  it('enforces the limit even when the archive understates the size', async () => {
    const entry = await zipWith('y'.repeat(200_000));
    // Forge the declared size, as a zip bomb would
    (entry as unknown as { _data: { uncompressedSize: number } })._data.uncompressedSize = 10;
    await expect(readZipText(entry, 10_000)).rejects.toBeInstanceOf(InflateLimitError);
  });
});
