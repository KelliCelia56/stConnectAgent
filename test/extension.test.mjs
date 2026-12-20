import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBridgeApi, isPluginProxyUrl, isTauriTavern, parsePairing, validateBridgeUrl } from '../extension/lib/api.js';
import { createExtensionController } from '../extension/index.js';
import { mountPanel } from '../extension/lib/ui.js';
import { createContextPicker } from '../extension/lib/context-picker.js';
import { createTools, diffChunks } from '../extension/lib/tools.js';

test('connection sheet renders the paste control and submits the pasted instance', async t => {
  const nodes = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  globalThis.document = {
    createTextNode: text => ({ textContent: text }),
    createElement(tag) {
      const node = {
        tag, textContent: '',
        setAttribute(name, value) { this[name] = value; },
        addEventListener(name, handler) { this[name] = handler; },
        appendChild(child) { this.textContent += child.textContent; },
      };
      nodes.push(node);
      return node;
    },
  };
  let submitted;
  const tools = createTools({ connect: config => { submitted = config; } });
  tools.render.connection({
    capabilities: { warnings: [] }, connection: {},
    config: { bridgeUrl: 'http://127.0.0.1:17381', pairToken: '' },
  });
  const button = text => nodes.find(n => n.tag === 'button' && n.textContent === text);
  assert.equal(typeof button('粘贴').click, 'function');
  const input = nodes.find(n => n.type === 'password');
  const expected = { bridgeUrl: 'http://127.0.0.1:17382', pairToken: 'test-token' };
  input.value = 'STCA1:' + JSON.stringify(expected);
  input.input();
  assert.equal(input.value, expected.pairToken);
  assert.equal(nodes.find(n => n['aria-label'] === '桥接地址').value, expected.bridgeUrl);
  await button('连接').click();
  assert.deepEqual(submitted, expected);
  assert.equal(nodes.some(n => String(n.textContent).includes('旧版 DSH')), false);
});

test('connection sheet hides ST server plugin button and shows TauriTavern hint in TauriTavern', async t => {
  const nodes = [];
  const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const origTT = Object.getOwnPropertyDescriptor(globalThis, '__TAURITAVERN__');
  t.after(() => {
    if (origDoc) Object.defineProperty(globalThis, 'document', origDoc); else delete globalThis.document;
    if (origTT) Object.defineProperty(globalThis, '__TAURITAVERN__', origTT); else delete globalThis.__TAURITAVERN__;
  });
  globalThis.__TAURITAVERN__ = { abiVersion: 2 };
  globalThis.document = {
    createTextNode: text => ({ textContent: text }),
    createElement(tag) {
      const node = {
        tag, textContent: '',
        setAttribute(name, value) { this[name] = value; },
        addEventListener(name, handler) { this[name] = handler; },
        appendChild(child) { this.textContent += child.textContent; },
      };
      nodes.push(node);
      return node;
    },
  };
  const tools = createTools({ connect: () => {} });
  tools.render.connection({
    capabilities: { warnings: [] }, connection: {},
    config: { bridgeUrl: 'http://127.0.0.1:17381', pairToken: '' },
  });
  assert.equal(nodes.some(n => n.tag === 'button' && n.textContent.includes('ST 服务端插件')), false);
  assert.equal(nodes.some(n => String(n.textContent).includes('信任并连接')), true);
});

