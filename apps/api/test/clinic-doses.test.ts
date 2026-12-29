import { describe, expect, it } from 'vitest';
import { dueTimes, localParts, zonedToUtc, type DoseSchedule } from '../src/clinic/doses.js';

const CAIRO = 'Africa/Cairo';
const at = (s: string) => new Date(s);
const order = (patch: Partial<DoseSchedule>): DoseSchedule => ({
  kind: 'times',
  everyHours: null,
  times: [8 * 60, 20 * 60],
  startAt: at('2027-01-01T00:00:00Z'),
  endAt: null,
  stoppedAt: null,
  ...patch,
});
const list = (o: DoseSchedule, from: string, to: string, zone = CAIRO) =>
  dueTimes(o, at(from), at(to), zone).map((d) => d.toISOString());

describe('due times', () => {
  it('keeps the clock time across both daylight-saving changes of Egypt', () => {
    // Summer time begins on 30 April 2027 and ends on 28 October 2027.
    expect(list(order({ times: [480] }), '2027-04-29T00:00:00Z', '2027-05-01T00:00:00Z')).toEqual([
      '2027-04-29T06:00:00.000Z',
      '2027-04-30T05:00:00.000Z',
    ]);
    expect(list(order({ times: [480] }), '2027-10-28T00:00:00Z', '2027-10-30T00:00:00Z')).toEqual([
      '2027-10-28T05:00:00.000Z',
      '2027-10-29T06:00:00.000Z',
    ]);
  });

  it('moves a skipped time forward and takes a repeated one once', () => {
    // 00:30 does not exist on 30 April: the clocks go from 00:00 to 01:00.
    const skipped = zonedToUtc('2027-04-30', 30, CAIRO);
    expect(localParts(skipped, CAIRO)).toEqual({ date: '2027-04-30', minute: 90 });
    // 23:30 happens twice on 28 October.
    expect(
      list(order({ times: [23 * 60 + 30] }), '2027-10-28T12:00:00Z', '2027-10-29T12:00:00Z'),
    ).toEqual(['2027-10-28T20:30:00.000Z']);
  });

  it('counts an interval in real hours from the start', () => {
    const every8 = order({ kind: 'interval', everyHours: 8, startAt: at('2027-04-29T18:00:00Z') });
    expect(list(every8, '2027-04-29T18:00:00Z', '2027-04-30T18:00:00Z')).toEqual([
      '2027-04-29T18:00:00.000Z',
      '2027-04-30T02:00:00.000Z',
      '2027-04-30T10:00:00.000Z',
    ]);
    // A window that starts between two doses.
    expect(list(every8, '2027-04-30T03:00:00Z', '2027-04-30T11:00:00Z')).toEqual([
      '2027-04-30T10:00:00.000Z',
    ]);
  });

  it('respects the start, the end and a stop', () => {
    const o = order({
      startAt: at('2027-01-02T07:00:00Z'),
      endAt: at('2027-01-03T06:00:00Z'),
    });
    expect(list(o, '2027-01-01T00:00:00Z', '2027-01-08T00:00:00Z')).toEqual([
      '2027-01-02T18:00:00.000Z',
      '2027-01-03T06:00:00.000Z',
    ]);
    const stopped = { ...o, stoppedAt: at('2027-01-03T06:00:00Z') };
    expect(list(stopped, '2027-01-01T00:00:00Z', '2027-01-08T00:00:00Z')).toEqual([
      '2027-01-02T18:00:00.000Z',
    ]);
  });

  it('has one time for a single dose and none when needed', () => {
    const once = order({ kind: 'once' });
    expect(list(once, '2027-01-01T00:00:00Z', '2027-01-02T00:00:00Z')).toEqual([
      '2027-01-01T00:00:00.000Z',
    ]);
    expect(list(once, '2027-01-02T00:00:00Z', '2027-01-03T00:00:00Z')).toEqual([]);
    expect(list(order({ kind: 'prn' }), '2027-01-01T00:00:00Z', '2027-01-02T00:00:00Z')).toEqual(
      [],
    );
  });
});
