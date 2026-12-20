import { bytesToBase64 } from './context.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);
const PLUGIN_PROXY_RX = /^\/api\/plugins\/([a-zA-Z0-9_-]+)\/?$/;
const SCOPE_PREFIX = 'stca:utf8:';

// Fetch headers only accept byte strings. Keep existing ASCII scopes and escape
// literal prefixed names too, so they cannot alias an encoded user's jobs.
function wireScope(scope) {
  if (typeof scope !== 'string' || !scope) return scope;
  if (/^[\x20-\x7e]+$/.test(scope) && scope === scope.trim() && !scope.startsWith(SCOPE_PREFIX)) return scope;
  return SCOPE_PREFIX + bytesToBase64(new TextEncoder().encode(scope));
}

export function isPluginProxyUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('//') || /[\\\x00-\x20?#]/.test(trimmed) || trimmed.includes('..')) {
    return null;
  }
  const match = PLUGIN_PROXY_RX.exec(trimmed);
  return match ? '/api/plugins/' + match[1] : null;
}

export function validateBridgeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('请填写本机桥接服务地址（例如 http://127.0.0.1:17381 或 /api/plugins/st-connect-agent）');
  }
  const proxyPath = isPluginProxyUrl(rawUrl);
  if (proxyPath) return proxyPath;
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new Error('桥接服务地址格式无效');
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || !url.port
      || url.username || url.password || (url.pathname && url.pathname !== '/')
      || url.search || url.hash) {
    throw new Error('桥接服务地址仅允许本机回环 http://127.0.0.1:<port>、http://localhost:<port> 或同源 /api/plugins/<id>');
  }
  // The bridge binds to IPv4 and requires the literal 127.0.0.1:<port> Host.
  url.hostname = '127.0.0.1';
  return url.origin;
}

// A combined pairing code only describes a direct, local bridge. A proxy
// must be chosen explicitly in ST, never by text taken from the clipboard.
export function parsePairing({ bridgeUrl, pairToken }) {
  let token = String(pairToken ?? '').trim();
  if (token.startsWith('STCA1:')) {
    let data;
    try { data = JSON.parse(token.slice(6)); } catch {}
    if (!data || typeof data.pairToken !== 'string' || !data.pairToken.trim()
        || typeof data.bridgeUrl !== 'string' || isPluginProxyUrl(data.bridgeUrl)) {
      throw new Error('配对信息不完整，请在 DSH 的「改卡 Agent」中重新复制');
    }
    bridgeUrl = data.bridgeUrl;
    token = data.pairToken.trim();
  }
  if (/^(?:https?:\/\/|STCA1:)|[?&]token=/i.test(token)) {
    throw new Error('这里需要插件的配对凭据。请到 DSH 侧栏的「改卡 Agent」复制配对信息，勿使用网页登录链接。');
  }
  const url = validateBridgeUrl(bridgeUrl);
  if (!isPluginProxyUrl(url) && !token) throw new Error('请先粘贴配对信息');
  return { bridgeUrl: url, pairToken: token };
}

export class BridgeApiError extends Error {
  constructor(message, { status = 0, code = 'network-error', isNetwork = false } = {}) {
    super(message);
    this.name = 'BridgeApiError';
    this.status = status;
    this.code = code;
    this.isNetwork = isNetwork;
  }
}

export function formatBridgeError(error) {
  if (error instanceof BridgeApiError) return error.message;
  return '连接本机桥接服务失败（若在手机后台切出，系统可能冻结了本地服务，请恢复服务后重试）';
}

function buildQuery(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? '?' + qs : '';
}

