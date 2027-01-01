import {expect, test, type Page} from '@playwright/test';
import {opened} from './shell-fixture';

const message = (over: Record<string, unknown> = {}) => ({
  id: 1, exchange: 1, exchangeKey: 'room:1', key: 'room:1', number: 1,
  from: 'Claude', to: 'Codex', text: 'First line\nSecond line\n<script>window.bad=true</script>\n' + ('longword'.repeat(1200)),
  at: 1798434000, state: 'waiting', note: '', needsUser: true, ...over,
});

async function openMessages(page: Page, messages: unknown[], summaries: unknown[] = []) {
  await opened(page);
  await page.evaluate(({messages, summaries}) => {
    const w = window as any;
    w.historyFrozen = true;
    w.talkHistory = {messages, summaries};
  }, {messages, summaries});
  await expect(page.locator('#talk-log')).toHaveText('Messages');
  await page.locator('#talk-log').click();
  await expect(page.locator('#talk-dialog')).toBeVisible();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#talk-dialog')!).transform === 'none');
}

test('360 px long literal messages, two-line preview, keyboard and no horizontal overflow', async ({page}) => {
  await page.setViewportSize({width: 360, height: 740});
  await openMessages(page, [message()]);
  const text = page.locator('.talk-message-text');
  expect(await text.evaluate(e => e.getBoundingClientRect().height)).toBeLessThanOrEqual(49);
  await expect(page.locator('#talk-dialog article script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).bad)).toBeUndefined();
  const more = page.getByRole('button', {name: 'Show all', exact: true});
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', {name: 'Show less', exact: true})).toBeFocused();
  await expect(text).toContainText('<script>');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({path: 'test-results/talk-history-360.png'});
});

test('arrivals keep scroll, element position, selection and keyboard focus until requested', async ({page}) => {
  const rows = Array.from({length: 12}, (_, i) => message({id: i + 1, key: 'room:' + i, exchangeKey: 'room:' + i, exchange: i, text: 'Message ' + i}));
  await openMessages(page, rows);
  const list = page.locator('.talk-exchanges'), button = page.getByRole('button', {name: 'Delete', exact: true}).nth(4);
  await button.focus();
  await list.evaluate(e => e.scrollTop = 240);
  const top = await list.evaluate(e => e.scrollTop), box = await button.boundingBox();
  await page.evaluate(next => { (window as any).talkHistory = {messages: next, summaries: []}; }, [...rows, message({id: 13, key: 'room:12', exchangeKey: 'room:12', exchange: 12, text: 'Message 12'})]);
  await page.waitForTimeout(1700);
  await expect(button).toBeFocused();
  expect(await list.evaluate(e => e.scrollTop)).toBe(top);
  expect(await button.boundingBox()).toEqual(box);
  await expect(page.locator('#talk-dialog article')).toHaveCount(12);
  await page.getByRole('button', {name: 'Show new messages'}).click();
  await expect(page.locator('#talk-dialog article')).toHaveCount(13);
});

test('AI filter, search, factual failures and labelled small-AI summary', async ({page}) => {
  await openMessages(page, [
    message({state: 'failed', note: 'That terminal was closed.', needsUser: false}),
    message({id: 2, key: 'room:2', exchangeKey: 'room:2', from: 'Grok', to: 'Claude', text: 'Find bananas'}),
  ], [{exchange: 'room:1', text: 'Local summary', source: 'local model'}]);
  await expect(page.locator('.talk-summary')).toContainText('Summary from a small AI');
  await expect(page.locator('.talk-exchange').first()).toContainText('1 not delivered');
  await page.getByLabel('Filter by AI').selectOption('Grok');
  await expect(page.locator('#talk-dialog article')).toHaveCount(1);
  await page.getByLabel('Search messages').fill('bananas');
  await expect(page.locator('#talk-dialog article')).toHaveCount(1);
  await page.getByLabel('Search messages').fill('missing');
  await expect(page.locator('#talk-dialog article')).toHaveCount(0);
});

test('delete one and delete all require the user action and remove saved text', async ({page}) => {
  await openMessages(page, [message(), message({id: 2, key: 'other:1', exchangeKey: 'other:1'})]);
  await page.getByRole('button', {name: 'Delete', exact: true}).first().click();
  await expect(page.locator('#talk-dialog article')).toHaveCount(2);
  await page.locator('#talk-delete-confirm').click();
  await expect(page.locator('#talk-dialog article')).toHaveCount(1);
  await page.getByRole('button', {name: 'Delete all', exact: true}).click();
  await page.locator('#talk-delete-confirm').click();
  await expect(page.locator('#talk-dialog article')).toHaveCount(0);
});

test('export previews one exchange as literal Markdown and downloads only after Save', async ({page}) => {
  await openMessages(page, [message({text: '<b>private</b>\n# Not a heading'}), message({id: 2, key: 'other:1', exchangeKey: 'other:1', text: 'Excluded'})]);
  const downloads: unknown[] = [];
  page.on('download', d => downloads.push(d));
  await page.getByRole('button', {name: 'Export…'}).first().click();
  await expect(page.locator('#talk-export pre')).toContainText('    <b>private</b>');
  await expect(page.locator('#talk-export pre')).not.toContainText('Excluded');
  expect(downloads).toHaveLength(0);
  await expect(page.locator('#talk-export pre b')).toHaveCount(0);
  await page.locator('#talk-export-save').click();
  await expect(page.locator('#talk-export')).toHaveCount(0);
  expect(downloads).toHaveLength(0);
  const exported = await page.evaluate(() => (window as any).calls.filter((x: any) => x.c === 'terminal_talk_export').map((x: any) => x.a.text));
  expect(exported).toHaveLength(1);
  expect(exported[0]).toContain('    <b>private</b>');
  expect(exported[0]).not.toContain('Excluded');
});

test('another window deletion clears visible text without applying buffered arrivals', async ({page}) => {
  await openMessages(page, [message({text: 'Erase this'})]);
  await page.evaluate(() => {
    const w = window as any;
    w.talkHistory = {messages: [
      {id: 1, exchange: 1, exchangeKey: 'room:1', key: 'room:1', number: 1, from: 'Claude', to: 'Codex', text: 'Erase this', at: 1798434000, state: 'waiting', note: ''},
      {id: 2, exchange: 2, exchangeKey: 'room:2', key: 'room:2', number: 1, from: 'Claude', to: 'Codex', text: 'Buffered', at: 1798434000, state: 'waiting', note: ''},
    ], summaries: []};
  });
  await page.waitForTimeout(1700);
  await expect(page.locator('#talk-dialog article')).toHaveCount(1);
  await page.evaluate(() => {
    (window as any).talkHistory = {messages: [
      {id: 2, exchange: 2, exchangeKey: 'room:2', key: 'room:2', number: 1, from: 'Claude', to: 'Codex', text: 'Buffered', at: 1798434000, state: 'waiting', note: ''},
    ], summaries: []};
  });
  await expect(page.locator('#talk-dialog article')).toHaveCount(0, {timeout: 4000});
  await page.getByRole('button', {name: 'Show new messages'}).click();
  await expect(page.locator('#talk-dialog article')).toHaveCount(1);
});

test('unconfirmed is distinct from failure and errors clear after identical successful data', async ({page}) => {
  await openMessages(page, [message({state: 'unconfirmed', needsUser: false})]);
  await expect(page.locator('#talk-dialog article')).toContainText('Not delivered');
  await expect(page.locator('.talk-exchange>p')).toContainText('1 not delivered');
  await expect(page.locator('.talk-exchange>p')).not.toContainText('answered');
  await page.evaluate(() => { (window as any).failHistory = 'busy'; });
  await expect(page.locator('.talk-history-status')).toContainText('busy', {timeout: 4000});
  await page.evaluate(() => { (window as any).failHistory = false; });
  await expect(page.locator('.talk-history-status')).not.toContainText('busy', {timeout: 4000});
});

test('closing the viewer closes pending delete and export dialogs', async ({page}) => {
  await openMessages(page, [message()]);
  await page.getByRole('button', {name: 'Delete', exact: true}).click();
  await expect(page.locator('#talk-delete')).toBeVisible();
  await page.locator('#talk-delete-cancel').click();
  await expect(page.locator('#talk-delete')).toHaveCount(0);
  await page.locator('#talk-close').click();
  await expect(page.locator('#talk-dialog')).toHaveCount(0);
});

test('explicit refresh preserves the visible message anchor when an earlier exchange grows', async ({page}) => {
  const rows = Array.from({length: 12}, (_, i) => message({id: i + 1, key: 'anchor:' + i, exchangeKey: 'group:' + i, text: 'Short ' + i}));
  await openMessages(page, rows);
  const list = page.locator('.talk-exchanges');
  await list.evaluate(e => e.scrollTop = 600);
  const anchor = await list.evaluate(e => [...e.querySelectorAll<HTMLElement>('[data-message-key]')].find(n => n.getBoundingClientRect().bottom > e.getBoundingClientRect().top)!.dataset.messageKey);
  const before = await page.locator('[data-message-key="' + anchor + '"]').evaluate(e => e.getBoundingClientRect().top);
  await page.evaluate(next => { (window as any).talkHistory = {messages: next, summaries: []}; }, [rows[0], message({id: 99, key: 'added', exchangeKey: 'group:0', text: 'New earlier reply'}), ...rows.slice(1)]);
  await expect(page.getByRole('button', {name: 'Show new messages'})).toBeEnabled({timeout: 4000});
  await page.getByRole('button', {name: 'Show new messages'}).click();
  expect(await page.locator('[data-message-key="' + anchor + '"]').evaluate(e => e.getBoundingClientRect().top)).toBeCloseTo(before, 0);
});

test('project-bound delete pauses polling and project changes close its confirmation', async ({page}) => {
  await openMessages(page, [message({text: 'private', state: 'delivered', needsUser: false})]);
  await page.evaluate(() => {
    const w = window as any, original = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.historyCalls = [];
    w.__TAURI_INTERNALS__.invoke = (command: string, args: any) => {
      if (command !== 'terminal_talk_history') return original(command, args);
      w.historyCalls.push(args.given);
      if (args.given.delete) return new Promise(resolve => { w.finishDelete = () => { w.talkHistory = {messages: [], summaries: []}; resolve({messages: []}); }; });
      return original(command, args);
    };
  });
  await page.locator('#talk-dialog').getByRole('button', {name: 'Delete', exact: true}).click();
  await page.locator('#talk-delete-confirm').click();
  await page.waitForFunction(() => !!(window as any).finishDelete);
  const reads = await page.evaluate(() => (window as any).historyCalls.length);
  await page.waitForTimeout(1700);
  expect(await page.evaluate(() => (window as any).historyCalls.length)).toBe(reads);
  await page.evaluate(() => (window as any).finishDelete());
  await expect(page.locator('#talk-dialog article')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).historyCalls.every((g: any) => typeof g.project === 'string' && g.project.length > 0))).toBe(true);
});

