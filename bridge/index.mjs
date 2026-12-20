import { randomBytes } from 'node:crypto';
import { createDshManager } from './dsh.mjs';
import { createChatRunner } from './runner.mjs';
import { stageJobWorkspace } from './skills.mjs';
import { loadConfig } from './config.mjs';
import { resolveJobStorage } from './storage.mjs';
import { createWorkspaceManager } from './workspace.mjs';
import { JobStore } from './store.mjs';
import { createEccRunner } from './ecc.mjs';
import { createBridgeServer } from './server.mjs';
import { loopback } from './security.mjs';

const config = loadConfig();
const generated = !config.pairToken;
if (generated) {
  if (!process.stdout.isTTY) throw Error('Set STCA_PAIR_TOKEN for non-interactive use');
  config.pairToken = randomBytes(32).toString('base64url');
}
Object.assign(config, await resolveJobStorage(config));
const store = new JobStore(config.stateRoot);
const ecc = createEccRunner();
try {
  await ecc.probeEcc();
} catch (error) {
  console.warn('ECC unavailable at startup:', error.message);
}
const dsh = createDshManager(config);
const workspace = createWorkspaceManager({ config, store, dsh });
await workspace.init();
const runner = createChatRunner({ config, workspace, store, dshManager: dsh,
  refreshJobDiff: id => server.refreshJobDiff(id) });
const server = createBridgeServer({ config, store, ecc, runner, dsh, workspace, stageWorkspaceFn: stageJobWorkspace });
server.listen(config.port, loopback, () => {
  console.log('Endpoint http://' + loopback + ':' + config.port);
  console.log('Origins', [...config.origins].join(', '));
  console.log('Jobs', config.jobsRoot);
  if (generated) console.log('Pairing credential', config.pairToken);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  server.close();
  await dsh.stop();
});
