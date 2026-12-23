// Covers the four provider entry points and their wire-level failure paths.
// Run on an isolated test runner whenever speech protocol or transport changes.
// Mock upstreams bind only to ephemeral loopback ports.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { createProvider } from '../src/provider.js';
import { wavHeader } from '../src/audio.js';
import { mp3Frame, oggOpusPage } from './helpers/audio-fixtures.js';

const config = { api_key: 'fixture-key', tts_voice: 'fixture-voice', tts_resource_id: 'seed-icl-2.0' };
const partial = 'conversation.item.input_audio_transcription.partial';
const completed = 'conversation.item.input_audio_transcription.completed';
const pcm = Buffer.from([1, 2, 3, 4]);
const toLine = value => JSON.stringify(value) + '\n';
const audioLine = bytes => toLine({ code: 0, data: Buffer.from(bytes).toString('base64') });
const endLine = toLine({ code: 20000000 });

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function fixture(t, { tts, stt } = {}) {
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    tts?.(req, res, body);
  });
  const upstreamWs = new WebSocketServer({ server: upstream });
  upstreamWs.on('connection', (socket, req) => {
    socket.on('error', () => {});
    socket.on('message', raw => stt?.(socket, JSON.parse(raw.toString()), req));
  });
  const port = await listen(upstream);
  const provider = createProvider(config, {
    apiBase: 'http://127.0.0.1:' + port,
    realtimeUrl: 'ws://127.0.0.1:' + port,
  });
  const target = await listen(provider);
  t.after(async () => {
    provider.closeStreams();
    provider.closeAllConnections();
    for (const socket of upstreamWs.clients) socket.terminate();
    upstreamWs.close();
    upstream.closeAllConnections();
    await Promise.all([new Promise(resolve => provider.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  });
  return {
    info: () => fetch('http://127.0.0.1:' + target + '/v1/info'),
    tts: (body, signal) => fetch('http://127.0.0.1:' + target + '/v1/tts/synthesize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
    }),
    batch: (audio, mime = 'audio/wav') => fetch('http://127.0.0.1:' + target + '/v1/stt/transcribe', {
      method: 'POST', headers: { 'Content-Type': mime }, body: audio,
    }),
    async stream() {
      const socket = new WebSocket('ws://127.0.0.1:' + target + '/v1/stt/stream');
      socket.on('error', () => {});
      const events = [];
      socket.on('message', data => events.push(JSON.parse(data.toString())));
      t.after(() => socket.terminate());
      await once(socket, 'open');
      return { socket, events, closed: once(socket, 'close') };
    },
  };
}

function sse(text) {
  return text.trim().split('\n\n').map(block => {
    const [type, data] = block.split('\n');
    return { ...JSON.parse(data.slice(6)), type: type.slice(7) };
  });
}

function start(socket, endpointing = 'client') {
  socket.send(JSON.stringify({ type: 'start', format: { encoding: 'pcm_s16le', rate: 16000, channels: 1 }, endpointing }));
}

function event(socket, type, fields = {}) {
  socket.send(JSON.stringify({ type, ...fields }));
}

function committed(socket, id, previous = null) {
  event(socket, 'input_audio_buffer.committed', { item_id: id, previous_item_id: previous });
}
function final(socket, id, text) {
  event(socket, completed, { item_id: id, transcript: text });
}

async function ready(socket) {
  const [data] = await once(socket, 'message');
  assert.equal(JSON.parse(data.toString()).type, 'ready');
}

test('streaming synthesis preserves split JSON lines and PCM samples', { timeout: 3000 }, async t => {
  const mock = await fixture(t, { tts(req, res, body) {
    assert.equal(req.headers['x-api-key'], config.api_key);
    assert.equal(req.headers['x-api-resource-id'], config.tts_resource_id);
    assert.match(req.headers['x-api-request-id'], /^[a-f0-9-]{36}$/);
    assert.equal(body.req_params.speaker, config.tts_voice);
    assert.equal(body.req_params.audio_params.format, 'pcm');
    const line = audioLine(pcm.subarray(0, 1));
    res.write(line.slice(0, 8));
    setImmediate(() => res.end(line.slice(8) + audioLine(pcm.subarray(1)) + endLine));
  } });
  const response = await mock.tts({ text: 'hello', stream: true, language: 'en' });
  const events = sse(await response.text());
  assert.deepEqual(events.map(item => item.type), ['start', 'audio', 'segment_end', 'done']);
  assert.deepEqual(events[0].warnings, [{ code: 'unsupported_option', field: 'language' }]);
  assert.deepEqual(Buffer.from(events[1].data, 'base64'), pcm);
  assert.equal(events[2].text, 'hello');
});

test('batch synthesis returns a PCM WAV and concatenated MP3', { timeout: 3000 }, async t => {
  const mock = await fixture(t, { tts(_req, res, body) {
    assert.equal(body.req_params.audio_params.sample_rate, 24000);
    res.end(audioLine(pcm.subarray(0, 2)) + audioLine(pcm.subarray(2)) + endLine);
  } });
  let response = await mock.tts({ text: 'hello' });
  assert.equal(response.headers.get('content-type'), 'audio/wav');
  const wav = Buffer.from(await response.arrayBuffer());
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString('ascii', 36, 40), 'data');
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.deepEqual(wav.subarray(44), pcm);
  response = await mock.tts({ text: 'hello', format: 'mp3' });
  assert.equal(response.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), pcm);
  response = await mock.tts({ text: 'x'.repeat(1001) });
  assert.equal(response.status, 413);
});

