import { spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { resolveEccLauncher } from '../probes/ecc/launcher.mjs';
import { checkJobId, checkSegment, resolveRepository } from '../probes/explorer/repository.mjs';

export function createEccRunner({ env = process.env, launcher } = {}) {
  const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !/^STCA_|TOKEN|COOKIE|API_KEY/i.test(key)));
  let resolved = launcher;
  const getLauncher = () => (resolved ??= resolveEccLauncher({ env }));
  function runEcc(cwd, args, { timeoutMs = 30000 } = {}) {
    const current = getLauncher();
    const spawnEnv = current.prefix.length && current.command === process.execPath && process.versions?.electron
      ? { ...childEnv, ELECTRON_RUN_AS_NODE: '1' } : childEnv;
    const result = spawnSync(current.command, [...current.prefix, ...args], {
      cwd, env: spawnEnv, timeout: timeoutMs, encoding: 'utf8', shell: false, windowsHide: true
    });
    if (result.error || result.status !== 0) throw Error('ECC command failed: ' + args[0]);
    return result.stdout.trim();
  }
  const validateTarget = ({ cwd, target }) => runEcc(cwd, ['validate', target]);
  return {
    runEcc, probeEcc: () => runEcc(process.cwd(), ['--version']),
    async unpackCard({ jobsRoot, jobId, sourcePngPath }) {
      const jobDir = path.join(jobsRoot, checkJobId(jobId));
      await mkdir(jobsRoot, { recursive: true });
      await mkdir(jobDir);
      runEcc(jobDir, ['info', sourcePngPath]);
      runEcc(jobDir, ['repo', sourcePngPath]);
      const dirs = (await readdir(jobDir, { withFileTypes: true })).filter(d => d.isDirectory());
      if (dirs.length !== 1) throw Error('Expected one repository');
      const repoDir = checkSegment(dirs[0].name);
      const repo = await resolveRepository(jobsRoot, jobId);
      return { jobDir, repoDir, repoFolder: repo.folder };
    },
    async buildJson({ jobDir, repoDir, outBase }) {
      runEcc(jobDir, ['build', checkSegment(repoDir), '-f', 'json', '-o', outBase]);
      const file = path.resolve(jobDir, outBase + '.json');
      if (process.platform !== 'win32') await chmod(file, 0o600);
      return JSON.parse(await readFile(file, 'utf8'));
    },
    validateTarget,
    lintTarget: ({ cwd, target }) => runEcc(cwd, ['lint', target]),
    verifyPng({ cwd, pngPath }) {
      runEcc(cwd, ['info', pngPath]);
      return validateTarget({ cwd, target: pngPath });
    }
  };
}
