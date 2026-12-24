import { describe, expect, it } from "vitest";
import {
  ChickenSimulation,
  DEFAULT_CHRULESTRING,
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  INITIAL_CHDIR,
  MAX_DIMENSION,
  MAX_PIXELS,
  MAX_RULES,
  OPS_PER_FRAME_DEFAULT,
  OPS_PER_FRAME_MAX,
  PALETTE,
  PALETTE_RGBA,
  argbToRgba,
  isValidCanvasSize,
  normalizeRuleString,
  sanitizeRuleString,
} from "./chicken";

describe("C constants and helpers", () => {
  it("keeps the defaults and palette from chicken.c", () => {
    expect(DEFAULT_WIDTH).toBe(640);
    expect(DEFAULT_HEIGHT).toBe(360);
    expect(DEFAULT_CHRULESTRING).toBe("RL");
    expect(OPS_PER_FRAME_DEFAULT).toBe(1000);
    expect(INITIAL_CHDIR).toBe(2);
    expect(PALETTE).toHaveLength(12);
    expect(PALETTE[0]).toBe(0xff103018);
    expect(PALETTE[11]).toBe(0xffffffff);
  });

  it("converts ARGB palette entries to Canvas RGBA words", () => {
    expect(argbToRgba(0xff101018)).toBe(0xff181010);
    expect(PALETTE_RGBA[0]).toBe(0xff183010);
    expect(PALETTE_RGBA[1]).toBe(0xff4639e6); // red #E63946
    expect(PALETTE_RGBA[10]).toBe(0xffd4f500); // mint #00F5D4
  });

  it("sanitises rule strings by ignoring invalid characters and uppercasing", () => {
    expect(sanitizeRuleString("RL")).toBe("RL");
    expect(sanitizeRuleString("rlrlr")).toBe("RLRLR");
    expect(sanitizeRuleString("L")).toBe("L");
    expect(sanitizeRuleString("R".repeat(MAX_RULES))).toBe("R".repeat(MAX_RULES));

    // Straight, U-turns and eighth-turn characters are accepted and preserved.
    expect(sanitizeRuleString("/")).toBe("/");
    expect(sanitizeRuleString("\\")).toBe("\\");
    expect(sanitizeRuleString("u")).toBe("U");
    expect(sanitizeRuleString("0")).toBe("0");
    expect(sanitizeRuleString("r0l")).toBe("R0L");
    expect(sanitizeRuleString("r/l\\l")).toBe("R/L\\L");
    expect(sanitizeRuleString("r/u\\l")).toBe("R/U\\L");
    expect(sanitizeRuleString("RLU0/\\X!R")).toBe("RLU0/\\R");

    expect(sanitizeRuleString("")).toBe("");
    expect(sanitizeRuleString("RLX")).toBe("RL");
    expect(sanitizeRuleString("r1l 2r!")).toBe("RLR");
    expect(sanitizeRuleString("xyz")).toBe("");
    expect(sanitizeRuleString("hello world")).toBe("LLRL");
    expect(sanitizeRuleString("hello / world")).toBe("LL/RL");
    expect(sanitizeRuleString("LRLRLRLRLRLRRL")).toBe("LRLRLRLRLRLR"); // 12-char cap
    expect(sanitizeRuleString("/\\/\\/\\/\\/\\/\\/\\")).toBe("/\\/\\/\\/\\/\\/\\"); // 12-char cap
  });

  it("normalises rule strings and returns null only when nothing usable remains", () => {
    expect(normalizeRuleString("RL")).toBe("RL");
    expect(normalizeRuleString("rlrlr")).toBe("RLRLR");
    expect(normalizeRuleString("RLX")).toBe("RL");
    expect(normalizeRuleString("r1l 2r!")).toBe("RLR");
    expect(normalizeRuleString("r/l\\r")).toBe("R/L\\R");
    expect(normalizeRuleString("r/u\\u")).toBe("R/U\\U");
    expect(normalizeRuleString("0")).toBe("0");
    expect(normalizeRuleString("r0u/l")).toBe("R0U/L");
    expect(normalizeRuleString("R".repeat(MAX_RULES + 1))).toBe("R".repeat(MAX_RULES));

    expect(normalizeRuleString("")).toBeNull();
    expect(normalizeRuleString("xyz 123")).toBeNull();
  });

  it("validates dimension and canvas-size bounds", () => {
    expect(isValidCanvasSize(1, 1)).toBe(true);
    expect(isValidCanvasSize(640, 360)).toBe(true);
    expect(isValidCanvasSize(MAX_DIMENSION, 1024)).toBe(true); // exactly MAX_PIXELS

    expect(isValidCanvasSize(0, 100)).toBe(false);
    expect(isValidCanvasSize(100, -1)).toBe(false);
    expect(isValidCanvasSize(1.5, 100)).toBe(false);
    expect(isValidCanvasSize(MAX_DIMENSION + 1, 10)).toBe(false);
    expect(isValidCanvasSize(4096, 1025)).toBe(false);
    expect(MAX_PIXELS).toBe(4_194_304);
  });
});

