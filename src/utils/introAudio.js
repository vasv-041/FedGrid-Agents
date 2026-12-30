/**
 * Procedural Web Audio synthesizer for the cinematic intro.
 * Zero external MP3 dependencies; respects mute state and browser autoplay policies.
 */
class IntroSoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = true;
    this.music = null;
  }

  ensureContext() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMuted(mute) {
    this.muted = Boolean(mute);
    if (this.muted) {
      this.stopMusic();
    } else {
      this.ensureContext();
    }
  }

  startMusic(offsetSeconds = 0) {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    this.stopMusic();
    const bus = ctx.createGain();
    bus.gain.value = 0.38;
    bus.connect(ctx.destination);
    const now = ctx.currentTime;
    const melody = [110, 164.81, 220, 261.63, 130.81, 196, 261.63, 329.63,
      146.83, 220, 293.66, 369.99, 110, 164.81, 220, 440];
    const notes = [];

    melody.forEach((frequency, index) => {
      const offset = index * 0.57 - offsetSeconds;
      if (offset < 0) return;
      const time = now + offset;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = index % 4 === 0 ? 'triangle' : 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(index % 4 === 0 ? 0.24 : 0.12, time + 0.09);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 1.35);
      oscillator.connect(gain);
      gain.connect(bus);
      oscillator.start(time);
      oscillator.stop(time + 1.4);
      notes.push(oscillator);
    });

    this.music = { bus, notes };
  }

  stopMusic() {
    if (!this.music) return;
    const { bus, notes } = this.music;
    notes.forEach((note) => note.stop());
    bus.disconnect();
    this.music = null;
  }

  playSpark() {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    // Brief crisp electrostatic snap (0.22s)
    const bufferSize = Math.floor(ctx.sampleRate * 0.22);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i += 1) {
      const env = Math.exp(-i / (bufferSize * 0.22));
      const crackle = i % 97 < 14 ? 1.0 : 0.35;
      data[i] = (Math.random() * 2 - 1) * env * crackle * 0.35;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2400, now);
    filter.Q.setValueAtTime(2.8, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start(now);
  }

  playHarmonize() {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const freqs = [220, 329.63, 440];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f * 0.92, now + idx * 0.06);
      osc.frequency.exponentialRampToValueAtTime(f, now + 0.55);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.055, now + 0.18);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.4);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.05);
      osc.stop(now + 1.45);
    });
  }
}

export const introAudio = new IntroSoundEngine();