test('realtime recognition maps start, audio, commit and end in transcript order', { timeout: 3000 }, async t => {
  const upstreamEvents = [];
  const mock = await fixture(t, { stt(socket, message, req) {
    upstreamEvents.push(message.type);
    assert.equal(req.headers['x-api-key'], config.api_key);
    if (message.type === 'session.create') {
      assert.deepEqual(message.session.audio.input.format, { type: 'pcm', rate: 16000 });
      assert.equal(message.session.audio.input.turn_detection, null);
      event(socket, 'session.created', { session: { id: 'session' } });
    } else if (message.type === 'input_audio_buffer.append') {
      assert.equal(Buffer.from(message.audio, 'base64').length, 3200);
      event(socket, partial, { item_id: 'first', partial_transcript: 'hel' });
    } else if (message.type === 'input_audio_buffer.commit') {
      committed(socket, 'first');
      final(socket, 'first', 'hello');
    } else if (message.type === 'session.close') {
      event(socket, 'session.closed');
    }
  } });
  const { socket, events, closed } = await mock.stream();
  start(socket);
  await ready(socket);
  socket.send(Buffer.alloc(3200));
  event(socket, 'commit');
  event(socket, 'end');
  await closed;
  assert.deepEqual(upstreamEvents, ['session.create', 'input_audio_buffer.append', 'input_audio_buffer.commit', 'session.close']);
  assert.deepEqual(events.find(item => item.type === 'partial'), { type: 'partial', seg: 0, text: 'hel' });
  assert.deepEqual(events.filter(item => item.type === 'final'), [{ type: 'final', seg: 0, text: 'hello' }]);
  assert.deepEqual(events.at(-1), { type: 'done', text: 'hello' });
});

test('batch recognition concatenates all finalized segments after the close acknowledgment', { timeout: 3000 }, async t => {
  let bytes = 0;
  const mock = await fixture(t, { stt(socket, message) {
    if (message.type === 'session.create') {
      assert.equal(message.session.audio.input.format.type, 'wav');
      event(socket, 'session.created', { session: { id: 'batch' } });
    } else if (message.type === 'input_audio_buffer.append') {
      bytes += Buffer.from(message.audio, 'base64').length;
    } else if (message.type === 'session.close') {
      committed(socket, 'a');
      committed(socket, 'b', 'a');
      final(socket, 'b', 'world');
      final(socket, 'a', 'hello ');
      event(socket, 'session.closed');
    }
  } });
  const audio = Buffer.concat([wavHeader(3200, 16000), Buffer.alloc(3200)]);
  const response = await mock.batch(audio);
  assert.equal(response.status, 200);
  assert.equal(bytes, audio.length);
  assert.equal((await response.json()).text, 'hello world');
});

