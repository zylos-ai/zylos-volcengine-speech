export const errors = {
  invalid_request: [400, false],
  unsupported_format: [415, false],
  input_too_long: [413, false],
  rate_limited: [429, true],
  quota_exceeded: [429, false],
  provider_auth_failed: [502, false],
  provider_error: [502, true],
};

export class ProviderError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function errorPayload(error) {
  const code = error instanceof ProviderError ? error.code : 'provider_error';
  return { code, message: code, recoverable: errors[code][1] };
}

export function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function options(value) {
  if (value === undefined) return {};
  if (!object(value)) throw new ProviderError('invalid_request');
  return value;
}

export async function readBody(req, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new ProviderError('input_too_long');
    chunks.push(chunk);
  }
  if (!length) throw new ProviderError('invalid_request');
  return Buffer.concat(chunks);
}

export function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

export function ttsError(status, detail) {
  const message = typeof detail?.message === 'string' ? detail.message.toLowerCase() : '';
  if (/quota exceeded for types:.*_lifetime/.test(message) || status === 402) return new ProviderError('quota_exceeded');
  if (message.includes('quota exceeded for types: concurrency') || status === 429) return new ProviderError('rate_limited');
  if (status === 401 || status === 403 || message.includes('access denied') || message.includes('speaker permission denied')) return new ProviderError('provider_auth_failed');
  if (detail?.code === 40402003) return new ProviderError('input_too_long');
  if (status === 400 || [45000001, 45002000, 45002001].includes(detail?.code)) return new ProviderError('invalid_request');
  return new ProviderError('provider_error');
}

export function sttError(detail, status) {
  if (status === 401 || status === 403 || ['authentication_error', 'authorization_error'].includes(detail?.type)) return new ProviderError('provider_auth_failed');
  if (status === 429 || detail?.type === 'rate_limit_error') return new ProviderError('rate_limited');
  if (['unsupported_audio_format', 'invalid_audio'].includes(detail?.code)) return new ProviderError('unsupported_format');
  if (detail?.code === 'session_expired') return new ProviderError('input_too_long');
  if (['missing_required_parameter', 'unknown_parameter', 'invalid_type', 'invalid_value', 'model_not_found'].includes(detail?.code)) return new ProviderError('invalid_request');
  return new ProviderError('provider_error');
}
