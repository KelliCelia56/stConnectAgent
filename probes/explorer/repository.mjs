import path from 'node:path';
import { homedir } from 'node:os';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

export const androidJobs = '/storage/emulated/0/charactercards/stConnectAgent/jobs';

export function defaultJobs() {
    if (process.env.STCA_JOBS_ROOT) return process.env.STCA_JOBS_ROOT;
    if (process.platform === 'win32') return path.join(homedir(), 'charactercards', 'stConnectAgent', 'jobs');
    if (process.platform === 'android') return androidJobs;
}

export function checkJobId(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(id)
        || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id)) {
        throw new Error('无效的任务 ID');
    }
    return id;
}

export function checkSegment(name) {
    if (typeof name !== 'string' || !name || /[<>:"/\\|?*\x00-\x1f]|[ .]$/u.test(name)
        || /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name)) {
        throw new Error('目录名无法安全映射到 Windows');
    }
    return name;
}

async function directChild(parent, name, directory) {
    checkSegment(name);
    const target = path.join(parent, name);
    const info = await lstat(target);
    if (info.isSymbolicLink() || !(directory ? info.isDirectory() : info.isFile())) {
        throw new Error('路径类型错误或存在符号链接');
    }
    const canonical = await realpath(target);
    if (path.relative(parent, canonical) !== name) {
        throw new Error('仓库路径与预期不符');
    }
    return canonical;
}

// An ID selects one child. The browser can never supply a directory or a program.
export async function resolveRepository(root, id) {
    checkJobId(id);
    if (!root || !path.isAbsolute(root)) throw new Error('请配置 jobs 的绝对路径');
    const jobs = await realpath(root);
    const job = await directChild(jobs, id, true);
    const matches = [];
    for (const entry of await readdir(job, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const folder = await directChild(job, entry.name, true);
        try {
            await directChild(folder, '_metadata.yaml', false);
            matches.push(folder);
        } catch (err) {
            if (err.code !== 'ENOENT') throw err;
        }
    }
    if (matches.length !== 1) throw new Error('任务目录必须只包含一份可识别的 ECC 仓库');
    return { jobId: id, folder: matches[0], name: path.basename(matches[0]) };
}

export function windowsPath(jobsRoot, id, name) {
    if (typeof jobsRoot !== 'string'
        || !/^(?:[a-z]:[\\/]|\\\\(?!\.\.?\\)[^\\/?]+\\[^\\/]+)/i.test(jobsRoot)
        || /[\x00-\x1f"]/.test(jobsRoot)) {
        throw new Error('需要 Windows 绝对路径或 UNC 共享路径');
    }
    return path.win32.join(jobsRoot, checkJobId(id), checkSegment(name));
}

const ANDROID_PRIMARY_ROOT = '/storage/emulated/0';
const TERMUX_SDCARD_PREFIX = '/data/data/com.termux/files/home/sdcard/';
const ANDROID_PACKAGE_RX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

export function checkAndroidPackage(name) {
    if (typeof name !== 'string' || !ANDROID_PACKAGE_RX.test(name)) {
        throw new Error('Android 文件管理器包名无效');
    }
    return name;
}

export function androidLogicalPath(folder, env = process.env) {
    if (typeof folder !== 'string' || !folder.startsWith('/')) {
        throw new Error('目录不在 Android 主共享存储');
    }
    const cleanFolder = path.posix.resolve(folder);
    const tryRoot = root => {
        const cleanRoot = path.posix.resolve(root);
        if (cleanRoot === '/' || (!cleanFolder.startsWith(cleanRoot + '/'))) return undefined;
        const relative = path.posix.relative(cleanRoot, cleanFolder);
        if (!relative || relative.startsWith('../') || relative === '..') return undefined;
        return relative;
    };
    const primaryRel = tryRoot(ANDROID_PRIMARY_ROOT);
    if (primaryRel) return path.posix.join(ANDROID_PRIMARY_ROOT, primaryRel);
    const mappedRoot = env.STCA_ANDROID_STORAGE_ROOT;
    if (mappedRoot) {
        if (!mappedRoot.startsWith('/') || mappedRoot.includes('\0')) {
            throw new Error('STCA_ANDROID_STORAGE_ROOT 需要有效的 POSIX 绝对路径');
        }
        const resolved = path.posix.resolve(mappedRoot);
        if (resolved === '/') throw new Error('STCA_ANDROID_STORAGE_ROOT 不能为根目录');
        const mappedRel = tryRoot(resolved);
        if (mappedRel) return path.posix.join(ANDROID_PRIMARY_ROOT, mappedRel);
    }
    if (folder.startsWith(TERMUX_SDCARD_PREFIX) || cleanFolder.startsWith(TERMUX_SDCARD_PREFIX)) {
        throw new Error('目录位于 Termux 绑定挂载路径，请设置 STCA_ANDROID_STORAGE_ROOT=/data/data/com.termux/files/home/sdcard');
    }
    throw new Error('目录不在 Android 主共享存储');
}

export function androidUri(folder, env = process.env) {
    const logical = androidLogicalPath(folder, env);
    const relative = path.posix.relative(ANDROID_PRIMARY_ROOT, logical);
    return 'content://com.android.externalstorage.documents/document/' + encodeURIComponent('primary:' + relative);
}

export function launchSpec(folder, platform = process.platform, env = process.env) {
    if (platform === 'win32') {
        const windows = env.SystemRoot || env.WINDIR;
        if (!windows || !path.win32.isAbsolute(windows) || !path.win32.isAbsolute(folder)) {
            throw new Error('Windows 目录未配置');
        }
        return { program: path.win32.join(windows, 'explorer.exe'), args: [folder] };
    }
    if (platform === 'android') {
        const pkg = env.STCA_ANDROID_FILE_MANAGER ? checkAndroidPackage(env.STCA_ANDROID_FILE_MANAGER) : undefined;
        const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
        return {
            program: 'am',
            args: ['start', '--user', String(Math.floor(uid / 100000)), '-a',
                'android.intent.action.VIEW', '-d', androidUri(folder, env), '-t', 'vnd.android.document/directory',
                ...(pkg ? ['-p', pkg] : [])],
        };
    }
    throw new Error('当前平台没有可用的资源管理器适配器');
}

export async function launchExplorer(folder, env = process.env) {
    const { program, args } = launchSpec(folder, process.platform, env);
    const child = spawn(program, args, { shell: false, stdio: 'ignore', windowsHide: false });
    if (process.platform === 'android') {
        const [code] = await once(child, 'exit');
        if (code !== 0) throw new Error('Android 没有接受打开目录的请求');
    } else {
        await once(child, 'spawn');
        child.unref();
    }
    return 'launch-requested';
}