test('TauriTavern /proxy/ fallback activates only on network errors, caches per base, and surfaces consent denial', async t => {
  assert.equal(isTauriTavern({}), false);
  assert.equal(isTauriTavern({ __TAURITAVERN__: {} }), true);
  assert.equal(isTauriTavern({ __TAURI_RUNNING__: true }), true);

  // Direct succeeds: never touches /proxy/
  const directCalls = [];
  const directApi = createBridgeApi({
    tauriHost: true,
    getConfig: () => ({ bridgeUrl: 'http://127.0.0.1:17381', pairToken: 'tok', userScope: 'u1' }),
    fetchImpl: async url => {
      directCalls.push(url);
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
    },
  });
  await directApi.health();
  assert.deepEqual(directCalls, ['http://127.0.0.1:17381/v1/health']);

  // Non-Tauri host never falls back to /proxy/
  const stCalls = [];
  const stApi = createBridgeApi({
    tauriHost: false,
    getConfig: () => ({ bridgeUrl: 'http://127.0.0.1:17381', pairToken: 'tok', userScope: 'u1' }),
    fetchImpl: async url => { stCalls.push(url); throw new TypeError('Failed to fetch'); },
  });
  await assert.rejects(() => stApi.health(), { isNetwork: true });
  assert.deepEqual(stCalls, ['http://127.0.0.1:17381/v1/health']);

  // TauriTavern falls back on TypeError, sends X-STCA-Origin, and caches the proxy base.
  const proxyCalls = [];
  const origLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  t.after(() => {
    if (origLoc) Object.defineProperty(globalThis, 'location', origLoc); else delete globalThis.location;
  });
  Object.defineProperty(globalThis, 'location', { value: { origin: 'http://tauri.localhost' }, configurable: true });
  const ttApi = createBridgeApi({
    tauriHost: true,
    getConfig: () => ({ bridgeUrl: 'http://127.0.0.1:17381', pairToken: 'tok', userScope: 'u1' }),
    getHostHeaders: () => ({ 'X-CSRF-Token': 'dummy' }),
    fetchImpl: async (url, init) => {
      proxyCalls.push({ url, init });
      if (!url.startsWith('/proxy/')) throw new TypeError('ERR_CLEARTEXT_NOT_PERMITTED');
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
    },
  });
  await ttApi.health();
  await ttApi.models();
  assert.equal(proxyCalls.length, 3);
  assert.equal(proxyCalls[0].url, 'http://127.0.0.1:17381/v1/health');
  assert.equal(proxyCalls[1].url, '/proxy/' + encodeURIComponent('http://127.0.0.1:17381/v1/health'));
  assert.equal(proxyCalls[1].init.headers['X-STCA-Origin'], 'http://tauri.localhost');
  assert.equal(proxyCalls[1].init.headers.Authorization, 'Bearer tok');
  assert.equal(proxyCalls[1].init.headers['X-STCA-User-Scope'], 'u1');
  assert.equal(proxyCalls[1].init.credentials, 'same-origin');
  // Second call goes directly to /proxy/ without retrying direct first.
  assert.equal(proxyCalls[2].url, '/proxy/' + encodeURIComponent('http://127.0.0.1:17381/v1/models'));

  // Consent denial plain-text error maps cleanly.
  const deniedApi = createBridgeApi({
    tauriHost: true,
    getConfig: () => ({ bridgeUrl: 'http://127.0.0.1:17381', pairToken: 'tok', userScope: 'u1' }),
    fetchImpl: async url => {
      if (!url.startsWith('/proxy/')) throw new TypeError('Failed to fetch');
      return { ok: false, status: 400, text: async () => 'Endpoint authorization cancelled by user' };
    },
  });
  await assert.rejects(() => deniedApi.health(), err => err.code === 'tauri-endpoint-denied' && /信任并连接/.test(err.message));
});

