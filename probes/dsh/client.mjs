import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Restrict this P0 client to a local HTTP origin, including redirects.
export async function connect(origin, token) {
  const url = new URL(origin);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' &&
    url.origin + '/' === url.href && !url.username && !url.password, 'Expected a clean loopback origin');
  assert(token, 'Missing dsh token');
  const auth = new URL('/connect', url);
  auth.searchParams.set('token', token);
  auth.searchParams.set('interactions', 'none');
  const exchange = await fetch(auth, {redirect: 'manual', signal: AbortSignal.timeout(5000)});
  await exchange.body?.cancel();
  assert(exchange.status === 302, 'dsh /connect returned ' + exchange.status);
  const cookie = exchange.headers.getSetCookie().find(item => item.startsWith('dsh-auth-'))?.split(';')[0];
  assert(cookie, 'Missing API cookie');
  return async (method, request) => {
    const rpcId = randomUUID();
    const response = await fetch(new URL('/api/' + method, url), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: {cookie, 'content-type': 'application/json'},
      body: JSON.stringify({type: 'client-request', rpcId, method, payload: {args: {request}}}),
    });
    assert(response.ok, method + ' HTTP ' + response.status);
    const result = await response.json();
    assert(result.type === 'server-response' && result.rpcId === rpcId, 'Unexpected RPC response');
    if (!result.result.ok) {
      const code = result.result.error?.code;
      throw new Error(method + ' failed (' + (/^[a-z0-9_/-]+$/i.test(code) ? code : 'RPC') + ')');
    }
    return result.result.value;
  };
}
