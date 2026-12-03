// AudioWorklet for the streaming service engine: converts the microphone signal to
// PCM16 mono and posts it to the main thread in ~100 ms frames.
// The AudioContext is created at the service sample rate (24 kHz), so no resampling here.

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const frame = Number(options?.processorOptions?.frameSamples) || 2400;
    this.frame = frame;
    this.buffer = new Int16Array(frame);
    this.offset = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i += 1) {
      const s = Math.max(-1, Math.min(1, channel[i]));
      this.buffer[this.offset] = s < 0 ? s * 0x8000 : s * 0x7fff;
      this.offset += 1;
      if (this.offset === this.frame) {
        this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
        this.buffer = new Int16Array(this.frame);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("live-transcript-pcm", PcmCaptureProcessor);