test('TauriTavern back hook closes drawer, then panel, delegates otherwise, and restores on disable', t => {
  const saved = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    matchMedia: Object.getOwnPropertyDescriptor(globalThis, 'matchMedia'),
    innerWidth: Object.getOwnPropertyDescriptor(globalThis, 'innerWidth'),
    MutationObserver: Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver'),
    ResizeObserver: Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver'),
    back: Object.getOwnPropertyDescriptor(globalThis, '__TAURITAVERN_HANDLE_BACK__'),
  };
  t.after(() => {
    for (const [k, desc] of Object.entries(saved)) {
      const key = k === 'back' ? '__TAURITAVERN_HANDLE_BACK__' : k;
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  });
  function makeNode(tag) {
    const classes = new Set();
    const listeners = new Map();
    const node = {
      tag, localName: tag, id: '', style: { setProperty() {} }, dataset: {}, children: [], childNodes: [],
      classList: {
        add: (...c) => c.forEach(x => classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        contains: c => classes.has(c),
        toggle: (c, force) => { const next = force ?? !classes.has(c); if (next) classes.add(c); else classes.delete(c); return next; },
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach(x => classes.add(x)); },
      setAttribute(k, v) { this[k] = v; if (k === 'id') this.id = v; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      append(...items) { items.forEach(i => this.appendChild(i)); },
      appendChild(child) { this.children.push(child); this.childNodes.push(child); return child; },
      prepend(child) { this.children.unshift(child); this.childNodes.unshift(child); },
      replaceChildren(...items) { this.children = [...items]; this.childNodes = [...items]; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      get firstChild() { return this.children[0] ?? null; },
      focus() {}, remove() {},
      scrollIntoView() {},
    };
    node.listeners = listeners;
    return node;
  }
  const body = makeNode('body');
  const wand = makeNode('div');
  wand.id = 'extensionsMenu';
  globalThis.document = {
    body, activeElement: null,
    createElement: makeNode,
    createTextNode: text => ({ textContent: text }),
    getElementById: id => (id === 'extensionsMenu' ? wand : null),
    querySelectorAll: () => [],
  };
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.innerWidth = 1024;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };

  let prevCalls = 0;
  const origBack = () => { prevCalls++; return false; };
  globalThis.__TAURITAVERN_HANDLE_BACK__ = origBack;

  const ctrl = createExtensionController({
    stGlobal: { getContext: () => ({ extensionSettings: {}, name1: 'User' }) },
    helperGlobal: null,
  });
  ctrl.enable();
  assert.notEqual(globalThis.__TAURITAVERN_HANDLE_BACK__, origBack);
  // When closed, delegates to original handler.
  assert.equal(globalThis.__TAURITAVERN_HANDLE_BACK__(), false);
  assert.equal(prevCalls, 1);

  // Open panel via wand menu click, then close via back hook.
  const wandItem = wand.children.at(-1);
  wandItem.listeners.get('click')();
  assert.equal(globalThis.__TAURITAVERN_HANDLE_BACK__(), true);
  assert.equal(prevCalls, 1);
  // Now closed again -> delegates.
  assert.equal(globalThis.__TAURITAVERN_HANDLE_BACK__(), false);
  assert.equal(prevCalls, 2);

  ctrl.disable();
  assert.equal(globalThis.__TAURITAVERN_HANDLE_BACK__, origBack);

  // Also verify mountPanel().handleBack() closes drawer before hiding panel.
  const panel = mountPanel({
    storage: { get: () => '', set() {} },
    onConnect: async () => null,
    onCollectPreview: () => ({ messages: [], cutoffFloor: null, totalVisible: 0 }),
  });
  panel.render({
    key: 'k', job: null, pending: false, waiting: false, waitError: '',
    connection: { status: 'idle' }, targetMatches: true,
    config: { bridgeUrl: 'http://127.0.0.1:17381', pairToken: '' },
    capabilities: { warnings: [], readOnlyMode: false },
    snapshot: { hasCharacter: false, cardName: '', messageCount: 0, ruleRevision: 0 },
  });
  panel.toggleOpen();
  assert.equal(panel.isOpen(), true);
  const panelNode = body.children.at(-1);
  // Open drawer by clicking status button -> header -> status
  const statusBtn = panelNode.children[0].children[0].children[2];
  statusBtn.listeners.get('click')();
  // First back closes drawer (panel stays open)
  assert.equal(panel.handleBack(), true);
  assert.equal(panel.isOpen(), true);
  // Second back hides panel
  assert.equal(panel.handleBack(), true);
  assert.equal(panel.isOpen(), false);
  assert.equal(panel.handleBack(), false);
  panel.destroy();
});

test('workspace API and ST workspace drawer switch, apply, and reset DSH-synced workspaces', async t => {
  const calls = [];
  const api = createBridgeApi({
    getConfig: () => ({ bridgeUrl: 'http://127.0.0.1:17381', pairToken: 'tok-abc', userScope: 'user-a' }),
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ current: { path: '/cards' }, workspaces: [] }) };
    },
  });
  await api.getWorkspace();
  await api.setWorkspace({ path: '/cards2' });
  assert.deepEqual(calls.map(c => [c.method, c.url, c.body]), [
    ['GET', 'http://127.0.0.1:17381/v1/workspace', undefined],
    ['POST', 'http://127.0.0.1:17381/v1/workspace', { path: '/cards2' }],
  ]);

  const nodes = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  globalThis.document = {
    createTextNode: text => ({ textContent: text }),
    createElement(tag) {
      const node = {
        tag, textContent: '',
        setAttribute(name, value) { this[name] = value; },
        addEventListener(name, handler) { this[name] = handler; },
        appendChild(child) { this.textContent += child.textContent; },
      };
      nodes.push(node);
      return node;
    },
  };
  const updates = [];
  const tools = createTools({
    handlers: { onSetWorkspace: async body => { updates.push(body); } },
    state: { lastProps: {} },
    rerender() {},
    runBusy: async fn => fn(),
    setNotice() {},
  });
  tools.render.workspace({
    connection: { health: { ok: true } },
    workspace: {
      isDefault: false,
      current: { path: '/cards', displayPath: '/cards', registeredInDsh: true, workspaceTitle: 'cards' },
      workspaces: [
        { workspaceId: 'w1', path: '/cards', title: 'cards', active: true },
        { workspaceId: 'w2', path: '/other', title: 'other', active: false },
      ],
    },
  });
  const btn = text => nodes.find(n => n.tag === 'button' && String(n.textContent).includes(text));
  await btn('other').click();
  const input = nodes.find(n => n['aria-label'] === '改卡仓库路径');
  input.value = '/custom';
  await btn('设为改卡仓库').click();
  await btn('恢复默认').click();
  assert.deepEqual(updates, [{ path: '/other' }, { path: '/custom' }, { reset: true }]);
});

