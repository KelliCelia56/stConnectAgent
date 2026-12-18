import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile, symlink } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { androidUri, checkJobId, launchSpec, resolveRepository, windowsPath } from './repository.mjs';
import { listenExplorer, requestOpen } from './bridge.mjs';

const title = 'P0 星图馆';
const origin = 'http://127.0.0.1:8000';

async function setup(t) {
    const base = await realpath(await mkdtemp(path.join(tmpdir(), 'stca-p0-')));
    t.after(() => rm(base, {recursive:true,force:true}));
    const root = path.join(base, '本地 jobs');
    for (const id of ['job-a', 'job-b', 'job-empty']) {
        const folder = path.join(root, id, title);
        await mkdir(folder, { recursive: true });
        if (id !== 'job-empty') await writeFile(path.join(folder, '_metadata.yaml'), 'spec: chara_card_v3\n');
    }
    return {base, root};
}

test('Windows Explorer gets one absolute argument, including spaces, Chinese and symbols', () => {
    const folder = windowsPath('D:\\我的卡片\\jobs', 'job-a', title + ' & 乙');
    assert.deepEqual(launchSpec(folder, 'win32', { SystemRoot:'C:\\Windows' }), {
        program: 'C:\\Windows\\explorer.exe', args:['D:\\我的卡片\\jobs\\job-a\\P0 星图馆 & 乙'],
    });
    assert.equal(windowsPath('\\\\pc.example\\share\\jobs', 'job-b', title),
        '\\\\pc.example\\share\\jobs\\job-b\\' + title);
    assert.throws(() => windowsPath('\\\\.\\pipe', 'job-b', title));
    for (const bad of ['..', '.', 'a/b', 'a:b', 'A\\x', 'nul.txt', '目录.', ' ']) {
        assert.throws(() => windowsPath('D:\\jobs', 'job-a', bad));
    }
    for (const bad of ['..', 'x\\..', 'D:\\jobs', ' ', 'x/y', 'CON', 'nul', 'a\nb', '', null, 1]) {
        assert.throws(() => checkJobId(bad));
    }
});

test('Android URI targets exactly the public folder', () => {
    assert.equal(androidUri('/storage/emulated/0/jobs/ID/' + title),
        'content://com.android.externalstorage.documents/document/primary%3Ajobs%2FID%2FP0%20%E6%98%9F%E5%9B%BE%E9%A6%86');
    assert.throws(() => androidUri('/storage/emulated/0/../other'));
    assert.equal(androidUri('/data/data/com.termux/files/home/sdcard/jobs/ID/' + title, {
        STCA_ANDROID_STORAGE_ROOT: '/data/data/com.termux/files/home/sdcard',
    }), 'content://com.android.externalstorage.documents/document/primary%3Ajobs%2FID%2FP0%20%E6%98%9F%E5%9B%BE%E9%A6%86');
    assert.equal(androidUri('/data/data/com.termux/files/home/sdcard/jobs/ID', {}), androidUri('/storage/emulated/0/jobs/ID'));
    assert.equal(androidUri('/sdcard/jobs/ID', {}), androidUri('/storage/emulated/0/jobs/ID'));
    assert.throws(() => androidUri('/sdcard-other/jobs/ID', {}));
    assert.throws(() => androidUri('/data/data/com.termux/files/home/sdcard/jobs/ID', { STCA_ANDROID_STORAGE_ROOT: '/' }));
    assert.throws(() => androidUri('/data/data/com.termux/files/home/sdcard/../etc/passwd', {
        STCA_ANDROID_STORAGE_ROOT: '/data/data/com.termux/files/home/sdcard',
    }));
});

test('Android launchSpec validates optional file manager package name', () => {
    const spec = launchSpec('/storage/emulated/0/jobs/ID/' + title, 'android', {
        STCA_ANDROID_FILE_MANAGER: 'me.zhanghai.android.files',
    });
    assert.equal(spec.program, 'am');
    assert.deepEqual(spec.args.slice(-2), ['-p', 'me.zhanghai.android.files']);
    assert.throws(() => launchSpec('/storage/emulated/0/jobs/ID/' + title, 'android', {
        STCA_ANDROID_FILE_MANAGER: 'bad package;rm',
    }), /Android 文件管理器包名无效/);
});

test('same title in independent tasks, missing or ambiguous ECC repository', async t => {
    const {root} = await setup(t);
    for (const id of ['job-a','job-b']) {
        const repo = await resolveRepository(root, id);
        assert.equal(repo.folder, path.join(root, id, title));
    }
    await assert.rejects(resolveRepository(root,'job-empty'));
    await assert.rejects(resolveRepository(root,'job-absent'));
    const dup = path.join(root,'job-a','duplicate');
    await mkdir(dup);
    await writeFile(path.join(dup, '_metadata.yaml'), '');
    await assert.rejects(resolveRepository(root,'job-a'));
});

test('linked job is not accepted', async t => {
    const {root} = await setup(t);
    try { await symlink(path.join(root, 'job-a'), path.join(root, 'job-link'), 'junction'); }
    catch (e) {
        if (['EACCES','EPERM','ENOSYS'].includes(e.code)) return t.skip('Host cannot create a link');
        throw e;
    }
    await assert.rejects(resolveRepository(root,'job-link'));
});

test('real loopback HTTP request, origin and pairing checks, only jobId accepted', async t => {
    const {root} = await setup(t);
    const launches = [];
    const {server, token, endpoint} = await listenExplorer({root, port:0,
        launch: async folder => { launches.push(folder); return 'test'; }});
    t.after(() => server.close());
    const send = (input, opt={}) => fetch(endpoint, {method:opt.method || 'POST',
        headers: {Origin:opt.origin || origin, Authorization:'Bearer ' + (opt.token || token),
            'Content-Type':'application/json'}, body:input === undefined ? undefined : JSON.stringify(input)});
    const preflight = await send(undefined, {method:'OPTIONS'});
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
    const valid = {jobId:'job-b'};
    assert.equal((await send(valid, {origin:'http://127.0.0.1:8001'})).status,403);
    assert.equal((await send(valid, {token:'no'})).status,401);
    assert.equal((await send(undefined, {method:'GET'})).status,405);
    assert.equal((await send({...valid, path:'/'})).status,400);
    assert.equal((await send({jobId:'../job-a'})).status,400);
    assert.equal((await send({jobId:'job-empty'})).status,404);
    assert.equal((await send({jobId:'x'.repeat(1024)})).status,413);
    assert.deepEqual(launches,[]);
    const receipt = await requestOpen(endpoint,'job-b',token,origin);
    assert.deepEqual(receipt,{...valid, name:title,status:'test'});
    assert.deepEqual(launches,[path.join(root, 'job-b', title)]);
});

test('listenExplorer accepts multiple explicit loopback origins and rejects others', async t => {
    const {root} = await setup(t);
    const {server, token, endpoint} = await listenExplorer({
        root, port:0, origins:['http://127.0.0.1:8000', 'http://localhost:8000'],
        launch: async () => 'ok',
    });
    t.after(() => server.close());
    const call = org => fetch(endpoint, {
        method:'POST',
        headers: { Origin:org, Authorization:'Bearer ' + token, 'Content-Type':'application/json' },
        body: JSON.stringify({ jobId:'job-a' }),
    });
    const r1 = await call('http://127.0.0.1:8000');
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('access-control-allow-origin'), 'http://127.0.0.1:8000');
    const r2 = await call('http://localhost:8000');
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get('access-control-allow-origin'), 'http://localhost:8000');
    assert.equal((await call('http://localhost:8001')).status, 403);
});
