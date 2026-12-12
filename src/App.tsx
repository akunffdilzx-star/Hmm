import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Download,
  FileCode2,
  Film,
  Menu,
  Music,
  Pause,
  Play,
  Share2,
  SlidersHorizontal,
  Upload,
  X,
} from "lucide-react";
import { synthesizeDemoAudioWav } from "./audio/fftAnalyzer";
import { exportSpectrumToMp4, triggerBlobDownload } from "./exporter/mp4Exporter";
import {
  computeSpectrumStats,
  drawIdleSpectrum,
  formatHzAsIdr,
  formatTimeMMSS,
  FreqHoverSample,
  MONTHS_ID,
  renderSpectrumChart,
  VizMode,
} from "./visualizer/spectrumRenderer";

const VIZ_MODES: VizMode[] = ["BASS", "MID", "FULL", "WAVE", "MAKS"];

export default function App() {
  // Audio & Visualizer state
  const [vizMode, setVizMode] = useState<VizMode>("FULL");
  const [invertHorizontal, setInvertHorizontal] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(80);
  const [trackTitle, setTrackTitle] = useState("Rupiah Indonesia");
  const [hasAudio, setHasAudio] = useState(false);

  // Live numeric HUD state
  const [rateFormatted, setRateFormatted] = useState("18.000,00");
  const [yTicks, setYTicks] = useState<[number, number, number, number, number]>([
    100, 75, 50, 25, 0,
  ]);
  const [metaDate, setMetaDate] = useState("");
  const [metaTime, setMetaTime] = useState("");

  // Drawer & URL input state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [mediaUrlInput, setMediaUrlInput] = useState("");
  const [urlLoading, setUrlLoading] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: "idle" | "ok" | "warn" | "error";
    text: string;
  }>({
    type: "idle",
    text: "Pilih file audio, seret ke sini, atau gunakan Audio Demo untuk mulai memutar dan ekspor MP4.",
  });

  // Hover crosshair state
  const [crosshair, setCrosshair] = useState<{
    visible: boolean;
    x: number;
    dotY: number;
    val: string;
    lbl: string;
    flip: boolean;
  }>({
    visible: false,
    x: 0,
    dotY: 0,
    val: "18.000,00",
    lbl: "Frekuensi Dominan",
    flip: false,
  });

  // Export MP4 configuration & progress state
  const [exportResolution, setExportResolution] = useState<"1080p" | "720p">("1080p");
  const [exportFps, setExportFps] = useState<60 | 30>(60);
  const [includePlaybackBar, setIncludePlaybackBar] = useState(true);
  const [exportState, setExportState] = useState<{
    active: boolean;
    percent: number;
    phase: "preparing" | "encoding" | "finalizing" | "done" | "error";
    frame: number;
    totalFrames: number;
    method: "webcodecs" | "mediarecorder";
    message?: string;
    lastResult?: { blob: Blob; filename: string };
  }>({
    active: false,
    percent: 0,
    phase: "preparing",
    frame: 0,
    totalFrames: 0,
    method: "webcodecs",
  });

  const [shareCopied, setShareCopied] = useState(false);

  // Refs for Web Audio, Canvas, and Animation Loop
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartWrapRef = useRef<HTMLDivElement | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const freqDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const waveDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const audioBufferRef = useRef<AudioBuffer | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  const rafIdRef = useRef<number | null>(null);
  const historyRef = useRef<number[][][]>([]);
  const freqAtXRef = useRef<FreqHoverSample[]>([]);
  const lastDomHzRef = useRef(0);
  const exportAbortRef = useRef<AbortController | null>(null);

  // Sync latest vizMode & invertHorizontal into refs for animation loop
  const vizModeRef = useRef<VizMode>(vizMode);
  const invertRef = useRef<boolean>(invertHorizontal);
  const isPlayingRef = useRef<boolean>(isPlaying);

  useEffect(() => {
    vizModeRef.current = vizMode;
    historyRef.current = [];
  }, [vizMode]);

  useEffect(() => {
    invertRef.current = invertHorizontal;
  }, [invertHorizontal]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  // Clock updater matching spectrum-idr
  useEffect(() => {
    const updateClock = () => {
      const n = new Date();
      setMetaDate(`${n.getDate()} ${MONTHS_ID[n.getMonth()]}`);
      setMetaTime(
        `${String(n.getHours()).padStart(2, "0")}:${String(n.getMinutes()).padStart(2, "0")}`
      );
    };
    updateClock();
    const timer = setInterval(updateClock, 30_000);
    return () => clearInterval(timer);
  }, []);

  const ensureAudioContext = useCallback(() => {
    const audioEl = audioElRef.current;
    if (!audioEl) return null;

    if (!audioCtxRef.current) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.85;

      const source = ctx.createMediaElementSource(audioEl);
      source.connect(analyser);
      analyser.connect(ctx.destination);

      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      mediaSourceRef.current = source;
      freqDataRef.current = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      waveDataRef.current = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    }

    if (audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const resizeCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = chartWrapRef.current;
    if (!canvas || !wrap) return null;

    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(0, wrap.clientWidth - 62);
    const ch = Math.max(0, wrap.clientHeight - 20);
    if (!cw || !ch) return null;

    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
      canvas.style.width = `${cw}px`;
      canvas.style.height = `${ch}px`;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, W: cw, H: ch };
  }, []);

  const paintIdle = useCallback(() => {
    const sized = resizeCanvas();
    if (!sized) return;
    freqAtXRef.current = drawIdleSpectrum(sized.ctx, sized.W, sized.H, lastDomHzRef.current);
  }, [resizeCanvas]);

  const stopLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const startLoop = useCallback(() => {
    if (rafIdRef.current !== null) return;
    const tick = () => {
      const analyser = analyserRef.current;
      const freqData = freqDataRef.current;
      const waveData = waveDataRef.current;
      const audioCtx = audioCtxRef.current;
      const sized = resizeCanvas();

      if (analyser && freqData && waveData && audioCtx && sized) {
        analyser.getByteFrequencyData(freqData);
        analyser.getByteTimeDomainData(waveData);
        sized.ctx.clearRect(0, 0, sized.W, sized.H);

        freqAtXRef.current = renderSpectrumChart({
          ctx: sized.ctx,
          W: sized.W,
          H: sized.H,
          vizMode: vizModeRef.current,
          invertHorizontal: invertRef.current,
          freqData,
          waveData,
          sampleRate: audioCtx.sampleRate,
          history: historyRef.current,
        });

        const stats = computeSpectrumStats(freqData, audioCtx.sampleRate);
        lastDomHzRef.current = stats.dominantHz;
        setRateFormatted(stats.rateFormatted);
        setYTicks([
          stats.yMax,
          Math.round(stats.yMax * 0.75),
          Math.round(stats.yMax * 0.5),
          Math.round(stats.yMax * 0.25),
          0,
        ]);
      }

      if (isPlayingRef.current) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
      }
    };
    rafIdRef.current = requestAnimationFrame(tick);
  }, [resizeCanvas]);

  // Initial idle paint + resize handler
  useEffect(() => {
    paintIdle();
    const onResize = () => {
      if (!isPlayingRef.current) paintIdle();
      else resizeCanvas();
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      stopLoop();
    };
  }, [paintIdle, resizeCanvas, stopLoop]);

  // Repaint idle immediately when flipping horizontal while paused
  useEffect(() => {
    if (!isPlaying) paintIdle();
  }, [invertHorizontal, vizMode, isPlaying, paintIdle]);

  // Audio volume sync
  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.volume = volume / 100;
    }
  }, [volume]);

  const loadAudioBlobOrBuffer = useCallback(
    async (
      blob: Blob,
      title: string,
      statusMessage: string,
      autoPlay = true
    ): Promise<AudioBuffer> => {
      const ctx = ensureAudioContext();
      if (!ctx) throw new Error("AudioContext gagal diinisialisasi.");

      const arrBuf = await blob.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
      audioBufferRef.current = decoded;

      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
      const objUrl = URL.createObjectURL(blob);
      objectUrlRef.current = objUrl;

      const audioEl = audioElRef.current;
      if (!audioEl) throw new Error("Elemen audio tidak tersedia.");

      audioEl.src = objUrl;
      audioEl.load();
      audioEl.volume = volume / 100;

      historyRef.current = [];
      setTrackTitle(title);
      setHasAudio(true);
      setDuration(decoded.duration);
      setCurrentTime(0);
      setStatusBanner({ type: "ok", text: statusMessage });

      if (autoPlay) {
        try {
          await audioEl.play();
          isPlayingRef.current = true;
          setIsPlaying(true);
          startLoop();
        } catch {
          isPlayingRef.current = false;
          setIsPlaying(false);
        }
      }
      return decoded;
    },
    [ensureAudioContext, startLoop, volume]
  );

  const handleFileUpload = useCallback(
    async (file: File) => {
      try {
        setStatusBanner({ type: "ok", text: `Memproses ${file.name}...` });
        const cleanTitle = file.name.replace(/\.[^.]+$/, "");
        await loadAudioBlobOrBuffer(file, cleanTitle, `File dimuat: ${file.name}`, true);
      } catch (err) {
        setStatusBanner({
          type: "error",
          text: `Gagal membaca file audio: ${err instanceof Error ? err.message : "Format tidak didukung."}`,
        });
      }
    },
    [loadAudioBlobOrBuffer]
  );

  const handleLoadDemo = useCallback(
    async (autoPlay = true) => {
      const demo = synthesizeDemoAudioWav(14);
      return await loadAudioBlobOrBuffer(
        demo.blob,
        demo.title,
        "Audio demo 14 detik siap diputar dan diekspor ke MP4.",
        autoPlay
      );
    },
    [loadAudioBlobOrBuffer]
  );

  const handleLoadUrl = useCallback(async () => {
    const url = mediaUrlInput.trim();
    if (!url) {
      setStatusBanner({ type: "warn", text: "Silakan masukkan link file audio terlebih dahulu." });
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      setStatusBanner({ type: "error", text: "URL harus dimulai dengan http:// atau https://" });
      return;
    }

    setUrlLoading(true);
    setStatusBanner({ type: "ok", text: "Mengunduh & mendekode audio dari URL..." });
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      if (!blob.type.startsWith("audio/") && blob.size < 1000) {
        throw new Error("Respons bukan file audio yang valid.");
      }
      const nameFromUrl = url.split("/").pop()?.split("?")[0] || "Audio URL";
      await loadAudioBlobOrBuffer(
        blob,
        decodeURIComponent(nameFromUrl).replace(/\.[^.]+$/, ""),
        `Sukses memuat dari URL: ${nameFromUrl}`,
        true
      );
      setMediaUrlInput("");
    } catch {
      setStatusBanner({
        type: "error",
        text: "URL gagal diakses langsung (dibatasi CORS atau bukan tautan audio langsung .mp3/.wav). Unggah file lokal atau gunakan Audio Demo.",
      });
    } finally {
      setUrlLoading(false);
    }
  }, [loadAudioBlobOrBuffer, mediaUrlInput]);

  const togglePlay = useCallback(async () => {
    const audioEl = audioElRef.current;
    if (!audioEl) return;

    if (!hasAudio) {
      await handleLoadDemo(true);
      return;
    }

    ensureAudioContext();
    if (isPlayingRef.current) {
      audioEl.pause();
      isPlayingRef.current = false;
      setIsPlaying(false);
      stopLoop();
      paintIdle();
    } else {
      try {
        await audioEl.play();
        isPlayingRef.current = true;
        setIsPlaying(true);
        startLoop();
      } catch (err) {
        setStatusBanner({
          type: "error",
          text: `Gagal memutar audio: ${err instanceof Error ? err.message : "Error pemutaran"}`,
        });
      }
    }
  }, [ensureAudioContext, handleLoadDemo, hasAudio, paintIdle, startLoop, stopLoop]);

  // Spacebar play/pause shortcut matching spectrum-idr
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" || e.key === " ") {
        const active = document.activeElement;
        if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) return;
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay]);

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const audioEl = audioElRef.current;
    if (!audioEl || !audioEl.duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audioEl.currentTime = ratio * audioEl.duration;
    setCurrentTime(audioEl.currentTime);
  };

  // Direct MP4 Export & Immediate Download
  const handleDownloadMp4 = useCallback(async () => {
    if (exportState.active) return;

    let targetBuffer = audioBufferRef.current;
    let activeTitle = trackTitle;

    // Auto-prepare Demo Audio if user hasn't loaded a file yet so 1-click export always works
    if (!targetBuffer) {
      try {
        targetBuffer = await handleLoadDemo(false);
        activeTitle = "Demo Synth · USD/IDR";
      } catch (err) {
        setExportState({
          active: false,
          percent: 0,
          phase: "error",
          frame: 0,
          totalFrames: 0,
          method: "webcodecs",
          message: err instanceof Error ? err.message : "Gagal menyiapkan audio.",
        });
        return;
      }
    }

    const abortController = new AbortController();
    exportAbortRef.current = abortController;

    const width = exportResolution === "1080p" ? 1920 : 1280;
    const height = exportResolution === "1080p" ? 1080 : 720;

    setExportState({
      active: true,
      percent: 1,
      phase: "preparing",
      frame: 0,
      totalFrames: Math.ceil(targetBuffer.duration * exportFps),
      method: "webcodecs",
    });

    try {
      const result = await exportSpectrumToMp4({
        audioBuffer: targetBuffer,
        vizMode,
        invertHorizontal,
        includePlaybackBar,
        trackTitle: activeTitle === "Rupiah Indonesia" ? "spectrum-idr" : activeTitle,
        volume: volume / 100,
        width,
        height,
        fps: exportFps,
        signal: abortController.signal,
        onProgress: (p) => {
          setExportState((prev) => ({
            ...prev,
            active: true,
            percent: p.percent,
            phase: p.phase,
            frame: p.frame,
            totalFrames: p.totalFrames,
            method: p.method,
          }));
        },
      });

      setExportState({
        active: false,
        percent: 100,
        phase: "done",
        frame: Math.ceil(result.durationSec * exportFps),
        totalFrames: Math.ceil(result.durationSec * exportFps),
        method: result.method,
        message: `Berhasil! ${result.filename} (${(result.blob.size / (1024 * 1024)).toFixed(2)} MB) langsung diunduh.`,
        lastResult: { blob: result.blob, filename: result.filename },
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setExportState((prev) => ({ ...prev, active: false, phase: "preparing", percent: 0 }));
        return;
      }
      setExportState({
        active: false,
        percent: 0,
        phase: "error",
        frame: 0,
        totalFrames: 0,
        method: "webcodecs",
        message: err instanceof Error ? err.message : "Ekspor MP4 gagal.",
      });
    } finally {
      exportAbortRef.current = null;
    }
  }, [
    exportFps,
    exportResolution,
    exportState.active,
    handleLoadDemo,
    includePlaybackBar,
    invertHorizontal,
    trackTitle,
    vizMode,
    volume,
  ]);

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
  };

  const handleDownloadHtml = () => {
    const a = document.createElement("a");
    a.href = "/spectrum-idr-mp4.html";
    a.download = "spectrum-idr-mp4.html";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 2000);
    } catch {
      setShareCopied(false);
    }
  };

  const onChartMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const freqAtX = freqAtXRef.current;
    const canvas = canvasRef.current;
    if (!freqAtX.length || !canvas) return;

    const rect = canvas.getBoundingClientRect();
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    const mouseX = Math.max(0, Math.min(e.clientX - rect.left, W));
    const ratio = W ? mouseX / W : 0;
    const idx = Math.min(Math.floor(ratio * freqAtX.length), freqAtX.length - 1);
    const info = freqAtX[idx] || {
      hz: lastDomHzRef.current,
      pct: 0.15,
      band: "Frekuensi Dominan",
    };
    const dotY = Math.max(8, Math.min(H - H * 0.08 - info.pct * H * 0.84, H - 8));

    setCrosshair({
      visible: true,
      x: mouseX + 11,
      dotY,
      val: formatHzAsIdr(info.hz),
      lbl: info.band,
      flip: mouseX > W * 0.6,
    });
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div className="min-h-screen bg-[#202124] text-[#e8eaed] flex flex-col items-center justify-start px-4 pt-8 pb-12">
      {/* Slide-out Source & Export Settings Drawer */}
      <div
        className={`fixed inset-0 z-40 bg-black/55 transition-opacity duration-200 ${
          drawerOpen ? "opacity-100 visible" : "opacity-0 invisible pointer-events-none"
        }`}
        onClick={() => setDrawerOpen(false)}
      />
      <aside
        aria-label="Menu sumber audio dan pengaturan ekspor"
        className={`fixed top-0 left-0 bottom-0 z-50 w-[336px] max-w-[88vw] bg-[#2d2f31] shadow-[4px_0_24px_rgba(0,0,0,0.5)] flex flex-col transition-transform duration-200 ease-out ${
          drawerOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#3c4043]">
          <h3 className="text-[15px] font-medium text-[#e8eaed]">Menu &amp; Sumber Audio</h3>
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            aria-label="Tutup menu"
            className="p-1.5 rounded-full text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-5">
          {/* Visualization options */}
          <div className="flex flex-col gap-3">
            <h4 className="text-[12px] font-medium text-[#9aa0a6] tracking-wide">Visualisasi</h4>
            <label className="flex items-center gap-2.5 text-[13px] text-[#e8eaed] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={invertHorizontal}
                onChange={(e) => setInvertHorizontal(e.target.checked)}
                className="w-4 h-4 accent-[#8ab4f8] cursor-pointer"
              />
              <span>Balik Horizontal (Bass Kanan)</span>
            </label>
          </div>

          <div className="border-t border-[#3c4043]" />

          {/* MP4 Export Settings */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-[12px] font-medium text-[#9aa0a6]">
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Pengaturan Video MP4</span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setExportResolution("1080p")}
                className={`px-3 py-2 rounded-md text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  exportResolution === "1080p"
                    ? "bg-[#394457] text-[#8ab4f8]"
                    : "bg-[#25272a] text-[#9aa0a6] hover:text-[#e8eaed]"
                }`}
              >
                1920×1080 FHD
              </button>
              <button
                type="button"
                onClick={() => setExportResolution("720p")}
                className={`px-3 py-2 rounded-md text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  exportResolution === "720p"
                    ? "bg-[#394457] text-[#8ab4f8]"
                    : "bg-[#25272a] text-[#9aa0a6] hover:text-[#e8eaed]"
                }`}
              >
                1280×720 HD
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setExportFps(60)}
                className={`px-3 py-2 rounded-md text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  exportFps === 60
                    ? "bg-[#394457] text-[#8ab4f8]"
                    : "bg-[#25272a] text-[#9aa0a6] hover:text-[#e8eaed]"
                }`}
              >
                60 FPS Halus
              </button>
              <button
                type="button"
                onClick={() => setExportFps(30)}
                className={`px-3 py-2 rounded-md text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  exportFps === 30
                    ? "bg-[#394457] text-[#8ab4f8]"
                    : "bg-[#25272a] text-[#9aa0a6] hover:text-[#e8eaed]"
                }`}
              >
                30 FPS Cepat
              </button>
            </div>

            <label className="flex items-center gap-2.5 text-[13px] text-[#e8eaed] cursor-pointer select-none pt-1">
              <input
                type="checkbox"
                checked={includePlaybackBar}
                onChange={(e) => setIncludePlaybackBar(e.target.checked)}
                className="w-4 h-4 accent-[#81c995] cursor-pointer"
              />
              <span>Sertakan Bar Pemutar di MP4</span>
            </label>
          </div>

          <div className="border-t border-[#3c4043]" />

          {/* Audio Sources */}
          <div className="flex flex-col gap-3">
            <h4 className="text-[12px] font-medium text-[#9aa0a6]">Sumber Audio</h4>

            <label
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const file = e.dataTransfer.files[0];
                if (file && file.type.startsWith("audio/")) {
                  handleFileUpload(file);
                }
              }}
              className={`relative flex flex-col items-center justify-center px-4 py-6 rounded-lg border border-dashed text-center cursor-pointer transition-colors ${
                isDragging
                  ? "border-[#8ab4f8] bg-[#8ab4f8]/10"
                  : "border-[#5f6368] hover:border-[#8ab4f8] hover:bg-[#8ab4f8]/5"
              }`}
            >
              <input
                type="file"
                accept="audio/*"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFileUpload(file);
                  e.target.value = "";
                }}
              />
              <Upload className="w-6 h-6 text-[#8ab4f8] mb-2" />
              <div className="text-[13.5px] font-medium text-[#e8eaed]">
                Seret &amp; lepas file audio di sini
              </div>
              <div className="text-[11.5px] text-[#9aa0a6] mt-1">
                MP3 · WAV · FLAC · OGG · AAC
              </div>
            </label>

            <button
              type="button"
              onClick={() => handleLoadDemo(true)}
              className="w-full py-2.5 px-3 rounded-md bg-[#394457] hover:bg-[#44546d] text-[#8ab4f8] text-[13px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Music className="w-4 h-4" />
              <span>Gunakan Audio Demo (14 dtk)</span>
            </button>

            <div className="flex items-center gap-3 text-[12px] text-[#9aa0a6] my-1">
              <div className="flex-1 border-b border-[#3c4043]" />
              <span>atau</span>
              <div className="flex-1 border-b border-[#3c4043]" />
            </div>

            <div className="flex flex-col gap-2">
              <label htmlFor="mediaUrlInput" className="text-[12px] font-medium text-[#9aa0a6]">
                URL File Audio Langsung (MP3 / WAV / OGG)
              </label>
              <div className="flex gap-2">
                <input
                  id="mediaUrlInput"
                  type="url"
                  value={mediaUrlInput}
                  onChange={(e) => setMediaUrlInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleLoadUrl();
                  }}
                  placeholder="https://example.com/audio.mp3"
                  className="flex-1 min-w-0 px-3 py-2 bg-[#202124] border border-[#5f6368] focus:border-[#8ab4f8] rounded text-[13px] text-[#e8eaed] outline-none"
                />
                <button
                  type="button"
                  disabled={urlLoading}
                  onClick={handleLoadUrl}
                  className="px-3.5 py-2 rounded bg-[#394457] hover:bg-[#44546d] disabled:opacity-50 text-[#8ab4f8] text-[13px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                >
                  {urlLoading ? "..." : "Muat"}
                </button>
              </div>
            </div>

            <div
              className={`px-3 py-2.5 rounded-md border text-[12px] leading-relaxed ${
                statusBanner.type === "ok"
                  ? "bg-[#25272a] border-[#81c995]/55 text-[#c4e7cd]"
                  : statusBanner.type === "warn"
                  ? "bg-[#25272a] border-[#fbbc05]/55 text-[#f6d98b]"
                  : statusBanner.type === "error"
                  ? "bg-[#25272a] border-[#f28b82]/55 text-[#f2b8b5]"
                  : "bg-[#25272a] border-[#3c4043] text-[#9aa0a6]"
              }`}
            >
              {statusBanner.text}
            </div>
          </div>

          <div className="mt-auto pt-4 border-t border-[#3c4043] flex items-center justify-between text-[11px] text-[#9aa0a6]">
            <span>IDR to USD Spectrum</span>
            <span>WebCodecs MP4</span>
          </div>
        </div>
      </aside>

      {/* Main Application Shell */}
      <main className="w-full max-w-[860px] flex flex-col gap-3">
        {/* Main Google-Finance-Style Spectrum Card */}
        <section className="relative w-full bg-[#2d2f31] rounded-xl overflow-hidden pt-[22px] px-[18px] sm:px-[26px]">
          {/* Top-right Action Controls */}
          <div className="flex flex-wrap items-center justify-end gap-2 mb-3 sm:mb-0 sm:absolute sm:top-[18px] sm:right-[24px] z-10">
            <button
              type="button"
              onClick={handleShare}
              title="Salin tautan"
              aria-label="Salin tautan"
              className="w-9 h-9 rounded-full flex items-center justify-center text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            >
              {shareCopied ? (
                <Check className="w-4 h-4 text-[#81c995]" />
              ) : (
                <Share2 className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={handleDownloadHtml}
              className="h-[34px] px-3.5 rounded-full bg-[#394457] hover:bg-[#44546d] text-[#8ab4f8] text-[12.5px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span>Unduh HTML</span>
            </button>

            <button
              type="button"
              disabled={exportState.active}
              onClick={handleDownloadMp4}
              className="h-[34px] px-4 rounded-full bg-[#81c995] hover:bg-[#95d6a7] disabled:opacity-60 text-[#202124] text-[12.5px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportState.active ? `Merender ${exportState.percent}%` : "Download MP4"}</span>
            </button>
          </div>

          {/* 2-Column Content Grid */}
          <div className="grid grid-cols-1 md:grid-cols-[minmax(250px,290px)_minmax(0,1fr)] items-start gap-6 md:gap-[30px]">
            {/* Left Column: USD/IDR Rate Display & Inputs */}
            <div className="min-w-0">
              <div className="text-[13px] text-[#9aa0a6] mb-1">
                1 Dolar Amerika Serikat sama dengan
              </div>
              <div className="text-[28px] sm:text-[31px] font-normal leading-[1.15] text-[#e8eaed] mb-3 break-words tabular-nums">
                {rateFormatted} Rupiah Indonesia
              </div>
              <div className="flex flex-wrap items-center gap-1 text-[12px] text-[#9aa0a6] mb-5">
                <span className="tabular-nums">{metaDate || "12 Des"}</span>
                <span className="text-[#5f6368]" aria-hidden="true">
                  ·
                </span>
                <span className="tabular-nums">{metaTime || "00:00"}</span>
                <span>UTC</span>
                <span className="text-[#5f6368]" aria-hidden="true">
                  ·
                </span>
                <span>Dari Morningstar</span>
                <span className="text-[#5f6368]" aria-hidden="true">
                  ·
                </span>
                <span>Penafian</span>
              </div>

              <div className="flex flex-col gap-2.5">
                <div className="h-[44px] flex items-center bg-[#2d2f31] border border-[#5f6368] focus-within:border-[#8ab4f8] rounded overflow-hidden">
                  <input
                    type="text"
                    readOnly
                    value="1"
                    aria-label="Jumlah USD"
                    className="w-[96px] shrink-0 h-full px-3 bg-transparent border-r border-[#5f6368] text-[14px] text-[#e8eaed] outline-none font-mono-tabular"
                  />
                  <div className="flex-1 min-w-0 flex items-center justify-between gap-1.5 px-2.5">
                    <span className="text-[14px] text-[#e8eaed] truncate">
                      Dollar Amerika Serikat
                    </span>
                    <span className="text-[12px] text-[#9aa0a6] shrink-0">▾</span>
                  </div>
                </div>

                <div className="h-[44px] flex items-center bg-[#2d2f31] border border-[#5f6368] focus-within:border-[#8ab4f8] rounded overflow-hidden">
                  <input
                    type="text"
                    readOnly
                    value={rateFormatted}
                    aria-label="Nilai Rupiah Indonesia"
                    className="w-[96px] shrink-0 h-full px-3 bg-transparent border-r border-[#5f6368] text-[13.5px] text-[#e8eaed] outline-none font-mono-tabular"
                  />
                  <div className="flex-1 min-w-0 flex items-center justify-between gap-1.5 px-2.5">
                    <span className="text-[14px] text-[#e8eaed] truncate">Rupiah Indonesia</span>
                    <span className="text-[12px] text-[#9aa0a6] shrink-0">▾</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column: Mode Tabs & Live Spectrum Canvas */}
            <div className="min-w-0 md:pt-[38px]">
              <div className="flex flex-wrap items-center gap-1.5 mb-3.5">
                {VIZ_MODES.map((mode) => {
                  const active = vizMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setVizMode(mode)}
                      className={`min-w-[48px] px-3 py-1.5 rounded-full text-[12px] font-medium tracking-[0.3px] transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? "bg-[#394457] text-[#8ab4f8]"
                          : "bg-transparent text-[#9aa0a6] hover:bg-white/[0.06]"
                      }`}
                    >
                      {mode}
                    </button>
                  );
                })}
              </div>

              <div ref={chartWrapRef} className="relative w-full h-[180px] min-w-0">
                {/* Right Y-Axis */}
                <div className="absolute top-0 right-0 bottom-5 z-[2] w-[42px] flex flex-col items-end justify-between pointer-events-none">
                  {yTicks.map((tick, idx) => (
                    <span key={idx} className="text-[11px] text-[#9aa0a6] font-mono-tabular">
                      {tick}
                    </span>
                  ))}
                </div>

                {/* Live Value Readout inside Chart */}
                <div className="absolute top-0 right-[52px] z-[3] flex flex-col items-end gap-0.5 text-right pointer-events-none">
                  <div className="text-[12px] font-medium text-[#e8eaed] font-mono-tabular">
                    {rateFormatted}
                  </div>
                  <div className="text-[11px] text-[#9aa0a6] max-w-[180px] truncate">
                    {trackTitle}
                  </div>
                </div>

                {/* Interactive Crosshair Tooltip */}
                {crosshair.visible && (
                  <div
                    className="absolute top-0 bottom-5 z-[6] w-px bg-[#e8eaed]/30 pointer-events-none"
                    style={{ left: `${crosshair.x}px` }}
                  >
                    <div
                      className="absolute left-1/2 w-[9px] h-[9px] rounded-full bg-[#81c995] border-2 border-[#2d2f31] -translate-x-1/2 -translate-y-1/2"
                      style={{ top: `${crosshair.dotY}px` }}
                    />
                    <div
                      className={`absolute -top-[5px] min-w-[120px] px-2.5 py-1.5 rounded-md bg-[#3c4043] border border-white/10 shadow-[0_6px_18px_rgba(0,0,0,0.3)] whitespace-nowrap ${
                        crosshair.flip ? "right-2.5 left-auto" : "left-2.5"
                      }`}
                    >
                      <div className="text-[12px] font-medium text-[#e8eaed] font-mono-tabular">
                        {crosshair.val}
                      </div>
                      <div className="text-[10.5px] text-[#9aa0a6] mt-0.5">{crosshair.lbl}</div>
                    </div>
                  </div>
                )}

                <canvas
                  ref={canvasRef}
                  onMouseMove={onChartMove}
                  onMouseLeave={() => setCrosshair((prev) => ({ ...prev, visible: false }))}
                  className="absolute top-0 left-0 mx-[11px] cursor-crosshair"
                />

                {/* Bottom X-Axis */}
                <div className="absolute right-[62px] bottom-0 left-0 h-5 flex items-end justify-between pointer-events-none">
                  {(invertHorizontal
                    ? ["20k", "10k", "5k", "0 Hz"]
                    : ["0 Hz", "5k", "10k", "20k"]
                  ).map((lbl) => (
                    <span key={lbl} className="text-[11px] text-[#9aa0a6] font-mono-tabular">
                      {lbl}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Footer Link */}
          <a
            href="https://www.google.com/finance/quote/USD-IDR"
            target="_blank"
            rel="noopener noreferrer"
            className="mt-5 -mx-[18px] sm:-mx-[26px] px-[26px] py-3.5 flex items-center justify-center gap-1.5 border-t border-[#3c4043] text-[14px] font-medium text-[#e8eaed] hover:bg-white/[0.04] transition-colors"
          >
            <span>Selengkapnya tentang USD/IDR</span>
            <span className="text-[#9aa0a6] text-[16px]">›</span>
          </a>
        </section>

        {/* Playback Control Bar */}
        <section className="w-full bg-[#2d2f31] rounded-xl overflow-hidden">
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 px-5 py-3.5">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              title="Buka menu sumber audio & pengaturan MP4"
              aria-label="Buka menu sumber audio"
              className={`w-[34px] h-[34px] rounded-full flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                drawerOpen
                  ? "bg-white/10 text-[#8ab4f8]"
                  : "text-[#9aa0a6] hover:bg-white/[0.08] hover:text-[#8ab4f8]"
              }`}
            >
              <Menu className="w-[18px] h-[18px]" />
            </button>

            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? "Jeda audio" : "Putar audio"}
              className="w-10 h-10 rounded-full bg-[#394457] hover:bg-[#44546d] text-[#8ab4f8] flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>

            <div className="flex-1 min-w-[160px]">
              <div
                onClick={handleSeek}
                role="slider"
                aria-label="Posisi audio"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration)}
                aria-valuenow={Math.round(currentTime)}
                tabIndex={0}
                className="w-full h-1.5 py-0.5 cursor-pointer group"
              >
                <div className="w-full h-[3px] bg-[#3c4043] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#81c995] rounded-full transition-[width] duration-100 linear"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
              <div className="flex items-center justify-between text-[11px] text-[#9aa0a6] mt-1 font-mono-tabular">
                <span>{formatTimeMMSS(currentTime)}</span>
                <span>{formatTimeMMSS(duration)}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 text-[12px] text-[#9aa0a6] shrink-0">
              <span>Vol</span>
              <input
                type="range"
                min={0}
                max={100}
                value={volume}
                aria-label="Volume"
                onChange={(e) => setVolume(Number(e.target.value))}
                className="spectrum-range w-[76px]"
              />
            </div>

            {/* Quick Audio Upload Shortcut right in Playback Bar */}
            <label
              title="Pilih file audio lokal (MP3, WAV, FLAC, OGG, AAC)"
              className="h-[34px] px-3 rounded-lg bg-[#25272a] hover:bg-[#3c4043] border border-[#3c4043] text-[#e8eaed] text-[12px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5 text-[#8ab4f8]" />
              <span>Pilih Audio</span>
              <input
                type="file"
                accept="audio/*"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileUpload(f);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        </section>

        {/* Live MP4 Export Progress / Completion Strip */}
        {(exportState.active || exportState.phase === "done" || exportState.phase === "error") && (
          <section className="w-full bg-[#2d2f31] border border-[#3c4043] rounded-xl px-5 py-3.5 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-[13px]">
                <Film className="w-4 h-4 text-[#81c995] shrink-0" />
                {exportState.active ? (
                  <span className="text-[#e8eaed]">
                    {exportState.phase === "preparing"
                      ? "Menyiapkan encoder MP4..."
                      : exportState.phase === "finalizing"
                      ? "Menyelesaikan file MP4..."
                      : `Merender tampilan web (${exportResolution === "1080p" ? "1920×1080" : "1280×720"} · ${exportFps}fps)...`}
                  </span>
                ) : exportState.phase === "done" ? (
                  <span className="text-[#c4e7cd]">{exportState.message}</span>
                ) : (
                  <span className="text-[#f2b8b5]">{exportState.message}</span>
                )}
              </div>

              <div className="flex items-center gap-3 text-[12px] font-mono-tabular">
                {exportState.active ? (
                  <>
                    <span className="text-[#9aa0a6]">
                      Frame {exportState.frame}/{exportState.totalFrames} · {exportState.percent}%
                    </span>
                    <button
                      type="button"
                      onClick={handleCancelExport}
                      className="px-2.5 py-1 rounded bg-[#3c4043] hover:bg-[#5f6368] text-[#e8eaed] text-[11.5px] font-sans cursor-pointer transition-colors"
                    >
                      Batal
                    </button>
                  </>
                ) : exportState.phase === "done" && exportState.lastResult ? (
                  <button
                    type="button"
                    onClick={() =>
                      exportState.lastResult &&
                      triggerBlobDownload(
                        exportState.lastResult.blob,
                        exportState.lastResult.filename
                      )
                    }
                    className="px-3 py-1 rounded bg-[#394457] hover:bg-[#44546d] text-[#8ab4f8] text-[12px] font-sans font-medium cursor-pointer transition-colors whitespace-nowrap"
                  >
                    Unduh Ulang MP4
                  </button>
                ) : null}
              </div>
            </div>

            {exportState.active && (
              <div className="w-full h-1.5 bg-[#202124] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#81c995] rounded-full transition-[width] duration-150 ease-out"
                  style={{ width: `${exportState.percent}%` }}
                />
              </div>
            )}
          </section>
        )}
      </main>

      {/* Hidden HTMLAudioElement for live playback */}
      <audio
        ref={audioElRef}
        crossOrigin="anonymous"
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          setCurrentTime(el.currentTime);
          if (el.duration && !Number.isNaN(el.duration)) setDuration(el.duration);
        }}
        onEnded={() => {
          isPlayingRef.current = false;
          setIsPlaying(false);
          stopLoop();
          paintIdle();
        }}
        onError={() => {
          if (audioElRef.current?.src) {
            setStatusBanner({
              type: "error",
              text: "Audio gagal dibaca. Unggah file lokal atau gunakan Audio Demo.",
            });
          }
        }}
      />
    </div>
  );
}
