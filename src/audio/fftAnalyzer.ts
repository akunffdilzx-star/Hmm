/**
 * Deterministic Cooley-Tukey Radix-2 FFT + Web Audio AnalyserNode emulation
 * Ensures offline MP4 frame rendering matches live Web Audio API visualization identically.
 */

export class DeterministicAnalyser {
  readonly fftSize: number;
  readonly frequencyBinCount: number;
  readonly sampleRate: number;
  readonly smoothingTimeConstant: number;
  readonly minDecibels: number;
  readonly maxDecibels: number;

  private readonly hannWindow: Float32Array;
  private readonly bitReversed: Uint16Array;
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;
  private readonly real: Float32Array;
  private readonly imag: Float32Array;
  private readonly prevMag: Float32Array;
  private hasPrev = false;

  constructor(
    sampleRate: number,
    fftSize = 2048,
    smoothingTimeConstant = 0.85,
    minDecibels = -100,
    maxDecibels = -30
  ) {
    this.sampleRate = sampleRate;
    this.fftSize = fftSize;
    this.frequencyBinCount = fftSize >> 1;
    this.smoothingTimeConstant = smoothingTimeConstant;
    this.minDecibels = minDecibels;
    this.maxDecibels = maxDecibels;

    this.hannWindow = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      this.hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
    }

    this.bitReversed = new Uint16Array(fftSize);
    const bits = Math.round(Math.log2(fftSize));
    for (let i = 0; i < fftSize; i++) {
      let rev = 0;
      let val = i;
      for (let b = 0; b < bits; b++) {
        rev = (rev << 1) | (val & 1);
        val >>= 1;
      }
      this.bitReversed[i] = rev;
    }

    const half = fftSize >> 1;
    this.cosTable = new Float32Array(half);
    this.sinTable = new Float32Array(half);
    for (let i = 0; i < half; i++) {
      const angle = (-2 * Math.PI * i) / fftSize;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }

    this.real = new Float32Array(fftSize);
    this.imag = new Float32Array(fftSize);
    this.prevMag = new Float32Array(this.frequencyBinCount);
  }

  reset() {
    this.prevMag.fill(0);
    this.hasPrev = false;
  }

  /**
   * Computes both byte frequency data (0..255) and byte time-domain waveform (0..255, centered at 128)
   * for the mono-mixed audio at `timeSeconds`.
   */
  analyzeAtTime(
    monoSamples: Float32Array,
    timeSeconds: number,
    outFreq: Uint8Array,
    outWave: Uint8Array
  ) {
    const N = this.fftSize;
    const bins = this.frequencyBinCount;
    const centerSample = Math.floor(timeSeconds * this.sampleRate);
    const startSample = centerSample - (N >> 1);

    // Fill time-domain wave & windowed FFT input
    for (let i = 0; i < N; i++) {
      const idx = startSample + i;
      const sample = idx >= 0 && idx < monoSamples.length ? monoSamples[idx] : 0;
      if (i < bins) {
        const clamped = Math.max(-1, Math.min(1, sample));
        outWave[i] = Math.max(0, Math.min(255, Math.round((clamped + 1) * 128)));
      }
      const rev = this.bitReversed[i];
      this.real[rev] = sample * this.hannWindow[i];
      this.imag[rev] = 0;
    }

    // Iterative Cooley-Tukey FFT
    for (let size = 2; size <= N; size <<= 1) {
      const halfSize = size >> 1;
      const tableStep = N / size;
      for (let i = 0; i < N; i += size) {
        for (let j = 0; j < halfSize; j++) {
          const k = j * tableStep;
          const cos = this.cosTable[k];
          const sin = this.sinTable[k];
          const evenIdx = i + j;
          const oddIdx = evenIdx + halfSize;
          const oR = this.real[oddIdx];
          const oI = this.imag[oddIdx];
          const tR = oR * cos - oI * sin;
          const tI = oR * sin + oI * cos;
          this.real[oddIdx] = this.real[evenIdx] - tR;
          this.imag[oddIdx] = this.imag[evenIdx] - tI;
          this.real[evenIdx] += tR;
          this.imag[evenIdx] += tI;
        }
      }
    }

    const dbRange = this.maxDecibels - this.minDecibels;
    const smooth = this.hasPrev ? this.smoothingTimeConstant : 0;

    for (let i = 0; i < bins; i++) {
      const re = this.real[i];
      const im = this.imag[i];
      const mag = Math.sqrt(re * re + im * im) / N;
      const smoothed = smooth * this.prevMag[i] + (1 - smooth) * mag;
      this.prevMag[i] = smoothed;

      const db = smoothed > 1e-10 ? 20 * Math.log10(smoothed) : this.minDecibels;
      const norm = (db - this.minDecibels) / dbRange;
      outFreq[i] = Math.max(0, Math.min(255, Math.round(norm * 255)));
    }
    this.hasPrev = true;
  }
}

