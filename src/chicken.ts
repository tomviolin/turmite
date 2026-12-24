/* vim: set ts=2 sw=2 sts=2 et: */

/**
 * Core simulation: a TypeScript port of chicken.c.
 *
 * The names of the important pieces deliberately mirror the C source:
 * PALETTE, dirx, diry, pixels, wcolors, chx, chy, chdir, chrulestring,
 * nrules and OPS_PER_FRAME.
 */

export const DEFAULT_WIDTH = 1920 / 3; // 640
export const DEFAULT_HEIGHT = 1080 / 3; // 360
export const DEFAULT_CHRULESTRING = "RL";

export const OPS_PER_FRAME_DEFAULT = 1000;
export const OPS_PER_FRAME_MAX = 2_000_000;

/** The C palette holds 12 ARGB colours (state 0 is the background). */
export const MIN_RULES = 1;
export const MAX_RULES = 12;

/**
 * Browser-safety bounds. The C version has no limits, but unbounded
 * allocations in a web page can lock up or crash the tab.
 */
export const MIN_DIMENSION = 1;
export const MAX_DIMENSION = 4096;
export const MAX_PIXELS = 4_194_304;

/** The simulation's fresh-start direction: 2 = east. */
export const INITIAL_CHDIR = 2;

export interface ChickenConfig {
  rules: string;
  width: number;
  height: number;
}

/** Optional buffer filled by applyRules with visited cells (interleaved x, y). */
export interface TrailRecorder {
  positions: Float32Array;
  maxPoints: number;
  count: number;
}

/** Accepted rule characters: quarter turns (L/R), U-turn (U), straight (0), eighth turns (\ /). */
export type RuleCharacter = "L" | "R" | "U" | "0" | "/" | "\\";

/**
 * Turn amount in eighth-turn steps for each rule character:
 * L/R are quarter turns (±2), U is a half turn (4), 0 goes straight (0) and
 * \ / are diagonal eighth turns (∓1).
 */
const TURN_STEPS: Record<RuleCharacter, number> = {
  L: -2,
  R: 2,
  U: 4,
  "0": 0,
  "/": 1,
  "\\": -1,
};

export function isRuleCharacter(character: string): character is RuleCharacter {
  return (
    character === "L" ||
    character === "R" ||
    character === "U" ||
    character === "0" ||
    character === "/" ||
    character === "\\"
  );
}

// Palette for up to 12 states (ARGB8888 format), identical to chicken.c.
export const PALETTE: readonly number[] = Object.freeze([
  0xff103018, // State 0: Dark background
  0xffe63946, // State 1: Red
  0xfff4a261, // State 2: Orange
  0xffe9c46a, // State 3: Yellow
  0xff2a9d8f, // State 4: Teal
  0xff457b9d, // State 5: Blue
  0xffa8dadc, // State 6: Light Cyan
  0xff9b5de5, // State 7: Purple
  0xfff15bb5, // State 8: Pink
  0xff00bbf9, // State 9: Sky Blue
  0xff00f5d4, // State 10: Mint
  0xffffffff, // State 11: White
]);

// Chicken directions: north, ne, east, se, south, sw, west, nw.
export const dirx: readonly number[] = Object.freeze([0, 1, 1, 1, 0, -1, -1, -1]);
export const diry: readonly number[] = Object.freeze([-1, -1, 0, 1, 1, 1, 0, -1]);

/**
 * Convert a C-style 0xAARRGGBB colour into the native word written to an
 * ImageData buffer on little-endian machines (bytes R, G, B, A).
 */