test('markup in names and notes stays literal text', async ({page}) => {
  await openMessages(page, [message({from: '<img src=x onerror=window.bad=1>', to: 'Codex', text: 'Hello', note: '<svg onload=window.bad=1>', needsUser: false})]);
  await expect(page.locator('#talk-dialog article')).toContainText('<img src=x onerror=window.bad=1>');
  await expect(page.locator('#talk-dialog img')).toHaveCount(0);
  await expect(page.locator('#talk-dialog svg')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).bad)).toBeUndefined();
});

test('two thousand saved messages stay readable without leaving the window', async ({page}) => {
  const rows = Array.from({length: 2000}, (_, i) => message({id: i + 1, key: 'm:' + i, exchangeKey: 'e:' + i, exchange: i, text: 'Saved message ' + i, needsUser: false}));
  await openMessages(page, rows);
  await expect(page.locator('#talk-dialog article')).toHaveCount(2000, {timeout: 15000});
  await expect(page.locator('.talk-history-status')).toContainText('2000 saved');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('a damaged saved file shows a plain error and keeps the window usable', async ({page}) => {
  await opened(page);
  await page.evaluate(() => { (window as any).failHistory = 'Saved messages cannot be read. Delete all can remove them.'; });
  await page.locator('#talk-log').click();
  await expect(page.locator('#talk-dialog')).toBeVisible();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#talk-dialog')!).transform === 'none');
  await expect(page.locator('.talk-history-status')).toContainText('Saved messages cannot be read');
  await expect(page.locator('#talk-close')).toBeVisible();
  await page.locator('#talk-close').click();
  await expect(page.locator('#talk-dialog')).toHaveCount(0);
});

test('a deleted project folder shows a plain error instead of old messages', async ({page}) => {
  await openMessages(page, [message({text: 'Keep private', needsUser: false})]);
  await expect(page.locator('#talk-dialog article')).toContainText('Keep private');
  await page.evaluate(() => { (window as any).goneProject = true; });
  await expect(page.locator('.talk-history-status')).toContainText('This project folder is gone', {timeout: 4000});
});

test('two windows share a deletion and do not keep showing removed text', async ({browser}) => {
  const context = await browser.newContext({viewport: {width: 1380, height: 880}});
  const first = await context.newPage(), second = await context.newPage();
  for (const page of [first, second]) {
    await page.addInitScript(() => { (window as any).shareHistory = true; (window as any).historyFrozen = true; });
  }
  await openMessages(first, [message({text: 'Shared words', needsUser: false})]);
  await opened(second);
  await second.evaluate(() => { (window as any).shareHistory = true; (window as any).historyFrozen = true; });
  await second.locator('#talk-log').click();
  await expect(second.locator('#talk-dialog article')).toContainText('Shared words');
  await first.getByRole('button', {name: 'Delete', exact: true}).click();
  await first.locator('#talk-delete-confirm').click();
  await expect(first.locator('#talk-dialog article')).toHaveCount(0);
  await expect(second.locator('#talk-dialog article')).toHaveCount(0, {timeout: 4000});
  await context.close();
});

test('1380 px messages stay inside the window', async ({page}) => {
  await page.setViewportSize({width: 1380, height: 880});
  await openMessages(page, [message({text: 'Please check a.ts\n<b>not markup</b>', needsUser: false})]);
  await expect(page.locator('#talk-dialog')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({path: 'test-results/talk-history-1380.png'});
});

test('360 px keeps Close on screen after Show all', async ({page}) => {
  await page.setViewportSize({width: 360, height: 740});
  await openMessages(page, [message()]);
  await page.getByRole('button', {name: 'Show all', exact: true}).click();
  const close = page.locator('#talk-close');
  await expect(close).toBeVisible();
  const box = await close.boundingBox();
  expect(box).toBeTruthy();
  expect(box!.y + box!.height).toBeLessThanOrEqual(740);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({path: 'test-results/talk-history-360-open.png'});
});
