import {
  DEFAULT_CHRULESTRING,
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  MAX_PIXELS,
  isValidDimension,
  normalizeRuleString,
  type ChickenConfig,
} from "./chicken";
import { TRAIL_COLOR, TRAIL_FADE_MS } from "./trail";

// Abbreviated URL parameter names.
export const RULES_PARAM = "rs";
export const WIDTH_PARAM = "w";
export const HEIGHT_PARAM = "h";
export const TRAIL_COLOR_PARAM = "tc";
export const TRAIL_FADE_PARAM = "tf";
export const TRAIL_EXPONENTIAL_PARAM = "te";
export const ZOOM_FACTOR_PARAM = "zf";
export const ZOOM_X_PARAM = "zx";
export const ZOOM_Y_PARAM = "zy";
export const FULLSCREEN_MODE_PARAM = "fsm";

// Legacy long names are still read so old shared links keep working.
const LEGACY_RULES_PARAM = "rules";
const LEGACY_WIDTH_PARAM = "width";
const LEGACY_HEIGHT_PARAM = "height";

export const DEFAULT_TRAIL_COLOR = TRAIL_COLOR;
export const DEFAULT_TRAIL_FADE_MS = TRAIL_FADE_MS;
export const DEFAULT_TRAIL_EXPONENTIAL = true;
export const DEFAULT_ZOOM_FACTOR = 0.5;
export const MIN_ZOOM_FACTOR = 0.25;
export const MAX_ZOOM_FACTOR = 16;
export const DEFAULT_ZOOM_X = 0;
export const DEFAULT_ZOOM_Y = 0;
export const DEFAULT_FULLSCREEN_MODE = false;

export interface AppConfig extends ChickenConfig {
  trailColor: string;
  trailFadeMs: number;
  trailExponential: boolean;
  zoomFactor: number;
  zoomX: number;
  zoomY: number;
  fullscreenMode: boolean;
}

/** Parse a positive whole-number URL parameter within the allowed range. */
export function parseIntegerParam(raw: string | null): number | null {
  if (raw === null) return null;
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return isValidDimension(value) ? value : null;
}

/** Parse a non-negative whole number (used by the trail fade duration). */
export function parseNonNegativeInteger(raw: string | null): number | null {
  if (raw === null) return null;
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function clampZoomFactor(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ZOOM_FACTOR;
  return Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, value));
}

export function clampOffset(value: number, limit: number): number {
  if (!Number.isFinite(value)) return 0;
  const safeLimit = Math.max(0, limit);
  return Math.min(safeLimit, Math.max(-safeLimit, value));
}

export function roundParamNumber(value: number, digits = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function formatParamNumber(value: number, digits = 4): string {
  const rounded = roundParamNumber(value, digits);
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

export function normalizeTrailColor(raw: string | null): string | null {
  if (raw === null) return null;
  let value = raw.trim();
  if (value.startsWith("#")) value = value.slice(1);
  if (/^[0-9a-fA-F]{3}$/.test(value)) {
    value = value
      .split("")
      .map((character) => character + character)
      .join("");
  }
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return null;
  return `#${value.toLowerCase()}`;
}

function readParam(
  params: URLSearchParams,
  name: string,
  legacyName?: string,
): string | null {
  const value = params.get(name);
  if (value !== null) return value;
  return legacyName === undefined ? null : params.get(legacyName);
}

function parseZoomFactorParam(raw: string | null): number {
  if (raw === null) return DEFAULT_ZOOM_FACTOR;
  const text = raw.trim();
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text)) return DEFAULT_ZOOM_FACTOR;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_ZOOM_FACTOR;
  return roundParamNumber(clampZoomFactor(value));
}

function parseOffsetParam(raw: string | null): number {
  if (raw === null) return 0;
  const text = raw.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return 0;
  const value = Number(text);
  return Number.isFinite(value) ? roundParamNumber(value) : 0;
}

function parseBooleanParam(raw: string | null, fallback: boolean): boolean {
  if (raw === null) return fallback;
  const text = raw.trim().toLowerCase();
  if (text === "1" || text === "true" || text === "yes" || text === "on") {
    return true;
  }
  if (text === "0" || text === "false" || text === "no" || text === "off") {
    return false;
  }
  return fallback;
}

/**
 * Read a configuration from a location search string. Invalid or missing
 * values fall back to the defaults; valid parameters are kept independently.
 */
