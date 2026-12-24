import "./style.css";
import {
  ChickenSimulation,
  MAX_DIMENSION,
  MAX_PIXELS,
  MIN_DIMENSION,
  OPS_PER_FRAME_DEFAULT,
  OPS_PER_FRAME_MAX,
  isRuleCharacter,
  isValidDimension,
  sanitizeRuleString,
  type RuleCharacter,
  type TrailRecorder,
} from "./chicken";
import { TrailOverlay } from "./trail";
import {
  clampOffset,
  clampZoomFactor,
  configsEqual,
  buildShareUrl,
  normalizeTrailColor,
  parseConfigFromSearch,
  roundParamNumber,
  type AppConfig,
} from "./urlState";

const DEFAULT_SETTINGS_MESSAGE =
  "L/R turn 1/4; U turns 180°; 0 goes straight; \\ turns 1/8 left, / turns 1/8 right. Any change restarts the canvas.";
const EMPTY_RULES_MESSAGE = "Enter at least one rule step using L, R, U, 0, / or \\.";
const PIXEL_BUDGET_MESSAGE = `WIDTH × HEIGHT can be at most ${MAX_PIXELS.toLocaleString("en-US")} pixels.`;
const FPS_SMOOTHING = 0.99;
// Cap trail samples per frame; large ops/frame values are evenly subsampled.
const MAX_TRAIL_POINTS = 8192;
const TRAIL_FADE_MAX_MS = 1000;
// Ignore duplicate or near-simultaneous animation frames; otherwise a tiny
// positive delta (which some browsers emit around page start-up) would produce
// an absurd FPS spike that the 0.99 smoothing then remembers for a long time.
const MIN_FPS_SAMPLE_MS = 1;

type FieldName = "rules" | "width" | "height";
type MessageTone = "hint" | "error";

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing required element #${id}`);
  }
  return element as T;
}

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const app = requireElement<HTMLDivElement>("app");
const topbar = requireElement<HTMLElement>("topbar");
const controlDeck = requireElement<HTMLElement>("control-deck");
const tagline = requireElement<HTMLParagraphElement>("tagline");
const stage = requireElement<HTMLElement>("stage");
const canvasShell = requireElement<HTMLDivElement>("canvas-shell");
const canvas = requireElement<HTMLCanvasElement>("canvas");
const trailCanvas = requireElement<HTMLCanvasElement>("trail-canvas");
const pausedBadge = requireElement<HTMLDivElement>("paused-badge");

const settingsForm = requireElement<HTMLFormElement>("settings-form");
const settingsMessage = requireElement<HTMLParagraphElement>("settings-message");
const rulesInput = requireElement<HTMLInputElement>("rules-input");
const widthInput = requireElement<HTMLInputElement>("width-input");
const heightInput = requireElement<HTMLInputElement>("height-input");
const trailColorInput = requireElement<HTMLInputElement>("trail-color-input");
const trailFadeSlider = requireElement<HTMLInputElement>("trail-fade-slider");
const trailFadeInput = requireElement<HTMLInputElement>("trail-fade-input");
const trailExponentialInput = requireElement<HTMLInputElement>(
  "trail-exponential-input",
);
const dimensions = requireElement<HTMLDivElement>("dimensions");
const resolutionPicker = requireElement<HTMLDivElement>("resolution-picker");
const resolutionOptions = Array.from(
  resolutionPicker.querySelectorAll<HTMLButtonElement>(".resolution-option"),
);

const pauseButton = requireElement<HTMLButtonElement>("pause-button");
const pauseLabel = requireElement<HTMLSpanElement>("pause-label");
const resetButton = requireElement<HTMLButtonElement>("reset-button");
const slowerButton = requireElement<HTMLButtonElement>("slower-button");
const fasterButton = requireElement<HTMLButtonElement>("faster-button");
const fullscreenButton = requireElement<HTMLButtonElement>("fullscreen-button");

const canvasCaption = requireElement<HTMLDivElement>("canvas-caption");
const shareButton = requireElement<HTMLButtonElement>("share-button");
const sharePopup = requireElement<HTMLDivElement>("share-popup");
const shareUrlInput = requireElement<HTMLInputElement>("share-url-input");
const copyUrlButton = requireElement<HTMLButtonElement>("copy-url-button");
const shareFullscreenCheckbox = requireElement<HTMLInputElement>(
  "share-fullscreen-checkbox",
);
const fullscreenPrompt = requireElement<HTMLDivElement>("fullscreen-prompt");
const fullscreenPromptOk = requireElement<HTMLButtonElement>(
  "fullscreen-prompt-ok",
);
const fullscreenPromptCancel = requireElement<HTMLButtonElement>(
  "fullscreen-prompt-cancel",
);

const statusLabel = requireElement<HTMLSpanElement>("status-label");
const fpsLabel = requireElement<HTMLSpanElement>("fps-label");
const opsPerSecLabel = requireElement<HTMLSpanElement>("ops-per-sec-label");
const opsLabel = requireElement<HTMLSpanElement>("ops-label");

const fieldInputs: Record<FieldName, HTMLInputElement> = {
  rules: rulesInput,
  width: widthInput,
  height: heightInput,
};

function getCanvasContext(): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (ctx === null) {
    throw new Error("This browser does not support the 2D canvas API.");
  }
  return ctx;
}

