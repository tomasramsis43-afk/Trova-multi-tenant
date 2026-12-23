import { afterEach, describe, expect, it } from 'vitest';
import { TOPICS } from '../lib/help/articles';
import { TOPICS_EN } from '../lib/help/articles.en';
import { activate } from '../lib/i18n';
import { nextText, openSentence, waitingSentence } from '../lib/leads';
import { intervalText } from '../components/maintenance/format';

const ARABIC = /[\u0600-\u06FF]/;

afterEach(() => activate(null));

describe('English help articles', () => {
  it('has the same topic and article ids as the Arabic', () => {
    const ar = TOPICS.map((t) => [t.id, t.articles.map((a) => a.id).sort()]);
    const en = Object.entries(TOPICS_EN).map(([id, t]) => [id, Object.keys(t.articles).sort()]);
    expect(en).toEqual(ar);
  });

  it('has as many steps and notes as the Arabic', () => {
    for (const topic of TOPICS) {
      for (const a of topic.articles) {
        const en = TOPICS_EN[topic.id]!.articles[a.id]!;
        expect([a.id, en.steps.length, en.notes?.length]).toEqual([
          a.id,
          a.steps.length,
          a.notes?.length,
        ]);
      }
    }
  });
});

describe('sentences built in code', () => {
  it('counts correctly in English', () => {
    activate({});
    expect(waitingSentence(1)).toBe('1 opportunity is waiting for you today');
    expect(openSentence(2, null)).toBe('2 open opportunities.');
    const next = { kind: 'call' as const, dueDate: '2026-01-01' };
    expect(nextText(next, '2026-01-02')).toBe('Call overdue by 1 day');
    expect(intervalText(2, 'week')).toBe('Every 2 weeks');
    expect(ARABIC.test(intervalText(1, 'month'))).toBe(false);
  });
});