test('one paste selects the correct local instance, retaining old token and explicit proxy support', () => {
  const direct = { bridgeUrl: 'http://127.0.0.1:17381', pairToken: 'old' };
  const ubuntu = { bridgeUrl: 'http://127.0.0.1:17382', pairToken: 'synthetic' };
  assert.deepEqual(parsePairing({ ...direct, pairToken: ' STCA1:' + JSON.stringify(ubuntu) }), ubuntu);
  assert.deepEqual(parsePairing(direct), direct);
  const proxy = { bridgeUrl: '/api/plugins/st-connect-agent', pairToken: '' };
  assert.deepEqual(parsePairing(proxy), proxy);
  for (const bridgeUrl of [proxy.bridgeUrl, 'https://example.org:8080', 'http://localhost:3081/?token=abc']) {
    assert.throws(() => parsePairing({ pairToken: 'STCA1:' + JSON.stringify({ ...ubuntu, bridgeUrl }) }));
  }
  assert.throws(() => parsePairing({ ...direct, pairToken: 'http://127.0.0.1:3080/?token=private' }), /网页登录/);
  assert.throws(() => parsePairing({ ...direct, pairToken: 'STCA1:{' }), /不完整/);
});

test('new chats never advertise twenty excerpts for a one-message card', () => {
  const picker = createContextPicker(() => { throw new Error('do not collect prior to preview'); });
  assert.equal(picker.label(0), '不附聊天');
  assert.equal(picker.label(1), '1 条');
  assert.equal(picker.label(75), '20 条');
});

test('foldable unchanged lines preserve every edit and every blank line', () => {
  const lines = ['one', '', 'three', 'four'].map(text => ({ kind: 'ctx', text }));
  lines.push({ kind: 'del', text: 'old' }, { kind: 'add', text: 'new' }, { kind: 'ctx', text: 'end' });
  const parts = diffChunks(lines);
  assert.deepEqual(parts.map(p => p.kind), ['ctx', 'del', 'add', 'ctx']);
  assert.deepEqual(parts.flatMap(p => p.lines.map(text => ({ kind: p.kind, text }))), lines);
});
import {
  checkCapabilities,
  collectChatMessages,
  projectChatMessage,
  readTargetSnapshot,
  readWorldbookBindings,
} from '../extension/lib/context.js';
import {
  applyChatRule,
  CHAT_RULE_KEY,
  createChatRuleStore,
  syncChatRuleInjection,
  undoChatRule,
} from '../extension/lib/chat-rule.js';
import {
  buildMergePayload,
  checkTargetFreshness,
  createCardUndoStore,
  exportCardFile,
  saveAsNewCard,
  undoOriginalCard,
  updateOriginalCard,
} from '../extension/lib/card-apply.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  };
}

