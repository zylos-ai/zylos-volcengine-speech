// Run under a dedicated test user with temporary HOME, ZYLOS_DIR, a short
// TMPDIR and TZ=Asia/Singapore. All configuration writes stay in the fixture.
// Covers the configure hook's private storage contract. Run when configuration
// collection, validation or persistence changes. Skip for unrelated changes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('configure stores private credentials and preserves config on invalid updates', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-config-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hook = fileURLToPath(new URL('../hooks/configure.js', import.meta.url));
  const configFile = path.join(root, 'components/volcengine-speech/config.json');
  const configure = input => spawnSync(process.execPath, [hook], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 5000,
    env: { ZYLOS_DIR: root, HOME: root, PATH: process.env.PATH, TZ: 'Asia/Singapore' },
  });
  const start = () => spawnSync(process.execPath, [fileURLToPath(new URL('../src/index.js', import.meta.url))], {
    encoding: 'utf8', timeout: 2000,
    env: { ZYLOS_DIR: root, HOME: root, PATH: process.env.PATH, TZ: 'Asia/Singapore' },
  });
  assert.match(start().stderr, /Invalid Volcengine configuration/);
  const initial = configure({ VOLCENGINE_API_KEY: 'fixture-key', VOLCENGINE_TTS_VOICE: 'voice-a' });
  assert.equal(initial.status, 0, initial.stderr);
  assert.equal(fs.statSync(configFile).mode & 0o777, 0o600);
  const updated = configure({ VOLCENGINE_API_KEY: '', VOLCENGINE_TTS_RESOURCE_ID: 'seed-icl-2.0' });
  assert.equal(updated.status, 0, updated.stderr);
  const saved = fs.readFileSync(configFile, 'utf8');
  assert.equal(JSON.parse(saved).api_key, 'fixture-key');
  assert.equal(JSON.parse(saved).enabled, true);
  assert.equal(JSON.parse(saved).tts_resource_id, 'seed-icl-2.0');
  const rejected = configure({ VOLCENGINE_TTS_VOICE: 0 });
  assert.equal(rejected.status, 1);
  assert.equal(fs.readFileSync(configFile, 'utf8'), saved);
  fs.writeFileSync(configFile, JSON.stringify({ api_key: 'bad fixture-key', tts_voice: 'voice-a' }));
  const invalid = start();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid Volcengine configuration/);
  assert.ok(!invalid.stderr.includes('fixture-key'));
});
