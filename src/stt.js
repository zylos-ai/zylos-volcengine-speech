import { randomUUID } from 'node:crypto';
import { setImmediate as yieldToEvents, setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { ProviderError, errorPayload, object, options, sttError } from './protocol.js';
import { batchPackets, MIME_FORMATS } from './audio.js';

const END_MS = 5000;
const READY_MS = 15000;
export const BATCH_MS = 110000;
const MAX_BUFFER = 1024 * 1024;
const PARTIAL = 'conversation.item.input_audio_transcription.partial';
const FINAL = 'conversation.item.input_audio_transcription.completed';

function sessionInput(format, rate, endpointing, extra) {
  const transcription = { model: 'seed-asr-realtime-2.0' };
  if (extra.delay !== undefined) {
    if (!['low', 'medium', 'high'].includes(extra.delay)) throw new ProviderError('invalid_request');
    transcription.delay = extra.delay;
  }
  const turn = endpointing === 'auto' ? { type: 'server_vad' } : null;
  if (turn && extra.silence_duration_ms !== undefined) {
    if (!Number.isInteger(extra.silence_duration_ms) || extra.silence_duration_ms < 100 || extra.silence_duration_ms > 5000) {
      throw new ProviderError('invalid_request');
    }
    turn.silence_duration_ms = extra.silence_duration_ms;
  }
  return { format: { type: format, rate }, transcription, turn_detection: turn };
}

// The vendor uses item IDs and predecessor links. Final arrival order can
// differ from the audio order, so only release contiguous finalized items.
class Segments {
  constructor(emit, interim) {
    this.emit = emit;
    this.interim = interim;
    this.items = new Map();
    this.order = [];
    this.nextFinal = 0;
    this.text = '';
  }

  item(id) {
    if (typeof id !== 'string' || !id) throw new ProviderError('provider_error');
    if (!this.items.has(id)) this.items.set(id, {});
    return this.items.get(id);
  }

  link(id, previous, auto = false, committed = false) {
    const item = this.item(id);
    if (previous !== undefined) {
      if (previous !== null && typeof previous !== 'string') throw new ProviderError('provider_error');
      if (Object.hasOwn(item, 'previous') && item.previous !== previous) throw new ProviderError('provider_error');
      item.previous = previous;
    }
    if (committed) item.committed = true;
    if (auto) item.auto = true;
    this.flush();
  }

  partial(id, text) {
    if (typeof text !== 'string') throw new ProviderError('provider_error');
    const item = this.item(id);
    if (item.final !== undefined) return;
    item.partial = text;
    // Before the first commit, the current item has no predecessor field.
    // The preceding committed items establish the only possible next segment.
    if (item.seg === undefined && !Object.hasOwn(item, 'previous')) {
      const otherUnlinked = [...this.items].some(([otherId, value]) => otherId !== id && value.seg === undefined);
      if (!otherUnlinked) {
        item.previous = this.order.at(-1) ?? null;
        this.flush();
        return;
      }
    }
    if (this.interim && item.seg !== undefined) this.emit({ type: 'partial', seg: item.seg, text });
  }

  final(id, text) {
    if (typeof text !== 'string') throw new ProviderError('provider_error');
    const item = this.item(id);
    if (item.final === undefined) item.final = text;
    this.flush();
  }

  flush() {
    for (;;) {
      const predecessor = this.order.at(-1) ?? null;
      const next = [...this.items].find(([, item]) => item.seg === undefined &&
        Object.hasOwn(item, 'previous') && item.previous === predecessor);
      if (!next) break;
      const [id, item] = next;
      item.seg = this.order.length;
      this.order.push(id);
      if (this.interim && item.partial !== undefined) this.emit({ type: 'partial', seg: item.seg, text: item.partial });
    }
    for (const id of this.order) {
      const item = this.items.get(id);
      if (item.auto && !item.warned) {
        item.warned = true;
        this.emit({ type: 'warning', code: 'segment_auto_committed', seg: item.seg });
      }
    }
    while (this.nextFinal < this.order.length) {
      const item = this.items.get(this.order[this.nextFinal]);
      if (!item.committed || item.final === undefined) break;
      this.emit({ type: 'final', seg: this.nextFinal++, text: item.final });
      this.text += item.final;
    }
  }

  complete() {
    return this.order.length === this.items.size && this.nextFinal === this.order.length;
  }
}

class Session {
  constructor(config, url, input, { emit, interim, endpointing, signal, batch = false }) {
    this.emit = emit;
    this.endpointing = endpointing;
    this.batch = batch;
    this.phase = 'connecting';
    this.pending = [];
    this.audioSinceCommit = false;
    this.segments = new Segments(emit, interim);
    this.socket = new WebSocket(url, { headers: { 'X-Api-Key': config.api_key }, handshakeTimeout: READY_MS });
    this.ready = new Promise((resolve, reject) => { this.resolveReady = resolve; this.rejectReady = reject; });
    this.result = new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
    // Realtime may terminate before a caller begins awaiting either promise.
    this.ready.catch(() => {});
    this.result.catch(() => {});
    this.signal = signal;
    this.abort = () => this.fail(new ProviderError('provider_error'));
    signal?.addEventListener('abort', this.abort, { once: true });
    this.timer = setTimeout(this.abort, READY_MS);
    this.socket.on('open', () => {
      if (this.phase !== 'connecting') return;
      try { this.send('session.create', { session: { type: 'transcription', audio: { input } } }); }
      catch (error) { this.fail(error); }
    });
    this.socket.on('message', (raw, binary) => {
      try {
        if (binary) throw new ProviderError('provider_error');
        this.handle(JSON.parse(raw.toString()));
      } catch (error) { this.fail(error); }
    });
    this.socket.on('unexpected-response', (_request, response) => {
      response.resume();
      this.fail(sttError(null, response.statusCode));
    });
    this.socket.on('error', this.abort);
    this.socket.on('close', this.abort);
    if (signal?.aborted) this.abort();
  }

  send(type, fields = {}) {
    if (this.socket.readyState !== WebSocket.OPEN) throw new ProviderError('provider_error');
    const id = randomUUID();
    this.socket.send(JSON.stringify({ type, event_id: id, ...fields }));
    return id;
  }

  append(bytes) {
    if (this.phase !== 'audio') throw new ProviderError('provider_error');
    this.send('input_audio_buffer.append', { audio: bytes.toString('base64') });
    this.audioSinceCommit = true;
  }

  commit() {
    if (this.endpointing === 'auto') {
      this.emit({ type: 'warning', code: 'unsupported_option', field: 'commit' });
    } else if (this.audioSinceCommit) {
      this.pending.push(this.send('input_audio_buffer.commit'));
      this.audioSinceCommit = false;
    }
  }

  end() {
    if (this.phase !== 'audio') throw new ProviderError('provider_error');
    this.phase = 'ending';
    this.send('session.close');
    if (!this.batch) this.timer = setTimeout(this.abort, END_MS);
  }

  handle(event) {
    if (!object(event) || typeof event.type !== 'string') throw new ProviderError('provider_error');
    switch (event.type) {
      case 'session.created':
        if (this.phase !== 'connecting' || typeof event.session?.id !== 'string' || !event.session.id) throw new ProviderError('provider_error');
        clearTimeout(this.timer);
        this.phase = 'audio';
        this.resolveReady(event.session.id);
        break;
      case 'input_audio_buffer.speech_started':
        // A VAD item is not ordered until its predecessor is known.
        this.segments.item(event.item_id);
        break;
      case 'input_audio_buffer.committed': {
        const explicit = this.pending.shift();
        this.segments.link(event.item_id, event.previous_item_id, !explicit && this.endpointing === 'client' && this.phase !== 'ending', true);
        break;
      }
      case 'conversation.item.added':
      case 'conversation.item.done':
        this.segments.link(event.item?.id, event.previous_item_id);
        break;
      case PARTIAL:
        this.segments.partial(event.item_id, event.partial_transcript);
        break;
      case FINAL:
        this.segments.final(event.item_id, event.transcript);
        break;
      case 'session.closed':
        if (this.phase !== 'ending' || !this.segments.complete() || this.pending.length) throw new ProviderError('provider_error');
        this.close();
        this.resolve(this.segments.text);
        break;
      case 'session.failed':
        this.fail(sttError(event.error));
        break;
      case 'error': {
        const commit = this.pending.indexOf(event.error?.event_id);
        if (commit >= 0 && ['input_audio_buffer_commit_empty', 'input_audio_buffer_commit_capacity'].includes(event.error?.code)) {
          this.pending.splice(commit, 1);
          this.audioSinceCommit = true;
        } else if (this.batch || this.phase === 'connecting' || this.phase === 'ending') {
          this.fail(sttError(event.error));
        } else {
          const { code, message } = errorPayload(sttError(event.error));
          this.emit({ type: 'warning', code, message });
        }
        break;
      }
    }
  }

  fail(error) {
    if (this.phase === 'closed') return;
    this.close();
    this.rejectReady(error);
    this.reject(error);
  }

  close() {
    this.phase = 'closed';
    clearTimeout(this.timer);
    this.signal?.removeEventListener('abort', this.abort);
    this.socket.terminate();
  }
}

export function realtime(client, config, url) {
  const cancellation = new AbortController();
  let session;
  let phase = 'start';
  let audio = Buffer.alloc(0);

  function send(event) {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(event));
  }

  function fail(error) {
    if (phase === 'closed') return;
    phase = 'closed';
    send({ type: 'error', ...errorPayload(error), recoverable: false });
    cancellation.abort();
    client.close();
  }

  function flush(all = false) {
    while (audio.length >= 3200 || (all && audio.length)) {
      const size = Math.min(audio.length, 3200);
      if (session.socket.bufferedAmount > MAX_BUFFER) throw new ProviderError('provider_error');
      session.append(audio.subarray(0, size));
      audio = audio.subarray(size);
    }
  }

  client.on('message', (raw, binary) => {
    try {
      if (phase === 'start' && !binary) {
        const start = JSON.parse(raw.toString());
        if (start?.type !== 'start' || start.format?.encoding !== 'pcm_s16le' ||
            start.format.rate !== 16000 || start.format.channels !== 1 ||
            (start.interim !== undefined && typeof start.interim !== 'boolean') ||
            (start.endpointing !== undefined && !['auto', 'client'].includes(start.endpointing))) throw new ProviderError('invalid_request');
        const endpointing = start.endpointing ?? 'client';
        const interim = start.interim !== false;
        const extra = options(start.provider_options);
        const warnings = start.language === undefined ? [] : [{ code: 'unsupported_option', field: 'language' }];
        const input = sessionInput('pcm', 16000, endpointing, extra);
        phase = 'connecting';
        session = new Session(config, url, input, { emit: send, interim, endpointing, signal: cancellation.signal });
        session.ready.then(id => {
          if (phase !== 'connecting') return;
          phase = 'audio';
          send({ type: 'ready', session: id, effective: { native: true, interim, endpointing: endpointing === 'auto' ? 'provider' : 'client' }, warnings });
        }).catch(fail);
        session.result.then(text => {
          if (phase === 'closed') return;
          phase = 'closed';
          send({ type: 'done', text });
          client.close();
        }).catch(fail);
        return;
      }
      if (phase !== 'audio') throw new ProviderError('invalid_request');
      if (binary) {
        if (!raw.length || raw.length % 2 || raw.length > 65536) throw new ProviderError('invalid_request');
        audio = Buffer.concat([audio, raw]);
        flush();
        return;
      }
      const event = JSON.parse(raw.toString());
      if (event?.type === 'commit') {
        flush(true);
        session.commit();
      } else if (event?.type === 'end') {
        flush(true);
        phase = 'ending';
        session.end();
      } else throw new ProviderError('invalid_request');
    } catch (error) {
      fail(error instanceof SyntaxError ? new ProviderError('invalid_request') : error);
    }
  });
  const close = () => {
    phase = 'closed';
    cancellation.abort();
  };
  client.on('error', close);
  client.on('close', close);
}

