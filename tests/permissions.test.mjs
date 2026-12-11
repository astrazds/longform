import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('..', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

function between(text, start, end) {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `missing ${start}`);
  const rest = text.slice(from + start.length);
  const until = rest.indexOf(end);
  assert.notEqual(until, -1, `missing ${end}`);
  return rest.slice(0, until);
}

const documents = [
  {
    file: 'CHROMEWEBSTORE.md',
    start: '## Permissions Justification',
    end: '## Privacy & Data Use',
    permission: /^\| `([^`]+)` \|/gm,
  },
  {
    file: 'PRIVACY.md',
    start: '## Permissions',
    end: '## Remote code and services',
    permission: /^- `([^`]+)`:/gm,
  },
  {
    file: 'privacy.html',
    start: '<h2>Permissions</h2>',
    end: '</article>',
    permission: /<code>([^<]+)<\/code>/g,
  },
];

for (const { file, start, end, permission } of documents) {
  test(`${file} lists the permissions that manifest.json requests`, async () => {
    const manifest = JSON.parse(await read('manifest.json'));
    const requested = [...(manifest.permissions ?? []), ...(manifest.host_permissions ?? [])];
    const listed = [...between(await read(file), start, end).matchAll(permission)]
      .map((match) => match[1]);

    assert.deepEqual(listed.sort(), requested.sort());
  });
}
