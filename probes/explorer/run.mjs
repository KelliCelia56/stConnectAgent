import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { defaultJobs, checkJobId, checkAndroidPackage, resolveRepository, windowsPath, androidUri, launchExplorer, launchSpec } from './repository.mjs';
import { listenExplorer, requestOpen } from './bridge.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    root: { type: 'string' }, origin: { type: 'string' }, 'windows-root': { type: 'string' },
    direct: {type:'boolean'}, open: { type: 'boolean' }, serve: { type: 'boolean' }, help: { type: 'boolean' },
} });
const root = values.root || defaultJobs();
const origin = values.origin ?? 'http://127.0.0.1:8000';

async function main() {
    if (values.help) {
        console.log('node probes/explorer/run.mjs [--root <jobs>] <jobId> [--windows-root <path>] [--open [--direct]]\n' +
            'node probes/explorer/run.mjs [--root <jobs>] --serve [--origin <ST origin>]');
        return;
    }
    if (!root) throw new Error('使用 --root 指定本机能直接访问的 jobs 路径');
    if (values.direct && !values.open) throw new Error('--direct 需要同时传入 --open');
    if (values.serve) {
        if (values.open || positionals.length) throw new Error('--serve 不接受任务 ID 或 --open');
        if (process.platform !== 'win32') throw new Error('请在要打开资源管理器的 Windows 桌面运行 --serve');
        if (!process.stdout.isTTY && !process.env.STCA_PAIR_TOKEN) throw new Error('请在交互式终端启动或预设 STCA_PAIR_TOKEN');
        const origins = origin.split(',').map(s => s.trim()).filter(Boolean);
        const { token, endpoint } = await listenExplorer({ root: await realpath(root), origins,
            token: process.env.STCA_PAIR_TOKEN });
        console.log('仅本机监听', endpoint, '\n酒馆来源', origins.join(', '));
        if (!process.env.STCA_PAIR_TOKEN) console.log('本次配对码（不要分享或记录）', token);
        return;
    }
    if (!positionals.length && process.env.STCA_TASK_ID) positionals.push(process.env.STCA_TASK_ID);
    if (positionals.length !== 1) throw new Error('需要一个完整任务 ID，使用 --help 查看用法');
    const id = checkJobId(positionals[0]);
    const repo = await resolveRepository(root, id);
    const result = { ...repo, platform: process.platform };
    if (values['windows-root']) {
        const winFolder = windowsPath(values['windows-root'], id, repo.name);
        result.windowsPreview = launchSpec(winFolder, 'win32', {SystemRoot:'C:\\Windows'});
    }
    if (process.platform === 'android') {
        try {
            const uri = androidUri(repo.folder);
            result.androidUri = uri;
            const pkg = process.env.STCA_ANDROID_FILE_MANAGER ? checkAndroidPackage(process.env.STCA_ANDROID_FILE_MANAGER) : undefined;
            try {
                result.androidHandler = execFileSync('cmd', ['package', 'resolve-activity', '--user',
                    String(Math.floor(process.getuid() / 100000)), '--brief', '-a', 'android.intent.action.VIEW',
                    '-t', 'vnd.android.document/directory', '-d', uri, ...(pkg ? ['-p', pkg] : [])], { encoding:'utf8', timeout:5000 }).trim().split('\n').at(-1);
            } catch {
                result.androidHandler = 'unverified';
            }
        } catch {}
    }
    if (values.direct) {
        result.direct = await launchExplorer(repo.folder);
        console.log(JSON.stringify(result, null, 2));
        return;
    }
    let recordedPath;
    const service = await listenExplorer({ root, port: 0, origin,
        launch: async directory => {
            recordedPath = directory;
            return values.open ? launchExplorer(directory) : 'verified-only';
        },
    });
    try {
        const receipt = await requestOpen(service.endpoint, id, service.token, origin);
        if (recordedPath !== repo.folder) throw new Error('请求指向的目录与初次定位不符');
        result.http = receipt.status;
    } finally {
        service.server.close();
    }
    console.log(JSON.stringify(result, null, 2));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