export function createBridgeApi({ getConfig, getHostHeaders, fetchImpl = globalThis.fetch }) {
  async function request(method, pathname, { body, headers = {}, omitScope = false, timeoutMs = 45000 } = {}) {
    const { bridgeUrl, pairToken, userScope } = getConfig();
    const base = validateBridgeUrl(bridgeUrl);
    const proxyMode = Boolean(isPluginProxyUrl(base));
    const token = typeof pairToken === 'string' ? pairToken.trim() : '';
    if (!proxyMode && !token) {
      throw new BridgeApiError('请先填写桥接配对凭据', { status: 401, code: 'missing-token' });
    }
    if (/[^\x20-\x7e]/.test(token)) {
      throw new BridgeApiError('配对凭据包含无效字符，请从 DSH 重新复制凭据', { code: 'invalid-token' });
    }
    const hostHeaders = proxyMode && typeof getHostHeaders === 'function' ? (getHostHeaders() || {}) : {};
    const reqHeaders = {
      ...hostHeaders,
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(!omitScope && userScope ? { 'X-STCA-User-Scope': wireScope(userScope) } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    };
    let response;
    try {
      const init = {
        method,
        headers: reqHeaders,
        redirect: 'error',
        ...(proxyMode ? { credentials: 'same-origin' } : {}),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      };
      if (typeof AbortSignal?.timeout === 'function' && timeoutMs > 0) {
        init.signal = AbortSignal.timeout(timeoutMs);
      }
      response = await fetchImpl(base + pathname, init);
    } catch {
      throw new BridgeApiError(
        '连接本机桥接服务失败（若在手机后台切出，系统可能冻结了本地服务，请恢复服务后重试）',
        { status: 0, code: 'network-error', isNetwork: true }
      );
    }
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (!response.ok) {
      const code = payload?.error || ('http-' + response.status);
      const hint = response.status === 401
        ? '配对凭据无效或已更换（401）'
        : response.status === 403
          ? '来源或用户作用域被拒绝（403）'
          : response.status === 409
            ? '任务状态或仓库已变化，请刷新后再试（' + code + '）'
            : '桥接服务返回错误 HTTP ' + response.status + '（' + code + '）';
      throw new BridgeApiError(hint, { status: response.status, code });
    }
    return payload;
  }

  return {
    health: () => request('GET', '/v1/health'),
    models: () => request('GET', '/v1/models'),
    getWorkspace: () => request('GET', '/v1/workspace'),
    setWorkspace: body => request('POST', '/v1/workspace', { body }),
    pluginStatus: () => request('GET', '/status', { omitScope: true }),
    tunnelReconnect: () => request('POST', '/tunnel/reconnect', { body: {}, omitScope: true }),
    createJob: payload => request('POST', '/v1/jobs', {
      // The bridge checks the JSON owner against the request header.
      body: payload?.owner
        ? { ...payload, owner: { ...payload.owner, userScope: wireScope(payload.owner.userScope) } }
        : payload,
      timeoutMs: 90000,
    }),
    listJobs: params => request('GET', '/v1/jobs' + buildQuery(params)),
    getJob: jobId => request('GET', '/v1/jobs/' + encodeURIComponent(jobId)),
    deleteJob: (jobId, { deleteRepo = false, confirmJobId } = {}) =>
      request('DELETE', '/v1/jobs/' + encodeURIComponent(jobId) + buildQuery({
        ...(deleteRepo ? { deleteRepo: 'true', confirmJobId } : {}),
      })),
    openExplorer: jobId => request('POST', '/v1/explorer/open', { body: { jobId } }),
    repoTree: (jobId, { path = '', includeInternal = false } = {}) =>
      request('GET', '/v1/jobs/' + encodeURIComponent(jobId) + '/repo/tree' + buildQuery({
        path, ...(includeInternal ? { includeInternal: 'true' } : {}),
      })),
    repoFile: (jobId, { path, offset = 0, limit = 262144 } = {}) =>
      request('GET', '/v1/jobs/' + encodeURIComponent(jobId) + '/repo/file' + buildQuery({ path, offset, limit })),
    getDiff: jobId => request('GET', '/v1/jobs/' + encodeURIComponent(jobId) + '/diff'),
    refreshDiff: jobId => request('POST', '/v1/jobs/' + encodeURIComponent(jobId) + '/diff/refresh', { body: {}, timeoutMs: 60000 }),
    exportJob: (jobId, body) => request('POST', '/v1/jobs/' + encodeURIComponent(jobId) + '/export', { body, timeoutMs: 60000 }),
    audit: (jobId, body) => request('POST', '/v1/jobs/' + encodeURIComponent(jobId) + '/audit', { body }),
    chatSend: (jobId, body) => request('POST', '/v1/jobs/' + encodeURIComponent(jobId) + '/chat/send', { body }),
    chatWait: (jobId, body) => request('POST', '/v1/jobs/' + encodeURIComponent(jobId) + '/chat/wait', { body, timeoutMs: 45000 }),
    chatEvents: (jobId, params) => request('GET', '/v1/jobs/' + encodeURIComponent(jobId) + '/chat/events' + buildQuery(params)),
    chatCancel: jobId => request('POST', '/v1/jobs/' + encodeURIComponent(jobId) + '/chat/cancel', { body: {} }),
    chatModel: (jobId, body) => request('POST', '/v1/jobs/' + encodeURIComponent(jobId) + '/chat/model', { body }),
  };
}