export function parseConfigFromSearch(search: string): AppConfig {
  const params = new URLSearchParams(search);

  const rules =
    normalizeRuleString(
      readParam(params, RULES_PARAM, LEGACY_RULES_PARAM) ?? "",
    ) ?? DEFAULT_CHRULESTRING;

  let width =
    parseIntegerParam(readParam(params, WIDTH_PARAM, LEGACY_WIDTH_PARAM)) ??
    DEFAULT_WIDTH;
  let height =
    parseIntegerParam(readParam(params, HEIGHT_PARAM, LEGACY_HEIGHT_PARAM)) ??
    DEFAULT_HEIGHT;

  if (width * height > MAX_PIXELS) {
    width = DEFAULT_WIDTH;
    height = DEFAULT_HEIGHT;
  }

  const trailColor =
    normalizeTrailColor(params.get(TRAIL_COLOR_PARAM)) ?? DEFAULT_TRAIL_COLOR;
  const trailFadeMs =
    parseNonNegativeInteger(params.get(TRAIL_FADE_PARAM)) ??
    DEFAULT_TRAIL_FADE_MS;
  const trailExponential = parseBooleanParam(
    params.get(TRAIL_EXPONENTIAL_PARAM),
    DEFAULT_TRAIL_EXPONENTIAL,
  );
  const zoomFactor = parseZoomFactorParam(params.get(ZOOM_FACTOR_PARAM));
  const zoomX = clampOffset(
    parseOffsetParam(params.get(ZOOM_X_PARAM)),
    width / 2,
  );
  const zoomY = clampOffset(
    parseOffsetParam(params.get(ZOOM_Y_PARAM)),
    height / 2,
  );
  const fullscreenMode = parseBooleanParam(
    params.get(FULLSCREEN_MODE_PARAM),
    DEFAULT_FULLSCREEN_MODE,
  );

  return {
    rules,
    width,
    height,
    trailColor,
    trailFadeMs,
    trailExponential,
    zoomFactor,
    zoomX,
    zoomY,
    fullscreenMode,
  };
}

/**
 * Return a copy of `href` with all settings written into the query string
 * using abbreviated names. Unrelated query parameters and the hash are
 * preserved.
 */
export function buildShareUrl(href: string, config: AppConfig): URL {
  const url = new URL(href);
  url.searchParams.set(RULES_PARAM, config.rules);
  url.searchParams.set(WIDTH_PARAM, String(config.width));
  url.searchParams.set(HEIGHT_PARAM, String(config.height));
  url.searchParams.set(
    TRAIL_COLOR_PARAM,
    config.trailColor.replace(/^#/, "").toLowerCase(),
  );
  url.searchParams.set(TRAIL_FADE_PARAM, String(config.trailFadeMs));
  url.searchParams.set(
    TRAIL_EXPONENTIAL_PARAM,
    config.trailExponential ? "1" : "0",
  );
  const zoomText = formatParamNumber(config.zoomFactor);
  url.searchParams.set(
    ZOOM_FACTOR_PARAM,
    zoomText.includes(".") ? zoomText : `${zoomText}.0`,
  );
  url.searchParams.set(ZOOM_X_PARAM, formatParamNumber(config.zoomX));
  url.searchParams.set(ZOOM_Y_PARAM, formatParamNumber(config.zoomY));
  if (config.fullscreenMode) {
    url.searchParams.set(FULLSCREEN_MODE_PARAM, "true");
  } else {
    url.searchParams.delete(FULLSCREEN_MODE_PARAM);
  }

  // Canonicalise old long-form parameter names away.
  if (url.searchParams.has(LEGACY_RULES_PARAM)) {
    url.searchParams.delete(LEGACY_RULES_PARAM);
  }
  if (url.searchParams.has(LEGACY_WIDTH_PARAM)) {
    url.searchParams.delete(LEGACY_WIDTH_PARAM);
  }
  if (url.searchParams.has(LEGACY_HEIGHT_PARAM)) {
    url.searchParams.delete(LEGACY_HEIGHT_PARAM);
  }
  return url;
}

export function configsEqual(a: AppConfig, b: AppConfig): boolean {
  const close = (x: number, y: number) => Math.abs(x - y) < 1e-9;
  return (
    a.rules === b.rules &&
    a.width === b.width &&
    a.height === b.height &&
    a.trailColor === b.trailColor &&
    a.trailFadeMs === b.trailFadeMs &&
    a.trailExponential === b.trailExponential &&
    close(a.zoomFactor, b.zoomFactor) &&
    close(a.zoomX, b.zoomX) &&
    close(a.zoomY, b.zoomY) &&
    a.fullscreenMode === b.fullscreenMode
  );
}
