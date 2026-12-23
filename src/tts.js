import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { ProviderError, errorPayload, object, options, readBody, ttsError } from './protocol.js';
import { wavHeader } from './audio.js';

export const MAX_CHARS = 1000;
const FORMAT = { encoding: 'pcm_s16le', rate: 24000, channels: 1 };
const FIRST_LINE_MS = 15000;
const NEXT_LINE_MS = 30000;
const BATCH_MS = 115000;

export async function synthesize(req, res, config, apiBase, clientSignal) {
  let body;
  try { body = JSON.parse(await readBody(req, 64 * 1024)); }
  catch (error) { throw error instanceof ProviderError ? error : new ProviderError('invalid_request'); }
  if (!object(body) || typeof body.text !== 'string' || !body.text.trim() ||
      (body.stream !== undefined && typeof body.stream !== 'boolean')) throw new ProviderError('invalid_request');
  if ([...body.text].length > MAX_CHARS) throw new ProviderError('input_too_long');
  const voice = body.voice ?? config.tts_voice;
  const format = body.format ?? 'wav';
  const speed = body.speed ?? 1;
  if (typeof voice !== 'string' || !voice.trim() || !Number.isFinite(speed) || speed < 0.5 || speed > 2) {
    throw new ProviderError('invalid_request');
  }
  if (!['wav', 'mp3'].includes(format)) throw new ProviderError('unsupported_format');
  const warnings = [];
  for (const field of ['language', 'instructions']) {
    if (body[field] !== undefined) {
      if (typeof body[field] !== 'string') throw new ProviderError('invalid_request');
      warnings.push({ code: 'unsupported_option', field });
    }
  }
  const extra = options(body.provider_options);
  const pcm = body.stream || format === 'wav';
  const audioParams = { format: pcm ? 'pcm' : 'mp3', sample_rate: FORMAT.rate, speech_rate: Math.round((speed - 1) * 100) };
  const params = { text: body.text, speaker: voice, audio_params: audioParams };
  if (extra.loudness_rate !== undefined) {
    if (!Number.isInteger(extra.loudness_rate) || extra.loudness_rate < -50 || extra.loudness_rate > 100) throw new ProviderError('invalid_request');
    audioParams.loudness_rate = extra.loudness_rate;
  }
  if (extra.additions !== undefined) {
    if (!object(extra.additions)) throw new ProviderError('invalid_request');
    params.additions = JSON.stringify(extra.additions);
  }

  const upstream = new AbortController();
  const signal = AbortSignal.any([clientSignal, upstream.signal]);
  let lineTimer;
  const resetTimer = delay => {
    clearTimeout(lineTimer);
    lineTimer = setTimeout(() => upstream.abort(), delay);
  };
  const batchTimer = body.stream ? undefined : setTimeout(() => upstream.abort(), BATCH_MS);
  const chunks = [];
  let tail = Buffer.alloc(0);
  let received = false;
  let complete = false;
  async function send(type, value) {
    if (clientSignal.aborted) throw new ProviderError('provider_error');
    if (!res.write('event: ' + type + '\ndata: ' + JSON.stringify(value) + '\n\n')) {
      await once(res, 'drain', { signal });
    }
  }
  async function line(raw) {
    if (!raw.trim()) return;
    resetTimer(NEXT_LINE_MS);
    const data = JSON.parse(raw);
    if (data?.code === 20000000) { complete = true; return; }
    if (data?.code !== 0) throw ttsError(200, data);
    if (data.data == null || data.data === '') return;
    if (typeof data.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data.data)) {
      throw new ProviderError('provider_error');
    }
    let bytes = Buffer.concat([tail, Buffer.from(data.data, 'base64')]);
    if (pcm) {
      tail = bytes.subarray(bytes.length - bytes.length % 2);
      bytes = bytes.subarray(0, bytes.length - tail.length);
    }
    if (!bytes.length) return;
    if (body.stream) {
      if (!received) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        await send('start', { format: FORMAT, warnings });
      }
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        await send('audio', { seg: 0, data: bytes.subarray(offset, offset + 8192).toString('base64') });
      }
    } else chunks.push(bytes);
    received = true;
  }
  try {
    resetTimer(FIRST_LINE_MS);
    const response = await fetch(apiBase + '/api/v3/tts/unidirectional', {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': config.api_key,
        'X-Api-Resource-Id': config.tts_resource_id, 'X-Api-Request-Id': randomUUID() },
      body: JSON.stringify({ req_params: params }),
    });
    if (!response.ok) throw ttsError(response.status, await response.json().catch(() => null));
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let pending = '';
    for await (const chunk of response.body) {
      pending += decoder.decode(chunk, { stream: true });
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1 && !complete) {
        await line(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
      }
      if (complete) break;
    }
    if (!complete) await line(pending + decoder.decode());
    if (!complete || !received || tail.length) throw new ProviderError('provider_error');
    clearTimeout(lineTimer);
    if (body.stream) {
      await send('segment_end', { seg: 0, text: body.text });
      await send('done', {});
      res.end();
    } else {
      const audio = Buffer.concat(chunks);
      res.writeHead(200, { 'Content-Type': pcm ? 'audio/wav' : 'audio/mpeg',
        ...(warnings.length && { 'X-Zylos-Warnings': JSON.stringify(warnings) }) });
      res.end(pcm ? Buffer.concat([wavHeader(audio.length, FORMAT.rate), audio]) : audio);
    }
  } catch (error) {
    if (!res.headersSent) throw error;
    if (!res.destroyed) {
      res.write('event: error\ndata: ' + JSON.stringify(errorPayload(error)) + '\n\n');
      res.end();
    }
  } finally {
    clearTimeout(lineTimer);
    clearTimeout(batchTimer);
    upstream.abort();
  }
}