const context = getCanvasContext();
context.imageSmoothingEnabled = false;
const trailOverlay = new TrailOverlay(trailCanvas);
const trailRecorder: TrailRecorder = {
  positions: new Float32Array(MAX_TRAIL_POINTS * 2),
  maxPoints: MAX_TRAIL_POINTS,
  count: 0,
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let config: AppConfig = parseConfigFromSearch(window.location.search);
let simulation = new ChickenSimulation(
  config.width,
  config.height,
  config.rules,
  OPS_PER_FRAME_DEFAULT,
);
let imageData = createImageData(simulation);

let paused = false;
let needsRender = true;
let trailFadeMs = config.trailFadeMs;
let viewportLayoutFrame: number | null = null;
let urlUpdateFrame: number | null = null;
let scrollSyncSuppressed = false;
let scrollSyncTimer: number | null = null;
let copyFeedbackTimer: number | null = null;
let invalidField: FieldName | null = null;
let lastDimensionInput: HTMLInputElement = widthInput;
let suppressPickerOpen = false;

// Mirrors the FPS smoothing in chicken.c.
let kfps = 0.0;
let lastTime = -1;
let lastFpsText = "";
let lastOpsPerSecText = "";
let lastOpsText = "";

// ---------------------------------------------------------------------------
// Canvas
// ---------------------------------------------------------------------------

/**
 * Wrap the simulation's pixel buffer in ImageData without copying: both the
 * simulation and the canvas then share the same bytes, just like the C code
 * writes directly into the pixels uploaded to its SDL texture.
 */
function createImageData(sim: ChickenSimulation): ImageData {
  const pixelBytes = new Uint8ClampedArray(
    sim.pixels.buffer as ArrayBuffer,
    sim.pixels.byteOffset,
    sim.pixels.byteLength,
  );
  return new ImageData(pixelBytes, sim.WIDTH, sim.HEIGHT);
}

function renderFrame(): void {
  if (!needsRender) return;
  context.putImageData(imageData, 0, 0);
  needsRender = false;
}

/**
 * Viewport dimensions fullscreen would use. While fullscreen is active this is
 * the live viewport; otherwise the screen is the fullscreen target.
 */
function getFullscreenViewportSize(): { width: number; height: number } {
  if (document.fullscreenElement === canvasShell) {
    return { width: window.innerWidth, height: window.innerHeight };
  }
  return {
    width: Math.max(1, window.screen.width || window.innerWidth),
    height: Math.max(1, window.screen.height || window.innerHeight),
  };
}

/** View centre in simulation pixel coordinates (canvas centre + zx/zy). */
function getViewCenter(): { x: number; y: number } {
  return {
    x: simulation.WIDTH / 2 + config.zoomX,
    y: simulation.HEIGHT / 2 + config.zoomY,
  };
}

/** Screen point that represents the centre of the current viewport. */
function getViewAnchorCenter(): { x: number; y: number } {
  if (document.fullscreenElement === canvasShell) {
    return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  }
  const rect = stage.getBoundingClientRect();
  return {
    x: rect.left + stage.clientLeft + stage.clientWidth / 2,
    y: rect.top + stage.clientTop + stage.clientHeight / 2,
  };
}

/** Scale (CSS pixels per simulation pixel) at zoom factor 1. */
function getBaseScale(): number {
  const viewport = getFullscreenViewportSize();
  return Math.min(
    viewport.width / simulation.WIDTH,
    viewport.height / simulation.HEIGHT,
  );
}

/** Update grab cursors on whichever container can currently be panned. */
function refreshPanState(): void {
  const fullscreen = document.fullscreenElement === canvasShell;
  const stagePannable =
    stage.scrollWidth > stage.clientWidth + 1 ||
    stage.scrollHeight > stage.clientHeight + 1;
  stage.classList.toggle("is-pannable", !fullscreen && stagePannable);
  canvasShell.classList.toggle("is-pannable", fullscreen);
}

/**
 * Align the windowed stage scroll so the desired simulation-space view centre
 * sits at the centre of the visible stage viewport.
 */
function positionWindowedView(centerX: number, centerY: number): void {
  const rect = canvasShell.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const anchor = getViewAnchorCenter();
  const currentSimX =
    ((anchor.x - rect.left) / rect.width) * simulation.WIDTH;
  const currentSimY =
    ((anchor.y - rect.top) / rect.height) * simulation.HEIGHT;
  const deltaX =
    ((centerX - currentSimX) / simulation.WIDTH) * rect.width;
  const deltaY =
    ((centerY - currentSimY) / simulation.HEIGHT) * rect.height;
  const adjustX = Math.abs(deltaX) > 0.01;
  const adjustY = Math.abs(deltaY) > 0.01;
  if (!adjustX && !adjustY) return;
  deferStageScrollSync();
  if (adjustX) stage.scrollLeft += deltaX;
  if (adjustY) stage.scrollTop += deltaY;
}

/**
 * Ignore scroll events caused by programmatic layout/centering (which can
 * arrive after fullscreen transitions) and resync once the layout settles.
 */
function deferStageScrollSync(): void {
  scrollSyncSuppressed = true;
  if (scrollSyncTimer !== null) window.clearTimeout(scrollSyncTimer);
  scrollSyncTimer = window.setTimeout(() => {
    scrollSyncTimer = null;
    scrollSyncSuppressed = false;
    if (document.fullscreenElement !== canvasShell) {
      handleStageScroll();
    }
  }, 100);
}

/**
 * Position the canvas at the current zoom factor and view offset. Windowed
 * mode uses the same effective scale as fullscreen (for matching DPI) inside a
 * scrollable stage; fullscreen positions both the canvas and trail overlay via
 * CSS variables so the pointer-anchored zoom math stays exact.
 */
function layoutCanvas(): void {
  const fullscreen = document.fullscreenElement === canvasShell;
  const scale = getBaseScale() * config.zoomFactor;
  const displayWidth = Math.max(1, simulation.WIDTH * scale);
  const displayHeight = Math.max(1, simulation.HEIGHT * scale);
  const center = getViewCenter();

  canvasShell.style.width = `${displayWidth}px`;
  canvasShell.style.height = `${displayHeight}px`;

  if (fullscreen) {
    const left = window.innerWidth / 2 - center.x * scale;
    const top = window.innerHeight / 2 - center.y * scale;
    canvasShell.style.setProperty("--canvas-left", `${left}px`);
    canvasShell.style.setProperty("--canvas-top", `${top}px`);
    canvasShell.style.setProperty("--canvas-width", `${displayWidth}px`);
    canvasShell.style.setProperty("--canvas-height", `${displayHeight}px`);
  } else {
    positionWindowedView(center.x, center.y);
  }
  refreshPanState();
}

function handleViewportChange(): void {
  layoutCanvas();
}

/**
 * Defer ResizeObserver-driven layout to the next animation frame so changing
 * the canvas size cannot trigger a ResizeObserver loop notification.
 */
function scheduleViewportChange(): void {
  if (viewportLayoutFrame !== null) return;
  viewportLayoutFrame = requestAnimationFrame(() => {
    viewportLayoutFrame = null;
    handleViewportChange();
  });
}

/** Keep zoom offsets in sync when the user scrolls/scrolls-drags the stage. */
function handleStageScroll(): void {
  if (scrollSyncSuppressed) return;
  if (document.fullscreenElement === canvasShell) return;
  const rect = canvasShell.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const anchor = getViewAnchorCenter();
  const centerX =
    ((anchor.x - rect.left) / rect.width) * simulation.WIDTH;
  const centerY =
    ((anchor.y - rect.top) / rect.height) * simulation.HEIGHT;
  const nextX = clampOffset(
    roundParamNumber(centerX - simulation.WIDTH / 2),
    simulation.WIDTH / 2,
  );
  const nextY = clampOffset(
    roundParamNumber(centerY - simulation.HEIGHT / 2),
    simulation.HEIGHT / 2,
  );
  // Ignore sub-pixel scroll rounding (e.g., the initial centring scroll) so it
  // does not pollute the shared URL with a tiny zx/zy value.
  const scale = getBaseScale() * config.zoomFactor;
  const tolerance = scale > 0 ? 1 / scale : 1;
  if (
    Math.abs(nextX - config.zoomX) > tolerance ||
    Math.abs(nextY - config.zoomY) > tolerance
  ) {
    config.zoomX = nextX;
    config.zoomY = nextY;
    scheduleUrlUpdate();
  }
}

/** Apply a new zoom factor and view centre (in simulation pixels). */
function applyViewState(
  zoomFactor: number,
  centerX: number,
  centerY: number,
  immediateUrl: boolean,
): void {
  const nextZoom = roundParamNumber(clampZoomFactor(zoomFactor));
  const nextX = clampOffset(
    roundParamNumber(centerX - simulation.WIDTH / 2),
    simulation.WIDTH / 2,
  );
  const nextY = clampOffset(
    roundParamNumber(centerY - simulation.HEIGHT / 2),
    simulation.HEIGHT / 2,
  );
  if (
    nextZoom === config.zoomFactor &&
    nextX === config.zoomX &&
    nextY === config.zoomY
  ) {
    return;
  }
  config.zoomFactor = nextZoom;
  config.zoomX = nextX;
  config.zoomY = nextY;
  layoutCanvas();
  if (immediateUrl) updateUrl();
  else scheduleUrlUpdate();
}

/** Convert client coordinates to simulation coordinates. */
function clientToSimulationPoint(
  clientX: number,
  clientY: number,
  clampToCanvas: boolean,
): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: simulation.WIDTH / 2, y: simulation.HEIGHT / 2 };
  }
  let x = ((clientX - rect.left) / rect.width) * simulation.WIDTH;
  let y = ((clientY - rect.top) / rect.height) * simulation.HEIGHT;
  if (clampToCanvas) {
    x = Math.min(simulation.WIDTH, Math.max(0, x));
    y = Math.min(simulation.HEIGHT, Math.max(0, y));
  }
  return { x, y };
}