test('api.js enforces loopback bridgeUrl, attaches headers, and formats offline errors', async () => {
  assert.equal(validateBridgeUrl('http://127.0.0.1:17381/'), 'http://127.0.0.1:17381');
  assert.equal(validateBridgeUrl('http://localhost:17381'), 'http://127.0.0.1:17381');
  for (const bad of ['https://127.0.0.1:17381', 'http://example.com:17381', 'http://127.0.0.1:17381/v1', 'http://127.0.0.1']) {
    assert.throws(() => validateBridgeUrl(bad));
  }

  let seen;
  const api = createBridgeApi({
    getConfig: () => ({ bridgeUrl: 'http://localhost:17381', pairToken: 'tok-abc', userScope: 'user-a' }),
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  await api.health();
  assert.equal(seen.url, 'http://127.0.0.1:17381/v1/health');
  assert.equal(seen.init.headers.Authorization, 'Bearer tok-abc');
  assert.equal(seen.init.headers['X-STCA-User-Scope'], 'user-a');

  const offlineApi = createBridgeApi({
    getConfig: () => ({ bridgeUrl: 'http://127.0.0.1:17381', pairToken: 'tok-abc', userScope: 'user-a' }),
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  });
  await assert.rejects(() => offlineApi.health(), err => err.isNetwork && /冻结/.test(err.message));

  const badTokenApi = createBridgeApi({
    getConfig: () => ({ bridgeUrl: 'http://127.0.0.1:17381', pairToken: '复制错了' }),
    fetchImpl: () => assert.fail('Invalid credentials must not be sent'),
  });
  await assert.rejects(() => badTokenApi.health(), err =>
    !err.isNetwork && err.code === 'invalid-token' && !err.message.includes('复制错了'));

  assert.equal(isPluginProxyUrl('/api/plugins/st-connect-agent/'), '/api/plugins/st-connect-agent');
  assert.equal(validateBridgeUrl('/api/plugins/st-connect-agent/'), '/api/plugins/st-connect-agent');
  for (const badProxy of ['//evil.com/api/plugins/st-connect-agent', '/api/plugins/st-connect-agent/../x', '/api/other/x']) {
    assert.equal(isPluginProxyUrl(badProxy), null);
    assert.throws(() => validateBridgeUrl(badProxy));
  }

  let proxySeen;
  const proxyApi = createBridgeApi({
    getConfig: () => ({ bridgeUrl: '/api/plugins/st-connect-agent/', pairToken: '', userScope: 'user-b' }),
    getHostHeaders: () => ({ 'X-CSRF-Token': 'csrf-123' }),
    fetchImpl: async (url, init) => {
      proxySeen = { url, init };
      return { ok: true, status: 200, json: async () => ({ ok: true, mode: 'ssh' }) };
    },
  });
  await proxyApi.pluginStatus();
  assert.equal(proxySeen.url, '/api/plugins/st-connect-agent/status');
  assert.equal(proxySeen.init.credentials, 'same-origin');
  assert.equal(proxySeen.init.headers['X-CSRF-Token'], 'csrf-123');
  assert.equal(proxySeen.init.headers.Authorization, undefined);
  await proxyApi.tunnelReconnect();
  assert.equal(proxySeen.url, '/api/plugins/st-connect-agent/tunnel/reconnect');
});

test('Unicode user scopes survive Fetch headers and match the job owner in direct and proxy modes', async () => {
  for (const bridgeUrl of ['http://127.0.0.1:17381', '/api/plugins/st-connect-agent']) {
    let userScope;
    const api = createBridgeApi({
      getConfig: () => ({ bridgeUrl, pairToken: 'test', userScope }),
      fetchImpl: async (url, init) => {
        // Plain object mocks miss Fetch's ByteString conversion and whitespace trimming.
        const req = new Request(new URL(url, 'http://localhost:8000'), init);
        const scope = req.headers.get('X-STCA-User-Scope');
        assert.match(scope, /^[\x20-\x7e]+$/);
        assert.ok(scope.length <= 1024);
        if (req.method === 'POST') assert.equal((await req.json()).owner.userScope, scope);
        return Response.json({ scope });
      },
    });
    const scopes = new Set();
    for (const name1 of ['玩家甲', '玩家乙', '🎲玩家', 'a\nb', '角'.repeat(128), 'a'.repeat(127) + '🦊', 'a'.repeat(127) + '🐱']) {
      userScope = readTargetSnapshot({ name1 }).userScope;
      const { scope } = await api.health();
      assert.ok(!scopes.has(scope));
      scopes.add(scope);
      const owner = { userScope };
      assert.equal((await api.createJob({ owner })).scope, scope);
      assert.equal(owner.userScope, userScope);
      assert.equal((await api.listJobs()).scope, scope);
      userScope = scope;
      assert.notEqual((await api.health()).scope, scope, 'literal encoded-looking names must stay distinct');
    }
  }
});

test('context.js projects strictly 4 fields, supports none/recent/range, and degrades without TavernHelper', () => {
  const leaked = {
    message_id: 3,
    name: 'Alice',
    role: 'assistant',
    message: 'Hi',
    swipes: ['secret alt'],
    data: { hp: 10 },
    extra: { reasoning: 'hidden chain' },
  };
  assert.deepEqual(projectChatMessage(leaked), { message_id: 3, name: 'Alice', role: 'assistant', message: 'Hi' });

  const chat = [
    null,
    { name: 'System', mes: 'sys', is_system: true },
    { name: 'tool', role: 'tool', mes: 'tool output' },
    { name: 'User', mes: 'm1', is_user: true },
    { name: 'Alice', mes: 'm2', is_user: false },
    { name: 'User', mes: 'm3', is_user: true },
  ];
  const ctx = {
    characterId: 0,
    characters: [{ name: 'Alice', avatar: 'alice.png', chat: 'c1', data: { extensions: { world: 'W1' } } }],
    chat,
    chatMetadata: { integrity: 'int-1', world_info: 'W2' },
    getCurrentChatId: () => 'c1',
    getRequestHeaders: () => ({}),
    updateChatMetadata() {},
    saveMetadata: async () => {},
  };

  assert.equal(checkCapabilities({ getContext: () => ctx }, null).hasHelper, false);
  assert.equal(checkCapabilities({ getContext: () => ctx }, null).readOnlyMode, false);
  assert.equal(checkCapabilities(null, null).readOnlyMode, true);

  const none = collectChatMessages(ctx, null, { mode: 'none' });
  assert.equal(none.messages.length, 0);

  const recent = collectChatMessages(ctx, null, { mode: 'recent', count: 2, excludedIds: [4] });
  assert.deepEqual(recent.messages, [{ message_id: 5, name: 'User', role: 'user', message: 'm3' }]);
  assert.equal(recent.cutoffFloor, 5);
  assert.equal(collectChatMessages(ctx, null, { mode: 'recent', count: 10 }).totalVisible, 3);

  const helper = {
    getChatMessages: () => [
      { message_id: 1, name: 'User', role: 'user', message: 'm1', swipes: ['alt'] },
      { message_id: 2, name: 'Alice', role: 'assistant', message: 'm2', extra: { reasoning: 'x' } },
      { message_id: 3, name: 'User', role: 'user', message: 'm3' },
    ],
    getCharWorldbookNames: () => ({ primary: 'WB-Main', additional: ['WB-Extra'] }),
    getChatWorldbookName: () => 'WB-Chat',
  };
  const ranged = collectChatMessages(ctx, helper, { mode: 'range', rangeStart: 1, rangeEnd: 2 });
  assert.deepEqual(ranged.messages, [
    { message_id: 1, name: 'User', role: 'user', message: 'm1' },
    { message_id: 2, name: 'Alice', role: 'assistant', message: 'm2' },
  ]);
  assert.deepEqual(readWorldbookBindings(ctx, helper), [
    { scope: 'character-primary', name: 'WB-Main' },
    { scope: 'character-additional', name: 'WB-Extra' },
    { scope: 'chat', name: 'WB-Chat' },
  ]);
  assert.equal(readTargetSnapshot(ctx).cardName, 'Alice');
});

test('chat-rule.js enforces A/B/C/D/E branch isolation, readback rollback on swallowed save failure, and clean injection sync', async () => {
  const chats = new Map();
  let currentChat = 'A';
  let seq = 0;
  let rejectSave = false;
  const injected = new Map();

  const context = {
    characterId: 0,
    characters: [{ name: 'Star', avatar: 'star.png', chat: 'A' }],
    chat: [{ mes: 'hi' }],
    chatMetadata: { integrity: 'int-A', unrelated: 'keep' },
    getCurrentChatId: () => currentChat,
    getRequestHeaders: () => ({ 'x-csrf': '1' }),
    updateChatMetadata(patch) {
      Object.assign(context.chatMetadata, patch);
    },
    async saveMetadata() {
      if (rejectSave) return; // Swallow failure like ST 1.19.1!
      chats.set(currentChat, structuredClone(context.chatMetadata));
    },
    setExtensionPrompt(id, text) {
      if (text) injected.set(id, text);
      else injected.delete(id);
    },
  };
  chats.set('A', structuredClone(context.chatMetadata));

  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const meta = chats.get(body.file_name);
    return {
      ok: true,
      status: 200,
      json: async () => [{ chat_metadata: structuredClone(meta) }],
    };
  };

  function branchFromCurrent(name) {
    const parent = chats.get(currentChat);
    chats.set(name, { ...structuredClone(parent), integrity: 'int-' + (++seq), main_chat: currentChat });
  }
  function loadChat(name) {
    currentChat = name;
    context.characters[0].chat = name;
    context.chatMetadata = structuredClone(chats.get(name));
  }

  const undoStore = createChatRuleStore(createMemoryStorage());
  const injectionState = { handle: null };
  const deps = { context, helper: null, fetchImpl, undoStore, injectionState };

  // A -> B before any rule
  branchFromCurrent('B');
  // Apply v1 on A
  await applyChatRule(deps, { enabled: true, text: 'rule v1', expectedChatId: 'A', expectedIntegrity: 'int-A', expectedRevision: 0 });
  assert.equal(injected.get(CHAT_RULE_KEY), 'rule v1');
  // Verify no jobId, sessionId, keys, or paths stored in chatMetadata
  const storedA = chats.get('A')[CHAT_RULE_KEY];
  assert.deepEqual(Object.keys(storedA).sort(), ['enabled', 'revision', 'text', 'updatedAt', 'version']);

  // Branch C inherits v1
  branchFromCurrent('C');
  // A -> v2, branch D inherits v2
  await applyChatRule(deps, { enabled: true, text: 'rule v2', expectedChatId: 'A', expectedIntegrity: 'int-A', expectedRevision: 1 });
  branchFromCurrent('D');

  // Switch to C -> v3, branch E inherits v3
  loadChat('C');
  syncChatRuleInjection(deps);
  assert.equal(injected.get(CHAT_RULE_KEY), 'rule v1');
  await applyChatRule(deps, { enabled: true, text: 'rule v3', expectedChatId: 'C', expectedIntegrity: chats.get('C').integrity, expectedRevision: 1 });
  branchFromCurrent('E');

  // Disable on A -> only A changes
  loadChat('A');
  syncChatRuleInjection(deps);
  assert.equal(injected.get(CHAT_RULE_KEY), 'rule v2');
  await applyChatRule(deps, { enabled: false, text: '', expectedChatId: 'A', expectedIntegrity: 'int-A', expectedRevision: 2 });

  assert.equal(chats.get('A')[CHAT_RULE_KEY].enabled, false);
  assert.equal(chats.get('B')[CHAT_RULE_KEY], undefined);
  assert.equal(chats.get('C')[CHAT_RULE_KEY].text, 'rule v3');
  assert.equal(chats.get('D')[CHAT_RULE_KEY].text, 'rule v2');
  assert.equal(chats.get('E')[CHAT_RULE_KEY].text, 'rule v3');

  // Undo on A restores rule v2
  await undoChatRule(deps);
  assert.equal(chats.get('A')[CHAT_RULE_KEY].enabled, true);
  assert.equal(chats.get('A')[CHAT_RULE_KEY].text, 'rule v2');
  assert.equal(injected.get(CHAT_RULE_KEY), 'rule v2');

  // Swallowed saveMetadata failure triggers readback mismatch & rolls back in-memory metadata
  rejectSave = true;
  await assert.rejects(
    () => applyChatRule(deps, { enabled: true, text: 'should rollback', expectedChatId: 'A', expectedIntegrity: 'int-A', expectedRevision: 4 }),
    /未落盘/
  );
  assert.equal(context.chatMetadata[CHAT_RULE_KEY].text, 'rule v2');
  assert.equal(context.chatMetadata[CHAT_RULE_KEY].revision, 4);
});

test('card-apply.js updates via merge-attributes without tavern_helper, checks freshness, undoes safely, and isolates saveAsNewCard', async () => {
  const serverCards = new Map([
    ['orig.png', {
      name: 'Origin',
      avatar: 'orig.png',
      description: 'before',
      data: {
        name: 'Origin',
        description: 'before',
        tags: ['t1'],
        character_book: { entries: [{ id: 1, content: 'keep' }] },
        extensions: { world: 'WB', tavern_helper: { scripts: [{ id: 's1' }] } },
      },
    }],
  ]);
  const mergePayloads = [];
  const importCalls = [];
  let refreshed = 0;

  const context = {
    characterId: 0,
    characters: [serverCards.get('orig.png')],
    name1: 'Player',
    streamingProcessor: { isGenerating: false },
    getCurrentChatId: () => 'chat-1',
    getRequestHeaders: () => ({}),
    getOneCharacter: async () => { refreshed++; },
    getCharacters: async () => {},
  };

  const fetchImpl = async (url, init) => {
    if (url === '/api/characters/get') {
      const { avatar_url } = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => structuredClone(serverCards.get(avatar_url)) };
    }
    if (url === '/api/characters/merge-attributes') {
      const body = JSON.parse(init.body);
      mergePayloads.push(body);
      const card = serverCards.get(body.avatar);
      if (body.description !== undefined) card.description = body.description;
      Object.assign(card.data, body.data);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (url === '/api/characters/import') {
      importCalls.push(init.body);
      serverCards.set('Origin_1.png', { name: 'Origin New', avatar: 'Origin_1.png', data: { name: 'Origin New' } });
      return { ok: true, status: 200, json: async () => ({ file_name: 'Origin_1' }) };
    }
    throw new Error('Unexpected fetch ' + url);
  };

  const undoStore = createCardUndoStore(createMemoryStorage());
  const deps = { context, fetchImpl, undoStore };
  const job = { jobId: 'stca-1', owner: { avatar: 'orig.png', cardName: 'Origin' } };
  const diff = {
    canApply: true,
    treeDigest: 'dig-1',
    fieldDiffs: [{ path: 'data.description', before: 'before', after: 'after', allowed: true, blockedReason: null }],
  };

  const payload = buildMergePayload('orig.png', diff.fieldDiffs);
  assert.equal(payload.data.extensions, undefined);
  assert.equal(payload.description, 'after');

  // Generating blocks write-back
  context.streamingProcessor.isGenerating = true;
  await assert.rejects(() => updateOriginalCard(deps, job, diff), /正在生成/);
  context.streamingProcessor.isGenerating = false;

  // Successful update & readback verification
  const updated = await updateOriginalCard(deps, job, diff);
  assert.deepEqual(updated.updatedFields, ['description']);
  assert.equal(refreshed, 1);
  assert.equal(mergePayloads[0].data.extensions, undefined);
  assert.equal(serverCards.get('orig.png').data.extensions.tavern_helper.scripts[0].id, 's1');

  // External edit causes conflict and refuses undo
  serverCards.get('orig.png').data.description = 'manual edit';
  const fresh = await checkTargetFreshness(deps, job, {
    fieldDiffs: [{ path: 'data.description', before: 'after', after: 'v2', allowed: true }],
  });
  assert.equal(fresh.ok, false);
  await assert.rejects(() => undoOriginalCard(deps, 'orig.png'), /已被其他操作修改/);

  // Reset to 'after' and undo cleanly
  serverCards.get('orig.png').data.description = 'after';
  serverCards.get('orig.png').description = 'after';
  await undoOriginalCard(deps, 'orig.png');
  assert.equal(serverCards.get('orig.png').data.description, 'before');

  // saveAsNewCard omits preserved_name and preserves original card
  class FakeFormData {
    constructor() { this.fields = []; }
    append(k, v) { this.fields.push([k, v]); }
  }
  class FakeBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } }
  const saved = await saveAsNewCard(
    { ...deps, FormDataCtor: FakeFormData, BlobCtor: FakeBlob },
    { exportJob: async (id, body) => {
      assert.deepEqual(body.selectedFields, ['data.description']);
      return { filename: 'Origin New.png', dataBase64: Buffer.from('png').toString('base64') };
    } },
    job,
    { expectedTreeDigest: 'dig-1', newName: 'Origin New', selectedFields: ['data.description'] }
  );
  assert.equal(saved.newAvatar, 'Origin_1.png');
  assert.equal(importCalls[0].fields.some(([k]) => k === 'preserved_name'), false);
  assert.equal(serverCards.get('orig.png').data.description, 'before');
});

