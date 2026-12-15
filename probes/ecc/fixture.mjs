import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';

export const cardName = 'P0 星图馆';
export const initialText = '守馆人每逢周三闭馆。';
export const revisedText = '守馆人每逢周五闭馆。';

// An independent ST V2 input catches changes introduced by the first ECC round trip.
export function makeCard(description = initialText) {
  const data = {
    name: cardName, description, personality: '说话简短，喜欢考证。',
    scenario: '雨夜，旧星图馆。', first_mes: '你想看哪一张星图？',
    alternate_greetings: ['雨停了吗？', '请把伞留在门边。'],
    creator: 'P0', creator_notes: '仅用于本地测试。', character_version: '1.0',
    mes_example: '<START>\n{{user}}: 这是哪里？\n{{char}}: 星图馆。',
    system_prompt: '', post_history_instructions: '', tags: ['P0', '星图'],
    character_book: {
      name: 'P0 检索簿', entries: [{
        id: 7, keys: ['北斗'], secondary_keys: [], comment: '北斗图',
        content: '北斗图保存在东侧展柜。', enabled: true, insertion_order: 100,
        constant: false, selective: true, use_regex: false, position: 'before_char',
        extensions: { position: 0, probability: 100, p0_unknown: '保留此键' },
      }],
    },
    extensions: {
      world: 'P0 检索簿', talkativeness: '0.5', fav: true,
      p0_unknown: { nested: ['保留此值', 0, false] },
    },
  };
  return {
    spec: 'chara_card_v2', spec_version: '2.0', name: cardName, description,
    personality: data.personality, scenario: data.scenario, first_mes: data.first_mes,
    mes_example: data.mes_example, creatorcomment: data.creator_notes,
    tags: data.tags, avatar: 'none', talkativeness: '0.5', fav: true,
    create_date: '2026-01-01T00:00:00.000Z', data,
  };
}

// Known 1x1 PNG fixture. Keep a non-card tEXt segment to catch unnecessary metadata stripping.
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
function textChunk(key, value) {
  const body = Buffer.from('tEXt' + key + '\x00' + value, 'ascii');
  const out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(body.length - 4);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), out.length - 4);
  return out;
}

export function fixturePng(card) {
  const encoded = Buffer.from(JSON.stringify(card), 'utf8').toString('base64');
  return Buffer.concat([pixel.subarray(0, -12), textChunk('Description', 'P0 sample'),
    textChunk('chara', encoded), pixel.subarray(-12)]);
}

// Read test PNGs independently of ECC. Compare every non-card byte, including CRCs.
export function splitPng(bytes) {
  const header = bytes.subarray(0, 8);
  assert.deepEqual(header, pixel.subarray(0, 8));
  const cover = [header];
  const payloads = {};
  let off = 8;
  while (off < bytes.length) {
    const next = off + 12 + bytes.readUInt32BE(off);
    assert.ok(next <= bytes.length, 'truncated PNG chunk');
    assert.equal(crc32(bytes.subarray(off + 4, next - 4)), bytes.readUInt32BE(next - 4));
    const kind = bytes.toString('ascii', off + 4, off + 8);
    const data = bytes.subarray(off + 8, next - 4);
    const sep = data.indexOf(0);
    const key = kind === 'tEXt' && sep > 0 ? data.toString('ascii', 0, sep) : '';
    if (key === 'chara' || key === 'ccv3') {
      assert.ok(!(key in payloads), 'duplicate card chunk');
      payloads[key] = JSON.parse(Buffer.from(data.toString('ascii', sep + 1), 'base64').toString('utf8'));
    } else {
      cover.push(bytes.subarray(off, next));
    }
    off = next;
  }
  return { cover: Buffer.concat(cover), payloads };
}