export async function transcribe(audio, mime, query, config, url, signal) {
  const format = MIME_FORMATS.get(mime);
  if (!format) throw new ProviderError('unsupported_format');
  const { rate, packets } = batchPackets(audio, format);
  let extra;
  try { extra = options(query.has('provider_options') ? JSON.parse(query.get('provider_options')) : undefined); }
  catch { throw new ProviderError('invalid_request'); }
  const warnings = [];
  for (const field of ['language', 'model', 'timestamps']) {
    if (query.has(field)) warnings.push({ code: 'unsupported_option', field });
  }
  const input = sessionInput(format, rate, 'client', extra);
  const session = new Session(config, url, input, { emit: () => {}, interim: false, endpointing: 'client', signal, batch: true });
  try {
    await session.ready;
    for (const packet of packets) {
      while (session.socket.bufferedAmount > MAX_BUFFER) {
        await delay(10, undefined, { signal });
        if (session.phase !== 'audio') { await session.result; throw new ProviderError('provider_error'); }
      }
      if (session.phase !== 'audio') { await session.result; throw new ProviderError('provider_error'); }
      session.append(packet);
      // Yield to incoming events even when the local socket has spare capacity.
      await yieldToEvents(undefined, { signal });
    }
    if (session.phase !== 'audio') { await session.result; throw new ProviderError('provider_error'); }
    session.end();
    const text = await session.result;
    return { text, warnings };
  } catch (error) {
    session.fail(error);
    return await session.result;
  } finally {
    session.close();
  }
}