/**
 * Zoom while keeping the simulation point under (clientX, clientY) fixed at
 * that same screen location.
 */
function zoomAtViewportPoint(
  nextZoomFactor: number,
  clientX: number,
  clientY: number,
  immediateUrl: boolean,
): void {
  const nextZoom = clampZoomFactor(roundParamNumber(nextZoomFactor));
  if (nextZoom === config.zoomFactor) return;
  const baseScale = getBaseScale();
  const newScale = baseScale * nextZoom;
  const anchor = getViewAnchorCenter();
  const simPoint = clientToSimulationPoint(clientX, clientY, true);
  const centerX = simPoint.x + (anchor.x - clientX) / newScale;
  const centerY = simPoint.y + (anchor.y - clientY) / newScale;
  applyViewState(nextZoom, centerX, centerY, immediateUrl);
}

function handleWheel(event: WheelEvent): void {
  if (document.fullscreenElement !== canvasShell) return;
  event.preventDefault();
  let deltaY = event.deltaY;
  if (event.deltaMode === 1) deltaY *= 16;
  else if (event.deltaMode === 2) deltaY *= window.innerHeight;
  if (deltaY === 0) return;
  const factor = Math.exp(-deltaY * 0.0015);
  zoomAtViewportPoint(
    config.zoomFactor * factor,
    event.clientX,
    event.clientY,
    true,
  );
}

function bindSimulationToCanvas(): void {
  canvas.width = simulation.WIDTH;
  canvas.height = simulation.HEIGHT;
  // Resizing the backing store resets 2D context state; keep smoothing off.
  context.imageSmoothingEnabled = false;
  imageData = createImageData(simulation);
  canvas.setAttribute(
    "aria-label",
    `Langton's Ant simulation on a ${simulation.WIDTH} by ${simulation.HEIGHT} pixel canvas with rule string ${simulation.chrulestring}.`,
  );

  needsRender = true;
  layoutCanvas();
  renderFrame(); // Draw the reset state immediately, even while paused.
  trailOverlay.resize(simulation.WIDTH, simulation.HEIGHT);
  resetTrailOverlay();
}

// ---------------------------------------------------------------------------
// Settings inputs and URL state
// ---------------------------------------------------------------------------

function setSettingsMessage(text: string, tone: MessageTone): void {
  if (settingsMessage.textContent !== text) {
    settingsMessage.textContent = text;
  }
  if (settingsMessage.dataset.tone !== tone) {
    settingsMessage.dataset.tone = tone;
  }
}

function clearFieldError(): void {
  invalidField = null;
  rulesInput.removeAttribute("aria-invalid");
  widthInput.removeAttribute("aria-invalid");
  heightInput.removeAttribute("aria-invalid");
  setSettingsMessage(DEFAULT_SETTINGS_MESSAGE, "hint");
}

function markFieldInvalid(field: FieldName, message: string): void {
  invalidField = field;
  for (const name of ["rules", "width", "height"] as const) {
    if (name === field) {
      fieldInputs[name].setAttribute("aria-invalid", "true");
    } else {
      fieldInputs[name].removeAttribute("aria-invalid");
    }
  }
  setSettingsMessage(message, "error");
}

function writeShareControlsFromConfig(): void {
  shareFullscreenCheckbox.checked = config.fullscreenMode;
}

function writeInputsFromConfig(): void {
  rulesInput.value = config.rules;
  widthInput.value = String(config.width);
  heightInput.value = String(config.height);
  writeTrailControlsFromConfig();
  writeShareControlsFromConfig();
}

function refreshShareUrlInput(): void {
  shareUrlInput.value = window.location.href;
}

function updateUrl(): void {
  const nextUrl = buildShareUrl(window.location.href, config);
  if (nextUrl.href !== window.location.href) {
    try {
      window.history.replaceState(null, "", nextUrl.href);
    } catch {
      // Some browsers rate-limit history updates; the simulation still works.
    }
  }
  refreshShareUrlInput();
}

function scheduleUrlUpdate(): void {
  if (urlUpdateFrame !== null) return;
  urlUpdateFrame = requestAnimationFrame(() => {
    urlUpdateFrame = null;
    updateUrl();
  });
}

// ---------------------------------------------------------------------------
// Share popup and fullscreen prompt
// ---------------------------------------------------------------------------

function openSharePopup(): void {
  refreshShareUrlInput();
  sharePopup.hidden = false;
  shareButton.setAttribute("aria-expanded", "true");
}

function closeSharePopup(): void {
  if (sharePopup.hidden) return;
  sharePopup.hidden = true;
  shareButton.setAttribute("aria-expanded", "false");
}

function toggleSharePopup(): void {
  if (sharePopup.hidden) openSharePopup();
  else closeSharePopup();
}