describe("ChickenSimulation", () => {
  it("starts in the middle of the canvas, facing east, on a blank background", () => {
    const sim = new ChickenSimulation(640, 360, "RL");

    expect(sim.WIDTH).toBe(640);
    expect(sim.HEIGHT).toBe(360);
    expect(sim.chrulestring).toBe("RL");
    expect(sim.nrules).toBe(2);
    expect(sim.chx).toBe(320);
    expect(sim.chy).toBe(180);
    expect(sim.chdir).toBe(2);
    expect(sim.totalOps).toBe(0);
    expect(sim.pixels.every((pixel) => pixel === PALETTE_RGBA[0])).toBe(true);
    expect(sim.wcolors.every((color) => color === 0)).toBe(true);
  });

  it("turns quarter-turns for L/R, half-turns for U and eighth-turns for \\ and /", () => {
    // Start in the centre of a 9×9 canvas facing east (chdir 2).
    const cases: Array<[rules: string, expectedChdir: number, x: number, y: number]> = [
      ["R", 4, 4, 5], // east -> south (90° right)
      ["L", 0, 4, 3], // east -> north (90° left)
      ["U", 6, 3, 4], // east -> west (180°)
      ["u", 6, 3, 4], // lowercase u behaves as U
      ["0", 2, 5, 4], // east stays east (no turn), moves straight
      ["/", 3, 5, 5], // east -> south-east (45° right)
      ["\\", 1, 5, 3], // east -> north-east (45° left)
    ];

    for (const [rules, expectedChdir, x, y] of cases) {
      const sim = new ChickenSimulation(9, 9, rules);
      expect(sim.chdir).toBe(2);
      sim.applyRules(1);
      expect(sim.chdir).toBe(expectedChdir);
      expect(sim.chx).toBe(x);
      expect(sim.chy).toBe(y);
    }

    // Four eighth-turns make a half turn; eight return to east.
    const spin = new ChickenSimulation(9, 9, "/");
    spin.applyRules(4);
    expect(spin.chdir).toBe(6); // east -> west
    spin.applyRules(4);
    expect(spin.chdir).toBe(2); // back to east
  });

  it("follows the default RL rules with quarter turns on the torus", () => {
    const sim = new ChickenSimulation(640, 360, "RL");

    // Step 1: paint the start cell red, turn right (east -> south), move.
    sim.applyRules(1);
    expect(sim.chx).toBe(320);
    expect(sim.chy).toBe(181);
    expect(sim.chdir).toBe(4);
    expect(sim.wcolors[180 * 640 + 320]).toBe(1);
    expect(sim.pixels[180 * 640 + 320]).toBe(PALETTE_RGBA[1]);

    // Step 2: fresh cell again uses R (south -> west), move.
    sim.applyRules(1);
    expect(sim.chx).toBe(319);
    expect(sim.chy).toBe(181);
    expect(sim.chdir).toBe(6);

    // Step 5 returns to the red start cell, where L turns left (east -> north
    // after step 4 faces east) and resets it to the background colour.
    sim.applyRules(3);
    expect(sim.chx).toBe(320);
    expect(sim.chy).toBe(179);
    expect(sim.chdir).toBe(0);
    expect(sim.wcolors[180 * 640 + 320]).toBe(0);
    expect(sim.pixels[180 * 640 + 320]).toBe(PALETTE_RGBA[0]);
    expect(sim.totalOps).toBe(5);
  });

  it("advances states modulo nrules and wraps around a small torus", () => {
    const sim = new ChickenSimulation(5, 3, "RLR");
    sim.applyRules(400);

    expect(sim.chx).toBeGreaterThanOrEqual(0);
    expect(sim.chx).toBeLessThan(5);
    expect(sim.chy).toBeGreaterThanOrEqual(0);
    expect(sim.chy).toBeLessThan(3);
    expect(sim.chdir).toBeGreaterThanOrEqual(0);
    expect(sim.chdir).toBeLessThan(8);
    expect(sim.totalOps).toBe(400);

    for (let i = 0; i < 5 * 3; i++) {
      expect(sim.wcolors[i]).toBeLessThan(3);
      expect(sim.pixels[i]).toBe(PALETTE_RGBA[sim.wcolors[i]]);
    }
  });

  it("is deterministic for a longer run with a repeating rule", () => {
    const a = new ChickenSimulation(31, 23, "RLRLR");
    const b = new ChickenSimulation(31, 23, "RLRLR");

    a.applyRules(10_000);
    b.applyRules(10_000);

    expect(a.chx).toBe(b.chx);
    expect(a.chy).toBe(b.chy);
    expect(a.chdir).toBe(b.chdir);
    expect([...a.pixels]).toEqual([...b.pixels]);
    expect([...a.wcolors]).toEqual([...b.wcolors]);
  });

  it("resets pixels, logical colours and chicken state", () => {
    const sim = new ChickenSimulation(64, 36, "RLRLR");
    sim.applyRules(5_000);
    sim.reset();

    expect(sim.chx).toBe(32);
    expect(sim.chy).toBe(18);
    expect(sim.chdir).toBe(INITIAL_CHDIR);
    expect(sim.totalOps).toBe(0);
    expect(sim.pixels.every((pixel) => pixel === PALETTE_RGBA[0])).toBe(true);
    expect(sim.wcolors.every((color) => color === 0)).toBe(true);
  });

  it("resets at a specified cell while restoring the initial direction and blank canvas", () => {
    const sim = new ChickenSimulation(64, 36, "RLRLR");
    sim.applyRules(5_000);

    sim.reset(10, 20);
    expect(sim.chx).toBe(10);
    expect(sim.chy).toBe(20);
    expect(sim.chdir).toBe(INITIAL_CHDIR);
    expect(sim.totalOps).toBe(0);
    expect(sim.pixels.every((pixel) => pixel === PALETTE_RGBA[0])).toBe(true);
    expect(sim.wcolors.every((color) => color === 0)).toBe(true);

    // Out-of-range coordinates are clamped to the canvas bounds.
    sim.reset(-5, 999);
    expect(sim.chx).toBe(0);
    expect(sim.chy).toBe(35);
  });

  it("records visited cells into an optional trail recorder", () => {
    const sim = new ChickenSimulation(32, 16, "R");
    const positions = new Float32Array(10 * 2);
    const recorder = { positions, maxPoints: 5, count: 0 };

    sim.applyRules(10, recorder);
    expect(recorder.count).toBe(5);
    expect(positions[0]).toBe(16); // first recorded cell is the start cell
    expect(positions[1]).toBe(8);
    for (let i = 0; i < recorder.count; i++) {
      expect(positions[i * 2]).toBeGreaterThanOrEqual(0);
      expect(positions[i * 2]).toBeLessThan(32);
      expect(positions[i * 2 + 1]).toBeGreaterThanOrEqual(0);
      expect(positions[i * 2 + 1]).toBeLessThan(16);
    }

    // Capacity is respected even when a frame performs many operations.
    const capped = { positions: new Float32Array(4 * 2), maxPoints: 2, count: 0 };
    sim.reset(0, 0);
    sim.applyRules(100, capped);
    expect(capped.count).toBe(2);
    expect(capped.positions[0]).toBe(0);
    expect(capped.positions[1]).toBe(0);
  });

  it("clamps OPS_PER_FRAME and handles edge values", () => {
    expect(new ChickenSimulation(8, 8, "RL", 0).OPS_PER_FRAME).toBe(1);
    expect(new ChickenSimulation(8, 8, "RL", 99_000_000).OPS_PER_FRAME).toBe(
      OPS_PER_FRAME_MAX,
    );

    const sim = new ChickenSimulation(8, 8, "RL");
    sim.applyRules(0);
    expect(sim.totalOps).toBe(0);
    sim.applyRules(-5);
    expect(sim.totalOps).toBe(0);
  });

  it("rejects invalid constructor arguments", () => {
    expect(() => new ChickenSimulation(0, 10, "RL")).toThrow(RangeError);
    expect(() => new ChickenSimulation(10, 5000, "RL")).toThrow(RangeError);
    expect(() => new ChickenSimulation(4096, 2048, "RL")).toThrow(RangeError);
    expect(() => new ChickenSimulation(10, 10, "xyz")).toThrow(RangeError);
    expect(() => new ChickenSimulation(10, 10, "")).toThrow(RangeError);

    // Other characters are ignored rather than rejected.
    const sim = new ChickenSimulation(10, 10, "r1l!r");
    expect(sim.chrulestring).toBe("RLR");
    expect(sim.nrules).toBe(3);

    const diagonal = new ChickenSimulation(10, 10, "r/l\\!x");
    expect(diagonal.chrulestring).toBe("R/L\\");
    expect(diagonal.nrules).toBe(4);

    const withUturn = new ChickenSimulation(10, 10, "r/u\\!x");
    expect(withUturn.chrulestring).toBe("R/U\\");
    expect(withUturn.nrules).toBe(4);

    const withStraight = new ChickenSimulation(10, 10, "r0l!x");
    expect(withStraight.chrulestring).toBe("R0L");
    expect(withStraight.nrules).toBe(3);
  });
});
