import { combinedHash } from '../controllers/aiPlanController.js';
import { toClaudeMessages } from '../utils/ai/anthropicClient.js';
import { planCacheKey } from '../utils/ai/plan/planCache.js';
import { buildPlanMessages, buildPlanSystemPrompt } from '../utils/ai/plan/prompt.js';
import { shortenShared } from '../utils/ai/plan/text.js';

const options = { sprintLengthWeeks: 2, language: 'en' as const };

describe('shortenShared', () => {
  it('cuts nothing when the documents fit together', () => {
    const result = shortenShared(['a'.repeat(100), 'b'.repeat(200)], 1000);
    expect(result.map(item => item.truncated)).toEqual([false, false]);
  });

  it('gives a short file all its text and shares the rest between the longer ones', () => {
    const result = shortenShared(['s'.repeat(100), 'x'.repeat(5000), 'y'.repeat(5000)], 2000);
    expect(result[0]).toMatchObject({ truncated: false, text: 's'.repeat(100) });
    expect(result[1].truncated).toBe(true);
    expect(result[2].truncated).toBe(true);
    expect(result.reduce((sum, item) => sum + item.text.length, 0)).toBeLessThanOrEqual(2000);
    expect(Math.abs(result[1].text.length - result[2].text.length)).toBeLessThanOrEqual(1);
  });
});

describe('combinedHash and the cache key', () => {
  it('keeps one file hash as it is and ignores the upload order of several', () => {
    expect(combinedHash(['h1'])).toBe('h1');
    expect(combinedHash(['h1', 'h2', 'h3'])).toBe(combinedHash(['h3', 'h1', 'h2']));
    expect(combinedHash(['h1', 'h2'])).not.toBe(combinedHash(['h1', 'h3']));
  });

  it('changes the cache key with the set of files and the engine', () => {
    const input = {
      options: { projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '2030-01-07', teamSize: null, extraInstructions: '', language: 'en' },
      model: 'm', analyzer: 'ai', truncated: false,
    };
    const one = planCacheKey({ ...input, contentHash: combinedHash(['h1']) });
    const two = planCacheKey({ ...input, contentHash: combinedHash(['h1', 'h2']) });
    const swapped = planCacheKey({ ...input, contentHash: combinedHash(['h2', 'h1']) });
    expect(one).not.toBe(two);
    expect(two).toBe(swapped);
    expect(planCacheKey({ ...input, analyzer: 'rules', contentHash: combinedHash(['h1', 'h2']) })).not.toBe(two);
  });
});

describe('the multi-document prompt', () => {
  it('puts every document in its own numbered section, and names the attached PDFs', () => {
    const messages = buildPlanMessages({
      document: '',
      truncated: false,
      options,
      documents: [
        { name: 'brief.txt', text: 'The shop sells books.' },
        { name: 'scan.pdf', text: '', attached: true },
        { name: 'deck.pptx', text: 'Phase 1: catalogue' },
      ],
    }, 'BOUNDARY');
    const user = messages[1].content;
    expect(user).toContain('3 documents follow');
    expect(user).toContain('## Document 1: brief.txt');
    expect(user).toContain('## Document 2: scan.pdf');
    expect(user).toContain('attached to this message as PDF number 1');
    expect(user).toContain('## Document 3: deck.pptx');
    expect(user.match(/<<<BEGIN BOUNDARY/g)).toHaveLength(1);
  });

  it('asks for one project, epics from sections, subtasks on every item, foundations first and roadmap sprints', () => {
    const system = buildPlanSystemPrompt('B', options);
    expect(system).toMatch(/ONE project/);
    expect(system).toMatch(/epics from the sections/);
    expect(system).toMatch(/EVERY story and task gets 2 to 5/);
    expect(system).toMatch(/foundations first/i);
    expect(system).toMatch(/roadmap, phases or milestones/);
    expect(system).toMatch(/duplicate items/);
  });
});

describe('Claude messages with several PDFs', () => {
  it('sends one document block per PDF before the text', () => {
    const { turns } = toClaudeMessages([{ role: 'user', content: 'plan it', pdfs: ['AAA', 'BBB'] }]);
    const content = turns[0].content as { type: string }[];
    expect(content.map(block => block.type)).toEqual(['document', 'document', 'text']);
  });
});
