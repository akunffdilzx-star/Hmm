/**
 * Spectrum Chart + Full Web-View Canvas Renderer
 * Used both for the interactive live <canvas> and the pixel-perfect HD MP4 video frames.
 */

export type VizMode = "BASS" | "MID" | "FULL" | "WAVE" | "MAKS";

export interface FreqHoverSample {
  hz: number;
  pct: number;
  band: string;
}

export interface SpectrumStats {
  dominantHz: number;
  rateFormatted: string;
  yMax: number;
  freqAtX: FreqHoverSample[];
}

export const SPECTRUM_COLORS = {
  bgOuter: "#202124",
  cardBg: "#2d2f31",
  border: "#3c4043",
  inputBorder: "#5f6368",
  textPrimary: "#e8eaed",
  textSecondary: "#9aa0a6",
  textMuted: "#5f6368",
  blueAccent: "#8ab4f8",
  bluePillBg: "#394457",
  line: "#81c995",
  fillTop: "rgba(129, 201, 149, 0.22)",
  fillBot: "rgba(129, 201, 149, 0)",
  grid: "rgba(255, 255, 255, 0.07)",
};

export const MONTHS_ID = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agt",
  "Sep",
  "Okt",
  "Nov",
  "Des",
];

export function formatHzAsIdr(hz: number): string {
  const num = typeof hz === "number" && !Number.isNaN(hz) ? hz : 0;
  const rate = 18000 + num * 3;
  return new Intl.NumberFormat("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rate);
}

export function getFrequencyBand(hz: number): string {
  if (hz < 250) return "Bass";
  if (hz < 2000) return "Mid Range";
  if (hz < 6000) return "Upper Mid";
  return "Treble";
}

export function formatTimeMMSS(seconds: number): string {
  if (!seconds || Number.isNaN(seconds) || !Number.isFinite(seconds)) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function computeSpectrumStats(
  freqData: Uint8Array,
  sampleRate: number
): Omit<SpectrumStats, "freqAtX"> {
  const bufLen = freqData.length;
  let domIdx = 0;
  let domVal = 0;
  for (let i = 2; i < bufLen; i++) {
    if (freqData[i] > domVal) {
      domVal = freqData[i];
      domIdx = i;
    }
  }
  const dominantHz = (domIdx / bufLen) * (sampleRate / 2);
  const bins55 = Math.max(1, Math.floor(bufLen * 0.55));
  let sum = 0;
  for (let i = 0; i < bins55; i++) sum += freqData[i];
  const avgVal = sum / (bins55 * 255);
  const yMax = Math.round(avgVal * 100 * 4) || 100;

  return {
    dominantHz,
    rateFormatted: formatHzAsIdr(dominantHz),
    yMax,
  };
}

function drawGridLines(ctx: CanvasRenderingContext2D, W: number, H: number) {
  ctx.save();
  ctx.strokeStyle = SPECTRUM_COLORS.grid;
  ctx.lineWidth = 1;
  for (const frac of [0.25, 0.5, 0.75]) {
    const y = H * frac;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawIdleSpectrum(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  lastDominantHz = 0
): FreqHoverSample[] {
  ctx.clearRect(0, 0, W, H);
  drawGridLines(ctx, W, H);
  ctx.beginPath();
  ctx.moveTo(0, H * 0.85);
  ctx.lineTo(W, H * 0.85);
  ctx.strokeStyle = "rgba(129, 201, 149, 0.3)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(6, H * 0.85, 4, 0, Math.PI * 2);
  ctx.fillStyle = SPECTRUM_COLORS.line;
  ctx.fill();

  return [{ hz: lastDominantHz, pct: 0.15, band: "Frekuensi Dominan" }];
}

export interface ChartDrawOptions {
  ctx: CanvasRenderingContext2D;
  W: number;
  H: number;
  vizMode: VizMode;
  invertHorizontal: boolean;
  freqData: Uint8Array;
  waveData: Uint8Array;
  sampleRate: number;
  history: number[][][];
  lineScale?: number;
}

export function renderSpectrumChart({
  ctx,
  W,
  H,
  vizMode,
  invertHorizontal,
  freqData,
  waveData,
  sampleRate,
  history,
  lineScale = 1,
}: ChartDrawOptions): FreqHoverSample[] {
  const bufLen = freqData.length;
  ctx.save();
  drawGridLines(ctx, W, H);

  const freqAtX: FreqHoverSample[] = [];

  if (vizMode === "WAVE") {
    const bins = Math.floor(bufLen * 0.55);
    for (let i = 0; i < bins; i++) {
      const v = freqData[i] / 255;
      const hz = (i / bufLen) * (sampleRate / 2);
      freqAtX.push({ hz, pct: v, band: getFrequencyBand(hz) });
    }
    const wavePoints: [number, number][] = [];
    for (let i = 0; i < bufLen; i++) {
      const x = (i / (bufLen - 1)) * W;
      const y = (waveData[i] / 128 - 1) * (H * 0.42) + H / 2;
      wavePoints.push([x, y]);
    }
    if (invertHorizontal) {
      wavePoints.reverse();
      wavePoints.forEach((p) => {
        p[0] = W - p[0];
      });
      freqAtX.reverse();
    }

    ctx.beginPath();
    wavePoints.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.strokeStyle = SPECTRUM_COLORS.line;
    ctx.lineWidth = 1.6 * lineScale;
    ctx.stroke();

    ctx.beginPath();
    wavePoints.forEach(([x, y], i) => {
      const mirrorY = H - y;
      i === 0 ? ctx.moveTo(x, mirrorY) : ctx.lineTo(x, mirrorY);
    });
    ctx.strokeStyle = "rgba(129, 201, 149, 0.2)";
    ctx.lineWidth = 1 * lineScale;
    ctx.stroke();

    ctx.restore();
    return freqAtX;
  }

  if (vizMode === "BASS") {
    const BANDS = 40;
    const bw = W / BANDS;
    const bars: { x: number; bh: number; bw: number }[] = [];
    for (let i = 0; i < BANDS; i++) {
      const idx = Math.floor((i / BANDS) * (bufLen * 0.15));
      const v = freqData[idx] / 255;
      const bh = v * H * 0.9;
      const x = i * bw;
      const hz = (idx / bufLen) * (sampleRate / 2);
      bars.push({ x, bh, bw });
      freqAtX.push({ hz, pct: v, band: getFrequencyBand(hz) });
    }
    if (invertHorizontal) {
      bars.reverse();
      bars.forEach((bar, i) => {
        bar.x = W - (i + 1) * bw;
      });
      freqAtX.reverse();
    }
    bars.forEach((bar) => {
      const grad = ctx.createLinearGradient(0, H - bar.bh, 0, H);
      grad.addColorStop(0, "rgba(129, 201, 149, 0.8)");
      grad.addColorStop(1, "rgba(52, 168, 83, 0.3)");
      ctx.fillStyle = grad;
      ctx.fillRect(bar.x + 1, H - bar.bh, Math.max(1, bar.bw - 2), bar.bh);
    });
    ctx.restore();
    return freqAtX;
  }

  if (vizMode === "MAKS") {
    const BANDS = Math.min(bufLen, 200);
    const bw = W / BANDS;
    const bars: { x: number; bh: number; bw: number; hue: number }[] = [];
    for (let i = 0; i < BANDS; i++) {
      const v = freqData[i] / 255;
      const bh = v * H * 0.92;
      const x = i * bw + 0.5;
      const hz = (i / bufLen) * (sampleRate / 2);
      bars.push({ x, bh, bw, hue: 130 + (i / BANDS) * 50 });
      freqAtX.push({ hz, pct: v, band: getFrequencyBand(hz) });
    }
    if (invertHorizontal) {
      bars.reverse();
      bars.forEach((bar, i) => {
        bar.x = W - (i + 1) * bw + 0.5;
      });
      freqAtX.reverse();
    }
    bars.forEach((bar) => {
      ctx.fillStyle = `hsla(${bar.hue}, 60%, 60%, 0.7)`;
      ctx.fillRect(bar.x, H - bar.bh, Math.max(1, bar.bw - 1), bar.bh);
    });
    ctx.restore();
    return freqAtX;
  }

  // FULL or MID smooth curve
  const bins = vizMode === "MID" ? Math.floor(bufLen * 0.08) : Math.floor(bufLen * 0.55);
  const pts: [number, number][] = [];
  for (let i = 0; i < bins; i++) {
    const x = (i / (bins - 1)) * W;
    const v = freqData[i] / 255;
    const y = H - H * 0.08 - v * H * 0.84;
    const hz = (i / bufLen) * (sampleRate / 2);
    pts.push([x, y]);
    freqAtX.push({ hz, pct: v, band: getFrequencyBand(hz) });
  }

  if (invertHorizontal) {
    pts.reverse();
    pts.forEach((p) => {
      p[0] = W - p[0];
    });
    freqAtX.reverse();
  }

  history.push(pts.map((p) => [p[0], p[1]]));
  if (history.length > 5) history.shift();

  const smoothPts: [number, number][] = pts.map((_, i) => {
    let sx = 0;
    let sy = 0;
    for (let h = 0; h < history.length; h++) {
      sx += history[h][i][0];
      sy += history[h][i][1];
    }
    return [sx / history.length, sy / history.length];
  });

  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, SPECTRUM_COLORS.fillTop);
  grad.addColorStop(1, SPECTRUM_COLORS.fillBot);

  ctx.beginPath();
  ctx.moveTo(0, H);
  smoothPts.forEach(([x, y], i) => {
    if (i === 0) ctx.lineTo(x, y);
    else {
      const px = smoothPts[i - 1][0];
      const py = smoothPts[i - 1][1];
      ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
    }
  });
  ctx.lineTo(W, H);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  smoothPts.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x, y);
    else {
      const px = smoothPts[i - 1][0];
      const py = smoothPts[i - 1][1];
      ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
    }
  });
  ctx.strokeStyle = SPECTRUM_COLORS.line;
  ctx.lineWidth = 1.8 * lineScale;
  ctx.stroke();

  const last = smoothPts[smoothPts.length - 1];
  if (last) {
    ctx.beginPath();
    ctx.arc(last[0], last[1], 4.5 * lineScale, 0, Math.PI * 2);
    ctx.fillStyle = SPECTRUM_COLORS.line;
    ctx.fill();
  }

  ctx.restore();
  return freqAtX;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number | [number, number, number, number]
) {
  const [tl, tr, br, bl] = Array.isArray(r) ? r : [r, r, r, r];
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
  ctx.lineTo(x, y + tl);
  ctx.quadraticCurveTo(x, y, x + tl, y);
  ctx.closePath();
}

