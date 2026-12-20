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
        storage: state.handle.getStorage?.() ?? state.handle.storage,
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

  function json(body, status = 200) {
    return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
  }

  async function workspaceRoute(req) {
    const { status, handle, error } = state;
    if (status !== 'ready') return req.method === 'GET' ? json({ ok: false, status, error })
      : json({ ok: false, error: error || 'bridge-not-ready' }, 503);
    const { workspace, dsh } = handle;
    let updated;
    if (req.method === 'GET') updated = await workspace.getState();
    else {
      const body = await req.json();
      updated = body?.reset === true ? await workspace.resetWorkspace() : await workspace.setWorkspace(body?.path);
    }
    return json({ ok: true, status: 'ready', pickerKind: dsh.directoryCapability(), ...updated });
  }

  async function directoryRoute(req) {
    if (state.status !== 'ready') return json({ ok: false, error: 'bridge-not-ready' }, 503);
    const { dsh } = state.handle;
    const body = await req.json();
    switch (body?.action) {
      case 'pick': return json({ ok: true, path: await dsh.pickDirectory(req.signal) });
      case 'list': return json({ ok: true, listing: await dsh.listDirectory(body.path, req.signal) });
      case 'mkdir': return json({ ok: true, path: await dsh.createDirectory(body.path ?? body.parentPath, body.name) });
      default: return json({ ok: false, error: 'invalid-directory-action' }, 400);
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], connCtx => {
      connCtx.effect(() => {
        if (typeof connCtx.connection?.fetch?.register !== 'function') return undefined;
        // DSH fetch routes default to owner access. Never opt into public access.
        const register = (name, methods, handler) => connCtx.connection.fetch.register({
          path: '/api/st-connect-agent/' + name, methods, requestBody: 'buffered',
          async fetch(req) {
            try { return await handler(req); }
            catch (err) {
              const message = err instanceof SyntaxError ? 'invalid-json' : err.publicError || err.message || 'workspace-error';
              return json({ ok: false, error: redactSecrets(message, [state.handle?.pairToken, config.pairToken,
                process.env.STCA_PAIR_TOKEN]) }, err.publicError ? err.status : 400);
            }
          }
        });
        const dispose = [
          register('pairing', ['GET'], () => json(pairingPayload())),
          register('workspace', ['GET', 'POST'], workspaceRoute),
          register('directory', ['POST'], directoryRoute)
        ];
        return () => { for (const remove of dispose) remove(); };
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
