import http from 'node:http';
import { WebSocketServer } from 'ws';
import { validateConfig } from './lib/config.js';
import { errors, ProviderError, errorPayload, json, readBody } from './protocol.js';
import { realtime, transcribe, BATCH_MS } from './stt.js';
import { synthesize, MAX_CHARS } from './tts.js';
import { MAX_SECONDS, MIME_FORMATS } from './audio.js';

const UPLOAD_LIMIT = 20 * 1024 * 1024;

export function createProvider(input, {
  apiBase = 'https://openspeech.bytedance.com',
  realtimeUrl = 'wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime',
} = {}) {
  const config = validateConfig(input);
  const info = {
    protocol: 1,
    stt: { batch: true, stream: true, interim: true, endpointing: 'provider',
      // Core currently requires all five STT formats. WebM and MP4 requests return 415 until partial declarations are supported.
      input_formats: ['audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/mpeg'], languages: ['zh', 'en'], max_seconds: MAX_SECONDS,
      timestamps: false, stream_input: { encoding: 'pcm_s16le', rates: [16000] } },
    tts: { batch: true, stream_output: true, output_formats: ['wav', 'mp3'],
      voices: [{ id: config.tts_voice, languages: [] }], max_chars: MAX_CHARS, instructions: false },
  };

  const server = http.createServer(async (req, res) => {
    const cancellation = new AbortController();
    res.on('close', () => cancellation.abort());
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/v1/info') {
        json(res, 200, info);
      } else if (req.method === 'POST' && url.pathname === '/v1/stt/transcribe') {
        const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        if (!MIME_FORMATS.has(mime)) throw new ProviderError('unsupported_format');
        const signal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(BATCH_MS)]);
        const audio = await readBody(req, UPLOAD_LIMIT);
        json(res, 200, await transcribe(audio, mime, url.searchParams, config, realtimeUrl, signal));
      } else if (req.method === 'POST' && url.pathname === '/v1/tts/synthesize') {
        await synthesize(req, res, config, apiBase, cancellation.signal);
      } else {
        json(res, 404, { error: errorPayload(new ProviderError('invalid_request')) });
      }
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) { res.end(); return; }
      const payload = errorPayload(error);
      json(res, errors[payload.code][0], { error: payload });
    }
  });
  const wsServer = new WebSocketServer({ noServer: true, maxPayload: 65536 });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/v1/stt/stream') { socket.destroy(); return; }
    wsServer.handleUpgrade(req, socket, head, client => realtime(client, config, realtimeUrl));
  });
  server.on('close', () => wsServer.close());
  server.closeStreams = () => {
    for (const client of wsServer.clients) client.terminate();
  };
  return server;
}