test('file export honors the same set of reviewed fields as card writeback', async () => {
  const selectedFields = ['data.personality'];
  for (const format of ['png', 'json']) {
    const api = { exportJob: async (id, body) => {
      assert.equal(id, 'job');
      assert.deepEqual(body, { format, selectedFields, expectedTreeDigest: 'test' });
      return { filename: 'sample.' + format, dataBase64: 'QQ==' };
    } };
    await exportCardFile(api, { jobId: 'job' }, { format, selectedFields, expectedTreeDigest: 'test' },
      result => assert.equal(result.filename, 'sample.' + format));
  }
});

test('extension/style.css sets explicit mobile height and high z-index above ST menus', () => {
  const css = readFileSync(new URL('../extension/style.css', import.meta.url), 'utf8');
  const zMatch = /z-index:\s*(\d+)/.exec(css);
  assert.ok(zMatch && Number(zMatch[1]) >= 30000, 'Expected .stca-panel z-index >= 30000');
  const mobileIdx = css.indexOf('@media (max-width: 768px)');
  assert.ok(mobileIdx !== -1, 'Expected @media (max-width: 768px) block');
  const mobileBlock = css.slice(mobileIdx);
  assert.ok(/bottom:\s*auto\s*;/.test(mobileBlock));
  assert.ok(/height:\s*100vh\s*;/.test(mobileBlock));
  assert.ok(/height:\s*100dvh\s*;/.test(mobileBlock));
  assert.equal(/inset:\s*0\s*;/.test(mobileBlock), false);
});
