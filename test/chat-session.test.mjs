import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { conversationKey, createSession, createTabStorage } from '../extension/lib/session.js';
import { rowsForEvents } from '../extension/lib/transcript.js';

test('oldest reply is shown first even in previously saved newest-first conversations', () => {
  const events = [
    { role: 'user', text: 'a' }, { role: 'assistant', seq: 23, text: 'a1' },
    { role: 'user', text: 'b' }, { role: 'assistant', seq: 67, text: 'done' },
    { role: 'assistant', seq: 49, text: 'working' },
  ];
  assert.deepEqual(rowsForEvents(events).map(e => e.text), ['a', 'a1', 'b', 'working', 'done']);
  assert.equal(events[3].seq, 67);
});

function harness(methods = {}) {
  const snapshot = { hasCharacter: true, userScope: '玩家', avatar: 'a.png', chatId: 'a' };
  const getKey = () => conversationKey('http://127.0.0.1:17381', snapshot);
  const storage = createTabStorage();
  const jobs = new Map();
  const api = {
    getJob: async id => structuredClone(jobs.get(id)),
    chatSend: async (id, { message }) => {
      const job = jobs.get(id);
      job.requestId = 'req' + job.events.length;
      job.events.push({ role: 'user', text: message, requestId: job.requestId });
      return { requestId: job.requestId, status: 'running' };
    },
    chatWait: async id => {
      const job = jobs.get(id);
      job.status = 'ready';
      job.events.push({ role: 'assistant', text: '收到' });
      return { reason: 'idle' };
    },
    ...methods,
  };
  const mount = () => {
    const controller = createSession({ api, storage, getKey, getSnapshot: () => snapshot, onChange() {} });
    controller.sync();
    return controller;
  };
  const session = mount();
  const create = async () => {
    const job = { jobId: 'job-' + jobs.size, owner: { ...snapshot }, events: [] };
    jobs.set(job.jobId, job);
    return structuredClone(job);
  };
  const send = opts => session.submit({ message: '改一处', expectedKey: getKey(), jobId: session.job?.jobId, create, ...opts });
  return { snapshot, storage, session, jobs, api, mount, create, send };
}

const preview = { messages: [] };

test('first turn requires confirmation, follow-ups reuse the task, bindings restore per chat', async () => {
  const { send, jobs, mount, session, snapshot } = harness();
  await assert.rejects(send(), /确认/);
  assert.equal(jobs.size, 0);
  await send({ preview });
  await setImmediate();
  await send({ message: '继续' });
  await setImmediate();
  assert.equal(jobs.size, 1);
  assert.deepEqual(session.job.events.map(e => e.text), ['改一处', '收到', '继续', '收到']);
  const restored = mount();
  await restored.restore();
  assert.equal(restored.job.jobId, session.job.jobId);
  snapshot.chatId = 'branch';
  await restored.restore();
  assert.equal(restored.job, null);
  snapshot.chatId = 'a';
  await restored.restore();
  assert.equal(restored.job.events.length, 4);
  restored.clear();
  await restored.restore();
  assert.equal(restored.job, null);
  assert.equal(jobs.size, 1);
});

test('double submit, export interrupted by chat switch, and late poll cannot target a different character', async () => {
  const { session, snapshot, send, create, api } = harness();
  const gate = Promise.withResolvers();
  const pending = send({ preview, create: async (_, check) => { await gate.promise; check(); return create(); } });
  await assert.rejects(send({ preview }), /本轮结束/);
  snapshot.avatar = 'b.png';
  session.sync();
  gate.resolve();
  await assert.rejects(pending, /切换/);
  assert.equal(session.job, null);
  const wait = Promise.withResolvers();
  api.chatWait = () => wait.promise;
  const a = await send({ preview });
  snapshot.avatar = 'a.png';
  session.sync();
  const next = await create();
  await session.load(next.jobId);
  wait.resolve({ reason: 'idle' });
  await setImmediate();
  assert.equal(session.job.jobId, next.jobId);
  await session.load(a.jobId);
  await assert.rejects(send({ preview }), /切换/);
});

test('failed first send retries against the same prepared task, without another export', async () => {
  const { api, send, jobs, session } = harness();
  const accept = api.chatSend;
  api.chatSend = async () => { throw Error('failed'); };
  await assert.rejects(send({ preview }), /failed/);
  assert.ok(session.job);
  assert.equal(session.state.pending, false);
  await assert.rejects(send(), /确认/);
  api.chatSend = accept;
  await send({ preview });
  await setImmediate();
  assert.equal(jobs.size, 1);
  assert.equal(session.job.status, 'ready');
});

test('poll appends only fresh events, retains the cursor on interruption and can cancel', async () => {
  const { session, send, api, jobs } = harness();
  const cursors = [];
  api.chatWait = async (_, { afterSeq }) => {
    cursors.push(afterSeq);
    if (cursors.length === 3) throw Error('offline');
    return { reason: 'timeout', cursor: cursors.length, events: [{ seq: 1, role: 'assistant', text: '一次' }] };
  };
  await send({ preview });
  await setImmediate();
  assert.deepEqual(cursors, [0, 1, 2]);
  assert.equal(session.state.waitError, 'offline');
  assert.equal(session.job.events.filter(e => e.text === '一次').length, 1);
  api.chatCancel = async id => { jobs.get(id).status = 'cancelled'; };
  api.chatWait = async () => ({ reason: 'idle' });
  await session.cancel();
  await setImmediate();
  assert.equal(session.state.waitError, '');
  assert.equal(session.job.status, 'cancelled');
});

test('transcript groups tools and hides protocol events without losing replies or cancellations', () => {
  const rows = rowsForEvents([{ type: 'turn/start' }, { role: 'user', text: '继续' },
    { type: 'tool/start', name: 'read' }, { type: 'tool/result' }, { type: 'tool/start', name: 'edit' },
    { role: 'assistant', text: '**完成**' }, { type: 'turn/end', kind: 'completed' }, { type: 'turn/end', kind: 'aborted' }]);
  assert.deepEqual(rows.map(row => row.role), ['user', 'tools', 'assistant', 'meta']);
  assert.equal(rows[1].text, 'read\nedit');
  assert.equal(rows[2].text, '**完成**');
  assert.equal(rows[3].text, '已停止生成');
});
