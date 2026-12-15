import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { defaultJobs } from '../explorer/repository.mjs';
import { resolveEccLauncher } from './launcher.mjs';
import { cardName, fixturePng, initialText, makeCard, revisedText, splitPng } from './fixture.mjs';

const { values } = parseArgs({ options: { root: { type: 'string' } } });
const jobs = values.root || defaultJobs();
if (!jobs) throw Error('Specify --root <jobs directory> or STCA_JOBS_ROOT');
const root = resolve(jobs);
const ecc = resolveEccLauncher();
const steps = [];

function run(dir, args, expectedFailure) {
  const result = spawnSync(ecc.command, [...ecc.prefix, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 30_000, shell: false, windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.signal) throw Error('ECC terminated by ' + result.signal);
  const output = result.stdout + result.stderr;
  const step = { job: basename(dir), args, exit: result.status };
  if (expectedFailure) {
    assert.notEqual(result.status, 0, 'Invalid fixture accepted by ' + args.join(' '));
    assert.match(output, expectedFailure);
    step.expectedFailure = true;
  } else {
    assert.equal(result.status, 0, args.join(' ') + '\n' + output);
  }
  steps.push(step);
  return result.stdout.trim();
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

async function prepare(card) {
  const dir = await mkdtemp(join(root, 'p0-ecc-'));
  const file = join(dir, 'source.png');
  const bytes = fixturePng(card);
  await writeFile(file, bytes, { flag: 'wx' });
  run(dir, ['info', 'source.png']);
  run(dir, ['repo', 'source.png']);
  const directories = (await readdir(dir, { withFileTypes: true })).filter(x => x.isDirectory());
  assert.deepEqual(directories.map(x => x.name), [cardName]);
  const repo = join(dir, directories[0].name);
  const { cover, payloads } = splitPng(bytes);
  assert.deepEqual(payloads.chara, card);
  assert.deepEqual(await readFile(join(repo, 'character.png')), cover);
  assert.equal(await readFile(join(repo, 'description.md'), 'utf8'), card.data.description);
  return { dir, repo, bytes, cover };
}

// ECC generates the export timestamp independently for every JSON and PNG build.
function semantic(card) {
  const { create_date, ...rest } = card;
  assert.ok(Number.isFinite(Date.parse(create_date)), 'Missing export date');
  return rest;
}

async function treeHash(path) {
  const names = (await readdir(path, { recursive: true, withFileTypes: true }))
    .filter(e => e.isFile()).map(e => join(e.parentPath, e.name)).sort();
  const files = await Promise.all(names.map(async n => [n.slice(path.length), digest(await readFile(n))]));
  return digest(JSON.stringify(files));
}

await mkdir(root, { recursive: true });
const version = run(root, ['--version']);
const source = makeCard();
const a = await prepare(source);
// A second card has the same name but deliberately uses fields that an ST export can add.
const edge = makeCard('另一个同名角色，独立存放。');
edge.data.extensions.world = '';
edge.data.group_only_greetings = ['仅出现在群聊。'];
edge.data.p0_extra = '未注册的 data 字段';
const b = await prepare(edge);
assert.notEqual(a.dir, b.dir);
const beforeB = await treeHash(b.dir);
const cmd = (...args) => run(a.dir, args);

cmd('build', cardName, '-f', 'json', '-o', 'baseline');
const baseline = await readJson(join(a.dir, 'baseline.json'));
// Check all source fields. Only the spec and timestamp may change. Additions are listed below.
assert.equal(baseline.spec, 'chara_card_v3');
assert.equal(baseline.spec_version, '3.0');
assert.deepEqual(baseline.contributors, ['elegant-character-card']);
assert.deepEqual(baseline.data.group_only_greetings, []);
const entryExt = baseline.data.character_book.entries[0].extensions;
const inputExt = source.data.character_book.entries[0].extensions;
const addedEntryKeys = Object.keys(entryExt).filter(k => !Object.hasOwn(inputExt, k));
const normalized = structuredClone(baseline);
delete normalized.contributors;
delete normalized.data.group_only_greetings;
for (const key of addedEntryKeys) delete normalized.data.character_book.entries[0].extensions[key];
assert.deepEqual(semantic(normalized), { ...semantic(source), spec: baseline.spec, spec_version: baseline.spec_version });
cmd('build', cardName, '-f', 'json', '-o', 'untouched');
assert.deepEqual(semantic(await readJson(join(a.dir, 'untouched.json'))), semantic(baseline));

const description = join(a.repo, 'description.md');
assert.equal(await readFile(description, 'utf8'), initialText);
await writeFile(description, revisedText);
cmd('validate', cardName);
cmd('lint', cardName);
cmd('build', cardName, '-f', 'json', '-o', 'candidate');
cmd('validate', 'candidate.json');
const candidate = await readJson(join(a.dir, 'candidate.json'));
const expected = structuredClone(semantic(baseline));
expected.description = revisedText;
expected.data.description = revisedText;
assert.deepEqual(semantic(candidate), expected);
cmd('build', cardName, '-f', 'png', '--legacy', '-o', 'candidate');
cmd('validate', 'candidate.png');
const rebuilt = splitPng(await readFile(join(a.dir, 'candidate.png')));
assert.deepEqual(rebuilt.cover, a.cover);
assert.deepEqual(rebuilt.payloads.ccv3, rebuilt.payloads.chara);
assert.deepEqual(semantic(rebuilt.payloads.ccv3), expected);
assert.deepEqual(await readFile(join(a.dir, 'source.png')), a.bytes);
assert.equal(await treeHash(b.dir), beforeB);

// Verify that the pre-apply gates reject structurally invalid and semantically inconsistent inputs.
const withoutName = makeCard();
delete withoutName.data.name;
const duplicate = makeCard();
duplicate.data.character_book.entries.push(structuredClone(duplicate.data.character_book.entries[0]));
for (const [file, card, method, diagnostic] of [
  ['invalid.json', withoutName, 'validate', /name/],
  ['duplicate.json', duplicate, 'lint', /index 重复/],
]) {
  await writeFile(join(a.dir, file), JSON.stringify(card), { flag: 'wx' });
  run(a.dir, [method, file], diagnostic);
}

// Even a valid JSON can silently lose data. Compare the exported keys to known source values.
run(b.dir, ['build', cardName, '-f', 'json', '-o', 'edge']);
run(b.dir, ['validate', 'edge.json']);
const exported = await readJson(join(b.dir, 'edge.json'));
const risks = [];
for (const key of ['data.extensions.world', 'data.group_only_greetings', 'data.p0_extra']) {
  const at = card => key.split('.').reduce((value, k) => value?.[k], card);
  if (JSON.stringify(at(edge)) !== JSON.stringify(at(exported))) {
    risks.push({ key, before: at(edge), after: at(exported) ?? null, dropped: at(exported) === undefined });
  }
}
assert.deepEqual(exported.data.extensions.p0_unknown, edge.data.extensions.p0_unknown);
assert.equal(exported.data.description, edge.data.description);
const report = {
  ok: true, eccVersion: version, launcher: ecc.prefix.length ? 'node' : 'executable', node: process.version, platform: process.platform,
  jobId: basename(a.dir), repository: a.repo, isolatedRepository: b.repo,
  normalization: { changed: ['spec', 'spec_version', 'create_date'], added: ['contributors', 'data.group_only_greetings'], addedEntryKeys },
  changedAfterEdit: ['description', 'data.description'],
  coverSHA256: digest(a.cover), sameNameIsolation: true, unchangedInput: true,
  edgeCase: { rejectWholeCardReplacement: risks.length > 0, risks },
  steps,
};
const result = JSON.stringify(report, null, 2);
await writeFile(join(a.dir, 'report.json'), result + '\n', { flag: 'wx' });
console.log(result);
