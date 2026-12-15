// These fixtures simulate only the host services used by the reviewed functions.
// The local ST instance never receives a POST, and our synthetic chats remain in memory.
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';

const makeChat = () => Array.from({ length: 4 }, (_, i) => ({
    name: 'fixture', mes: 'floor ' + i, is_system: i === 2, is_user: i === 1,
    swipes: ['floor ' + i, 'alternate'], swipe_id: 0, variables: [{ secret: 'hidden variable' }],
    extra: { reasoning: 'hidden reasoning' },
}));

function fixture() {
    const stored = new Map();
    const calls = [];
    const errors = [];
    const prompts = {};
    const synthetic = {
        name: 'fixture', avatar: 'fixture_1.png', chat: 'A', data: {
            description: 'before', first_mes: 'hello', alternate_greetings: ['alternate'],
            extensions: { custom: 'preserve', world: 'world' }, personality: 'same',
        },
    };
    let seq = 0;
    const host = {
        structuredClone,
        characters: [synthetic], this_chid: 0, selected_group: null, isChatSaving: false,
        chat: makeChat(), chat_metadata: { integrity: 'root', unrelated: 'keep' },
        getCurrentChatDetails: () => ({ sessionName: synthetic.chat }),
        getExistingChatNames: async () => [...stored.keys()],
        getUniqueName(name, taken, { nameBuilder, startIndex }) {
            let i = startIndex;
            while (taken(nameBuilder(name, i))) i++;
            return nameBuilder(name, i);
        },
        uuidv4: () => 'fixture-' + ++seq,
        waitUntilCondition: async fn => assert(fn()), DEFAULT_SAVE_EDIT_TIMEOUT: 100,
        cancelDebouncedChatSave() {}, saveTokenCache() {}, saveItemizedPrompts() {},
        getCurrentChatId: () => synthetic.chat,
        compressRequest: async o => o, getRequestHeaders: () => ({}),
        console: { error: error => errors.push(error.message) },
        toastr: { error() {} }, t: parts => parts[0], rejectSave: false,
        async fetch(path, options) {
            calls.push(path);
            if (path === '/api/chats/save') {
                if (host.rejectSave) return { ok: false, statusText: 'intentional failure', json: async () => ({ error: 'fixture' }) };
                const { file_name, chat } = JSON.parse(options.body);
                stored.set(file_name, chat);
            } else if (path === '/api/characters/edit') {
                host.form = structuredClone(options.body);
            } else {
                throw new Error('Unexpected synthetic request: ' + path);
            }
            return { ok: true };
        },
        // Helpers from the minified 4.13.0 bundle. Use simple independent fixtures
        // for range parsing, setting extension prompts, form serialization and DOM.
        b: [synthetic], YT: { find: () => synthetic, findIndex: id => id === synthetic.avatar ? 0 : -1 },
        de: () => ({}), sT: () => synthetic, le: async id => { host.refreshed = id; },
        vN: () => false, x5: { serialize: input => input }, AN() {},
        ON: async () => ({ description: synthetic.data.description }),
        _: { unset: (obj, k) => delete obj[k], range: (a, b) => Array.from({ length: b - a }, (_, i) => a + i) },
        x: makeChat(), Re: text => text, IN: (_range, start, end) => ({ start, end }),
        ze: { NARRATOR: 'narrator' }, S5: structuredClone,
        ne: prompts, Me: (id, content) => { prompts[id] = content; }, window: {},
        menuInterval: 1, clearInterval() {}, children: [],
        $(obj) {
            if (obj === host.window) return { on() {} };
            if (obj === '#extensionsMenuButton') return { toggle: visible => { host.menuVisible = visible; } };
            if (obj === '#extensionsMenu') return { children: () => ({ filter: fn => host.children.filter((c, i) => fn(i, c)) }) };
            return { css: property => obj[property] };
        },
    };
    return { host, stored, calls, errors, prompts, synthetic };
}

