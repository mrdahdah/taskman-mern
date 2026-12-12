import { validateEmail } from '@/components/auth/validation';
import { parseNotesMarkdown, splitNoteItem } from '@/features/releases/lib/notesMarkdown';
import { ssoStartUrl } from '@/features/sso/api';
import { forgedJwt } from '@/features/quality/lib/securityChecks';
import { kebabCase, branchName } from '@/features/tasks/lib/devNames';
import { stageKeyFor } from '@/features/workflow/lib/stages';

const LS = String.fromCharCode(0x2028);
const BLANKS = ' '.repeat(30000);
const DASHES = '-'.repeat(30000);
const fast = (action: () => unknown) => {
  const started = performance.now();
  action();
  expect(performance.now() - started).toBeLessThan(1000);
};

describe('patterns keep their matches', () => {
  it('validates email addresses', () => {
    expect(validateEmail('name@company.com')).toBe('');
    expect(validateEmail('a@b.c.com')).toBe('');
    expect(validateEmail('a@b.c')).not.toBe('');
    expect(validateEmail('a@bc')).not.toBe('');
    expect(validateEmail('a@@b.com')).not.toBe('');
    expect(validateEmail('a b@c.com')).not.toBe('');
  });

  it('reads headings, bullets and keyed items', () => {
    expect(parseNotesMarkdown('##   Title\n-   one\n* two')).toEqual([
      { kind: 'heading', level: 2, text: 'Title' },
      { kind: 'list', items: ['one', 'two'] },
    ]);
    expect(parseNotesMarkdown('####   not a heading')).toEqual([{ kind: 'paragraph', text: '####   not a heading', muted: false }]);
    expect(splitNoteItem('WEB-12   Dark mode')).toEqual({ key: 'WEB-12', title: 'Dark mode' });
    expect(splitNoteItem('WEB-12')).toEqual({ key: '', title: 'WEB-12' });
  });

  it('trims dashes and slashes', () => {
    expect(kebabCase('--Hello, World!--')).toBe('hello-world');
    expect(kebabCase('---')).toBe('');
    expect(stageKeyFor('  In Review!! ', [])).toBe('in-review');
    expect(stageKeyFor('!!!', [])).toBe('stage');
    expect(branchName({ title: 'A'.repeat(100), type: 'task' }).endsWith('-')).toBe(false);
    expect(ssoStartUrl('google' as never, '/x')).toContain('/auth/sso/google/start?redirect=%2Fx');
  });

  it('builds an unsigned token without padding', () => {
    expect(forgedJwt()).not.toContain('=');
  });
});

describe('patterns stay linear on long runs', () => {
  it('does not backtrack on blanks or dashes', () => {
    fast(() => validateEmail(`a@${'.'.repeat(30000)} `));
    fast(() => parseNotesMarkdown(`#${BLANKS}${LS}`));
    fast(() => parseNotesMarkdown(`-${BLANKS}${LS}`));
    fast(() => splitNoteItem(`WEB-1${BLANKS}${LS}`));
    fast(() => kebabCase(`a${DASHES}!`));
    fast(() => stageKeyFor(`${DASHES}a${DASHES}!`, []));
  });
});
