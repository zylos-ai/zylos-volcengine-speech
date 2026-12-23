import { ProviderError } from './protocol.js';

export const MAX_SECONDS = 100;
export const MIME_FORMATS = new Map([['audio/wav', 'wav'], ['audio/ogg', 'ogg'], ['audio/mpeg', 'mp3']]);

export function wavHeader(length, rate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(length, 40);
  return header;
}

function invalidAudio() {
  return new ProviderError('unsupported_format');
}

function wavPackets(audio) {
  if (audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF' ||
      audio.toString('ascii', 8, 12) !== 'WAVE' || audio.readUInt32LE(4) + 8 !== audio.length) throw invalidAudio();
  let rate, frame, start, length;
  for (let offset = 12; offset + 8 <= audio.length;) {
    const type = audio.toString('ascii', offset, offset + 4);
    const size = audio.readUInt32LE(offset + 4);
    const data = offset + 8;
    if (data + size > audio.length) throw invalidAudio();
    if (type === 'fmt ') {
      if (size < 16 || audio.readUInt16LE(data) !== 1 || audio.readUInt16LE(data + 14) !== 16) throw invalidAudio();
      rate = audio.readUInt32LE(data + 4);
      frame = audio.readUInt16LE(data + 12);
      if (!rate || !frame || frame !== audio.readUInt16LE(data + 2) * 2) throw invalidAudio();
    }
    if (type === 'data') { start = data; length = size; break; }
    offset = data + size + size % 2;
  }
  if (!rate || !frame || !length || length % frame) throw invalidAudio();
  if (length / (rate * frame) > MAX_SECONDS) throw new ProviderError('input_too_long');
  const step = Math.max(1, Math.floor(rate / 10)) * frame;
  return { rate, packets: (function* () {
    for (let offset = start; offset < start + length; offset += step) {
      yield audio.subarray(offset === start ? 0 : offset, offset + step >= start + length ? audio.length : offset + step);
    }
  })() };
}

function* oggPackets(audio) {
  for (let offset = 0; offset < audio.length;) {
    if (offset + 27 > audio.length || audio.toString('ascii', offset, offset + 4) !== 'OggS') throw invalidAudio();
    const segments = audio[offset + 26];
    let size = 27 + segments;
    if (offset + size > audio.length) throw invalidAudio();
    for (let i = 0; i < segments; i++) size += audio[offset + 27 + i];
    if (offset + size > audio.length) throw invalidAudio();
    yield audio.subarray(offset, offset + size);
    offset += size;
  }
}

const MPEG1_LAYER3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_LAYER3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

function mp3Start(audio) {
  if (audio.toString('ascii', 0, 3) !== 'ID3') return 0;
  if (audio.length < 10 || audio.subarray(6, 10).some(byte => byte > 127)) throw invalidAudio();
  const size = audio.subarray(6, 10).reduce((total, byte) => total * 128 + byte, 0);
  return 10 + size + (audio[5] & 16 ? 10 : 0);
}

function mp3Frame(audio, offset) {
  if (offset + 4 > audio.length) throw invalidAudio();
  const header = audio.readUInt32BE(offset);
  const version = (header >>> 19) & 3;
  const layer = (header >>> 17) & 3;
  const rateIndex = (header >>> 10) & 3;
  const bitrate = (version === 3 ? MPEG1_LAYER3 : MPEG2_LAYER3)[(header >>> 12) & 15];
  if ((header >>> 21) !== 0x7ff || version === 1 || layer !== 1 || rateIndex === 3 || !bitrate) throw invalidAudio();
  const rate = [44100, 48000, 32000][rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const samples = version === 3 ? 1152 : 576;
  const size = Math.floor(samples / 8 * bitrate * 1000 / rate) + ((header >>> 9) & 1);
  if (offset + size > audio.length) throw invalidAudio();
  return { rate, samples, size };
}

function* mp3Packets(audio, offset, rate) {
  let start = 0;
  let milliseconds = 0;
  while (offset < audio.length) {
    if (audio.length - offset === 128 && audio.toString('ascii', offset, offset + 3) === 'TAG') {
      offset = audio.length;
      break;
    }
    const frame = mp3Frame(audio, offset);
    if (frame.rate !== rate) throw invalidAudio();
    const { size, samples } = frame;
    offset += size;
    milliseconds += samples * 1000 / rate;
    if (milliseconds >= 100) {
      yield audio.subarray(start, offset);
      start = offset;
      milliseconds = 0;
    }
  }
  if (start < offset) yield audio.subarray(start, offset);
}

export function batchPackets(audio, format) {
  if (format === 'wav') return wavPackets(audio);
  if (format === 'ogg') return { rate: 48000, packets: oggPackets(audio) };
  const offset = mp3Start(audio);
  const { rate } = mp3Frame(audio, offset);
  return { rate, packets: mp3Packets(audio, offset, rate) };
}