test('recognition fails when the close acknowledgment arrives before transcription is complete', { timeout: 3000 }, async t => {
  await t.test('batch recognition has a segment without a final result', async t => {
    const mock = await fixture(t, { stt(socket, message) {
      if (message.type === 'session.create') {
        event(socket, 'session.created', { session: { id: 'batch' } });
      } else if (message.type === 'session.close') {
        committed(socket, 'a');
        committed(socket, 'b', 'a');
        final(socket, 'a', 'first segment');
        event(socket, 'session.closed');
      }
    } });
    const response = await mock.batch(Buffer.concat([wavHeader(pcm.length, 16000), pcm]));
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.error.code, 'provider_error');
    assert.equal(Object.hasOwn(body, 'text'), false);
  });

  await t.test('realtime recognition has an unacknowledged commit', async t => {
    const upstreamEvents = [];
    const mock = await fixture(t, { stt(socket, message) {
      upstreamEvents.push(message.type);
      if (message.type === 'session.create') {
        event(socket, 'session.created', { session: { id: 'realtime' } });
      } else if (message.type === 'session.close') {
        event(socket, 'session.closed');
      }
    } });
    const { socket, events, closed } = await mock.stream();
    start(socket);
    await ready(socket);
    socket.send(pcm);
    event(socket, 'commit');
    event(socket, 'end');
    await closed;
    assert.deepEqual(upstreamEvents, ['session.create', 'input_audio_buffer.append', 'input_audio_buffer.commit', 'session.close']);
    assert.deepEqual(events.map(item => item.type), ['ready', 'error']);
    assert.equal(events.at(-1).code, 'provider_error');
  });
});

// Covers the batch deadline independently of the realtime close timer.
// Run when session close or request deadlines change.
test('batch recognition accepts a final after the realtime close window', { timeout: 10000 }, async t => {
  const mock = await fixture(t, { stt(socket, message) {
    if (message.type === 'session.create') {
      event(socket, 'session.created', { session: { id: 'slow-batch' } });
    } else if (message.type === 'session.close') {
      const timer = setTimeout(() => {
        committed(socket, 'tail');
        final(socket, 'tail', 'late result');
        event(socket, 'session.closed');
      }, 6000);
      socket.once('close', () => clearTimeout(timer));
    }
  } });
  const audio = Buffer.concat([wavHeader(pcm.length, 16000), pcm]);
  const response = await mock.batch(audio);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).text, 'late result');
});

// Covers the sample-rate metadata sent to the vendor for compressed input.
// Run when batch framing or session.create changes.
for (const [mime, type, rate, audio] of [
  ['audio/mpeg', 'mp3', 44100, mp3Frame(44100)],
  ['audio/ogg', 'ogg', 48000, oggOpusPage()],
]) {
  test(`batch recognition declares the ${type} sample rate`, { timeout: 3000 }, async t => {
    let format;
    const mock = await fixture(t, { stt(socket, message) {
      if (message.type === 'session.create') {
        format = message.session.audio.input.format;
        event(socket, 'session.created', { session: { id: 'compressed' } });
      } else if (message.type === 'session.close') {
        committed(socket, 'segment');
        final(socket, 'segment', 'recognized');
        event(socket, 'session.closed');
      }
    } });
    const response = await mock.batch(audio, mime);
    assert.equal(response.status, 200);
    assert.deepEqual(format, { type, rate });
  });
}

test('incomplete synthesis fails and downstream cancellation closes the vendor request', { timeout: 3000 }, async t => {
  let cancel;
  const cancelled = new Promise(resolve => { cancel = resolve; });
  const mock = await fixture(t, { tts(_req, res, body) {
    if (body.req_params.text === 'cancel') {
      res.on('close', cancel);
      res.write(audioLine(pcm));
    } else res.end(audioLine(pcm));
  } });
  let response = await mock.tts({ text: 'truncated' });
  assert.equal(response.status, 502);
  response = await mock.tts({ text: 'truncated', stream: true });
  assert.deepEqual(sse(await response.text()).map(item => item.type), ['start', 'audio', 'error']);
  const abort = new AbortController();
  response = await mock.tts({ text: 'cancel', stream: true }, abort.signal);
  await response.body.getReader().read();
  abort.abort();
  await cancelled;
});

