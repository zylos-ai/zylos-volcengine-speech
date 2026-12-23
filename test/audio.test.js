import assert from 'node:assert/strict';
import test from 'node:test';
import { batchPackets } from '../src/audio.js';
import { mp3Frame } from './helpers/audio-fixtures.js';

test('MP3 packetization rejects a sample-rate change between frames', () => {
  const mp3 = Buffer.concat([mp3Frame(44100), mp3Frame(48000)]);
  const { packets } = batchPackets(mp3, 'mp3');
  assert.throws(() => [...packets], { code: 'unsupported_format' });
});
