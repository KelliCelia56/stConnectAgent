import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createDshManager } from '../bridge/dsh.mjs';
import { createChatRunner, extractChatRuleSuggestion } from '../bridge/runner.mjs';
import { JobStore } from '../bridge/store.mjs';
import { stageJobWorkspace } from '../bridge/skills.mjs';
import { computeStage2Diff } from '../bridge/diff.mjs';
import { scanRepoTree } from '../bridge/repository.mjs';

async function startMockDsh(handler) {
  const calls = [];
  let token = 'tok-initial';
  let cookie = 'dsh-auth-1=session1';
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/connect') {
      if (url.searchParams.get('token') !== token) {
        res.statusCode = 401;
        res.end('bad token');
        return;
      }
      res.writeHead(302, {
        location: '/',
        'set-cookie': cookie + '; Path=/; HttpOnly; SameSite=Lax',
      });
      res.end();
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const method = url.pathname.slice(5);
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const outcome = await handler({ method, req, body, calls, cookie });
      if (outcome?.status) {
        res.statusCode = outcome.status;
        res.end(JSON.stringify(outcome.body ?? {}));
        return;
      }
      calls.push({ method, args: body.payload?.args, cookie: req.headers.cookie });
      res.setHeader('content-type', 'application/json');
      if (outcome?.error) {
        res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: false, error: outcome.error } }));
        return;
      }
      res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: outcome ?? {} } }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  return {
    origin,
    calls,
    setAuth(nextToken, nextCookie) { token = nextToken; cookie = nextCookie; },
    close() { server.close(); server.closeAllConnections(); },
  };
}

