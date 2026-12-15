import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { checkJobId, launchExplorer, resolveRepository } from './repository.mjs';

function authorize(actual, expected) {
    const received = Buffer.from(actual || '');
    return received.length === expected.length && timingSafeEqual(received, expected);
}

// Only call this from the user's desktop session. The bridge opens a directory
// on the machine where this process runs, never on the remote dsh host.
export async function listenExplorer({ root, origin = 'http://127.0.0.1:8000', origins,
    port = 17381, launch = launchExplorer, token = randomBytes(32).toString('hex') }) {
    const rawOrigins = origins ?? [origin];
    if (!Array.isArray(rawOrigins) || rawOrigins.length === 0) {
        throw new Error('至少需要配置一个酒馆来源');
    }
    const allowedOrigins = new Set();
    for (const item of rawOrigins) {
        const site = new URL(item);
        if (item !== site.origin || !['http:', 'https:'].includes(site.protocol)) {
            throw new Error('酒馆来源应包含协议、主机和端口，不含路径');
        }
        allowedOrigins.add(site.origin);
    }
    if (!/^[\w-]{32,128}$/.test(token)) throw new Error('配对凭据格式错误');
    const bearer = Buffer.from('Bearer ' + token);
    const server = http.createServer(async (req, res) => {
        function finish(status, data) {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
            res.end(data === undefined ? undefined : JSON.stringify(data));
        }
        const reqOrigin = req.headers.origin;
        if (req.headers.host !== '127.0.0.1:' + server.address().port || !reqOrigin || !allowedOrigins.has(reqOrigin)) {
            return finish(403, { error: 'origin' });
        }
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Vary', 'Origin');
        if (req.url !== '/v1/explorer/open') return finish(404);
        if (req.method === 'OPTIONS') {
            res.setHeader('Access-Control-Allow-Methods', 'POST');
            res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
            if (req.headers['access-control-request-private-network'] === 'true') {
                res.setHeader('Access-Control-Allow-Private-Network', 'true');
            }
            return finish(204);
        }
        if (req.method !== 'POST') return finish(405);
        if (!authorize(req.headers.authorization, bearer)) return finish(401);
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return finish(415);
        let jobId;
        try {
            let size = 0;
            const chunks = [];
            for await (const chunk of req) {
                size += chunk.length;
                if (size > 512) return finish(413);
                chunks.push(chunk);
            }
            const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (Object.keys(input).length !== 1 || typeof input.jobId !== 'string') return finish(400);
            jobId = checkJobId(input.jobId);
        } catch {
            return finish(400);
        }
        let repo;
        try {
            repo = await resolveRepository(root, jobId);
        } catch {
            return finish(404, { error: 'repository-unavailable' });
        }
        try {
            const status = await launch(repo.folder);
            return finish(200, { jobId: repo.jobId, name: repo.name, status });
        } catch {
            return finish(502, { error: 'launch-failed' });
        }
    });
    server.requestTimeout = 10000;
    server.headersTimeout = 5000;
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
    });
    return { server, token, endpoint: 'http://127.0.0.1:' + server.address().port + '/v1/explorer/open' };
}

export async function requestOpen(endpoint, jobId, token, origin) {
    const url = new URL(endpoint);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/v1/explorer/open') {
        throw new Error('桌面助手地址无效');
    }
    const response = await fetch(url, {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token,
            ...(origin && { Origin: origin }) },
        body: JSON.stringify({ jobId }),
    });
    if (!response.ok) throw new Error('资源管理器请求失败 HTTP ' + response.status);
    return response.json();
}
