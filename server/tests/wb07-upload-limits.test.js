const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const sharp = require('sharp');

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const { createApp } = require('../server');

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let k = 0; k < 8; k += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (~crc) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function makeHugeDimensionPng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = zlib.deflateSync(Buffer.alloc(11));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

describe('WB-07: upload size, pixel and resource limits', () => {
  let tempDir;
  let uploadDir;
  let server;
  let baseUrl;
  let validPng;
  let widePng;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb07-'));
    uploadDir = path.join(tempDir, 'uploads');
    validPng = await sharp({
      create: { width: 4, height: 4, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } }
    }).png().toBuffer();
    widePng = await sharp({
      create: { width: 5000, height: 10, channels: 3, background: { r: 0, g: 128, b: 255 } }
    }).png().toBuffer();

    const app = createApp({
      dataFile: path.join(tempDir, 'cats.json'),
      usersFile: path.join(tempDir, 'users.json'),
      commentsFile: path.join(tempDir, 'comments.json'),
      staticDir: tempDir,
      uploadDir,
      seedData: [],
      bypassAuth: true
    });
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function upload(blob, filename = 'cat.png') {
    const form = new FormData();
    form.append('image', blob, filename);
    const response = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: form });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    return { response, body, text };
  }

  it('rejects files over 5MB with an explicit limit message', async () => {
    const oversized = Buffer.concat([validPng, Buffer.alloc(5 * 1024 * 1024 + 1)]);
    const { response, body } = await upload(new Blob([oversized], { type: 'image/png' }), 'big.png');
    assert.equal(response.status, 400);
    assert.match(body.message, /5MB/);
  });

  it('rejects MIME/magic mismatches and non-image content', async () => {
    const wrongMime = await upload(new Blob([validPng], { type: 'image/jpeg' }), 'fake.jpg');
    assert.equal(wrongMime.response.status, 400);
    assert.match(wrongMime.body.message, /不一致/);

    const fakePng = await upload(new Blob(['not an image'], { type: 'image/png' }), 'fake.png');
    assert.equal(fakePng.response.status, 400);

    const svg = await upload(new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'image/svg+xml' }), 'x.svg');
    assert.equal(svg.response.status, 400);
    assert.match(svg.body.message, /仅支持/);

    const gif = await upload(new Blob([Buffer.from('GIF89a')], { type: 'image/gif' }), 'x.gif');
    assert.equal(gif.response.status, 400);
  });

  it('rejects decompression bombs / huge pixel counts safely', async () => {
    const bomb = makeHugeDimensionPng(10000, 10000);
    assert.ok(bomb.length < 200);
    const { response, body } = await upload(new Blob([bomb], { type: 'image/png' }), 'bomb.png');
    assert.equal(response.status, 400);
    assert.equal(body.success, false);
  });

  it('downscales images over 4096px and stores webp with nosniff', async () => {
    const { response, body } = await upload(new Blob([widePng], { type: 'image/png' }), 'wide.png');
    assert.equal(response.status, 201);
    assert.match(body.data.path, /^\/uploads\/\d+-[a-f0-9]{12}\.webp$/);
    const stored = path.join(uploadDir, path.basename(body.data.path));
    const metadata = await sharp(stored).metadata();
    assert.equal(metadata.format, 'webp');
    assert.ok(metadata.width <= 4096);
    assert.ok(metadata.height <= 4096);
    assert.equal(metadata.width, 4096);

    const served = await fetch(`${baseUrl}${body.data.path}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
    assert.match(served.headers.get('content-type') || '', /image\/webp/);
    assert.match(served.headers.get('content-security-policy') || '', /default-src 'none'/);
  });

  it('accepts a normal image and rejects multiple files without leaving partial output', async () => {
    const before = fs.readdirSync(uploadDir).length;
    const ok = await upload(new Blob([validPng], { type: 'image/png' }), 'ok.png');
    assert.equal(ok.response.status, 201);
    assert.equal(fs.readdirSync(uploadDir).length, before + 1);

    const form = new FormData();
    form.append('image', new Blob([validPng], { type: 'image/png' }), 'a.png');
    form.append('image', new Blob([validPng], { type: 'image/png' }), 'b.png');
    const multi = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: form });
    assert.equal(multi.status, 400);
    assert.equal(fs.readdirSync(uploadDir).length, before + 1);
    assert.equal(fs.readdirSync(uploadDir).filter((name) => name.endsWith('.tmp')).length, 0);
  });
});
