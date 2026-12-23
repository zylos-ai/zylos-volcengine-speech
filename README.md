# zylos-volcengine-speech

A host-only Zylos speech provider using Volcengine Doubao speech synthesis 2.0
and JSON realtime speech recognition. See [SKILL.md](SKILL.md) for installation,
configuration, supported formats and current limits.

The component implements [speech provider protocol v1](https://github.com/zylos-ai/zylos-component-template/blob/main/COMPONENT-SPEC.md#32-speech-provider-protocol-v1).
Tests use local mock HTTP and WebSocket servers.

Batch STT accepts WAV, Ogg/Opus and MP3. Current Core versions require all
five audio formats in provider metadata, so WebM and MP4 appear in discovery
and requests for either return HTTP 415 (`unsupported_format`). The declared
formats will be narrowed when Core supports partial STT format declarations.

## Development

Node.js 20+ is required. Run `npm ci` and `npm test` in an isolated test
environment with no production configuration or services.
