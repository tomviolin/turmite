import { describe, expect, it } from "vitest";
import { DEFAULT_CHRULESTRING, DEFAULT_HEIGHT, DEFAULT_WIDTH } from "./chicken";
import {
  buildShareUrl,
  configsEqual,
  parseConfigFromSearch,
  parseIntegerParam,
} from "./urlState";

describe("parseConfigFromSearch", () => {
  it("returns the chicken.c defaults when no parameters are present", () => {
    expect(parseConfigFromSearch("")).toEqual({
      rules: DEFAULT_CHRULESTRING,
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
    });
    expect(parseConfigFromSearch("?")).toEqual({
      rules: "RL",
      width: 640,
      height: 360,
    });
  });

  it("reads rules, width and height from the query string", () => {
    expect(parseConfigFromSearch("?rules=RLRLR&width=320&height=180")).toEqual({
      rules: "RLRLR",
      width: 320,
      height: 180,
    });
  });

  it("uppercases rule strings and accepts L, R, U, / and \\", () => {
    expect(parseConfigFromSearch("?rules=rlrlr").rules).toBe("RLRLR");
    expect(parseConfigFromSearch("?rules=r1l!xR").rules).toBe("RLR");
    expect(parseConfigFromSearch("?rules=r%2Fl%5CxR").rules).toBe("R/L\\R");
    expect(parseConfigFromSearch("?rules=u1R%2Fl").rules).toBe("UR/L");
    expect(parseConfigFromSearch("?rules=/\\/\\").rules).toBe("/\\/\\");
    expect(parseConfigFromSearch("?rules=LRRRRRRRRRRRR")).toEqual({
      rules: "LRRRRRRRRRRR",
      width: 640,
      height: 360,
    });
  });

  it("falls back per field when individual values are invalid", () => {
    expect(parseConfigFromSearch("?rules=RLX&width=320&height=200")).toEqual({
      rules: "RL",
      width: 320,
      height: 200,
    });
    expect(parseConfigFromSearch("?rules=&width=abc&height=200")).toEqual({
      rules: "RL",
      width: 640,
      height: 200,
    });
    expect(parseConfigFromSearch("?rules=xyz&width=320")).toEqual({
      rules: "RL",
      width: 320,
      height: 360,
    });
  });

  it("rejects dimensions that are out of range or not whole numbers", () => {
    expect(parseIntegerParam("1")).toBe(1);
    expect(parseIntegerParam("4096")).toBe(4096);
    expect(parseIntegerParam("0640")).toBe(640);

    expect(parseIntegerParam("0")).toBeNull();
    expect(parseIntegerParam("-5")).toBeNull();
    expect(parseIntegerParam("12.5")).toBeNull();
    expect(parseIntegerParam("1e3")).toBeNull();
    expect(parseIntegerParam("4097")).toBeNull();
    expect(parseIntegerParam("abc")).toBeNull();
    expect(parseIntegerParam(null)).toBeNull();

    expect(parseConfigFromSearch("?width=0&height=-4")).toEqual({
      rules: "RL",
      width: 640,
      height: 360,
    });
  });

  it("falls back to default dimensions when the pixel budget is exceeded", () => {
    expect(parseConfigFromSearch("?rules=LLRR&width=4096&height=2048")).toEqual({
      rules: "LLRR",
      width: 640,
      height: 360,
    });

    // 4096 × 1024 is exactly the maximum allowed number of pixels.
    expect(parseConfigFromSearch("?width=4096&height=1024")).toEqual({
      rules: "RL",
      width: 4096,
      height: 1024,
    });
  });
});

describe("buildShareUrl", () => {
  it("writes rules, width and height into a fresh URL", () => {
    const url = buildShareUrl("https://example.com/chicken/", {
      rules: "RLRLR",
      width: 800,
      height: 450,
    });

    expect(url.pathname).toBe("/chicken/");
    expect(url.searchParams.get("rules")).toBe("RLRLR");
    expect(url.searchParams.get("width")).toBe("800");
    expect(url.searchParams.get("height")).toBe("450");
    expect(url.search).toBe("?rules=RLRLR&width=800&height=450");
  });

  it("round-trips rule strings containing slash and backslash", () => {
    const url = buildShareUrl("https://example.com/chicken/", {
      rules: "R/\\L",
      width: 640,
      height: 360,
    });
    expect(url.searchParams.get("rules")).toBe("R/\\L");
    expect(parseConfigFromSearch(url.search).rules).toBe("R/\\L");
  });

  it("updates existing parameters while preserving unrelated ones and the hash", () => {
    const url = buildShareUrl(
      "https://example.com/chicken/?rules=RL&width=640&height=360&theme=dark#stage",
      { rules: "LLRR", width: 1024, height: 768 },
    );

    expect(url.searchParams.get("rules")).toBe("LLRR");
    expect(url.searchParams.get("width")).toBe("1024");
    expect(url.searchParams.get("height")).toBe("768");
    expect(url.searchParams.get("theme")).toBe("dark");
    expect(url.searchParams.getAll("rules")).toHaveLength(1);
    expect(url.hash).toBe("#stage");
  });
});

describe("configsEqual", () => {
  it("compares all three parameters", () => {
    const base = { rules: "RL", width: 640, height: 360 };
    expect(configsEqual(base, { ...base })).toBe(true);
    expect(configsEqual(base, { ...base, rules: "R" })).toBe(false);
    expect(configsEqual(base, { ...base, width: 641 })).toBe(false);
    expect(configsEqual(base, { ...base, height: 361 })).toBe(false);
  });
});
