import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('..', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const readJson = async (path) => JSON.parse(await read(path));

const { version } = await readJson('manifest.json');

test('package.json uses the manifest version', async () => {
  assert.equal((await readJson('package.json')).version, version);
});

test('package-lock.json uses the manifest version', async () => {
  const lock = await readJson('package-lock.json');
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
});

test('the Chrome Web Store version history has a row for the manifest version', async () => {
  const text = await read('CHROMEWEBSTORE.md');
  const from = text.indexOf('## Version History');
  assert.notEqual(from, -1, 'missing ## Version History');
  const rows = text
    .slice(from)
    .split(/\r?\n/)
    .filter((line) => line.startsWith('|'))
    .map((line) => line.split('|')[1].trim());
  assert.ok(
    rows.includes(version),
    `no version history row for ${version}; found ${rows.join(', ')}`
  );
});
