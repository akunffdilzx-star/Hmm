import { ArrayBufferTarget, Muxer } from "mp4-muxer";
import { DeterministicAnalyser, mixAudioBufferToMono } from "../audio/fftAnalyzer";
import { MONTHS_ID, renderWebViewFrame, VizMode } from "../visualizer/spectrumRenderer";

export interface Mp4ExportOptions {
  audioBuffer: AudioBuffer;
  vizMode: VizMode;
  invertHorizontal: boolean;
  includePlaybackBar: boolean;
  trackTitle: string;
  volume: number;
  width: number;
  height: number;
  fps: number;
  signal?: AbortSignal;
  onProgress?: (progress: {
    percent: number;
    phase: "preparing" | "encoding" | "finalizing";
    frame: number;
    totalFrames: number;
    method: "webcodecs" | "mediarecorder";
  }) => void;
}

export interface Mp4ExportResult {
  blob: Blob;
  filename: string;
  mimeType: string;
  method: "webcodecs" | "mediarecorder";
  durationSec: number;
}

function sanitizeFilename(name: string): string {
  const clean = (name || "spectrum-idr")
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "spectrum-idr";
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 4000);
}

/**
 * Normalizes any AudioBuffer (e.g. 96kHz, mono, or 5.1) into crisp 48kHz Stereo
 * so AAC AudioEncoder works cleanly across every browser and audio file.
 */
async function normalizeAudioForAac(audioBuffer: AudioBuffer): Promise<AudioBuffer> {
  const targetSampleRate =
    audioBuffer.sampleRate === 44100 || audioBuffer.sampleRate === 48000
      ? audioBuffer.sampleRate
      : 48000;
  const targetChannels = 2;

  if (audioBuffer.sampleRate === targetSampleRate && audioBuffer.numberOfChannels === targetChannels) {
    return audioBuffer;
  }

  const targetLength = Math.max(1, Math.ceil(audioBuffer.duration * targetSampleRate));
  const offline = new OfflineAudioContext(targetChannels, targetLength, targetSampleRate);
  const src = offline.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offline.destination);
  src.start(0);
  return await offline.startRendering();
}

async function pickSupportedVideoConfig(width: number, height: number, fps: number) {
  if (typeof VideoEncoder === "undefined") return null;
  const codecs = [
    "avc1.640028", // High Profile L4.0
    "avc1.4d002a", // Main Profile L4.2
    "avc1.4d001f", // Main Profile L3.1
    "avc1.42001f", // Baseline L3.1
    "avc1.42E01E", // Constrained Baseline
  ];
  const bitrate = width >= 1920 ? 8_000_000 : 4_500_000;
  for (const codec of codecs) {
    try {
      const config: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        avc: { format: "avc" },
      };
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) return config;
    } catch {
      // try next profile
    }
  }
  return null;
}

async function pickSupportedAudioConfig(sampleRate: number, numberOfChannels: number) {
  if (typeof AudioEncoder === "undefined") return null;
  const config: AudioEncoderConfig = {
    codec: "mp4a.40.2",
    sampleRate,
    numberOfChannels,
    bitrate: 192_000,
  };
  try {
    const support = await AudioEncoder.isConfigSupported(config);
    if (support.supported) return config;
  } catch {
    return null;
  }
  return null;
}

