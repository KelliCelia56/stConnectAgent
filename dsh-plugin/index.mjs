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
    port: Schema.number(),
    origins: Schema.array(Schema.string()).default(['http://127.0.0.1:8000', 'http://localhost:8000']),
    jobsRoot: str(),
    androidStorageRoot: str(),
    androidFileManager: str(),
    stateRoot: str(),
    skillsDir: str(),
    pairToken: typeof sec.role === 'function' ? sec.role('secret') : sec,
    pairTokenFile: str(),
    maxUploadBytes: Schema.number().default(25 * 1024 * 1024)
  });
} catch {}
export { Config };

export function apply(ctx, config = {}) {
  const state = { status: 'starting', handle: null, error: null };

  function pairingPayload() {
    if (state.status === 'ready' && state.handle) {
      return {
        ok: true,
        status: 'ready',
        endpoint: state.handle.endpoint,
        pairToken: state.handle.pairToken,
        tokenSource: state.handle.tokenSource,
        tokenFile: state.handle.tokenFile,
        storage: state.handle.storage,
        error: null
      };
    }
    if (state.status === 'disabled') {
      return { ok: true, status: 'disabled', endpoint: null, pairToken: null, tokenSource: null, tokenFile: null, error: null };
    }
    if (state.status === 'error') {
      return { ok: false, status: 'error', endpoint: null, pairToken: null, tokenSource: null, tokenFile: null, error: state.error };
    }
    return { ok: true, status: 'starting', endpoint: null, pairToken: null, tokenSource: null, tokenFile: null, error: null };
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], connCtx => {
      connCtx.effect(() => {
        if (typeof connCtx.connection?.fetch?.register !== 'function') return undefined;
        return connCtx.connection.fetch.register({
          path: '/api/st-connect-agent/pairing',
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async () => new Response(JSON.stringify(pairingPayload()), {
            status: 200,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store'
            }
          })
        });
      });
    });
  }

  ctx.effect(() => {
    let disposed = false, handle = null;
    const logger = ctx.logger ?? console;
    const started = startPluginBridge(ctx, config, { logger }).then(h => {
      if (disposed) return h.close();
      handle = h;
      if (h.disabled) {
        state.status = 'disabled';
        state.handle = null;
        state.error = null;
      } else {
        state.status = 'ready';
        state.handle = h;
        state.error = null;
      }
    }).catch(error => {
      const msg = redactSecrets(error.message, [config.pairToken, process.env.STCA_PAIR_TOKEN]);
      state.status = 'error';
      state.handle = null;
      state.error = msg;
      logger.error('[st-connect-agent] failed to start bridge:', msg);
    });
    return async () => {
      disposed = true;
      state.status = 'starting';
      state.handle = null;
      state.error = null;
      await started.catch(() => {});
      if (handle) await handle.close();
    };
  });
}