async function handleCopyUrl(): Promise<void> {
  refreshShareUrlInput();
  const url = shareUrlInput.value;
  let copied = false;
  try {
    if (
      navigator.clipboard !== undefined &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(url);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied) {
    shareUrlInput.focus({ preventScroll: true });
    shareUrlInput.select();
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
  }
  if (!copied) return;
  copyUrlButton.classList.add("is-copied");
  copyUrlButton.setAttribute("aria-label", "Copied");
  copyUrlButton.title = "Copied!";
  if (copyFeedbackTimer !== null) window.clearTimeout(copyFeedbackTimer);
  copyFeedbackTimer = window.setTimeout(() => {
    copyFeedbackTimer = null;
    copyUrlButton.classList.remove("is-copied");
    copyUrlButton.setAttribute("aria-label", "Copy URL");
    copyUrlButton.title = "Copy URL";
  }, 1500);
}

function handleShareFullscreenChange(): void {
  config.fullscreenMode = shareFullscreenCheckbox.checked;
  updateUrl();
}

function showFullscreenPrompt(): void {
  fullscreenPrompt.hidden = false;
  fullscreenPromptOk.focus({ preventScroll: true });
}

function hideFullscreenPrompt(): void {
  if (fullscreenPrompt.hidden) return;
  fullscreenPrompt.hidden = true;
}

async function requestFullscreenFromOption(): Promise<void> {
  if (document.fullscreenElement === canvasShell) {
    hideFullscreenPrompt();
    return;
  }
  if (typeof canvasShell.requestFullscreen !== "function") {
    showFullscreenPrompt();
    return;
  }
  try {
    await canvasShell.requestFullscreen();
    hideFullscreenPrompt();
  } catch {
    showFullscreenPrompt();
  }
}

function attemptFullscreenFromOption(): void {
  if (document.fullscreenElement !== null) return;
  void requestFullscreenFromOption();
}

function updatePageMetadata(): void {
  document.title = `Langton's Ant — ${config.rules} · ${config.width}×${config.height}`;
  tagline.textContent = `${config.rules.length}-state eight-way bitmap turmite`;
  updateResolutionOptionSelection();
}

/**
 * Apply a validated configuration. The simulation is recreated from scratch,
 * which resets the pixels, the chicken's position/direction and its step count,
 * then the URL is updated so the new state can be shared.
 */
function rebuildSimulation(nextConfig: AppConfig): void {
  const sizeChanged =
    nextConfig.width !== config.width || nextConfig.height !== config.height;
  config = sizeChanged ? { ...nextConfig, zoomX: 0, zoomY: 0 } : nextConfig;
  simulation = new ChickenSimulation(
    config.width,
    config.height,
    config.rules,
    simulation.OPS_PER_FRAME,
  );

  clearFieldError();
  bindSimulationToCanvas();
  updateSpeedDisplay();
  updatePageMetadata();
  updateUrl();
}

/** Count how many characters survive sanitising before a raw caret position. */
function countAcceptedRuleCharsBefore(raw: string, rawPosition: number): number {
  const upper = raw.toUpperCase();
  const limit = Math.min(Math.max(0, rawPosition), raw.length);
  let accepted = 0;

  for (let i = 0; i < limit; i++) {
    if (isRuleCharacter(upper.charAt(i))) accepted++;
  }

  return accepted;
}

function commitRulesValue(value: string): void {
  if (value.length === 0) {
    markFieldInvalid("rules", EMPTY_RULES_MESSAGE);
    return;
  }

  if (invalidField !== null) clearFieldError();

  if (value !== config.rules) {
    rebuildSimulation({ ...config, rules: value });
  }
}

/**
 * Called for every edit of the rule box (typing, paste, drag-drop, ...).
 * Lowercase is uppercased, anything except L, R, U, 0, / and \ is ignored, extra
 * steps past the 12-colour palette limit are dropped, and the caret is mapped
 * over the characters that were removed.
 */
function handleRulesInput(): void {
  const raw = rulesInput.value;
  const sanitized = sanitizeRuleString(raw);

  if (raw !== sanitized) {
    const rawStart = rulesInput.selectionStart ?? raw.length;
    const rawEnd = rulesInput.selectionEnd ?? raw.length;
    const start = Math.min(
      countAcceptedRuleCharsBefore(raw, rawStart),
      sanitized.length,
    );
    const end = Math.min(
      countAcceptedRuleCharsBefore(raw, rawEnd),
      sanitized.length,
    );

    rulesInput.value = sanitized;
    if (document.activeElement === rulesInput) {
      rulesInput.setSelectionRange(start, end);
    }
  }

  commitRulesValue(sanitized);
}

function parseDimensionInput(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return isValidDimension(value) ? value : null;
}

function dimensionErrorMessage(label: "WIDTH" | "HEIGHT"): string {
  return `${label} must be a whole number from ${MIN_DIMENSION} to ${MAX_DIMENSION}.`;
}

function handleDimensionInput(field: "width" | "height"): void {
  const input = field === "width" ? widthInput : heightInput;
  const label = field === "width" ? "WIDTH" : "HEIGHT";
  const value = parseDimensionInput(input.value);

  if (value === null) {
    markFieldInvalid(field, dimensionErrorMessage(label));
    return;
  }

  const nextConfig: AppConfig = { ...config, [field]: value };
  if (nextConfig.width * nextConfig.height > MAX_PIXELS) {
    markFieldInvalid(field, PIXEL_BUDGET_MESSAGE);
    return;
  }

  if (invalidField !== null) clearFieldError();

  if (value !== config[field]) {
    rebuildSimulation(nextConfig);
  }
}

/**
 * On blur, canonicalise valid values (for example "0640" → "640") and discard
 * invalid drafts so the field always agrees with the simulation and URL again.
 */
function handleInputBlur(field: FieldName): void {
  if (invalidField === field) {
    clearFieldError();
  }

  if (field === "rules") {
    rulesInput.value = config.rules;
  } else if (field === "width") {
    widthInput.value = String(config.width);
  } else {
    heightInput.value = String(config.height);
  }
}

function handlePopState(): void {
  const previousFullscreenMode = config.fullscreenMode;
  const nextConfig = parseConfigFromSearch(window.location.search);
  if (!configsEqual(nextConfig, config)) {
    const simulationChanged =
      nextConfig.rules !== config.rules ||
      nextConfig.width !== config.width ||
      nextConfig.height !== config.height;
    if (simulationChanged) {
      rebuildSimulation(nextConfig);
    } else {
      config = nextConfig;
      writeTrailControlsFromConfig();
      writeShareControlsFromConfig();
      layoutCanvas();
    }
  }

  clearFieldError();
  writeInputsFromConfig();
  updatePageMetadata();
  updateUrl();
  if (config.fullscreenMode && !previousFullscreenMode) {
    attemptFullscreenFromOption();
  }
}

// ---------------------------------------------------------------------------
// Common-resolution picker (shown above WIDTH/HEIGHT while they are focused)
// ---------------------------------------------------------------------------

function updateResolutionOptionSelection(): void {
  if (resolutionOptions.length === 0) return;
  for (const option of resolutionOptions) {
    const isCurrent =
      Number(option.dataset.width) === config.width &&
      Number(option.dataset.height) === config.height;
    option.classList.toggle("is-current", isCurrent);
    if (isCurrent) {
      option.setAttribute("aria-current", "true");
    } else {
      option.removeAttribute("aria-current");
    }
  }
}

function openResolutionPicker(): void {
  closeSharePopup();
  updateResolutionOptionSelection();
  resolutionPicker.hidden = false;
  controlDeck.classList.add("is-picker-open");
  widthInput.setAttribute("aria-expanded", "true");
  heightInput.setAttribute("aria-expanded", "true");
}

function closeResolutionPicker(): void {
  if (resolutionPicker.hidden) return;
  resolutionPicker.hidden = true;
  controlDeck.classList.remove("is-picker-open");
  widthInput.setAttribute("aria-expanded", "false");
  heightInput.setAttribute("aria-expanded", "false");
}

function focusDimensionInput(input: HTMLInputElement): void {
  suppressPickerOpen = true;
  input.focus({ preventScroll: true });
  suppressPickerOpen = false;
}

function handleDimensionFocus(input: HTMLInputElement): void {
  lastDimensionInput = input;
  if (!suppressPickerOpen) openResolutionPicker();
}

function applyResolution(width: number, height: number): void {
  widthInput.value = String(width);
  heightInput.value = String(height);
  closeResolutionPicker();

  const nextConfig: AppConfig = { ...config, width, height };
  if (!configsEqual(nextConfig, config)) {
    rebuildSimulation(nextConfig);
  } else {
    if (invalidField !== null) clearFieldError();
    updateResolutionOptionSelection();
  }
}

// ---------------------------------------------------------------------------
// Playback and speed controls
// ---------------------------------------------------------------------------

function setPaused(nextPaused: boolean): void {
  paused = nextPaused;
  app.dataset.paused = String(paused);
  pausedBadge.hidden = !paused;
  pauseLabel.textContent = paused ? "Resume" : "Pause";
  pauseButton.title = paused ? "Resume (Space)" : "Pause (Space)";
  pauseButton.setAttribute("aria-label", paused ? "Resume simulation" : "Pause simulation");
  statusLabel.textContent = paused ? "Paused" : "Running";
}

function resetTrailOverlay(): void {
  trailRecorder.count = 0;
  trailOverlay.clear();
  // Immediately draw the ant's marker even while paused.
  trailOverlay.render(performance.now(), simulation.chx, simulation.chy);
}

// ---------------------------------------------------------------------------
// Trail colour and fade controls
// ---------------------------------------------------------------------------

function writeTrailControlsFromConfig(): void {
  trailFadeMs = config.trailFadeMs;
  trailColorInput.value = config.trailColor;
  syncTrailFadeControls(trailFadeMs);
  trailExponentialInput.checked = config.trailExponential;
  trailOverlay.setColor(config.trailColor);
  trailOverlay.setFadeMs(config.trailFadeMs);
  trailOverlay.setExponential(config.trailExponential);
}

function setTrailFadeMs(ms: number): void {
  trailFadeMs = ms;
  trailOverlay.setFadeMs(ms);
  if (config.trailFadeMs !== ms) {
    config.trailFadeMs = ms;
    scheduleUrlUpdate();
  }
}

function syncTrailFadeControls(ms: number): void {
  trailFadeSlider.value = String(
    Math.min(TRAIL_FADE_MAX_MS, Math.max(0, ms)),
  );
  trailFadeInput.value = String(ms);
}

function handleTrailColorInput(): void {
  const color = normalizeTrailColor(trailColorInput.value);
  if (color === null) return;
  if (trailColorInput.value !== color) {
    trailColorInput.value = color;
  }
  trailOverlay.setColor(color);
  if (config.trailColor !== color) {
    config.trailColor = color;
    scheduleUrlUpdate();
  }
}

function handleTrailExponentialChange(): void {
  const enabled = trailExponentialInput.checked;
  trailOverlay.setExponential(enabled);
  if (config.trailExponential !== enabled) {
    config.trailExponential = enabled;
    scheduleUrlUpdate();
  }
}

function handleTrailFadeSliderInput(): void {
  const value = Number(trailFadeSlider.value);
  if (!Number.isFinite(value) || value < 0) return;
  trailFadeInput.removeAttribute("aria-invalid");
  trailFadeInput.value = String(value);
  setTrailFadeMs(value);
}

function handleTrailFadeNumberInput(): void {
  const raw = trailFadeInput.value.trim();
  if (!/^\d+$/.test(raw)) {
    trailFadeInput.setAttribute("aria-invalid", "true");
    return;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    trailFadeInput.setAttribute("aria-invalid", "true");
    return;
  }
  trailFadeInput.removeAttribute("aria-invalid");
  setTrailFadeMs(value);
  trailFadeSlider.value = String(Math.min(TRAIL_FADE_MAX_MS, value));
}

function handleTrailFadeNumberBlur(): void {
  trailFadeInput.removeAttribute("aria-invalid");
  trailFadeInput.value = String(trailFadeMs);
  trailFadeSlider.value = String(
    Math.min(TRAIL_FADE_MAX_MS, Math.max(0, trailFadeMs)),
  );
}

/** Grabbing the slider resets any manually entered value above 1000 ms. */
function resetTrailFadeAboveSliderMax(): void {
  if (trailFadeMs > TRAIL_FADE_MAX_MS) {
    trailFadeInput.removeAttribute("aria-invalid");
    setTrailFadeMs(TRAIL_FADE_MAX_MS);
    syncTrailFadeControls(TRAIL_FADE_MAX_MS);
  }
}

function resetSimulation(chx?: number, chy?: number): void {
  simulation.reset(chx, chy);
  needsRender = true;
  renderFrame();
  resetTrailOverlay();
}

/**
 * Map a client-space point to a simulation cell using the canvas's actual
 * rendered rectangle (valid under zooming, panning, scrolling, and
 * fullscreen). Points outside the canvas return null.
 */
function canvasPointToCell(
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x = Math.floor(
    ((clientX - rect.left) / rect.width) * simulation.WIDTH,
  );
  const y = Math.floor(
    ((clientY - rect.top) / rect.height) * simulation.HEIGHT,
  );
  if (x < 0 || y < 0 || x >= simulation.WIDTH || y >= simulation.HEIGHT) {
    return null;
  }
  return { x, y };
}

function handleCanvasDoubleClick(event: MouseEvent): void {
  if (event.button !== 0) return;
  const cell = canvasPointToCell(event.clientX, event.clientY);
  if (cell === null) return;
  event.preventDefault();
  resetSimulation(cell.x, cell.y);
}

function updateSpeedDisplay(): void {
  const text = simulation.OPS_PER_FRAME.toLocaleString("en-US");
  if (text !== lastOpsText) {
    opsLabel.textContent = text;
    lastOpsText = text;
  }

  slowerButton.disabled = simulation.OPS_PER_FRAME <= 1;
  fasterButton.disabled = simulation.OPS_PER_FRAME >= OPS_PER_FRAME_MAX;

  updateOpsPerSecDisplay();
}

/** Equivalent to SDLK_UP in chicken.c: double OPS_PER_FRAME, capped at 2,000,000. */
function doubleOps(): void {
  simulation.OPS_PER_FRAME = Math.min(
    OPS_PER_FRAME_MAX,
    simulation.OPS_PER_FRAME * 2,
  );
  updateSpeedDisplay();
}

/** Equivalent to SDLK_DOWN in chicken.c: integer-divide OPS_PER_FRAME by 2, min 1. */
function halveOps(): void {
  simulation.OPS_PER_FRAME = Math.max(1, Math.floor(simulation.OPS_PER_FRAME / 2));
  updateSpeedDisplay();
}

// ---------------------------------------------------------------------------
// Fullscreen
// ---------------------------------------------------------------------------

/**
 * Only the canvas element enters fullscreen, so the browser's top layer hides
 * the header, parameter inputs and every other control. Users leave fullscreen
 * (button, F, or Escape) to change parameters.
 */
async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement !== null) {
      await document.exitFullscreen();
    } else {
      // Drop focus first so a hidden control cannot be activated by Space while
      // the canvas is the only thing on screen.
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      closeResolutionPicker();
      await canvasShell.requestFullscreen();
    }
  } catch {
    // Fullscreen may be blocked (for example inside an embedded frame).
  }
}

