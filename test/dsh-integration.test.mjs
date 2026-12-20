import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, rm, appendFile, readFile, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixture } from '../probes/dsh/fixture.mjs';
import { fixturePng, makeCard, revisedText } from '../probes/ecc/fixture.mjs';
import { loadConfig } from '../bridge/config.mjs';
import { createBridgeServer } from '../bridge/server.mjs';
import { createEccRunner } from '../bridge/ecc.mjs';
import { createDshManager } from '../bridge/dsh.mjs';
import { createChatRunner } from '../bridge/runner.mjs';
import { JobStore } from '../bridge/store.mjs';
import { stageJobWorkspace } from '../bridge/skills.mjs';
import { loopback } from '../bridge/security.mjs';
import { extractPrimaryCard, splitCardPng } from '../bridge/png.mjs';

const enabled = process.env.STCA_DSH_DESKTOP_EXE || process.env.P0_DSH_DESKTOP_EXE || process.env.STCA_DSH_PACKAGE;
test('Mode A real dsh and ECC through bridge HTTP', { skip: !enabled, timeout: 150000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'stca-home-'));
  let parent = home;
  // dsh walks ancestors looking for .git. Some sandboxed Windows profiles deny realpath.
  if (process.platform === 'win32') {
    try { await realpath(process.env.USERPROFILE); } catch { parent = process.cwd(); }
  }
  const jobsRoot = await mkdtemp(path.join(parent, 'stca-jobs-'));
  const dshTmp = path.join(home, 'tmp');
  await mkdir(dshTmp, { recursive: true });
  const mock = await fixture();
  const config = { ...loadConfig({ argv: [], env: {} }), jobsRoot, stateRoot: path.join(home, 'state'),
    pairToken: randomUUID(), dshMode: 'self-hosted', dshHome: path.join(home, '.dsh'),
    dshEnv: { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: dshTmp, TMP: dshTmp, TMPDIR: dshTmp,
      DSH_TELEMETRY_DISABLED: '1', DSH_PERMISSION_MODE: 'danger-full-access', DEEPSEEK_API_KEY: 'p0-synthetic',
      DEEPSEEK_BASE_URL: mock.base, DEEPSEEK_SEARCH_BASE_URL: mock.base, STCA_DSH_PATCH: '' } };
  const store = new JobStore(config.stateRoot), dsh = createDshManager(config);
  const runner = createChatRunner({ store, config, dshManager: dsh, refreshJobDiff: id => server.refreshJobDiff(id) });
  const server = createBridgeServer({ config, store, dsh, runner, ecc: createEccRunner(), stageWorkspaceFn: stageJobWorkspace });
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await dsh.stop();
    mock.close();
    for (const dir of [jobsRoot, home]) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  server.listen(0, loopback);
  await once(server, 'listening');
  async function request(route, body, expected = 200) {
    const response = await fetch('http://' + loopback + ':' + server.address().port + '/v1/' + route, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body), headers: { origin: 'http://localhost:8000',
        'content-type': 'application/json', authorization: 'Bearer ' + config.pairToken, 'x-stca-user-scope': 'test' } });
    const result = await response.json();
    assert.equal(response.status, expected, route + ' ' + (result.error || ''));
    return result;
  }
  const edgeCard = makeCard();
  Object.assign(edgeCard.data, { group_only_greetings: ['group'], p0_extra: { retained: true } });
  edgeCard.data.extensions.world = '';
  const { jobId, displayPath, repoDir } = await request('jobs', {
    pngBase64: fixturePng(edgeCard).toString('base64'),
    owner: { userScope: 'test', avatar: 'test.png', cardName: edgeCard.name, chatId: 'test' }
  }, 201);
  const relCard = jobId + '/' + repoDir;
  const job = (route, ...args) => request('jobs/' + jobId + '/' + route, ...args);
  const send = (task, permissionPreset) => job('chat/send', { message: 'P0_TASK ' + task, permissionPreset });
  const wait = afterSeq => job('chat/wait', { afterSeq, timeoutMs: 20000 });
  mock.next = () => 'FIRST_ONLY';
  await send('one', 'read-only');
  assert.equal((await store.getMeta(jobId)).verifiedPermissionPreset, 'read-only');
  const first = await wait(0);
  assert.equal(first.turnEndKind, 'completed');
  assert.ok(first.events.some(e => e.text === 'FIRST_ONLY'));
  assert.ok((await request('health')).dsh.ready);
  const rule = { title: 'chat', text: 'Stay brief', reason: 'local' };
  const actions = [['read', { file_path: relCard + '/description.md' }],
    ['edit', { file_path: relCard + '/description.md', old_string: edgeCard.description, new_string: revisedText }],
    ['write', { file_path: '../outside.md', content: 'denied' }],
    '```stca-chat-rule\n' + JSON.stringify(rule) + '\n```'];
  mock.next = () => actions.shift() || 'end';
  await send('edit', 'workspace-write');
  const jobMeta = await store.getMeta(jobId);
  assert.equal(jobMeta.verifiedPermissionPreset, 'workspace-write');
  assert.ok(jobMeta.workspaceId, 'Session should be attached to a DSH workspace');
  const second = await wait(first.cursor);
  assert.equal(second.turnEndKind, 'completed');
  assert.ok(second.cursor > first.cursor && !second.events.some(e => e.text === 'FIRST_ONLY'));
  assert.deepEqual(second.chatRuleSuggestion, rule);
  assert.ok(mock.toolResults.some(s => s.includes('file access denied under workspace-write mode')),
    'Unexpected toolResults: ' + JSON.stringify(mock.toolResults));
  await assert.rejects(readFile(path.join(jobsRoot, '../outside.md')), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(displayPath, 'description.md'), 'utf8'), revisedText);
  const wsStore = JSON.parse(await readFile(path.join(config.dshHome, 'storages', 'workspace.json'), 'utf8'));
  const realJobsRoot = await realpath(jobsRoot);
  const wsEntry = Object.values(wsStore.tables?.workspaces || wsStore.workspaces || {}).find(w => w.path === realJobsRoot ||
    (process.platform === 'win32' && w.path?.toLowerCase() === realJobsRoot.toLowerCase()));
  assert.ok(wsEntry, 'jobsRoot should be registered in DSH workspace.json');
  assert.ok(wsEntry.sessionIds?.includes(jobMeta.dshSessionId), 'Session should belong to jobsRoot workspace');
  assert.ok((await job('chat/events?maxMessages=20')).records.some(e => e.kind === 'completed'));
  mock.next = () => 'hold';
  await send('hold');
  for (let i = 0; i < 100 && !mock.held; i++) await sleep(100);
  assert.ok(mock.held);
  assert.equal((await job('chat/wait', { timeoutMs: 100 })).reason, 'timeout');
  await job('chat/cancel', {});
  const end = await wait(second.cursor);
  assert.equal(end.turnEndKind, 'aborted');
  assert.equal(end.status, 'cancelled');
  const options = { format: 'png', newName: 'Updated', expectedTreeDigest: end.diff.treeDigest };
  const png = await job('export', options);
  const { data } = extractPrimaryCard(splitCardPng(Buffer.from(png.dataBase64, 'base64')).payloads);
  assert.equal(data.name, options.newName);
  assert.equal(data.description, revisedText);
  for (const key of ['group_only_greetings','p0_extra']) assert.deepEqual(data[key], edgeCard.data[key]);
  await appendFile(path.join(displayPath, 'extensions', '_metadata.yaml'), '\n# changed\n');
  const blocked = await job('diff/refresh', {});
  assert.equal(blocked.canApply, false);
  await job('export', { ...options, expectedTreeDigest: blocked.treeDigest }, 409);
});
