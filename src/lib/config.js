import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const directory = () => path.join(process.env.ZYLOS_DIR || path.join(os.homedir(), 'zylos'), 'components/volcengine-speech');
export const defaultResource = 'seed-tts-2.0';

export function validateConfig(input) {
  const config = { enabled: true, tts_resource_id: defaultResource, ...input };
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof config.enabled !== 'boolean' ||
      typeof config.api_key !== 'string' || !/^[!-~]+$/.test(config.api_key) ||
      typeof config.tts_voice !== 'string' || !config.tts_voice.trim() ||
      !['seed-tts-2.0', 'seed-icl-2.0'].includes(config.tts_resource_id)) {
    throw new Error('Invalid Volcengine configuration');
  }
  return config;
}

export function loadConfig() {
  try {
    return validateConfig(JSON.parse(fs.readFileSync(path.join(directory(), 'config.json'), 'utf8')));
  } catch {
    throw new Error('Invalid Volcengine configuration');
  }
}
