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
  type ChickenConfig,
  type RuleCharacter,
  type TrailRecorder,
} from "./chicken";
import { TRAIL_COLOR, TRAIL_FADE_MS, TrailOverlay } from "./trail";
import { buildShareUrl, configsEqual, parseConfigFromSearch } from "./urlState";

const DEFAULT_SETTINGS_MESSAGE =
  "L/R turn 1/4; U turns 180°; \\ turns 1/8 left, / turns 1/8 right. Any change restarts the canvas.";
const EMPTY_RULES_MESSAGE = "Enter at least one rule step using L, R, U, / or \\.";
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
const trailOverlay = new TrailOverlay(trailCanvas, {
  color: TRAIL_COLOR,
  fadeMs: TRAIL_FADE_MS,
});
const trailRecorder: TrailRecorder = {
  positions: new Float32Array(MAX_TRAIL_POINTS * 2),
  maxPoints: MAX_TRAIL_POINTS,
  count: 0,
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let config: ChickenConfig = parseConfigFromSearch(window.location.search);
let simulation = new ChickenSimulation(
  config.width,
  config.height,
  config.rules,
  OPS_PER_FRAME_DEFAULT,
);
let imageData = createImageData(simulation);

let paused = false;
let needsRender = true;
let trailFadeMs = TRAIL_FADE_MS;
let viewportLayoutFrame: number | null = null;
let invalidField: FieldName | null = null;
let lastDimensionInput: HTMLInputElement = widthInput;
let suppressPickerOpen = false;

// Pointer-drag panning state (mouse/pen only; touch uses native scrolling).
let panPointerId: number | null = null;
let panContainer: HTMLElement | null = null;
let panStartX = 0;
let panStartY = 0;
let panStartScrollLeft = 0;
let panStartScrollTop = 0;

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

/**
 * Give the windowed canvas the exact same display scale (dots per simulation
 * pixel) as fullscreen, where the canvas is fitted to the screen while keeping
 * its aspect ratio. In windowed mode the stage is smaller than the screen, so
 * it acts as a scrollable/pannable viewport onto that same-size canvas. The
 * view is re-centred whenever the size changes so it lines up with the
 * fullscreen placement.
 */
function layoutCanvas(): void {
  if (document.fullscreenElement === canvasShell) return;

  const viewport = getFullscreenViewportSize();
  const scale = Math.min(
    viewport.width / simulation.WIDTH,
    viewport.height / simulation.HEIGHT,
  );
  const displayWidth = Math.max(1, simulation.WIDTH * scale);
  const displayHeight = Math.max(1, simulation.HEIGHT * scale);
  const widthValue = `${displayWidth}px`;
  const heightValue = `${displayHeight}px`;
  const changed =
    canvasShell.style.width !== widthValue ||
    canvasShell.style.height !== heightValue;

  canvasShell.style.width = widthValue;
  canvasShell.style.height = heightValue;
  if (changed) {
    centerCanvasView();
  } else {
    refreshPanState();
  }
}

function handleViewportChange(): void {
  layoutCanvas();
  refreshPanState();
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

function activeScrollContainer(): HTMLElement {
  return document.fullscreenElement === canvasShell ? canvasShell : stage;
}

function centerScroll(container: HTMLElement): void {
  container.scrollLeft = Math.max(
    0,
    (container.scrollWidth - container.clientWidth) / 2,
  );
  container.scrollTop = Math.max(
    0,
    (container.scrollHeight - container.clientHeight) / 2,
  );
}

/** Update grab cursors on whichever container can currently be panned. */
function refreshPanState(): void {
  for (const element of [stage, canvasShell]) {
    const pannable =
      element.scrollWidth > element.clientWidth + 1 ||
      element.scrollHeight > element.clientHeight + 1;
    element.classList.toggle("is-pannable", pannable);
  }
}

/** Centre the canvas (where the ant starts) after a size or mode change. */
function centerCanvasView(): void {
  centerScroll(activeScrollContainer());
  refreshPanState();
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
  centerCanvasView();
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

function writeInputsFromConfig(): void {
  rulesInput.value = config.rules;
  widthInput.value = String(config.width);
  heightInput.value = String(config.height);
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
function rebuildSimulation(nextConfig: ChickenConfig): void {
  config = nextConfig;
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
 * Lowercase is uppercased, anything except L, R, U, / and \ is ignored, extra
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

  const nextConfig: ChickenConfig = { ...config, [field]: value };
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
  const nextConfig = parseConfigFromSearch(window.location.search);
  if (!configsEqual(nextConfig, config)) {
    rebuildSimulation(nextConfig);
  }

  clearFieldError();
  writeInputsFromConfig();
  updatePageMetadata();
  updateUrl();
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
  updateResolutionOptionSelection();
  resolutionPicker.hidden = false;
  widthInput.setAttribute("aria-expanded", "true");
  heightInput.setAttribute("aria-expanded", "true");
}

function closeResolutionPicker(): void {
  if (resolutionPicker.hidden) return;
  resolutionPicker.hidden = true;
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

  const nextConfig: ChickenConfig = { ...config, width, height };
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

function setTrailFadeMs(ms: number): void {
  trailFadeMs = ms;
  trailOverlay.setFadeMs(ms);
}

function syncTrailFadeControls(ms: number): void {
  trailFadeSlider.value = String(
    Math.min(TRAIL_FADE_MAX_MS, Math.max(0, ms)),
  );
  trailFadeInput.value = String(ms);
}

function handleTrailColorInput(): void {
  trailOverlay.setColor(trailColorInput.value);
}

function handleTrailExponentialChange(): void {
  trailOverlay.setExponential(trailExponentialInput.checked);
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
 * Map a client-space point to a simulation cell. In fullscreen the canvas uses
 * object-fit: contain, so the rendered image can be letterboxed inside the
 * canvas element; points in the letterbox area return null.
 */
function canvasPointToCell(
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  let contentLeft = rect.left;
  let contentTop = rect.top;
  let contentWidth = rect.width;
  let contentHeight = rect.height;

  if (getComputedStyle(canvas).objectFit === "contain") {
    const scale = Math.min(
      rect.width / simulation.WIDTH,
      rect.height / simulation.HEIGHT,
    );
    contentWidth = simulation.WIDTH * scale;
    contentHeight = simulation.HEIGHT * scale;
    contentLeft = rect.left + (rect.width - contentWidth) / 2;
    contentTop = rect.top + (rect.height - contentHeight) / 2;
  }

  const x = Math.floor(((clientX - contentLeft) / contentWidth) * simulation.WIDTH);
  const y = Math.floor(((clientY - contentTop) / contentHeight) * simulation.HEIGHT);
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

  const label = isFullscreen ? "Exit fullscreen" : "Enter fullscreen";
  fullscreenButton.setAttribute("aria-label", label);
  fullscreenButton.title = `${label} (F or F11)`;

  // Re-layout (when leaving fullscreen), re-centre the canvas and refresh pan
  // cursors once the fullscreen layout change has taken effect.
  layoutCanvas();
  centerCanvasView();
  requestAnimationFrame(() => {
    layoutCanvas();
    centerCanvasView();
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
// Drag-to-pan (mouse/pen; touch devices scroll the stage natively)
// ---------------------------------------------------------------------------

function handlePanPointerDown(event: PointerEvent): void {
  if (event.pointerType === "touch" || event.button !== 0 || !event.isPrimary) return;
  if (panPointerId !== null) return;

  const container = activeScrollContainer();
  if (
    container.scrollWidth <= container.clientWidth &&
    container.scrollHeight <= container.clientHeight
  ) {
    return;
  }

  panPointerId = event.pointerId;
  panContainer = container;
  panStartX = event.clientX;
  panStartY = event.clientY;
  panStartScrollLeft = container.scrollLeft;
  panStartScrollTop = container.scrollTop;
  container.classList.add("is-panning");
  try {
    container.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture is best-effort (the pointer may already be gone).
  }
}

function handlePanPointerMove(event: PointerEvent): void {
  if (panPointerId !== event.pointerId || panContainer === null) return;
  panContainer.scrollLeft = panStartScrollLeft - (event.clientX - panStartX);
  panContainer.scrollTop = panStartScrollTop - (event.clientY - panStartY);
  event.preventDefault();
}

function endPan(event: PointerEvent): void {
  if (panPointerId !== event.pointerId) return;
  const container = panContainer;
  if (container !== null) {
    container.classList.remove("is-panning");
    if (container.hasPointerCapture(event.pointerId)) {
      container.releasePointerCapture(event.pointerId);
    }
  }
  panPointerId = null;
  panContainer = null;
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

function handleGlobalKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.isComposing) return;

  const inFullscreen = document.fullscreenElement !== null;

  // Browsers normally leave fullscreen on Escape themselves; calling
  // exitFullscreen explicitly covers environments where that is not automatic.
  if (event.key === "Escape" && inFullscreen) {
    if (!event.repeat) {
      void document.exitFullscreen().catch(() => undefined);
    }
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
        event.preventDefault();
        appendRuleCharacter(ruleCharacter);
      }
      return;
    }

    if (event.key === "Backspace") {
      // Let editable/dimension/trail controls handle Backspace natively; only
      // capture it globally when focus is elsewhere (including the rule string).
      if (
        event.target === widthInput ||
        event.target === heightInput ||
        event.target === trailFadeInput ||
        event.target === trailFadeSlider ||
        event.target === trailColorInput ||
        event.target === trailExponentialInput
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

  stage.addEventListener("pointerdown", handlePanPointerDown);
  canvasShell.addEventListener("pointerdown", handlePanPointerDown);
  window.addEventListener("pointermove", handlePanPointerMove);
  window.addEventListener("pointerup", endPan);
  window.addEventListener("pointercancel", endPan);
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
  trailColorInput.value = TRAIL_COLOR;
  trailFadeMs = TRAIL_FADE_MS;
  syncTrailFadeControls(trailFadeMs);
  trailExponentialInput.checked = false;
  trailOverlay.setColor(TRAIL_COLOR);
  trailOverlay.setFadeMs(trailFadeMs);
  trailOverlay.setExponential(false);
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
  requestAnimationFrame(frame);
}

initialise();
