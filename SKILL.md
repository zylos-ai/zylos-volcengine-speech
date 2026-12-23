---
name: volcengine-speech
version: 0.1.0
description: >
  Volcengine Doubao batch and realtime speech provider. Use when configuring
  or troubleshooting transcription and speech synthesis through Zylos.
type: provider
provides:
  protocol: 1
  target: 127.0.0.1:3112
  capabilities: [stt, tts]
lifecycle:
  npm: true
  service:
    type: pm2
    name: zylos-volcengine-speech
    entry: src/index.js
  data_dir: ~/zylos/components/volcengine-speech
  hooks:
    configure: hooks/configure.js
    post-install: hooks/post-install.js
    pre-upgrade: hooks/pre-upgrade.js
    post-upgrade: hooks/post-upgrade.js
  preserve:
    - config.json
upgrade:
  repo: zylos-ai/zylos-volcengine-speech
  branch: main
config:
  required:
    - name: VOLCENGINE_API_KEY
      description: Doubao speech project API key from the new console
      sensitive: true
    - name: VOLCENGINE_TTS_VOICE
      description: Default Doubao voice ID
  optional:
    - name: VOLCENGINE_TTS_RESOURCE_ID
      description: Synthesis resource ID
      default: seed-tts-2.0
dependencies: []
---

# Volcengine Doubao speech provider

Install on the host with `zylos add volcengine-speech`. Use `zylos provider list`
to inspect registration and select defaults independently with
`zylos provider default stt volcengine-speech` and
`zylos provider default tts volcengine-speech`.

Configure the project API key and default voice through the installation
configuration hook. Enable speech synthesis 2.0 and realtime recognition 2.0
in the Volcengine console. Configuration changes require a service restart.
For authentication errors, check project credentials and enabled services.
For quota errors, check the project quota.

Batch STT supports PCM WAV, Ogg/Opus and MP3. Current Core validation requires
WebM and MP4 in provider discovery. Requests for either return 415
(`unsupported_format`). The declaration will be narrowed when Core supports
partial STT format declarations.
Realtime recognition uses 16 kHz mono PCM. With server VAD, explicit commit
produces an unsupported-option warning. End finalizes the remaining audio.
Volcengine can close sessions after a prolonged gap in audio input. Close
unused sessions promptly. Billing for silence has not been verified.

TTS supports WAV and MP3, native PCM streaming, and a provisional 1000-character
request limit. Batch STT advertises a provisional 100-second audio limit.
Compressed input uses a 110-second request deadline. Real-service validation
of these limits and the batch upload rate is pending.