export async function runSyntheticCases(reviewedSource) {
    const { host, stored, calls, errors, prompts, synthetic } = fixture();
    runInNewContext(reviewedSource, host, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
    host.showHideExtensionsMenu();
    assert.equal(host.menuVisible, false);
    host.children.push({ display: 'block' });
    host.showHideExtensionsMenu();
    assert.equal(host.menuVisible, true);
    console.log('PASS isolated native wand visibility (mock DOM)');

    function load(name) {
        const [header, ...messages] = structuredClone(stored.get(name));
        synthetic.chat = name;
        host.chat = messages;
        host.updateChatMetadata(header.chat_metadata, true);
    }
    const apply = async rev => {
        host.updateChatMetadata({ stConnectAgent: { enabled: !!rev, revision: rev, text: rev ? 'rule ' + rev : '' } });
        await host.saveMetadata();
    };
    const revision = name => stored.get(name)[0].chat_metadata.stConnectAgent?.revision;
    const branch = async index => {
        const name = await host.createBranch(index);
        assert.equal(stored.get(name).length, index + 2); // header + inclusive message range
        await host.saveMetadata();
        return name;
    };
    await host.saveMetadata();
    const b = await branch(2);
    await apply(1);
    const c = await branch(1);
    await apply(2);
    const d = await branch(3);
    assert.deepEqual(['A', b, c, d].map(revision), [2, undefined, 1, 2]);
    assert.equal(stored.get(c).at(-1).mes, 'floor 1');
    load(c);
    await apply(3);
    const e = await branch(0);
    const names = ['A', b, c, d, e];
    assert.deepEqual(names.map(revision), [2, undefined, 3, 2, 3]);
    assert.equal(stored.get(e)[0].chat_metadata.main_chat, c);
    assert.equal(new Set(names.map(n => stored.get(n)[0].chat_metadata.integrity)).size, 5);
    for (const n of names) assert.equal(stored.get(n)[0].chat_metadata.unrelated, 'keep');
    load('A');
    await apply(0);
    assert.deepEqual(names.map(revision), [0, undefined, 3, 2, 3]);
    console.log('PASS isolated native createBranch + saveMetadata A/B/C/D/E (older floor, nested branch, independent changes, disable)');

    // The extension owns reactivation and cleanup. Exercise the actual helper
    // with a stable id and a mocked ST extension-prompt store.
    let handle;
    for (const name of [d, c, c, b, e, 'A']) {
        handle?.uninject();
        load(name);
        const snapshot = host.chat_metadata.stConnectAgent;
        handle = snapshot?.enabled ? host.XP([{ id: 'stConnectAgent', content: snapshot.text }]) : undefined;
        assert.deepEqual(Object.values(prompts), revision(name) ? ['rule ' + revision(name)] : []);
    }
    console.log('PASS isolated helper injection and cleanup across repeated chat switches (mock prompt store)');

    host.rejectSave = true;
    await apply(99);
    assert.equal(revision('A'), 0);
    assert.equal(host.chat_metadata.stConnectAgent.revision, 99);
    assert.deepEqual(errors, ['intentional failure']);
    console.log('WARN confirmed saveMetadata can resolve after a failed save. Verify durable state before success.');

    const raw = host.LN('0-3', { hide_state: 'unhidden', include_swipes: false });
    assert.deepEqual(raw.map(m => m.message_id), [0, 1, 3]);
    assert(raw[0].swipes.includes('alternate') && raw[0].data.secret && raw[0].extra.reasoning);
    const context = raw.map(({ message_id, name, role, message }) => ({ message_id, name, role, message }));
    assert.doesNotMatch(JSON.stringify(context), /hidden|alternate|floor 2/);
    console.log('WARN confirmed include_swipes=false still exposes extra data. PASS four-field chat projection.');

    assert.equal(host.SN(), synthetic.avatar);
    await host.MN(synthetic.avatar, current => ({ ...current, description: 'after' }));
    assert.equal(host.form.avatar_url, synthetic.avatar);
    assert.equal(host.form.description, 'after');
    assert.equal(host.form.personality, 'same');
    assert.equal(host.form.chat, 'A');
    assert.equal(JSON.parse(host.form.extensions).custom, 'preserve');
    assert.equal(host.refreshed, synthetic.avatar);
    assert.equal(calls.at(-1), '/api/characters/edit');
    console.log('PASS isolated TavernHelper description edit and avatar refresh (mock form transport)');

    // A full updater can inadvertently include the helper scripts field.
    // Only the synthetic current-card reload counter runs in this test.
    let reloads = 0;
    host.sT = () => ({ avatar: synthetic.avatar, forceReload: () => { reloads++; } });
    host.ON = async () => ({ description: 'before', extensions: { tavern_helper: { scripts: [] } } });
    await host.MN(synthetic.avatar, current => ({ ...current, description: 'after' }));
    assert.equal(reloads, 1);
    console.log('WARN confirmed full updater with tavern_helper can invoke current-card forceReload.');

}
