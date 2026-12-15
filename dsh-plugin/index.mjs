import { startPluginBridge } from './adapter.mjs';
import { redactSecrets } from '../bridge/security.mjs';

export const name = 'st-connect-agent';
export const inject = ['sessionController', 'permissionPresets'];

let Config;
try {
  const mod = await import('@deepseek-ai/schemastery');
  const Schema = mod.default ?? mod.Schema ?? mod;
  const str = (d = '') => Schema.string().default(d);
  const sec = str('');
  Config = Schema.object({
    enabled: Schema.boolean().default(true),
    port: Schema.number().default(17381),
    origins: Schema.array(Schema.string()).default(['http://127.0.0.1:8000', 'http://localhost:8000']),
    jobsRoot: str(),
    stateRoot: str(),
    skillsDir: str(),
    pairToken: typeof sec.role === 'function' ? sec.role('secret') : sec,
    pairTokenFile: str(),
    maxUploadBytes: Schema.number().default(25 * 1024 * 1024)
  });
} catch {}
export { Config };

export function apply(ctx, config = {}) {
  ctx.effect(() => {
    let disposed = false, handle = null;
    const logger = ctx.logger ?? console;
    const started = startPluginBridge(ctx, config, { logger }).then(h => {
      if (disposed) return h.close();
      handle = h;
    }).catch(error => {
      logger.error('[st-connect-agent] failed to start bridge:',
        redactSecrets(error.message, [config.pairToken, process.env.STCA_PAIR_TOKEN]));
    });
    return async () => {
      disposed = true;
      await started.catch(() => {});
      if (handle) await handle.close();
    };
  });
}
