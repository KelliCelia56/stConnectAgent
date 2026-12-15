import { crc32 } from 'node:zlib';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
export function splitCardPng(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!bytes.subarray(0, 8).equals(signature)) throw Error('Invalid PNG signature');
  const cover = [signature], payloads = {};
  let image = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(pos);
    const end = pos + length + 12;
    if (end > bytes.length) throw Error('Truncated PNG');
    if (crc32(bytes.subarray(pos + 4, end - 4)) !== bytes.readUInt32BE(end - 4))
      throw Error('PNG CRC32 mismatch');
    const type = bytes.toString('latin1', pos + 4, pos + 8);
    if ((type === 'IHDR') !== (pos === 8) || (type === 'IHDR' && length !== 13))
      throw Error('Invalid IHDR');
    if (type === 'IDAT') image = true;
    const data = bytes.subarray(pos + 8, end - 4);
    const sep = type === 'tEXt' ? data.indexOf(0) : -1;
    const key = sep > 0 ? data.toString('latin1', 0, sep) : '';
    if (key === 'chara' || key === 'ccv3') {
      const encoded = data.toString('latin1', sep + 1).replace(/\s/g, '');
      const decoded = Buffer.from(encoded, 'base64');
      if (payloads[key] || decoded.toString('base64').replace(/=+$/, '') !== encoded.replace(/={1,2}$/, ''))
        throw Error('Invalid card payload');
      const card = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(decoded));
      if (!card || typeof card !== 'object' || Array.isArray(card)) throw Error('Invalid card');
      payloads[key] = card;
    } else cover.push(bytes.subarray(pos, end));
    if (type === 'IEND') {
      if (length || end !== bytes.length || !image) throw Error('Invalid IEND');
      return { cover: Buffer.concat(cover), payloads };
    }
    pos = end;
  }
  throw Error('Missing IEND');
}

export function extractPrimaryCard(payloads) {
  const card = payloads.ccv3 ?? payloads.chara;
  if (!card) throw Error('Missing card');
  return card;
}

export function buildCardPng(cover, card, { includeCcv3 = true, includeChara = true } = {}) {
  const clean = splitCardPng(cover).cover;
  const encoded = Buffer.from(JSON.stringify(card)).toString('base64');
  const chunks = [clean.subarray(0, -12)];
  for (const key of [includeChara && 'chara', includeCcv3 && 'ccv3']) {
    if (!key) continue;
    const body = Buffer.from('tEXt' + key + '\0' + encoded);
    const chunk = Buffer.alloc(body.length + 8);
    chunk.writeUInt32BE(body.length - 4);
    body.copy(chunk, 4);
    chunk.writeUInt32BE(crc32(body), body.length + 4);
    chunks.push(chunk);
  }
  return Buffer.concat([...chunks, clean.subarray(-12)]);
}
