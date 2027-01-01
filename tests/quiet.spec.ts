import {expect, test} from '@playwright/test';
import {quietText} from '../src/quiet';
import {paceText} from '../src/usage';

const now = 1_800_000_000_000;
const six = 6 * 60 * 1000;

test('a working AI with no new activity for 6 min is marked, and TX does not stop it', () => {
  expect(quietText({status: 'working', limited: false, activeAt: now - six, now})).toBe('no activity for 6 min');
  expect(quietText({status: 'working', limited: false, activeAt: now - six + 1000, now})).toBe('');
});

test('quiet is not marked while waiting, at a limit, or while a long command still writes', () => {
  expect(quietText({status: 'waiting', limited: false, activeAt: now - six, now})).toBe('');
  expect(quietText({status: 'ready', limited: false, activeAt: now - six, now})).toBe('');
  expect(quietText({status: 'working', limited: true, activeAt: now - six, now})).toBe('');
  expect(quietText({status: 'working', limited: false, progress: true, wroteAt: now - 1000, activeAt: now - six, now})).toBe('');
  expect(quietText({status: 'working', limited: false, progress: true, wroteAt: now - six, activeAt: now - six, now})).toBe('no activity for 6 min');
});

test('a spinner that turns for hours without a new word is marked too', () => {
  const min = 60_000;
  expect(quietText({status: 'working', limited: false, progress: true, wroteAt: now - 100, activeAt: now - 19 * min, now})).toBe('');
  expect(quietText({status: 'working', limited: false, progress: true, wroteAt: now - 100, activeAt: now - 150 * min, now})).toBe('no activity for 150 min');
});

test('an old reading says nothing about how long the plan lasts', () => {
  const list = [{at: 1000, used: 10, resets: 30000}, {at: 1600, used: 12, resets: 30000}, {at: 2200, used: 14, resets: 30000}];
  expect(paceText(list, 2300)).toContain('at this pace');
  for (const later of [5000, 29000, 31000]) expect(paceText(list, later)).toBe('');
});

test('pace is shown only from enough readings, and only before the reset', () => {
  const resets = 1_800_000_000 + 10 * 3600;
  const sample = (at: number, used: number) => ({at, used, resets});
  // Two readings are not a pace.
  expect(paceText([sample(1000, 10), sample(1600, 14)], 1600)).toBe('');
  // Three readings closer than 10 minutes are not a pace.
  expect(paceText([sample(1000, 10), sample(1200, 12), sample(1400, 14)], 1400)).toBe('');
  // Used did not rise.
  expect(paceText([sample(1000, 20), sample(1600, 20), sample(2200, 20)], 2200)).toBe('');
  // 4 percent in 20 minutes, 86 percent left: used up in about 7 hours, before a reset 10 hours away.
  const text = paceText([sample(1000, 10), sample(1600, 12), sample(2200, 14)], 2200);
  expect(text).toBe('at this pace it is used up in about 7 hours (3 readings over 20 min)');
  // The same pace, but the reset comes first: nothing.
  expect(paceText([
    {at: 1000, used: 10, resets: 2200 + 3600},
    {at: 1600, used: 12, resets: 2200 + 3600},
    {at: 2200, used: 14, resets: 2200 + 3600},
  ], 2200)).toBe('');
});