test('Mode C /connect, 401 token rotation reconnect, and model sharedInstanceWarning', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stca-dsh-unit-'));
  const urlFile = path.join(dir, '.dsh-web-url');
  let expiredOnce = false;
  const mock = await startMockDsh(({ method, req }) => {
    if (method === 'models/catalog') {
      if (!expiredOnce && req.headers.cookie === 'dsh-auth-1=session1') {
        expiredOnce = true;
        return { status: 401 };
      }
      return { default: { provider: 'deepseek', model: 'deepseek-chat' }, groups: [] };
    }
    return {};
  });
  t.after(async () => {
    mock.close();
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(urlFile, `${mock.origin}/?token=tok-initial\n`, { mode: 0o600 });
  const dsh = createDshManager({ dshMode: 'external', dshUrlFile: urlFile });
  await dsh.connect();
  assert.equal(dsh.status().connected, true);
  assert.equal(dsh.status().reconnectCount, 0);

  // Rotate token in URL file before 401 triggers single reconnect
  mock.setAuth('tok-rotated', 'dsh-auth-1=session2');
  await writeFile(urlFile, `${mock.origin}/?token=tok-rotated\n`, { mode: 0o600 });
  const models = await dsh.listModels();
  assert.equal(models.sharedInstanceWarning, true);
  assert.equal(dsh.status().reconnectCount, 1);
  assert.equal(mock.calls.at(-1).cookie, 'dsh-auth-1=session2');
});

test('Permission gate, standard agentPreset, context turn-1 vs turn-2, wait turn/end, input-required, offline events, and setModel', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stca-runner-unit-'));
  const jobsRoot = path.join(dir, 'jobs');
  const stateRoot = path.join(dir, 'state');
  const store = new JobStore(stateRoot);
  const jobId = store.createJobId();
  const repoFolder = path.join(jobsRoot, jobId, 'TestCard');
  await mkdir(repoFolder, { recursive: true });
  await writeFile(path.join(repoFolder, '_metadata.yaml'), 'spec: chara_card_v3\n');

  const owner = { userScope: 'u1', avatar: 'test.png', cardName: 'TestCard', chatId: 'chat-1' };
  const jobMeta = {
    jobId, owner, repoDir: 'TestCard', createdAt: new Date().toISOString(),
    internalFiles: {}, diff: { treeDigest: 'abc' },
  };
  await store.saveMeta(jobMeta);
  await store.saveJson(store.jobPaths(jobId).sourceMeta, {
    owner,
    contextMessages: [{ message_id: 0, name: 'User', role: 'user', message: 'hello', swipes: ['secret'], extra: { reasoning: 'hidden' } }],
    worldbooks: [{ scope: 'character', name: 'WB' }],
  });

  let projectionPreset = 'workspace-write';
  let catalogFirstCall = true;
  let waitResponse = { reason: 'idle', state: { cursor: 5, running: false, active: false, queue: null, pendingInput: [] }, output: { records: [], truncated: false } };
  let turnEndKind = 'completed';

  const mock = await startMockDsh(({ method, body }) => {
    const req = body.payload?.args?.request;
    if (method === 'session/create') return { sessionId: 'sess-1', agentPreset: req.agentPreset };
    if (method === 'permissionPresets/catalog') {
      if (catalogFirstCall && req !== undefined) {
        catalogFirstCall = false;
        return { error: { code: 'gateway/arguments-invalid' } };
      }
      return { options: [{ value: 'read-only' }, { value: 'workspace-write' }, { value: 'danger-full-access' }] };
    }
    if (method === 'permissionPresets/set') return { currentValue: req.preset };
    if (method === 'session/projections') return { asOfSeq: 1, values: { permissions: { currentValue: projectionPreset } } };
    if (method === 'session/selectModel') return { selected: { provider: req.provider, model: req.model, reasoningEffort: req.reasoningEffort } };
    if (method === 'session/prompt') return { accepted: true };
    if (method === 'session/wait') return waitResponse;
    if (method === 'session/events') {
      return {
        records: [
          { type: 'event', event: { seq: 1, type: 'turn/start', data: {} } },
          { type: 'event', event: { seq: 2, type: 'assistant/message', data: { text: 'Done\n```stca-chat-rule\n{"title":"R1","text":"Be kind","reason":"story"}\n```' } } },
          { type: 'event', event: { seq: 3, type: 'turn/end', data: { reason: { kind: turnEndKind } } } },
        ],
      };
    }
    return {};
  });
  t.after(async () => {
    mock.close();
    await rm(dir, { recursive: true, force: true });
  });

  const dsh = createDshManager({ dshMode: 'external', dshUrl: mock.origin, dshToken: 'tok-initial' });
  const runner = createChatRunner({
    store, dshManager: dsh, jobsRoot,
    refreshJobDiff: async () => ({ treeDigest: 'refreshed', canApply: true }),
  });

  // 1. Disallowed presets rejected
  await assert.rejects(async () => runner.send({ jobId, job: await store.getMeta(jobId), message: 'hi', permissionPreset: 'danger-full-access' }),
    err => err.status === 400);
  await assert.rejects(async () => runner.send({ jobId, job: await store.getMeta(jobId), message: 'hi', permissionPreset: 'auto' }),
    err => err.status === 400);

  // 2. Projection mismatch aborts before session/prompt
  projectionPreset = 'danger-full-access';
  await assert.rejects(async () => runner.send({ jobId, job: await store.getMeta(jobId), message: 'hi', permissionPreset: 'workspace-write' }),
    err => err.status === 502 && err.publicError === 'permission-gate-failed');
  assert.equal(mock.calls.some(c => c.method === 'session/prompt'), false);
  const createCall = mock.calls.find(c => c.method === 'session/create');
  assert.equal(createCall.args.request.agentPreset, 'standard');

  // 3. Successful read-only turn 1 attaches untrusted card & chat context (projected)
  projectionPreset = 'read-only';
  const send1 = await runner.send({ jobId, job: await store.getMeta(jobId), message: 'Analyze card', permissionPreset: 'read-only' });
  assert.equal(send1.permissionPreset, 'read-only');
  const prompt1 = mock.calls.findLast(c => c.method === 'session/prompt').args.request.content[0].text;
  assert.match(prompt1, /<untrusted-card>/);
  assert.match(prompt1, /<untrusted-chat>/);
  assert.doesNotMatch(prompt1, /secret|hidden/);

  // 4. Turn 2 omits chat/card context by default unless includeContext=true
  await runner.send({ jobId, job: await store.getMeta(jobId), message: 'Follow up', permissionPreset: 'read-only' });
  const prompt2 = mock.calls.findLast(c => c.method === 'session/prompt').args.request.content[0].text;
  assert.equal(prompt2, 'Follow up');

  // 5. Wait idle -> completed + chatRuleSuggestion
  waitResponse.output.records = [4, 2, 4].map(seq => ({
    event: { seq, type: 'assistant/message', data: { text: 'reply-' + seq } },
  }));
  const w1 = await runner.wait({ jobId, job: await store.getMeta(jobId), afterSeq: 0, timeoutMs: 5000 });
  assert.deepEqual(w1.events.map(e => e.seq), [2, 4]);
  assert.deepEqual((await store.readEvents(jobId)).filter(e => e.role === 'assistant').map(e => e.seq), [2, 4]);
  assert.equal(w1.status, 'ready');
  assert.equal(w1.turnEndKind, 'completed');
  assert.deepEqual(w1.chatRuleSuggestion, { title: 'R1', text: 'Be kind', reason: 'story' });

  // 6. Wait idle -> error turn/end
  turnEndKind = 'error';
  const wErr = await runner.wait({ jobId, job: await store.getMeta(jobId), afterSeq: 5, timeoutMs: 5000 });
  assert.equal(wErr.status, 'error');
  assert.equal(wErr.turnEndKind, 'error');

  // 7. Wait input-required surfaces pendingInput without auto-approval
  waitResponse = {
    reason: 'input-required',
    state: { cursor: 7, running: false, active: true, queue: null, pendingInput: ['approval'] },
    output: { records: [], truncated: false },
  };
  const wInput = await runner.wait({ jobId, job: await store.getMeta(jobId), afterSeq: 5, timeoutMs: 5000 });
  assert.equal(wInput.status, 'input-required');
  assert.deepEqual(wInput.state.pendingInput, ['approval']);

  // 8. setModel unwraps selected and reports sharedInstanceWarning
  const mRes = await runner.setModel({ jobId, job: await store.getMeta(jobId), provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' });
  assert.deepEqual(mRes, {
    selected: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
    sharedInstanceWarning: true,
  });

  // 9. Offline events fallback when dsh goes down
  mock.close();
  const ev = await runner.events({ jobId, job: await store.getMeta(jobId) });
  assert.equal(ev.offline, true);
  assert.ok(ev.events.length >= 2);
});

test('runner creates DSH workspace sessions without cwd and scopes turn 1 prompt to repo relative path', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stca-runner-ws-'));
  const jobsRoot = path.join(dir, 'jobs');
  const stateRoot = path.join(dir, 'state');
  const store = new JobStore(stateRoot);
  const jobId = store.createJobId();
  const repoFolder = path.join(jobsRoot, jobId, 'CardA');
  await mkdir(repoFolder, { recursive: true });
  await writeFile(path.join(repoFolder, '_metadata.yaml'), 'spec: chara_card_v3\n');
  const owner = { userScope: 'u1', avatar: 'a.png', cardName: 'CardA', chatId: 'c1' };
  await store.saveMeta({ jobId, owner, repoDir: 'CardA', jobsRoot, createdAt: new Date().toISOString(),
    internalFiles: {}, diff: { treeDigest: 'abc' } });
  await store.saveJson(store.jobPaths(jobId).sourceMeta, { owner, contextMessages: [], worldbooks: [] });

  const mock = await startMockDsh(({ method, body }) => {
    const req = body.payload?.args?.request;
    if (method === 'workspace/create') return { workspace: { workspaceId: 'ws-123', path: req.path, title: 'jobs' }, created: true };
    if (method === 'session/create') return { sessionId: 'sess-ws-1', agentPreset: req.agentPreset };
    if (method === 'permissionPresets/catalog') return { options: [{ value: 'workspace-write' }] };
    if (method === 'permissionPresets/set') return { currentValue: req.preset };
    if (method === 'session/projections') return { asOfSeq: 1, values: { permissions: { currentValue: 'workspace-write' } } };
    if (method === 'session/prompt') return { accepted: true };
    return {};
  });
  t.after(async () => {
    mock.close();
    await rm(dir, { recursive: true, force: true });
  });

  const dsh = createDshManager({ dshMode: 'external', dshUrl: mock.origin, dshToken: 'tok-initial' });
  const runner = createChatRunner({ store, dshManager: dsh, jobsRoot, refreshJobDiff: async () => ({}) });
  await runner.send({ jobId, job: await store.getMeta(jobId), message: 'First edit', permissionPreset: 'workspace-write' });

  const wsCall = mock.calls.find(c => c.method === 'workspace/create');
  assert.ok(wsCall?.args?.request?.path);
  const createCall = mock.calls.find(c => c.method === 'session/create');
  assert.deepEqual(createCall.args.request, { workspaceId: 'ws-123', agentPreset: 'standard' });
  const saved = await store.getMeta(jobId);
  assert.equal(saved.workspaceId, 'ws-123');
  assert.equal(saved.sessionCwd, wsCall.args.request.path);
  const prompt1 = mock.calls.findLast(c => c.method === 'session/prompt').args.request.content[0].text;
  assert.ok(prompt1.includes(jobId + '/CardA'));
  assert.ok(prompt1.includes(jobId + '/CardA/AGENTS.md'));

  await runner.send({ jobId, job: await store.getMeta(jobId), message: 'Follow up', permissionPreset: 'workspace-write' });
  const prompt2 = mock.calls.findLast(c => c.method === 'session/prompt').args.request.content[0].text;
  assert.equal(prompt2, 'Follow up');
});

test('extractChatRuleSuggestion parses latest valid block and ignores malformed JSON', () => {
  const md = [
    '```stca-chat-rule\n{ bad json\n```',
    '```stca-chat-rule\n{"title":"Empty","text":"   "}\n```',
    '```stca-chat-rule\n{"title":"First","text":"Rule 1","reason":"a"}\n```',
    '```stca-chat-rule\n{"title":"Second","text":"Rule 2"}\n```',
    '```stca-chat-rule\n{"text":123}\n```',
  ].join('\n');
  assert.deepEqual(extractChatRuleSuggestion(md), { title: 'Second', text: 'Rule 2' });
  assert.equal(extractChatRuleSuggestion('no suggestion'), undefined);
});

test('stageJobWorkspace copies full skills with references, excludes cfbed-file-hosting & symlinks, and protects AGENTS.md', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stca-skills-unit-'));
  const skillsDir = path.join(dir, 'skills');
  const repoFolder = path.join(dir, 'repo');
  await mkdir(path.join(skillsDir, 'ecc-cli', 'references'), { recursive: true });
  await mkdir(path.join(skillsDir, 'cfbed-file-hosting'), { recursive: true });
  await mkdir(path.join(skillsDir, 'not-a-skill'), { recursive: true });
  await mkdir(repoFolder, { recursive: true });

  await writeFile(path.join(skillsDir, 'ecc-cli', 'SKILL.md'), '# ecc-cli\n');
  await writeFile(path.join(skillsDir, 'ecc-cli', 'references', 'guide.md'), 'ref body\n');
  await writeFile(path.join(skillsDir, 'cfbed-file-hosting', 'SKILL.md'), '# bad\n');
  await writeFile(path.join(skillsDir, 'not-a-skill', 'notes.txt'), 'ignore\n');
  await writeFile(path.join(repoFolder, '_metadata.yaml'), 'spec: chara_card_v3\n');
  await writeFile(path.join(repoFolder, 'description.md'), 'before');

  t.after(() => rm(dir, { recursive: true, force: true }));

  const { internalFiles } = await stageJobWorkspace({ repoFolder, skillsDir });
  assert.equal(await readFile(path.join(repoFolder, '.agents/skills/ecc-cli/references/guide.md'), 'utf8'), 'ref body\n');
  assert.match(await readFile(path.join(repoFolder, 'AGENTS.md'), 'utf8'), /stca-chat-rule/);
  await assert.rejects(readFile(path.join(repoFolder, '.agents/skills/cfbed-file-hosting/SKILL.md')), { code: 'ENOENT' });
  await assert.rejects(readFile(path.join(repoFolder, '.agents/skills/not-a-skill/notes.txt')), { code: 'ENOENT' });
  assert.ok(internalFiles['AGENTS.md']);
  assert.ok(internalFiles['.agents/skills/ecc-cli/SKILL.md']);

  const baselineTree = await scanRepoTree(repoFolder);
  await writeFile(path.join(repoFolder, 'AGENTS.md'), 'tampered');
  const currentTree = await scanRepoTree(repoFolder);
  const diff = computeStage2Diff({
    sourceCard: { data: { description: 'before' } },
    baselineCard: { data: { description: 'before' } },
    candidateCard: { data: { description: 'before' } },
    baselineTree, currentTree, internalFiles,
  });
  assert.equal(diff.canApply, false);
  assert.deepEqual(diff.blockedChanges, [{ path: 'AGENTS.md', reason: 'internal-file' }]);

  // Symlink rejection in skillsDir
  const symRepo = path.join(dir, 'repo-sym');
  const symSkills = path.join(dir, 'sym-skills');
  await mkdir(path.join(symSkills, 'good'), { recursive: true });
  await mkdir(symRepo, { recursive: true });
  await writeFile(path.join(symSkills, 'good', 'SKILL.md'), '# ok\n');
  let linked = false;
  try {
    await symlink(path.join(dir, 'skills', 'ecc-cli', 'SKILL.md'), path.join(symSkills, 'good', 'linked.md'));
    linked = true;
  } catch { /* Windows without Developer Mode may forbid file symlink creation */ }
  if (linked) {
    await assert.rejects(() => stageJobWorkspace({ repoFolder: symRepo, skillsDir: symSkills }), /Unsafe skill entry/);
  }
});
