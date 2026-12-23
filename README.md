# zylos-volcengine-speech

A host-only Zylos speech provider using Volcengine Doubao speech synthesis 2.0
and JSON realtime speech recognition. See [SKILL.md](SKILL.md) for installation,
configuration, supported formats and current limits.

The component implements [speech provider protocol v1](https://github.com/zylos-ai/zylos-component-template/blob/main/COMPONENT-SPEC.md#32-speech-provider-protocol-v1).
Tests use local mock HTTP and WebSocket servers.

## Development

Node.js 20+ is required. Run `npm ci` and `npm test` in an isolated test
environment with no production configuration or services.