/**
 * Mixes an AudioBuffer down to mono Float32Array for deterministic FFT analysis.
 */
export function mixAudioBufferToMono(audioBuffer: AudioBuffer): Float32Array {
  const len = audioBuffer.length;
  const chCount = audioBuffer.numberOfChannels;
  const mono = new Float32Array(len);
  for (let c = 0; c < chCount; c++) {
    const ch = audioBuffer.getChannelData(c);
    for (let i = 0; i < len; i++) {
      mono[i] += ch[i] / chCount;
    }
  }
  return mono;
}

/**
 * Synthesizes a clean, rhythmic 14-second electronic demo track as a WAV Blob
 * so users can preview & export MP4 immediately without needing a local file first.
 */
export function synthesizeDemoAudioWav(durationSec = 14): { blob: Blob; title: string; artist: string } {
  const sampleRate = 44100;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const bpm = 122;
  const beatDur = 60 / bpm;
  const chords = [
    [130.81, 196.0, 246.94, 311.13], // Cm7
    [103.83, 155.56, 196.0, 246.94], // Abmaj7
    [116.54, 174.61, 207.65, 293.66], // Bb6
    [98.0, 146.83, 196.0, 233.08], // Gm7
  ];

  // Deterministic pseudo-random for hi-hat texture
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const beatPos = (t % beatDur) / beatDur;
    const beatIdx = Math.floor(t / beatDur);
    const step16 = Math.floor((t / (beatDur / 4)) % 16);
    const barIdx = Math.floor(beatIdx / 4) % chords.length;
    const chord = chords[barIdx];

    // Kick drum on every beat
    const kickEnv = Math.exp(-beatPos * 11);
    const kickFreq = 48 + 115 * Math.exp(-beatPos * 28);
    const kick = Math.sin(2 * Math.PI * kickFreq * (t % beatDur)) * kickEnv * 0.55;

    // Rolling bassline
    const bassFreq = chord[0] * 0.5;
    const bassEnv = 0.4 + 0.6 * Math.sin(Math.PI * ((t % (beatDur / 2)) / (beatDur / 2)));
    const bass =
      (Math.sin(2 * Math.PI * bassFreq * t) * 0.65 +
        Math.sin(2 * Math.PI * bassFreq * 2 * t) * 0.25) *
      bassEnv *
      0.32;

    // Warm synth pad chord with sidechain ducking
    const sidechain = Math.min(1, beatPos * 2.4);
    let pad = 0;
    for (let c = 0; c < chord.length; c++) {
      const f = chord[c];
      pad += Math.sin(2 * Math.PI * f * t + Math.sin(t * 1.2) * 0.3) * 0.08;
      pad += Math.sin(2 * Math.PI * f * 1.003 * t) * 0.05;
    }
    pad *= sidechain;

    // Crisp melodic arp
    const arpFreq = chord[step16 % chord.length] * (step16 % 8 >= 4 ? 2 : 1);
    const arpPos = (t % (beatDur / 4)) / (beatDur / 4);
    const arpEnv = Math.exp(-arpPos * 7);
    const arp = Math.sin(2 * Math.PI * arpFreq * t) * arpEnv * 0.16;

    // Crisp hi-hat on off-beats
    const hatPos = ((t + beatDur * 0.5) % beatDur) / beatDur;
    const hatEnv = Math.exp(-hatPos * 35);
    const hat = (rand() * 2 - 1) * hatEnv * 0.09;

    // Fade in/out cleanly
    const fadeIn = Math.min(1, t / 0.25);
    const fadeOut = Math.min(1, (durationSec - t) / 0.5);
    const masterEnv = fadeIn * fadeOut;

    const l = Math.tanh((kick + bass + pad + arp * 0.8 + hat * 0.9) * masterEnv);
    const r = Math.tanh((kick + bass + pad * 1.02 + arp * 1.1 + hat * 1.1) * masterEnv);
    left[i] = l;
    right[i] = r;
  }

  // Encode 16-bit PCM WAV
  const numChannels = 2;
  const dataSize = totalSamples * numChannels * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < totalSamples; i++) {
    const sL = Math.max(-1, Math.min(1, left[i]));
    const sR = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, sL < 0 ? sL * 0x8000 : sL * 0x7fff, true);
    view.setInt16(offset + 2, sR < 0 ? sR * 0x8000 : sR * 0x7fff, true);
    offset += 4;
  }

  return {
    blob: new Blob([buffer], { type: "audio/wav" }),
    title: "Demo Synth · USD/IDR",
    artist: "Audio Demo Bawaan",
  };
}
