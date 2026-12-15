// Single-process fixture for devices where the runner cannot create hard links.
// Scope is one throwaway DSH_HOME. It offers no crash-durability guarantee.
import {syncBuiltinESMExports} from 'node:module';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename, dirname, join, resolve, sep} from 'node:path';

const root = resolve(process.env.DSH_HOME);
if (process.env.P0_ISOLATED_HOME !== root || !basename(dirname(root)).startsWith('st-agent-dsh-')) {
  throw new Error('This storage fixture is restricted to P0 temporary homes');
}
const sessions = join(root,'sessions') + sep;
const link = fs.link;
fs.link = async (src,dst) => {
  try {return await link(src, dst);} catch (err) {
    if (!['EACCES','EPERM','EOPNOTSUPP'].includes(err.code) ||
        !resolve(dst).startsWith(sessions) || dirname(src) !== dirname(dst) ||
        !src.startsWith(dst + '.') || !src.endsWith('.tmp') ||
        !/^session\.v[0-9]+\.jsonl(\.zstd)?$/.test(basename(dst))) throw err;
    await fs.copyFile(src,dst,constants.COPYFILE_EXCL);
    process.stderr.write('P0_STORAGE_FIXTURE_USED\n');
  }
};
syncBuiltinESMExports();
