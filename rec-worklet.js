// Captura PCM del micrófono con la marca de tiempo exacta del contexto de audio.
class RecProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.buf = new Float32Array(8192);
    this.n = 0;
    this.t = 0;
    this.peak = 0;
    this.blocks = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.on && !this.on) { this.n = 0; this.peak = 0; }
      if (!m.on && this.on) { this.flush(true); }
      this.on = !!m.on;
    };
  }
  flush(last) {
    if (this.n > 0) this.port.postMessage({ t: this.t, d: this.buf.slice(0, this.n), p: this.peak });
    else if (last) this.port.postMessage({ p: 0 });
    if (last) this.port.postMessage({ end: true });
    this.n = 0;
    this.peak = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    let pk = 0;
    for (let i = 0; i < ch.length; i++) { const a = ch[i] < 0 ? -ch[i] : ch[i]; if (a > pk) pk = a; }
    if (pk > this.peak) this.peak = pk;
    if (this.on) {
      if (this.n === 0) this.t = currentTime;
      this.buf.set(ch, this.n);
      this.n += ch.length;
      if (this.n + 128 > this.buf.length) this.flush(false);
    } else if (++this.blocks % 12 === 0) {
      this.port.postMessage({ p: this.peak });
      this.peak = 0;
    }
    return true;
  }
}
registerProcessor('rec', RecProcessor);