export async function exportSpectrumToMp4(options: Mp4ExportOptions): Promise<Mp4ExportResult> {
  const {
    audioBuffer,
    vizMode,
    invertHorizontal,
    includePlaybackBar,
    trackTitle,
    volume,
    width,
    height,
    fps,
    signal,
    onProgress,
  } = options;

  const durationSec = audioBuffer.duration;
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));

  onProgress?.({
    percent: 2,
    phase: "preparing",
    frame: 0,
    totalFrames,
    method: "webcodecs",
  });

  if (signal?.aborted) throw new DOMException("Ekspor dibatalkan.", "AbortError");

  // Wait for fonts so canvas text renders crisply with Plus Jakarta Sans & JetBrains Mono
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }

  const normalizedAudio = await normalizeAudioForAac(audioBuffer);
  const videoConfig = await pickSupportedVideoConfig(width, height, fps);
  const audioConfig = await pickSupportedAudioConfig(
    normalizedAudio.sampleRate,
    normalizedAudio.numberOfChannels
  );

  // Primary Path: Deterministic WebCodecs H.264 + AAC -> FastStart MP4 (zero dropped frames)
  if (videoConfig && audioConfig) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas 2D context tidak tersedia.");

    const muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: {
        codec: "avc",
        width,
        height,
        frameRate: fps,
      },
      audio: {
        codec: "aac",
        numberOfChannels: normalizedAudio.numberOfChannels,
        sampleRate: normalizedAudio.sampleRate,
      },
      fastStart: "in-memory",
    });

    let encoderFatalError: Error | null = null;

    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (err) => {
        encoderFatalError = err instanceof Error ? err : new Error(String(err));
      },
    });
    videoEncoder.configure(videoConfig);

    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => {
        encoderFatalError = err instanceof Error ? err : new Error(String(err));
      },
    });
    audioEncoder.configure(audioConfig);

    // 1. Encode all audio chunks cleanly in 1024-sample planar f32 frames
    const sampleRate = normalizedAudio.sampleRate;
    const numChannels = normalizedAudio.numberOfChannels;
    const totalSamples = normalizedAudio.length;
    const chLeft = normalizedAudio.getChannelData(0);
    const chRight = numChannels > 1 ? normalizedAudio.getChannelData(1) : chLeft;
    const chunkFrames = 1024;

    for (let offset = 0; offset < totalSamples; offset += chunkFrames) {
      if (signal?.aborted) {
        videoEncoder.close();
        audioEncoder.close();
        throw new DOMException("Ekspor dibatalkan.", "AbortError");
      }
      if (encoderFatalError) throw encoderFatalError;

      const count = Math.min(chunkFrames, totalSamples - offset);
      const planar = new Float32Array(count * numChannels);
      planar.set(chLeft.subarray(offset, offset + count), 0);
      if (numChannels > 1) {
        planar.set(chRight.subarray(offset, offset + count), count);
      }

      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate,
        numberOfFrames: count,
        numberOfChannels: numChannels,
        timestamp: Math.round((offset / sampleRate) * 1_000_000),
        data: planar,
      });
      audioEncoder.encode(audioData);
      audioData.close();

      if (audioEncoder.encodeQueueSize > 24) {
        await new Promise((r) => setTimeout(r, 4));
      }
    }

    // 2. Render & encode every video frame deterministically
    const monoSamples = mixAudioBufferToMono(normalizedAudio);
    const analyser = new DeterministicAnalyser(sampleRate, 2048, 0.85);
    const freqData = new Uint8Array(analyser.frequencyBinCount);
    const waveData = new Uint8Array(analyser.frequencyBinCount);
    const history: number[][][] = [];

    const now = new Date();
    const metaDateLabel = `${now.getDate()} ${MONTHS_ID[now.getMonth()]}`;
    const metaTimeLabel = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const frameDurationUs = Math.round(1_000_000 / fps);

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal?.aborted) {
        videoEncoder.close();
        audioEncoder.close();
        throw new DOMException("Ekspor dibatalkan.", "AbortError");
      }
      if (encoderFatalError) throw encoderFatalError;

      const tSec = Math.min(durationSec, frameIdx / fps);
      analyser.analyzeAtTime(monoSamples, tSec, freqData, waveData);

      renderWebViewFrame({
        ctx,
        width,
        height,
        vizMode,
        invertHorizontal,
        includePlaybackBar,
        freqData,
        waveData,
        sampleRate,
        history,
        currentTime: tSec,
        duration: durationSec,
        trackTitle,
        volume,
        metaDateLabel,
        metaTimeLabel,
      });

      const timestampUs = Math.round((frameIdx / fps) * 1_000_000);
      const videoFrame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });

      videoEncoder.encode(videoFrame, {
        keyFrame: frameIdx % (fps * 2) === 0,
      });
      videoFrame.close();

      while (videoEncoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 6));
      }

      if (frameIdx % 4 === 0 || frameIdx === totalFrames - 1) {
        const pct = 5 + Math.round(((frameIdx + 1) / totalFrames) * 90);
        onProgress?.({
          percent: Math.min(95, pct),
          phase: "encoding",
          frame: frameIdx + 1,
          totalFrames,
          method: "webcodecs",
        });
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    onProgress?.({
      percent: 97,
      phase: "finalizing",
      frame: totalFrames,
      totalFrames,
      method: "webcodecs",
    });

    await Promise.all([videoEncoder.flush(), audioEncoder.flush()]);
    if (encoderFatalError) throw encoderFatalError;

    videoEncoder.close();
    audioEncoder.close();
    muxer.finalize();

    const buffer = muxer.target.buffer;
    const blob = new Blob([buffer], { type: "video/mp4" });
    const filename = `${sanitizeFilename(trackTitle)}-spectrum-idr.mp4`;

    onProgress?.({
      percent: 100,
      phase: "finalizing",
      frame: totalFrames,
      totalFrames,
      method: "webcodecs",
    });

    triggerBlobDownload(blob, filename);

    return {
      blob,
      filename,
      mimeType: "video/mp4",
      method: "webcodecs",
      durationSec,
    };
  }

  // Fallback Path: MediaRecorder (real-time capture on browsers without WebCodecs AAC)
  return await exportViaMediaRecorder(options);
}

