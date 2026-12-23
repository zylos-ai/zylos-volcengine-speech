// Synthetic MPEG-1 Layer III frames for checking framing and headers.
export function mp3Frame(rate) {
  const frame = Buffer.alloc(Math.floor(144 * 128000 / rate));
  frame.set([0xff, 0xfb, rate === 44100 ? 0x90 : 0x94, 0x00]);
  return frame;
}

// A single Ogg page carrying an Opus identification header. The source rate
// in OpusHead is advisory. Opus defines its decoding clock at 48 kHz.
export function oggOpusPage() {
  const page = Buffer.alloc(28 + 19);
  page.write('OggS');
  page[5] = 2;
  page[26] = 1;
  page[27] = 19;
  page.write('OpusHead', 28);
  page[36] = 1;
  page[37] = 1;
  page.writeUInt32LE(16000, 40);
  return page;
}