function updateFullscreenButton(): void {
  const isFullscreen = document.fullscreenElement !== null;
  fullscreenButton.dataset.fullscreen = String(isFullscreen);

  // Make every piece of surrounding UI inert while the canvas is fullscreen:
  // it is already hidden by the top layer, and inert also removes it from Tab
  // order and the accessibility tree so parameters cannot be edited unseen.
  topbar.inert = isFullscreen;
  controlDeck.inert = isFullscreen;
  canvasCaption.inert = isFullscreen;
  if (isFullscreen) {
    hideFullscreenPrompt();
    closeSharePopup();
  }

  const label = isFullscreen ? "Exit fullscreen" : "Enter fullscreen";
  fullscreenButton.setAttribute("aria-label", label);
  fullscreenButton.title = `${label} (F or F11)`;

  cancelGestures();
  layoutCanvas();
  requestAnimationFrame(() => {
    layoutCanvas();
    refreshPanState();
  });
}

// ---------------------------------------------------------------------------
// Animation loop (requestAnimationFrame replaces the SDL render loop)
// ---------------------------------------------------------------------------

function updateOpsPerSecDisplay(): void {
  // Keep the placeholder until the first FPS sample has been recorded.
  if (kfps <= 0 && lastFpsText === "") return;
  const opsPerSec = Math.max(
    0,
    Math.round(kfps * simulation.OPS_PER_FRAME),
  );
  const text = `${opsPerSec.toLocaleString("en-US")} ops/sec`;
  if (text !== lastOpsPerSecText) {
    opsPerSecLabel.textContent = text;
    lastOpsPerSecText = text;
  }
}