test('commit rejection retains short audio and final order survives reversed results', { timeout: 3000 }, async t => {
  const mock = await fixture(t, { stt(socket, message) {
    if (message.type === 'session.create') event(socket, 'session.created', { session: { id: 'tail' } });
    if (message.type === 'input_audio_buffer.commit') event(socket, 'error', {
      error: { code: 'input_audio_buffer_commit_empty', event_id: message.event_id },
    });
    if (message.type === 'session.close') {
      committed(socket, 'a');
      committed(socket, 'b', 'a');
      final(socket, 'b', 'tail');
      final(socket, 'a', 'short ');
      event(socket, 'session.closed');
    }
  } });
  const { socket, events, closed } = await mock.stream();
  start(socket);
  await ready(socket);
  socket.send(pcm);
  event(socket, 'commit');
  event(socket, 'end');
  await closed;
  assert.deepEqual(events.filter(item => item.type === 'final').map(item => [item.seg, item.text]), [[0, 'short '], [1, 'tail']]);
  assert.deepEqual(events.at(-1), { type: 'done', text: 'short tail' });
});

test('missing STT close acknowledgment terminates with error', { timeout: 8000 }, async t => {
  const mock = await fixture(t, { stt(socket, message) {
    if (message.type === 'session.create') event(socket, 'session.created', { session: { id: 'stall' } });
  } });
  const { socket, events, closed } = await mock.stream();
  start(socket);
  await ready(socket);
  event(socket, 'end');
  await closed;
  assert.equal(events.at(-1).type, 'error');
  assert.equal(events.at(-1).code, 'provider_error');
});

// Covers discovery compatibility with Core's current minimum-format validation.
// Run when provider metadata or batch format declarations change.
test('provider info advertises all five formats required by Core', { timeout: 3000 }, async t => {
  const mock = await fixture(t);
  const response = await mock.info();
  assert.equal(response.status, 200);
  const info = await response.json();
  assert.deepEqual(info.stt.input_formats, ['audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/mpeg']);
});

test('batch rejects unsupported formats and overlong WAV before upstream', { timeout: 3000 }, async t => {
  const mock = await fixture(t, { stt() { assert.fail('unexpected vendor request'); } });
  for (const format of ['audio/webm', 'audio/mp4']) {
    const response = await mock.batch(pcm, format);
    assert.equal(response.status, 415);
    assert.equal((await response.json()).error.code, 'unsupported_format');
  }
  const bytes = Buffer.alloc(101 * 32000);
  const response = await mock.batch(Buffer.concat([wavHeader(bytes.length, 16000), bytes]));
  assert.equal(response.status, 413);
});

test('vendor authorization and quota failures are normalized without disclosing credentials', { timeout: 3000 }, async t => {
  const mock = await fixture(t, { tts(_req, res, body) {
    if (body.req_params.text === 'quota') {
      res.writeHead(429);
      res.end(JSON.stringify({ message: 'quota exceeded for types: trial_lifetime ' + config.api_key }));
    } else {
      res.writeHead(401);
      res.end(JSON.stringify({ message: config.api_key }));
    }
  }, stt(socket, message) {
    if (message.type === 'session.create') event(socket, 'session.failed', {
      error: { type: 'authentication_error', message: config.api_key },
    });
  } });
  for (const [text, status, code] of [['auth', 502, 'provider_auth_failed'], ['quota', 429, 'quota_exceeded']]) {
    const response = await mock.tts({ text });
    assert.equal(response.status, status);
    const raw = await response.text();
    assert.equal(JSON.parse(raw).error.code, code);
    assert.ok(!raw.includes(config.api_key));
  }
  const { socket, events, closed } = await mock.stream();
  start(socket);
  await closed;
  assert.equal(events.at(-1).code, 'provider_auth_failed');
  assert.ok(!JSON.stringify(events).includes(config.api_key));
});
