# Live Transcript

Live Transcript is a small Foundry VTT module for showing live GM speech captions in-game. It is intentionally limited to transcription, handing lines to a chat command, player broadcast, and optional raw transcript journaling.

It does not include an AI assistant, prompt button, model router, or campaign-specific integration.

## Features

- GM-only microphone capture controls: `Start` and `Stop`. Recording starts only on request, never when the world loads.
- Recording stops automatically after 10 minutes without recognized speech and releases the microphone. Partial and final speech results reset the timer; reconnects and corrections do not. Press `Start` to resume.
- Browser speech recognition mode for low-latency captions in Chrome/Edge.
- Optional local transcription service mode for external engines, as audio segments or as a continuous WebSocket stream with live partial captions.
- GM transcript as a list of lines; the copy button copies the plain transcript text to the clipboard, while the arrow next to a line puts it into the chat input (prefixed with a configurable command such as `/ai` for GM Assistant) without sending, so several lines can be collected and edited before they go to an assistant.
- Optional broadcast of final transcript lines to players through Foundry sockets.
- Optional raw transcript Journal entry for post-session summaries.
- Draggable overlay with saved client-side position. The default position is left center.

## Installation

Copy this module directory into your Foundry data modules folder:

```text
FoundryVTT/Data/modules/live-transcript/
```

Then enable `Live Transcript` from Foundry's module settings.

## Basic Setup

Most users do not need to install or run any server. Use the built-in browser mode first.

Recommended browser mode:

- `Engine`: `Browser Web Speech`
- `Language`: `Browser Default`, or choose a speech locale such as `English (US)`, `Russian`, or `German`.
- `Custom language`: optional BCP 47 tag such as `nl-NL` or `pt-PT` when `Language` is `Custom`.

Browser speech recognition requires a supported browser, practically Chrome or Edge. Depending on the browser, audio may be processed by the browser vendor's speech service.

The module must be opened from `localhost` or HTTPS for microphone access. If nothing happens after pressing `Start`, check the browser microphone permission first.

## Local Service Mode

Local Service mode is optional and advanced. It is useful only when you already have a compatible transcription bridge that can receive browser audio segments and send transcript events back to Foundry.

The module does not include a transcription server. To use one:

1. Install or run a compatible bridge on the GM computer.
2. Make sure the bridge listens at a URL the GM browser can reach.
3. In Foundry, set `Engine` to `Local Service`.
4. Set `Service URL`, normally:

```text
http://127.0.0.1:8798
```

5. Set `Service engine` to the engine name expected by that bridge.
6. Press `Start`.

Players do not need access to the service. The GM browser sends audio to the service, and Foundry sends final transcript lines to players through the module socket.

For online services, do not put provider API keys in Foundry settings. Use a small backend bridge with HTTPS and CORS enabled, then point `Service URL` at that bridge.

### Streaming mode

`Local Service (streaming)` keeps one WebSocket open to the bridge and streams the microphone continuously instead of sending short recordings. The bridge sends words back while you are still speaking (shown in italics) and a final line once the phrase ends, so captions are faster and words are not cut at segment boundaries. A bridge may later replace a line with a more accurate transcription of the same phrase (`transcript.update`). Use it with a bridge that implements the `/stream` endpoint, for example one backed by a realtime speech-to-text model.

See [Service API](docs/service-api.md) for both bridge protocols.

## Raw Transcript Journal

When `Save raw transcript` is enabled, the GM client writes final ASR lines to a GM-owned Journal named `Live Transcript Raw`. Each recording session gets its own page with timestamps, scene name, engine, and raw text.

Lines edited in the chat input after the arrow button do not change the raw Journal transcript.

## License

MIT License. See `LICENSE` for details.