function updateFpsDisplay(): void {
  const text = `${Math.max(0, Math.round(kfps))} fps`;
  if (text !== lastFpsText) {
    fpsLabel.textContent = text;
    lastFpsText = text;
  }
  updateOpsPerSecDisplay();
}

function frame(currentTime: number): void {
  if (lastTime > 0) {
    const elapsedTime = currentTime - lastTime;
    if (elapsedTime >= MIN_FPS_SAMPLE_MS) {
      const fps = 1000 / elapsedTime;
      if (kfps === 0.0) kfps = fps;
      kfps = FPS_SMOOTHING * kfps + (1 - FPS_SMOOTHING) * fps;
      updateFpsDisplay();
    }
  }
  lastTime = currentTime;

  trailRecorder.count = 0;
  if (!paused) {
    simulation.applyRules(simulation.OPS_PER_FRAME, trailRecorder);
    needsRender = true;
  }

  renderFrame();
  trailOverlay.render(
    currentTime,
    simulation.chx,
    simulation.chy,
    trailRecorder.positions,
    trailRecorder.count,
  );
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function isTextEntryTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']") !==
      null
  );
}

// ---------------------------------------------------------------------------
// Drag-to-pan and touch pinch-zoom gestures
// ---------------------------------------------------------------------------

interface TouchPoint {
  x: number;
  y: number;
}

const touchPoints = new Map<number, TouchPoint>();
let singlePan: {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  startCenterX: number;
  startCenterY: number;
  startScale: number;
  moved: boolean;
} | null = null;
let pinchGesture: {
  startDistance: number;
  startZoom: number;
  anchorSimX: number;
  anchorSimY: number;
} | null = null;

function gestureCaptureTarget(): HTMLElement {
  return document.fullscreenElement === canvasShell ? canvasShell : stage;
}

function capturePointer(pointerId: number): void {
  const target = gestureCaptureTarget();
  try {
    if (!target.hasPointerCapture(pointerId)) {
      target.setPointerCapture(pointerId);
    }
  } catch {
    // Pointer capture is best-effort.
  }
}

