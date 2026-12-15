import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';

function reply(res, block) {
  res.writeHead(200, {'content-type': 'text/event-stream'});
  function send(type, extra = {}) {
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({type, ...extra}) + '\n\n');
  }
  send('message_start', {message: {id: randomUUID(), type: 'message', role: 'assistant',
    content: [], usage:{input_tokens: 100, output_tokens: 0}}});
  send('content_block_start', {index: 0, content_block: block});
  send('content_block_stop', {index: 0});
  send('message_delta', {delta: {stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use'}, usage: {output_tokens: 10}});
  send('message_stop');
  res.end();
}

// Deterministic local Messages service. Only this fixture's commands are emitted.
export async function fixture() {
  const state = {calls: 0, toolResults: []};
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/v1/messages')) {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const messages = JSON.stringify(payload.messages);
      if (!messages.includes('P0_TASK') || !payload.tools?.length) {
        reply(res, {type: 'text', text:'P0 fixture'});
        return;
      }
      state.calls++;
      state.tools ??= payload.tools.map(x => x.name);
      const last = payload.messages.at(-1).content;
      state.toolResults.push(JSON.stringify(last));
      const action = state.next(messages);
      if (action === 'hold') {
        state.held = true;
        res.on('close', () => { state.closed = true; });
        return;
      }
      reply(res, typeof action === 'string' ? {type: 'text', text: action} :
        {type: 'tool_use', id: randomUUID(), name: action[0], input: action[1]});
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  state.base = 'http://127.0.0.1:' + server.address().port + '/anthropic';
  state.close = () => {server.close(); server.closeAllConnections();};
  return state;
}