async function exportViaMediaRecorder(options: Mp4ExportOptions): Promise<Mp4ExportResult> {
  const {
    audioBuffer,
    vizMode,
    invertHorizontal,
    includePlaybackBar,
    trackTitle,
    volume,
    width,
    height,
    fps,
    signal,
    onProgress,
  } = options;

  const mimeCandidates = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  const chosenMime = mimeCandidates.find(
    (m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)
  );
  if (!chosenMime) {
    throw new Error("Browser ini tidak mendukung perekaman video (WebCodecs atau MediaRecorder).");
  }

  const isMp4 = chosenMime.startsWith("video/mp4");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas 2D context tidak tersedia.");

  const recAudioCtx = new AudioContext();
  const dest = recAudioCtx.createMediaStreamDestination();
  const src = recAudioCtx.createBufferSource();
  src.buffer = audioBuffer;
  const analyserNode = recAudioCtx.createAnalyser();
  analyserNode.fftSize = 2048;
  analyserNode.smoothingTimeConstant = 0.85;
  src.connect(analyserNode);
  analyserNode.connect(dest);

  const stream = new MediaStream([
    ...canvas.captureStream(fps).getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType: chosenMime,
    videoBitsPerSecond: width >= 1920 ? 8_000_000 : 4_500_000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const durationSec = audioBuffer.duration;
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
  const freqData = new Uint8Array(analyserNode.frequencyBinCount);
  const waveData = new Uint8Array(analyserNode.frequencyBinCount);
  const history: number[][][] = [];
  const now = new Date();
  const metaDateLabel = `${now.getDate()} ${MONTHS_ID[now.getMonth()]}`;
  const metaTimeLabel = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

  return await new Promise<Mp4ExportResult>((resolve, reject) => {
    let rafId = 0;
    let startTs = 0;

    const cleanup = () => {
      cancelAnimationFrame(rafId);
      try {
        src.stop();
      } catch {
        // already stopped
      }
      recAudioCtx.close().catch(() => {});
    };

    if (signal) {
      signal.addEventListener("abort", () => {
        cleanup();
        if (recorder.state !== "inactive") recorder.stop();
        reject(new DOMException("Ekspor dibatalkan.", "AbortError"));
      });
    }

    recorder.onstop = () => {
      cleanup();
      if (signal?.aborted) return;
      const blob = new Blob(chunks, { type: chosenMime });
      const ext = isMp4 ? "mp4" : "webm";
      const filename = `${sanitizeFilename(trackTitle)}-spectrum-idr.${ext}`;
      triggerBlobDownload(blob, filename);
      resolve({
        blob,
        filename,
        mimeType: chosenMime,
        method: "mediarecorder",
        durationSec,
      });
    };

    recorder.onerror = () => {
      cleanup();
      reject(new Error("MediaRecorder gagal merekam video."));
    };

    const drawTick = (ts: number) => {
      if (!startTs) startTs = ts;
      const elapsed = Math.min(durationSec, (ts - startTs) / 1000);
      analyserNode.getByteFrequencyData(freqData);
      analyserNode.getByteTimeDomainData(waveData);

      renderWebViewFrame({
        ctx,
        width,
        height,
        vizMode,
        invertHorizontal,
        includePlaybackBar,
        freqData,
        waveData,
        sampleRate: recAudioCtx.sampleRate,
        history,
        currentTime: elapsed,
        duration: durationSec,
        trackTitle,
        volume,
        metaDateLabel,
        metaTimeLabel,
      });

      const pct = Math.min(99, Math.round((elapsed / durationSec) * 100));
      onProgress?.({
        percent: pct,
        phase: "encoding",
        frame: Math.round(elapsed * fps),
        totalFrames,
        method: "mediarecorder",
      });

      if (elapsed < durationSec && !signal?.aborted) {
        rafId = requestAnimationFrame(drawTick);
      }
    };

    src.onended = () => {
      if (recorder.state !== "inactive") recorder.stop();
    };

    recorder.start(250);
    src.start(0);
    rafId = requestAnimationFrame(drawTick);
  });
}