export function argbToRgba(argb: number): number {
  const a = (argb >>> 24) & 0xff;
  const r = (argb >>> 16) & 0xff;
  const g = (argb >>> 8) & 0xff;
  const b = argb & 0xff;
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

export const PALETTE_RGBA: readonly number[] = Object.freeze(PALETTE.map(argbToRgba));

/**
 * Enforce the rule-string alphabet: lowercase l/r/u become uppercase L/R/U,
 * 0 (go straight), slash and backslash (eighth turns) are kept as-is, every
 * other character is ignored, and anything past the 12th step is dropped. The
 * result can be empty if the input contained no usable rule characters.
 */
export function sanitizeRuleString(raw: string): string {
  let sanitized = "";
  for (const character of raw.toUpperCase()) {
    if (!isRuleCharacter(character)) continue;
    sanitized += character;
    if (sanitized.length >= MAX_RULES) break;
  }
  return sanitized;
}

/**
 * Validate and normalise a rule string using the same sanitising rules as the
 * input box. Returns null only when no L or R characters remain.
 */
export function normalizeRuleString(raw: string): string | null {
  const rules = sanitizeRuleString(raw);
  return rules.length >= MIN_RULES ? rules : null;
}

export function isValidDimension(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_DIMENSION && value <= MAX_DIMENSION;
}

export function isValidCanvasSize(width: number, height: number): boolean {
  return isValidDimension(width) && isValidDimension(height) && width * height <= MAX_PIXELS;
}

export class ChickenSimulation {
  readonly WIDTH: number;
  readonly HEIGHT: number;
  readonly chrulestring: string;
  readonly nrules: number;

  /** Physical pixels, packed RGBA in the same layout as Canvas ImageData. */
  readonly pixels: Uint32Array;
  /** Logical state (0 .. nrules-1) under each pixel. */
  readonly wcolors: Uint8Array;

  // Chicken position and direction.
  chx: number;
  chy: number;
  chdir: number;

  OPS_PER_FRAME: number;
  totalOps: number;

  constructor(
    WIDTH: number,
    HEIGHT: number,
    chrulestring: string,
    OPS_PER_FRAME: number = OPS_PER_FRAME_DEFAULT,
  ) {
    if (!isValidCanvasSize(WIDTH, HEIGHT)) {
      throw new RangeError(
        `Invalid canvas size ${WIDTH}×${HEIGHT}; dimensions must be between ` +
          `${MIN_DIMENSION} and ${MAX_DIMENSION} with at most ${MAX_PIXELS} pixels.`,
      );
    }

    const normalizedRules = normalizeRuleString(chrulestring);
    if (normalizedRules === null) {
      throw new RangeError(
        `Invalid rule string "${chrulestring}"; use ${MIN_RULES}–${MAX_RULES} steps from L, R, U, 0, / and \\.`,
      );
    }

    this.WIDTH = WIDTH;
    this.HEIGHT = HEIGHT;
    this.chrulestring = normalizedRules;
    this.nrules = normalizedRules.length;

    this.pixels = new Uint32Array(WIDTH * HEIGHT);
    this.wcolors = new Uint8Array(WIDTH * HEIGHT);

    this.OPS_PER_FRAME = Number.isFinite(OPS_PER_FRAME)
      ? Math.min(OPS_PER_FRAME_MAX, Math.max(1, Math.trunc(OPS_PER_FRAME)))
      : OPS_PER_FRAME_DEFAULT;

    this.chx = 0;
    this.chy = 0;
    this.chdir = INITIAL_CHDIR;
    this.totalOps = 0;

    this.reset();
  }

  /**
   * Restore the blank canvas and the chicken's initial state. Optionally start
   * the chicken at a specific cell instead of the centre of the canvas.
   */
  reset(
    chx: number = Math.trunc(this.WIDTH / 2),
    chy: number = Math.trunc(this.HEIGHT / 2),
  ): void {
    this.pixels.fill(PALETTE_RGBA[0]);
    this.wcolors.fill(0);
    const startX = Number.isFinite(chx) ? Math.trunc(chx) : Math.trunc(this.WIDTH / 2);
    const startY = Number.isFinite(chy) ? Math.trunc(chy) : Math.trunc(this.HEIGHT / 2);
    this.chx = Math.min(this.WIDTH - 1, Math.max(0, startX));
    this.chy = Math.min(this.HEIGHT - 1, Math.max(0, startY));
    this.chdir = INITIAL_CHDIR;
    this.totalOps = 0;
  }

  /**
   * Direct translation of the "apply rules" loop in chicken.c. If a
   * TrailRecorder is supplied, it records the cells visited this call (evenly
   * sampled when count exceeds the recorder's capacity).
   */
  applyRules(ops: number = this.OPS_PER_FRAME, trail?: TrailRecorder): void {
    const count = Number.isFinite(ops) ? Math.max(0, Math.trunc(ops)) : 0;

    const { WIDTH, HEIGHT, nrules, chrulestring, pixels, wcolors } = this;
    let { chx, chy, chdir } = this;

    const trailCapacity = trail
      ? Math.min(
          Math.max(0, Math.trunc(trail.maxPoints)),
          Math.floor(trail.positions.length / 2),
        )
      : 0;
    let trailCount = trail
      ? Math.min(Math.max(0, Math.trunc(trail.count)), trailCapacity)
      : 0;
    const trailStride =
      trail && trailCapacity > 0
        ? Math.max(1, Math.ceil(count / trailCapacity))
        : 0;

    for (let op = 0; op < count; op++) {
      if (
        trail &&
        trailCount < trailCapacity &&
        op % trailStride === 0
      ) {
        trail.positions[trailCount * 2] = chx;
        trail.positions[trailCount * 2 + 1] = chy;
        trailCount++;
      }

      const index = chy * WIDTH + chx;

      // Read paint under chicken.
      let cuc = wcolors[index];
      const cturn = chrulestring.charAt(cuc) as RuleCharacter;

      // Update chicken colour.
      cuc = (cuc + 1) % nrules;

      // Update chicken direction: L/R quarter turns (±2), U half turn (4),
      // 0 straight (0), \ / eighth turns (∓1), all eight compass directions.
      chdir = (chdir + TURN_STEPS[cturn] + 8) % 8;

      // Paint the pixel at the current chicken position.
      pixels[index] = PALETTE_RGBA[cuc];
      wcolors[index] = cuc;

      // Move chicken, wrapping around the torus.
      chx = (WIDTH + chx + dirx[chdir]) % WIDTH;
      chy = (HEIGHT + chy + diry[chdir]) % HEIGHT;
    }

    this.chx = chx;
    this.chy = chy;
    this.chdir = chdir;
    this.totalOps += count;
    if (trail) trail.count = trailCount;
  }
}