export interface VideoFrameRenderParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  vizMode: VizMode;
  invertHorizontal: boolean;
  includePlaybackBar: boolean;
  freqData: Uint8Array;
  waveData: Uint8Array;
  sampleRate: number;
  history: number[][][];
  currentTime: number;
  duration: number;
  trackTitle: string;
  volume: number;
  metaDateLabel: string;
  metaTimeLabel: string;
}

/**
 * Renders the ENTIRE IDR to USD Spectrum web interface onto an HD video frame canvas.
 * Pure vector/canvas rendering guarantees zero dropped frames, crisp typography, and exact audio sync.
 */
export function renderWebViewFrame(params: VideoFrameRenderParams) {
  const {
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
    currentTime,
    duration,
    trackTitle,
    volume,
    metaDateLabel,
    metaTimeLabel,
  } = params;

  const stats = computeSpectrumStats(freqData, sampleRate);
  const sans = '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';
  const mono = '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace';

  // Background fill
  ctx.fillStyle = SPECTRUM_COLORS.bgOuter;
  ctx.fillRect(0, 0, width, height);

  // Base layout scaled from 860px design shell cleanly to fill 16:9 frame
  const baseShellW = 860;
  const cardPadX = 26;
  const cardTopPad = 22;
  const baseCardH = 342;
  const baseBarGap = 12;
  const baseBarH = 68;
  const totalBaseH = includePlaybackBar ? baseCardH + baseBarGap + baseBarH : baseCardH;

  // Scale so card sits generously in the HD frame (~84% width)
  const scale = Math.min((width * 0.86) / baseShellW, (height * 0.82) / totalBaseH);
  const offsetX = (width - baseShellW * scale) / 2;
  const offsetY = (height - totalBaseH * scale) / 2;

  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);

  // --- MAIN CARD ---
  drawRoundedRect(ctx, 0, 0, baseShellW, baseCardH, 12);
  ctx.fillStyle = SPECTRUM_COLORS.cardBg;
  ctx.fill();

  // Top-right action buttons (Share icon + Follow pill)
  const shareCx = baseShellW - 24 - 18 - 94;
  const shareCy = 18 + 18;
  ctx.save();
  ctx.strokeStyle = SPECTRUM_COLORS.textSecondary;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(shareCx + 5, shareCy - 5, 2.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(shareCx - 5, shareCy, 2.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(shareCx + 5, shareCy + 5, 2.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(shareCx - 2.7, shareCy + 1.2);
  ctx.lineTo(shareCx + 2.7, shareCy + 3.8);
  ctx.moveTo(shareCx + 2.7, shareCy - 3.8);
  ctx.lineTo(shareCx - 2.7, shareCy - 1.2);
  ctx.stroke();

  // "Ikuti" action button
  drawRoundedRect(ctx, baseShellW - 24 - 78, 21, 78, 30, 15);
  ctx.fillStyle = SPECTRUM_COLORS.bluePillBg;
  ctx.fill();
  ctx.fillStyle = SPECTRUM_COLORS.blueAccent;
  ctx.font = `500 13px ${sans}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("Ikuti", baseShellW - 24 - 39, 36);
  ctx.restore();

  // --- LEFT COLUMN (x: 26, width: 290) ---
  const leftX = cardPadX;
  const leftW = 290;

  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
  ctx.font = `400 13px ${sans}`;
  ctx.fillText("1 Dolar Amerika Serikat sama dengan", leftX, cardTopPad);

  // Big value (2 lines max cleanly)
  ctx.fillStyle = SPECTRUM_COLORS.textPrimary;
  ctx.font = `500 29px ${sans}`;
  ctx.fillText(stats.rateFormatted, leftX, cardTopPad + 22);
  ctx.font = `400 26px ${sans}`;
  ctx.fillText("Rupiah Indonesia", leftX, cardTopPad + 56);

  // Meta line
  ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
  ctx.font = `400 12px ${sans}`;
  const metaText = `${metaDateLabel} · ${metaTimeLabel} UTC · Dari Morningstar · Penafian`;
  ctx.fillText(metaText, leftX, cardTopPad + 98);

  // Converter Input Row 1
  const inputY1 = cardTopPad + 134;
  const rowH = 44;
  drawRoundedRect(ctx, leftX, inputY1, leftW, rowH, 4);
  ctx.fillStyle = SPECTRUM_COLORS.cardBg;
  ctx.fill();
  ctx.strokeStyle = SPECTRUM_COLORS.inputBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(leftX + 96, inputY1);
  ctx.lineTo(leftX + 96, inputY1 + rowH);
  ctx.stroke();

  ctx.fillStyle = SPECTRUM_COLORS.textPrimary;
  ctx.font = `400 14px ${mono}`;
  ctx.textBaseline = "middle";
  ctx.fillText("1", leftX + 12, inputY1 + rowH / 2);

  ctx.font = `400 13.5px ${sans}`;
  ctx.fillText("Dollar Amerika Serikat", leftX + 106, inputY1 + rowH / 2);
  ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
  ctx.textAlign = "right";
  ctx.fillText("▾", leftX + leftW - 10, inputY1 + rowH / 2);

  // Converter Input Row 2
  const inputY2 = inputY1 + rowH + 10;
  ctx.textAlign = "left";
  drawRoundedRect(ctx, leftX, inputY2, leftW, rowH, 4);
  ctx.fillStyle = SPECTRUM_COLORS.cardBg;
  ctx.fill();
  ctx.strokeStyle = SPECTRUM_COLORS.inputBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(leftX + 96, inputY2);
  ctx.lineTo(leftX + 96, inputY2 + rowH);
  ctx.stroke();

  ctx.fillStyle = SPECTRUM_COLORS.textPrimary;
  ctx.font = `400 13px ${mono}`;
  ctx.fillText(stats.rateFormatted, leftX + 10, inputY2 + rowH / 2);

  ctx.font = `400 13.5px ${sans}`;
  ctx.fillText("Rupiah Indonesia", leftX + 106, inputY2 + rowH / 2);
  ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
  ctx.textAlign = "right";
  ctx.fillText("▾", leftX + leftW - 10, inputY2 + rowH / 2);

  // --- RIGHT COLUMN (x: 346, width: 488) ---
  const rightX = leftX + leftW + 30;
  const rightW = baseShellW - rightX - cardPadX;
  const tabsY = cardTopPad + 38;
  const modes: VizMode[] = ["BASS", "MID", "FULL", "WAVE", "MAKS"];

  let tabCursorX = rightX;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const mode of modes) {
    const tabW = 58;
    const tabH = 26;
    const isActive = mode === vizMode;
    if (isActive) {
      drawRoundedRect(ctx, tabCursorX, tabsY, tabW, tabH, 13);
      ctx.fillStyle = SPECTRUM_COLORS.bluePillBg;
      ctx.fill();
    }
    ctx.fillStyle = isActive ? SPECTRUM_COLORS.blueAccent : SPECTRUM_COLORS.textSecondary;
    ctx.font = `500 12px ${sans}`;
    ctx.fillText(mode, tabCursorX + tabW / 2, tabsY + tabH / 2);
    tabCursorX += tabW + 6;
  }

  // Chart Box
  const chartBoxX = rightX;
  const chartBoxY = tabsY + 40;
  const chartBoxW = rightW;
  const chartBoxH = 180;
  const canvasX = chartBoxX + 11;
  const canvasY = chartBoxY;
  const canvasW = chartBoxW - 62;
  const canvasH = chartBoxH - 20;

  // Render live spectrum chart into chart area
  ctx.save();
  ctx.translate(canvasX, canvasY);
  ctx.beginPath();
  ctx.rect(0, 0, canvasW, canvasH);
  ctx.clip();
  renderSpectrumChart({
    ctx,
    W: canvasW,
    H: canvasH,
    vizMode,
    invertHorizontal,
    freqData,
    waveData,
    sampleRate,
    history,
    lineScale: 1,
  });
  ctx.restore();

  // Y-Axis labels (right side)
  const yLabels = [
    stats.yMax,
    Math.round(stats.yMax * 0.75),
    Math.round(stats.yMax * 0.5),
    Math.round(stats.yMax * 0.25),
    0,
  ];
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
  ctx.font = `400 11px ${mono}`;
  yLabels.forEach((val, idx) => {
    const ly = canvasY + (idx / 4) * (canvasH - 8) + 4;
    ctx.fillText(String(val), chartBoxX + chartBoxW, ly);
  });

  // Top-right live overlay inside chart
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillStyle = SPECTRUM_COLORS.textPrimary;
  ctx.font = `500 12px ${mono}`;
  ctx.fillText(stats.rateFormatted, chartBoxX + chartBoxW - 52, chartBoxY);
  ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
  ctx.font = `400 11px ${sans}`;
  const subLabel = trackTitle ? trackTitle.slice(0, 28) : "Rupiah Indonesia";
  ctx.fillText(subLabel, chartBoxX + chartBoxW - 52, chartBoxY + 16);

  // X-Axis labels
  const xLabels = invertHorizontal
    ? ["20k", "10k", "5k", "0 Hz"]
    : ["0 Hz", "5k", "10k", "20k"];
  ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
  ctx.font = `400 11px ${mono}`;
  ctx.textBaseline = "bottom";
  xLabels.forEach((lbl, idx) => {
    ctx.textAlign = idx === 0 ? "left" : idx === xLabels.length - 1 ? "right" : "center";
    const lx = chartBoxX + (idx / (xLabels.length - 1)) * (chartBoxW - 62);
    ctx.fillText(lbl, lx, chartBoxY + chartBoxH);
  });

  // --- BOTTOM FOOTER LINK ---
  const footerY = 294;
  ctx.beginPath();
  ctx.moveTo(0, footerY);
  ctx.lineTo(baseShellW, footerY);
  ctx.strokeStyle = SPECTRUM_COLORS.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = SPECTRUM_COLORS.textPrimary;
  ctx.font = `500 14px ${sans}`;
  ctx.fillText("Selengkapnya tentang USD/IDR   ›", baseShellW / 2, footerY + (baseCardH - footerY) / 2);

  // --- PLAYBACK BAR ---
  if (includePlaybackBar) {
    const barY = baseCardH + baseBarGap;
    drawRoundedRect(ctx, 0, barY, baseShellW, baseBarH, 12);
    ctx.fillStyle = SPECTRUM_COLORS.cardBg;
    ctx.fill();

    // Hamburger menu icon
    const menuX = 20;
    const menuCy = barY + baseBarH / 2;
    ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
    ctx.fillRect(menuX + 8, menuCy - 6, 18, 2);
    ctx.fillRect(menuX + 8, menuCy - 1, 18, 2);
    ctx.fillRect(menuX + 8, menuCy + 4, 18, 2);

    // Play/Pause circular button (showing pause bars since playing in video)
    const playCx = 86;
    const playCy = menuCy;
    ctx.beginPath();
    ctx.arc(playCx, playCy, 20, 0, Math.PI * 2);
    ctx.fillStyle = SPECTRUM_COLORS.bluePillBg;
    ctx.fill();
    ctx.fillStyle = SPECTRUM_COLORS.blueAccent;
    ctx.fillRect(playCx - 5, playCy - 6, 3.5, 12);
    ctx.fillRect(playCx + 1.5, playCy - 6, 3.5, 12);

    // Progress bar + timestamps
    const progX = 122;
    const progW = baseShellW - 122 - 130;
    const trackY = playCy - 7;
    drawRoundedRect(ctx, progX, trackY, progW, 3.5, 2);
    ctx.fillStyle = SPECTRUM_COLORS.border;
    ctx.fill();

    const pct = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
    if (pct > 0) {
      drawRoundedRect(ctx, progX, trackY, Math.max(4, progW * pct), 3.5, 2);
      ctx.fillStyle = SPECTRUM_COLORS.line;
      ctx.fill();
    }

    ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
    ctx.font = `400 11px ${mono}`;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.fillText(formatTimeMMSS(currentTime), progX, trackY + 8);
    ctx.textAlign = "right";
    ctx.fillText(formatTimeMMSS(duration), progX + progW, trackY + 8);

    // Volume slider
    const volX = baseShellW - 112;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `400 12px ${sans}`;
    ctx.fillText("Vol", volX, playCy);

    const sliderX = volX + 26;
    const sliderW = 66;
    drawRoundedRect(ctx, sliderX, playCy - 1.5, sliderW, 3, 2);
    ctx.fillStyle = SPECTRUM_COLORS.border;
    ctx.fill();
    const thumbX = sliderX + sliderW * Math.max(0, Math.min(1, volume));
    ctx.beginPath();
    ctx.arc(thumbX, playCy, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = SPECTRUM_COLORS.textSecondary;
    ctx.fill();
  }

  ctx.restore();
}
