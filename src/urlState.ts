import {
  DEFAULT_CHRULESTRING,
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  MAX_PIXELS,
  isValidDimension,
  normalizeRuleString,
  type ChickenConfig,
} from "./chicken";

export const RULES_PARAM = "rules";
export const WIDTH_PARAM = "width";
export const HEIGHT_PARAM = "height";

/** Parse a positive whole-number URL parameter within the allowed range. */
export function parseIntegerParam(raw: string | null): number | null {
  if (raw === null) return null;
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return isValidDimension(value) ? value : null;
}

/**
 * Read a configuration from a location search string. Invalid or missing
 * values fall back to the defaults; valid parameters are kept independently.
 */
export function parseConfigFromSearch(search: string): ChickenConfig {
  const params = new URLSearchParams(search);

  const rules =
    normalizeRuleString(params.get(RULES_PARAM) ?? "") ?? DEFAULT_CHRULESTRING;

  let width = parseIntegerParam(params.get(WIDTH_PARAM)) ?? DEFAULT_WIDTH;
  let height = parseIntegerParam(params.get(HEIGHT_PARAM)) ?? DEFAULT_HEIGHT;

  if (width * height > MAX_PIXELS) {
    width = DEFAULT_WIDTH;
    height = DEFAULT_HEIGHT;
  }

  return { rules, width, height };
}

/**
 * Return a copy of `href` with rules, width and height written into the
 * query string. Unrelated query parameters and the hash are preserved.
 */
export function buildShareUrl(href: string, config: ChickenConfig): URL {
  const url = new URL(href);
  url.searchParams.set(RULES_PARAM, config.rules);
  url.searchParams.set(WIDTH_PARAM, String(config.width));
  url.searchParams.set(HEIGHT_PARAM, String(config.height));
  return url;
}

export function configsEqual(a: ChickenConfig, b: ChickenConfig): boolean {
  return a.rules === b.rules && a.width === b.width && a.height === b.height;
}
