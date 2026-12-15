import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { resolve, join, dirname, isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import { defaultJobs, resolveRepository } from '../explorer/repository.mjs';
import { verifyWindow } from './window.mjs';

const {values} = parseArgs({options: {
    root:{type:'string'}, open:{type:'boolean'}, 'sample-only':{type:'boolean'},
    'skip-isolated':{type:'boolean'}, report:{type:'string'},
}});
const here = fileURLToPath(new URL('../../', import.meta.url));
const jobs = values.root ?? defaultJobs();
if (!values['sample-only'] && (!jobs || !isAbsolute(jobs))) throw Error('Specify --root <absolute jobs directory>');
if (values.open && process.platform !== 'win32') throw Error('Use --open only on the target Windows desktop');
const report = { time:new Date().toISOString(), platform:process.platform, node:process.version, steps:{},
    scope: values['sample-only'] ? 'Explorer sample only' : 'P0 probes only',
    untested: ['Actual SillyTavern browser UI, live saves, imports and generation',
        'Model quality and tool calls in the existing dsh instance'],
};
function clean(text) {
    let line = text;
    for (const name of ['P0_DSH_TOKEN','STCA_PAIR_TOKEN','DEEPSEEK_API_KEY']) {
        if (process.env[name]) line = line.replaceAll(process.env[name], '[redacted]');
    }
    return line.replace(/\?token=[^\s]+/gi, '?token=[redacted]').slice(0, 2200);
}
const rows = report.steps;
const summary = (label,status,details={}) => {
    rows[label] = {status, ...details};
    console.log('[' + status + '] ' + label);
};

function run(label, args, {json=false,timeout=120000, env={}, command=process.execPath}={}) {
    const childEnv = { ...process.env, ...env };
    delete childEnv.STCA_PAIR_TOKEN;
    delete childEnv.DEEPSEEK_API_KEY;
    if (!args.includes('--live')) delete childEnv.P0_DSH_TOKEN;
    const child = spawnSync(command, args, {
        cwd:here, shell:false, windowsHide:true, encoding:'utf8', env:childEnv, timeout,
    });
    if (child.status !== 0 || child.error) {
        const diagnostic = clean([child.error?.message,child.stderr,child.stdout].filter(Boolean).join('\n') || 'no output');
        console.error(diagnostic);
        summary(label,'FAIL',{diagnostic, exit:child.status, signal:child.signal});
        return;
    }
    if (!json) {
        const log = clean(child.stdout.trim());
        console.log(log);
        const limited = /SKIP |NOT TESTED |Shell: check platform result|not installed|(?:#|ℹ) skipped [1-9]/.test(log);
        summary(label,limited ? 'PARTIAL':'PASS',{log});
        return child.stdout;
    }
    try {
        const parsed = JSON.parse(child.stdout);
        summary(label,'PASS');
        return parsed;
    } catch {
        summary(label,'FAIL',{error:'invalid JSON output'});
    }
}

let id, root;
if (!values['sample-only']) {
    run('helper-tests', ['--test','probes/explorer/explorer.test.mjs','probes/ecc/launcher.test.mjs']);
    const result = run('ecc', ['probes/ecc/run.mjs','--root',jobs],{json:true,timeout:240000});
    if (result?.ok) {
        id = result.jobId;
        root = jobs;
        rows.ecc.wholeCardReplacementBlocked = result.edgeCase.rejectWholeCardReplacement;
        rows.ecc.changedFields = result.changedAfterEdit;
    }
}
if (!id) {
    root = join(here,'probes/windows/sample/jobs');
    const samples = (await readdir(root, {withFileTypes:true})).filter(item => item.isDirectory());
    if (samples.length !== 1) throw new Error('随包样本缺失或不唯一');
    id = samples[0].name;
    console.log('使用随包附带的合成仓库，仅检查资源管理器。该步骤不能证明本机 ECC 可用。');
    report.sample = true;
}
report.jobId = id;
try {
    const target = await resolveRepository(root, id);
    console.log('任务 ID',id,'\n目标目录',target.folder);
    const receipt = run('explorer-routing', ['probes/explorer/run.mjs','--root',root,id,
        ...(values.open ? ['--open'] : [])], {json:true});
    if (receipt) {
        if (receipt.folder !== target.folder) throw Error('Unexpected Explorer target');
        rows['explorer-routing'].receipt = receipt.http;
        const check = values.open ? await verifyWindow(target.folder) : 'not-launched';
        summary('explorer-window',check === 'window-confirmed' ? 'PASS':'PENDING',{check});
        if (check !== 'window-confirmed') console.log('未确认资源管理器窗口',check);
    }
} catch (err) {
    console.error(err.message);
    summary('explorer-routing','FAIL',{diagnostic:clean(err.message)});
}
if (!values['sample-only']) {
    run('st-static-and-isolated', ['probes/st/probe.mjs']);
    run('dsh-live-connection-only', ['probes/dsh/probe.mjs','--live'],{timeout:15000});
    if (values['skip-isolated']) summary('dsh-native','SKIP');
    else {
        const skill = resolve(jobs,'..','..','.agents','skills','ecc-cli');
        const env = !process.env.P0_ECC_SKILL && existsSync(join(skill,'SKILL.md')) ? {P0_ECC_SKILL:skill} : {};
        let command = process.execPath;
        if (process.platform === 'win32' && process.env.P0_DSH_DESKTOP_EXE) {
            const exe = process.env.P0_DSH_DESKTOP_EXE;
            if (!isAbsolute(exe) || !/\.exe$/i.test(exe) || !existsSync(exe)) {
                throw new Error('P0_DSH_DESKTOP_EXE requires an existing absolute .exe path');
            }
            command = exe;
            env.ELECTRON_RUN_AS_NODE = '1';
            if (!process.env.P0_DSH_PACKAGE) {
                env.P0_DSH_PACKAGE = join(dirname(exe), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh');
            }
        }
        const withEcc = rows.ecc.status === 'PASS' &&
            Boolean(process.env.P0_ECC_SKILL || env.P0_ECC_SKILL || process.platform === 'android');
        const output = run('dsh-native', ['probes/dsh/probe.mjs', ...(withEcc ? ['--with-ecc'] : [])],
            {env,command,timeout:180000});
        if (rows['dsh-native'] && command !== process.execPath) {
            rows['dsh-native'].runtime = 'electron-as-node';
        }
        if (!withEcc) {
            summary('dsh-ecc','SKIP',{reason:'Check ECC and P0_ECC_SKILL (directory or SKILL.md)'});
        } else if (output) {
            summary('dsh-ecc',output.includes('PASS ECC baseline and candidate') ? 'PASS':'PENDING');
        }
    }
}
const statuses = Object.values(rows).map(x => x.status);
report.result = statuses.includes('FAIL') ? 'FAIL' :
    statuses.some(x => x !== 'PASS') || report.sample ? 'PARTIAL' : 'PASS';
const name = 'P0-' + report.time.replace(/[:.]/g,'-') + '.json';
const destination = values.report || join(here,name);
await writeFile(destination, JSON.stringify(report,null,2) + '\n',{flag:'wx'});
console.log('P0',report.result,'\n报告',destination);
if (report.result === 'FAIL') process.exitCode = 1;
