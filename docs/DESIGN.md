# Speech provider design

The loopback service exposes provider discovery, batch STT, native realtime STT
and batch/native streaming TTS. The TTS adapter reads newline-delimited JSON from
the HTTP synthesis API. The STT adapter shares the upstream JSON WebSocket
session between batch and realtime entry points.

Vendor credentials stay in component configuration and upstream request headers.
The service returns normalized protocol errors. Tests use a local mock vendor.

See the [provider contract](https://github.com/zylos-ai/zylos-component-template/blob/main/COMPONENT-SPEC.md#32-speech-provider-protocol-v1),
[HTTP synthesis](https://www.volcengine.com/docs/6561/2528925) and
[realtime recognition](https://www.volcengine.com/docs/6561/2850717).