function releasePointerCapture(pointerId: number): void {
  for (const target of [stage, canvasShell]) {
    if (target.hasPointerCapture(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
  }
}

function setPanningClass(active: boolean): void {
  if (active) {
    gestureCaptureTarget().classList.add("is-panning");
  } else {
    stage.classList.remove("is-panning");
    canvasShell.classList.remove("is-panning");
  }
}

function distanceBetween(a: TouchPoint, b: TouchPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpointBetween(a: TouchPoint, b: TouchPoint): TouchPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function startSinglePan(
  pointerId: number,
  pointerType: string,
  clientX: number,
  clientY: number,
): void {
  const center = getViewCenter();
  singlePan = {
    pointerId,
    pointerType,
    startX: clientX,
    startY: clientY,
    startCenterX: center.x,
    startCenterY: center.y,
    startScale: getBaseScale() * config.zoomFactor,
    moved: false,
  };
}

function startPinch(): void {
  singlePan = null;
  const points = [...touchPoints.values()];
  if (points.length < 2) {
    pinchGesture = null;
    return;
  }
  const [a, b] = points;
  const mid = midpointBetween(a, b);
  const anchorSim = clientToSimulationPoint(mid.x, mid.y, true);
  pinchGesture = {
    startDistance: Math.max(1, distanceBetween(a, b)),
    startZoom: config.zoomFactor,
    anchorSimX: anchorSim.x,
    anchorSimY: anchorSim.y,
  };
}

function updatePinch(): void {
  if (pinchGesture === null) return;
  const points = [...touchPoints.values()];
  if (points.length < 2) return;
  const [a, b] = points;
  const distance = Math.max(1, distanceBetween(a, b));
  const mid = midpointBetween(a, b);
  const nextZoom = clampZoomFactor(
    pinchGesture.startZoom * (distance / pinchGesture.startDistance),
  );
  const newScale = getBaseScale() * nextZoom;
  const anchorCenter = getViewAnchorCenter();
  const centerX =
    pinchGesture.anchorSimX + (anchorCenter.x - mid.x) / newScale;
  const centerY =
    pinchGesture.anchorSimY + (anchorCenter.y - mid.y) / newScale;
  applyViewState(nextZoom, centerX, centerY, false);
}

function handlePanPointerDown(event: PointerEvent): void {
  if (event.pointerType === "touch") {
    if (touchPoints.has(event.pointerId)) return;
    event.preventDefault();
    touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
    capturePointer(event.pointerId);
    setPanningClass(true);
    if (touchPoints.size === 1) {
      pinchGesture = null;
      startSinglePan(event.pointerId, "touch", event.clientX, event.clientY);
    } else if (touchPoints.size === 2) {
      startPinch();
    }
    return;
  }

  if (event.button !== 0 || !event.isPrimary) return;
  if (singlePan !== null || pinchGesture !== null || touchPoints.size > 0) {
    return;
  }
  startSinglePan(event.pointerId, event.pointerType, event.clientX, event.clientY);
  capturePointer(event.pointerId);
  setPanningClass(true);
}

function updateSinglePan(event: PointerEvent): void {
  if (singlePan === null || singlePan.pointerId !== event.pointerId) return;
  const dx = event.clientX - singlePan.startX;
  const dy = event.clientY - singlePan.startY;
  if (!singlePan.moved && Math.hypot(dx, dy) < 3) return;
  singlePan.moved = true;
  const scale = singlePan.startScale;
  const centerX = singlePan.startCenterX - dx / scale;
  const centerY = singlePan.startCenterY - dy / scale;
  event.preventDefault();
  applyViewState(config.zoomFactor, centerX, centerY, false);
}

function handlePanPointerMove(event: PointerEvent): void {
  if (event.pointerType === "touch") {
    const point = touchPoints.get(event.pointerId);
    if (point === undefined) return;
    touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinchGesture !== null) {
      event.preventDefault();
      updatePinch();
      return;
    }
    updateSinglePan(event);
    return;
  }
  updateSinglePan(event);
}

function endPan(event: PointerEvent): void {
  if (event.pointerType === "touch") {
    if (!touchPoints.has(event.pointerId)) return;
    touchPoints.delete(event.pointerId);
    releasePointerCapture(event.pointerId);

    if (pinchGesture !== null) {
      if (touchPoints.size < 2) {
        pinchGesture = null;
        if (touchPoints.size === 1) {
          const [remainingId, remainingPoint] = [...touchPoints.entries()][0];
          startSinglePan(
            remainingId,
            "touch",
            remainingPoint.x,
            remainingPoint.y,
          );
          capturePointer(remainingId);
        } else {
          singlePan = null;
          setPanningClass(false);
        }
        updateUrl();
      }
    } else if (singlePan !== null && singlePan.pointerId === event.pointerId) {
      const moved = singlePan.moved;
      singlePan = null;
      if (touchPoints.size === 0) {
        setPanningClass(false);
        if (moved) updateUrl();
      }
    }
    if (touchPoints.size === 0) {
      setPanningClass(false);
    }
    return;
  }

  if (singlePan === null || singlePan.pointerId !== event.pointerId) return;
  const moved = singlePan.moved;
  singlePan = null;
  releasePointerCapture(event.pointerId);
  setPanningClass(false);
  if (moved) updateUrl();
}

function cancelGestures(): void {
  for (const pointerId of touchPoints.keys()) {
    releasePointerCapture(pointerId);
  }
  touchPoints.clear();
  if (singlePan !== null) {
    releasePointerCapture(singlePan.pointerId);
  }
  singlePan = null;
  pinchGesture = null;
  setPanningClass(false);
}

function focusRulesInputAtEnd(): void {
  if (document.activeElement !== rulesInput) {
    rulesInput.focus({ preventScroll: true });
  }
  const end = rulesInput.value.length;
  rulesInput.setSelectionRange(end, end);
}

/** Map a keyboard event key to its rule-string character, if it is one. */
function ruleCharacterForKey(key: string): RuleCharacter | null {
  const lower = key.length === 1 ? key.toLowerCase() : key;
  if (lower === "r") return "R";
  if (lower === "l") return "L";
  if (lower === "u") return "U";
  if (key === "0") return "0";
  if (key === "/") return "/";
  if (key === "\\") return "\\";
  return null;
}

/** Global rule-character shortcut: focus the rule box and append the step. */
function appendRuleCharacter(character: RuleCharacter): void {
  if (document.activeElement !== rulesInput) {
    rulesInput.focus({ preventScroll: true });
  }

  const next = sanitizeRuleString(rulesInput.value + character);
  if (rulesInput.value !== next) {
    rulesInput.value = next;
  }
  commitRulesValue(next);
  focusRulesInputAtEnd();
}

/** Global Backspace shortcut: focus the rule box, drop its last step, caret at end. */
function deleteLastRuleCharacter(): void {
  if (document.activeElement !== rulesInput) {
    rulesInput.focus({ preventScroll: true });
  }

  const next = sanitizeRuleString(rulesInput.value.slice(0, -1));
  rulesInput.value = next;
  commitRulesValue(next);
  focusRulesInputAtEnd();
}

/** Reset zoom factor and pan offsets back to the initial fitted view. */
function resetZoomState(): void {
  applyViewState(1, simulation.WIDTH / 2, simulation.HEIGHT / 2, true);
}

function handleGlobalKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return;
  if (event.isComposing) return;

  const inFullscreen = document.fullscreenElement !== null;

  // Ctrl+0 / Cmd+0 resets zoom in fullscreen only. Outside fullscreen, leave
  // the browser's own zoom-reset shortcut alone.
  if (
    inFullscreen &&
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    (event.key === "0" || event.code === "Digit0" || event.code === "Numpad0")
  ) {
    event.preventDefault();
    if (!event.repeat) resetZoomState();
    return;
  }

  if (event.ctrlKey || event.metaKey || event.altKey) return;

  // Browsers normally leave fullscreen on Escape themselves; calling
  // exitFullscreen explicitly covers environments where that is not automatic.
  if (event.key === "Escape" && inFullscreen) {
    if (!event.repeat) {
      void document.exitFullscreen().catch(() => undefined);
    }
    return;
  }

  if (event.key === "Escape" && !inFullscreen && !fullscreenPrompt.hidden) {
    event.preventDefault();
    hideFullscreenPrompt();
    return;
  }

  if (event.key === "Escape" && !inFullscreen && !sharePopup.hidden) {
    event.preventDefault();
    closeSharePopup();
    return;
  }

  if (event.key === "Escape" && !inFullscreen && !resolutionPicker.hidden) {
    event.preventDefault();
    closeResolutionPicker();
    return;
  }

  const lowerKey = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const ruleCharacter = ruleCharacterForKey(event.key);

  // Rule-string keys are captured globally outside fullscreen, even when
  // another control has focus. In fullscreen rule keys and Backspace do nothing.
  if (inFullscreen) {
    if (ruleCharacter !== null || event.key === "Backspace") {
      event.preventDefault();
      return;
    }
  } else {
    if (ruleCharacter !== null) {
      // If the rule box already has focus, let the native input event through;
      // handleRulesInput() performs the same filtering and uppercasing there.
      if (document.activeElement !== rulesInput) {
        // The digit 0 must remain usable in other inputs (WIDTH, HEIGHT, trail
        // fade, URL/share fields, etc.); only capture it globally from
        // non-input targets such as the page body or buttons.
        if (ruleCharacter === "0" && isTextEntryTarget(event.target)) {
          return;
        }
        event.preventDefault();
        appendRuleCharacter(ruleCharacter);
      }
      return;
    }

    if (event.key === "Backspace") {
      // Inside the rule box itself (and the other editable controls), let
      // Backspace perform normal native editing; only capture it globally when
      // focus is elsewhere (body, buttons, etc.).
      if (
        event.target === rulesInput ||
        event.target === widthInput ||
        event.target === heightInput ||
        event.target === trailFadeInput ||
        event.target === trailFadeSlider ||
        event.target === trailColorInput ||
        event.target === trailExponentialInput ||
        event.target === shareUrlInput ||
        event.target === shareFullscreenCheckbox
      ) {
        return;
      }
      event.preventDefault();
      deleteLastRuleCharacter();
      return;
    }
  }

  // Arrow keys always control the simulation speed, even while a text/number
  // input has focus (so they never move the caret or step a number field).
  if (event.key === "ArrowUp") {
    event.preventDefault();
    doubleOps();
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    halveOps();
    return;
  }

  // Fullscreen works globally too, including while an input has focus. F11 is
  // captured so it toggles the canvas fullscreen just like F instead of the
  // browser's own fullscreen mode.
  if (event.key === "F11" || lowerKey === "f") {
    event.preventDefault();
    if (!event.repeat) void toggleFullscreen();
    return;
  }

  if (isTextEntryTarget(event.target)) return;

  if (lowerKey === " ") {
    if (event.repeat) return;
    // Let a focused button handle Space itself (it would otherwise toggle twice).
    if (
      event.target instanceof HTMLElement &&
      event.target.closest("button, a[href], [role='button']") !== null
    ) {
      return;
    }
    event.preventDefault();
    setPaused(!paused);
  }
}

function bindEvents(): void {
  rulesInput.addEventListener("input", handleRulesInput);
  widthInput.addEventListener("input", () => handleDimensionInput("width"));
  heightInput.addEventListener("input", () => handleDimensionInput("height"));

  rulesInput.addEventListener("blur", () => handleInputBlur("rules"));
  widthInput.addEventListener("blur", () => handleInputBlur("width"));
  heightInput.addEventListener("blur", () => handleInputBlur("height"));

  widthInput.addEventListener("focus", () => handleDimensionFocus(widthInput));
  heightInput.addEventListener("focus", () => handleDimensionFocus(heightInput));
  widthInput.addEventListener("click", openResolutionPicker);
  heightInput.addEventListener("click", openResolutionPicker);

  trailColorInput.addEventListener("input", handleTrailColorInput);
  trailColorInput.addEventListener("change", handleTrailColorInput);
  trailExponentialInput.addEventListener("change", handleTrailExponentialChange);
  trailFadeSlider.addEventListener("input", handleTrailFadeSliderInput);
  trailFadeSlider.addEventListener("pointerdown", resetTrailFadeAboveSliderMax);
  trailFadeSlider.addEventListener("keydown", (event) => {
    if (
      event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "Home" ||
      event.key === "End" ||
      event.key === "PageUp" ||
      event.key === "PageDown"
    ) {
      resetTrailFadeAboveSliderMax();
    }
  });
  trailFadeInput.addEventListener("input", handleTrailFadeNumberInput);
  trailFadeInput.addEventListener("blur", handleTrailFadeNumberBlur);

  shareButton.addEventListener("click", toggleSharePopup);
  copyUrlButton.addEventListener("click", () => void handleCopyUrl());
  shareFullscreenCheckbox.addEventListener("change", handleShareFullscreenChange);
  fullscreenPromptOk.addEventListener("click", () => {
    void requestFullscreenFromOption();
  });
  fullscreenPromptCancel.addEventListener("click", hideFullscreenPrompt);

  dimensions.addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    if (next instanceof Node && dimensions.contains(next)) return;
    closeResolutionPicker();
  });

  // Keep focus in the active WIDTH/HEIGHT input while clicking an option.
  resolutionPicker.addEventListener("mousedown", (event) => event.preventDefault());
  resolutionPicker.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const option = target.closest<HTMLButtonElement>(".resolution-option");
    if (option === null) return;

    const width = Number(option.dataset.width);
    const height = Number(option.dataset.height);
    if (!isValidDimension(width) || !isValidDimension(height)) return;

    const anchor = lastDimensionInput;
    applyResolution(width, height);
    // Keyboard activation (Enter/Space, detail === 0) leaves focus on the
    // now-hidden button; move it back to the active dimension input without
    // reopening the picker. Pointer clicks keep focus naturally.
    if (event.detail === 0) {
      focusDimensionInput(anchor);
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (resolutionPicker.hidden) return;
    const target = event.target;
    if (target instanceof Node && dimensions.contains(target)) return;
    closeResolutionPicker();
  });

  document.addEventListener("pointerdown", (event) => {
    if (sharePopup.hidden) return;
    const target = event.target;
    if (
      target instanceof Node &&
      (sharePopup.contains(target) || shareButton.contains(target))
    ) {
      return;
    }
    closeSharePopup();
  });

  stage.addEventListener("pointerdown", handlePanPointerDown, { passive: false });
  canvasShell.addEventListener("pointerdown", handlePanPointerDown, {
    passive: false,
  });
  window.addEventListener("pointermove", handlePanPointerMove, { passive: false });
  window.addEventListener("pointerup", endPan);
  window.addEventListener("pointercancel", endPan);
  stage.addEventListener("scroll", handleStageScroll, { passive: true });
  canvasShell.addEventListener("wheel", handleWheel, { passive: false });
  // Listen on the stage so the double-click still works when pointer capture
  // during a pan retargets the event; canvasPointToCell rejects empty areas.
  stage.addEventListener("dblclick", handleCanvasDoubleClick);

  settingsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });

  pauseButton.addEventListener("click", () => setPaused(!paused));
  resetButton.addEventListener("click", () => resetSimulation());
  slowerButton.addEventListener("click", halveOps);
  fasterButton.addEventListener("click", doubleOps);
  fullscreenButton.addEventListener("click", () => void toggleFullscreen());

  document.addEventListener("fullscreenchange", updateFullscreenButton);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      lastTime = -1;
      kfps = 0.0;
    }
  });

  window.addEventListener("keydown", handleGlobalKeyDown);
  window.addEventListener("popstate", handlePopState);
  window.addEventListener("resize", handleViewportChange);

  if (typeof ResizeObserver !== "undefined") {
    const resizeObserver = new ResizeObserver(() => scheduleViewportChange());
    resizeObserver.observe(stage);
  }
}

// ---------------------------------------------------------------------------
// Start-up
// ---------------------------------------------------------------------------

function initialise(): void {
  setPaused(false);
  writeInputsFromConfig();
  clearFieldError();
  bindSimulationToCanvas();
  updateSpeedDisplay();
  updatePageMetadata();
  updateUrl();
  updateFullscreenButton();

  if (typeof canvasShell.requestFullscreen !== "function") {
    fullscreenButton.hidden = true;
  }

  bindEvents();
  if (config.fullscreenMode) {
    attemptFullscreenFromOption();
  }
  requestAnimationFrame(frame);
}

initialise();
