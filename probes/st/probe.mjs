// P0 read-only probe. Only built-in Node modules and fixed loopback GET requests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runSyntheticCases } from './synthetic.mjs';

const base = 'http://127.0.0.1:8000';
const helperRoot = '/scripts/extensions/third-party/JS-Slash-Runner';
const assets = {
    version: '/version',
    context: '/scripts/st-context.js',
    events: '/scripts/events.js',
    wand: '/scripts/templates/wandMenu.html',
    extensions: '/scripts/extensions.js',
    core: '/script.js',
    branches: '/scripts/bookmarks.js',
    helperManifest: helperRoot + '/manifest.json',
    helper: helperRoot + '/dist/index.js',
};

async function readPublic(path) {
    const response = await fetch(base + path, {
        method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, 200, path + ' GET failed (' + response.status + ')');
    return (await response.text()).replaceAll('\r\n', '\n');
}

// Only run the specific reviewed functions below. Never evaluate an entire script,
// an unreviewed revision, or any fetched user content. The VM alone is not a trust boundary.
const reviewed = [
    ['core', 'saveChat', '07f4323ee4214cb541842e6bd7f1296501643c8612282e06be67958e81828de8'],
    ['core', 'saveChatConditional', '02921bfabf7b3ecf52b7fe8355cd34c75b8fbe8e0f96cce7301881800158bab4'],
    ['core', 'saveMetadata', '517d2c614ae5816fb31e928de2e502ab74ecb7d8a3254c69c1794697e9f77724'],
    ['core', 'updateChatMetadata', '02c98252d27279854258d543fc016b65c64f6be882a47a505e182810dfbf50a4'],
    ['branches', 'getBranchChatSnapshot', 'fb05609d4ab1325054895ffff09a31ff37f0bf46b361deadc62d8d241e6924bf'],
    ['branches', 'createBranch', 'b1451008888ff13d10a0c793b2495a7ed09a532793e28b02d113fb6438ac1ed7'],
    ['extensions', 'showHideExtensionsMenu', 'd148953992dbd5c6ac4e15c36ffd7efe82716515caa79d32048b1261012f9426'],
    ['helper', 'injectPrompts', '2eda6bd45f4e16c4a4ae944ff74c00c7d3eca760ae27af3119e8a9b645b73ef5', 'function XP(', 'async function QP('],
    ['helper', 'getChatMessages', 'f3d425b1fc2c3585e18614eb4e0121ea51c257316e70c9bd4c4641352233a904', 'function LN(', 'async function RN('],
    ['helper', 'getCurrentCharacterId', '9089ad53b2472a67a5240919a9a17e2cf39e7e02a972713709b7b6da74f5c8b1', 'function SN(', 'function CN('],
    ['helper', 'characterForm', '5205a3649c9642f91b2183a41838d30b8735cf8a541968cbcd0fc8b97df22652', 'function wN(', 'async function TN('],
    ['helper', 'replaceAndUpdateCharacter', 'ba3b7d7807196f93297fc6b26ab9cc005cdf575e8509649a72ec1238fc33209c', 'async function jN(', 'async function NN('],
];

function verifiedFunction(sources, [file, name, expected, from, to]) {
    const source = sources[file];
    let fn;
    if (from) {
        const start = source.indexOf(from);
        const end = source.indexOf(to, start);
        assert(start >= 0 && end > start, name + ' markers changed, review the new release');
        fn = source.slice(start, end);
    } else {
        fn = source.match(new RegExp('^(?:export )?((?:async )?function ' + name + '\\([^]*?^\\})', 'm'))?.[1];
    }
    assert(fn, name + ' missing');
    const digest = createHash('sha256').update(fn).digest('hex');
    assert.equal(digest, expected, name + ' changed, review source before running dynamic probes');
    return fn;
}

function verifySurface(s) {
    const required = (key, strings) => {
        for (const term of strings) assert(s[key].includes(term), assets[key] + ' missing ' + term);
    };
    required('wand', ['id="extensionsMenu"', 'class="extension_container"']);
    required('extensions', ["renderTemplateAsync('wandMenu')", "$('#extensionsMenu')", "$('#extensionsMenuButton')"]);
    required('events', ['CHAT_CHANGED:', 'GENERATION_STARTED:', 'GENERATION_ENDED:', 'CHARACTER_EDITED:', 'GENERATION_STOPPED:']);
    required('context', ['getContext()', 'chatMetadata: chat_metadata', 'updateChatMetadata,', 'saveMetadata,', 'getRequestHeaders,', 'getCurrentChatId,', 'getOneCharacter,', 'eventSource,', 'eventTypes: event_types']);
    required('core', ['const body = { format, avatar_url: characters[this_chid].avatar }', "fetch('/api/characters/export'", 'const blob = await response.blob()', "fetch('/api/characters/get'", "fetch('/api/characters/import'", "if (preserveFileName) formData.append('preserved_name', preserveFileName)"]);
    required('helper', ['globalThis.TavernHelper=', 'getCurrentCharacterId:SN', 'getChatMessages:LN', 'injectPrompts:XP', 'uninjectPrompts:ZP', 'replaceCharacter:jN', 'updateCharacterWith:MN', 'getCharWorldbookNames:', 'getChatWorldbookName:', 'getWorldbook:', 'updateWorldbookWith:']);
    console.log('PASS static   wand, chat metadata/events, character export/import/read, TavernHelper methods');
}

async function main() {
    const sources = {};
    for (const [key, path] of Object.entries(assets)) sources[key] = await readPublic(path);
    const { pkgVersion, gitRevision } = JSON.parse(sources.version);
    const helper = JSON.parse(sources.helperManifest);
    console.log('GET only  ' + base + '  ST ' + pkgVersion + ' (' + gitRevision + ')  TavernHelper ' + helper.version);
    verifySurface(sources);
    assert.equal(pkgVersion, '1.19.1', 'Unexpected ST version, review before testing');
    assert.equal(helper.version, '4.13.0', 'Unexpected TavernHelper version, review before testing');
    const functions = reviewed.map(entry => verifiedFunction(sources, entry));
    await runSyntheticCases(functions.join('\n'));
    console.log('NOT TESTED  browser UI, active extensions, live saves/imports, real generation');
}

main().catch(error => {
    console.error('FAIL ' + error.message);
    process.exitCode = 1;
});
