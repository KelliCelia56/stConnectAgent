import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEccLauncher } from '../ecc/launcher.mjs';

export const greeting = 'message/0.md';

async function snapshot(root) {
  const tree = new Map();
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    const key = relative(root, path).replaceAll('\\', '/');
    assert(entry.isDirectory() || entry.isFile(), 'Unexpected sample entry: ' + key);
    tree.set(key, entry.isDirectory() ? null : await readFile(path));
  }
  return tree;
}

async function onlyDirectory(root) {
  const entries = await readdir(root, { withFileTypes: true });
  assert(entries.length === 1 && entries[0].isDirectory(), 'Expected one bundled sample directory');
  return entries[0].name;
}

export async function prepareEcc(job) {
  const samples = fileURLToPath(new URL('../windows/sample/jobs/', import.meta.url));
  const sampleJob = join(samples, await onlyDirectory(samples));
  const cardName = await onlyDirectory(sampleJob);
  const source = join(sampleJob, cardName);
  const original = await snapshot(source);
  const cwd = join(job, cardName);
  await cp(source, cwd, { recursive: true, force: false, errorOnExist: true });
  const launcher = resolveEccLauncher();
  function ecc(...args) {
    // ECC resolves the repository paths in _metadata.yaml relative to the job.
    const result = spawnSync(launcher.command, [...launcher.prefix, ...args], {
      cwd: job, encoding: 'utf8', timeout: 30_000, shell: false, windowsHide: true,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'ecc ' + args.join(' ') + '\n' + result.stdout + result.stderr);
  }
  async function build(name) {
    ecc('lint', cardName);
    ecc('validate', cardName);
    ecc('build', cardName, '-f', 'json', '-o', name);
    ecc('validate', name + '.json');
    const { create_date, ...card } = JSON.parse(await readFile(join(job, name + '.json'), 'utf8'));
    assert(Number.isFinite(Date.parse(create_date)), 'Missing ECC export timestamp');
    return card;
  }
  return {
    cwd,
    async baseline() {
      const tree = await snapshot(cwd);
      const card = await build('baseline');
      const firstGreeting = tree.get(greeting).toString('utf8');
      assert.equal(card.first_mes, firstGreeting);
      assert.equal(card.data.first_mes, firstGreeting);
      assert.deepEqual(await snapshot(cwd), tree, 'ECC baseline mutated the repository');
      async function check(text) {
        const expected = new Map(tree).set(greeting, Buffer.from(text));
        assert.deepEqual(await snapshot(cwd), expected, 'Unexpected copied repository change');
      }
      return {
        check,
        async verify(text) {
          await check(text);
          const expected = structuredClone(card);
          expected.first_mes = text;
          expected.data.first_mes = text;
          assert.deepEqual(await build('candidate'), expected, 'Unexpected rebuilt card change');
          await check(text);
          assert.deepEqual(await snapshot(source), original, 'Bundled sample changed');
          console.log('PASS ECC baseline and candidate lint/validate/build; only first_mes and data.first_mes changed');
        },
      };
    },
  };
}
