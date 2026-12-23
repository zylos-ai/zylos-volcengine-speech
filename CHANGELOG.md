# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-23

### Added
- Doubao speech provider discovery, batch and realtime recognition, batch and native streaming synthesis, configuration hooks and mock protocol tests.

### Known limitations
- Provider discovery includes WebM and MP4 to satisfy current Core validation. Requests for either return HTTP 415 (`unsupported_format`). The declaration will be narrowed when Core supports partial STT format declarations.

### Upgrade Notes

Initial release. For fresh installation:

```bash
zylos add volcengine-speech
```

No migration required.
