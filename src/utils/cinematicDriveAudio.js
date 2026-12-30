export default class CinematicDriveAudio {
  constructor() {
    this.context = null;
    this.output = null;
    this.motor = null;
    this.motorGain = null;
    this.enabled = false;
  }

  async enable() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return false;
    if (!this.context) {
      const context = new AudioContext();
      this.context = context;
      this.output = context.createGain();
      this.output.gain.value = 0;
      this.output.connect(context.destination);

      this.motor = context.createOscillator();
      this.motor.type = 'triangle';
      this.motor.frequency.value = 52;
      this.motorGain = context.createGain();
      this.motorGain.gain.value = 0;
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 195;
      this.motor.connect(filter).connect(this.motorGain).connect(this.output);
      this.motor.start();
    }

    this.enabled = true;
    const context = this.context;
    try {
      await context.resume();
      if (!this.enabled || this.context !== context) return false;
      this.output.gain.setTargetAtTime(0.45, context.currentTime, 0.035);
      return context.state === 'running';
    } catch {
      return false;
    }
  }

  update(time, speed) {
    if (!this.enabled || this.context?.state !== 'running') return;
    const now = this.context.currentTime;
    const velocity = Math.min(Math.max(speed, 0), 8);
    this.motor.frequency.setTargetAtTime(46 + velocity * 10, now, 0.09);
    this.motorGain.gain.setTargetAtTime(time >= 6 ? 0 : Math.min(0.15, velocity * 0.019), now, 0.1);
  }

  cue(kind) {
    if (!this.enabled || this.context?.state !== 'running') return;
    const ctx = this.context;
    const now = ctx.currentTime + (kind === 'title' ? 0.23 : 0);
    const hit = ctx.createOscillator();
    const gain = ctx.createGain();
    hit.type = kind === 'title' ? 'sine' : 'triangle';
    hit.frequency.setValueAtTime(kind === 'title' ? 108 : 860, now);
    hit.frequency.exponentialRampToValueAtTime(kind === 'title' ? 34 : 95, now + 0.27);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(kind === 'title' ? 0.65 : 0.28, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    hit.connect(gain).connect(this.output);
    hit.start(now);
    hit.stop(now + 0.35);
  }

  mute() {
    this.enabled = false;
    this.output?.gain.setTargetAtTime(0, this.context.currentTime, 0.025);
  }

  dispose() {
    this.mute();
    this.motor?.stop();
    this.context?.close().catch(() => {});
    this.context = this.motor = this.motorGain = this.output = null;
  }
}
