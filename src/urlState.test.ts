import { describe, expect, it } from "vitest";
import { DEFAULT_CHRULESTRING, DEFAULT_HEIGHT, DEFAULT_WIDTH } from "./chicken";
import {
  DEFAULT_FULLSCREEN_MODE,
  DEFAULT_TRAIL_COLOR,
  DEFAULT_TRAIL_EXPONENTIAL,
  DEFAULT_TRAIL_FADE_MS,
  DEFAULT_ZOOM_FACTOR,
  buildShareUrl,
  configsEqual,
  formatParamNumber,
  normalizeTrailColor,
  parseConfigFromSearch,
  parseIntegerParam,
  parseNonNegativeInteger,
  type AppConfig,
} from "./urlState";

const defaults: AppConfig = {
  rules: DEFAULT_CHRULESTRING,
  width: DEFAULT_WIDTH,
  height: DEFAULT_HEIGHT,
  trailColor: DEFAULT_TRAIL_COLOR,
  trailFadeMs: DEFAULT_TRAIL_FADE_MS,
  trailExponential: DEFAULT_TRAIL_EXPONENTIAL,
  zoomFactor: DEFAULT_ZOOM_FACTOR,
  zoomX: 0,
  zoomY: 0,
  fullscreenMode: DEFAULT_FULLSCREEN_MODE,
};

describe("parseConfigFromSearch", () => {
  it("returns the defaults when no parameters are present", () => {
    expect(parseConfigFromSearch("")).toEqual(defaults);
    expect(parseConfigFromSearch("?")).toEqual(defaults);
  });

  it("reads abbreviated rules, dimensions, trail and zoom parameters", () => {
    expect(
      parseConfigFromSearch(
        "?rs=RLRLR&w=320&h=180&tc=00ffaa&tf=250&te=1&zf=2.5&zx=12.5&zy=-7.25",
      ),
    ).toEqual({
      rules: "RLRLR",
      width: 320,
      height: 180,
      trailColor: "#00ffaa",
      trailFadeMs: 250,
      trailExponential: true,
      zoomFactor: 2.5,
      zoomX: 12.5,
      zoomY: -7.25,
      fullscreenMode: false,
    });
  });

  it("recognises fsm=true and false as full-screen mode", () => {
    expect(parseConfigFromSearch("?fsm=true").fullscreenMode).toBe(true);
    expect(parseConfigFromSearch("?fsm=1").fullscreenMode).toBe(true);
    expect(parseConfigFromSearch("?fsm=false").fullscreenMode).toBe(false);
    expect(parseConfigFromSearch("?fsm=0").fullscreenMode).toBe(false);
    expect(parseConfigFromSearch("?fsm=bogus").fullscreenMode).toBe(
      DEFAULT_FULLSCREEN_MODE,
    );
  });

  it("still reads legacy long parameter names and canonicalises nothing on parse", () => {
    expect(
      parseConfigFromSearch("?rules=RLR&width=320&height=180&theme=dark"),
    ).toEqual({
      ...defaults,
      rules: "RLR",
      width: 320,
      height: 180,
    });
  });

  it("accepts trail colours with or without '#' and shorthand hex", () => {
    expect(parseConfigFromSearch("?tc=%23FF8000").trailColor).toBe("#ff8000");
    expect(parseConfigFromSearch("?tc=FF8000").trailColor).toBe("#ff8000");
    expect(parseConfigFromSearch("?tc=f0a").trailColor).toBe("#ff00aa");
    expect(parseConfigFromSearch("?tc=notacolor").trailColor).toBe(
      DEFAULT_TRAIL_COLOR,
    );
  });

  it("supports trail fade values from zero upwards, including over 1000", () => {
    expect(parseConfigFromSearch("?tf=0").trailFadeMs).toBe(0);
    expect(parseConfigFromSearch("?tf=1000").trailFadeMs).toBe(1000);
    expect(parseConfigFromSearch("?tf=5000").trailFadeMs).toBe(5000);
    expect(parseConfigFromSearch("?tf=-5").trailFadeMs).toBe(
      DEFAULT_TRAIL_FADE_MS,
    );
    expect(parseConfigFromSearch("?tf=abc").trailFadeMs).toBe(
      DEFAULT_TRAIL_FADE_MS,
    );
  });

  it("parses boolean and zoom values with clamping and fallbacks", () => {
    expect(parseConfigFromSearch("?te=1").trailExponential).toBe(true);
    expect(parseConfigFromSearch("?te=true").trailExponential).toBe(true);
    expect(parseConfigFromSearch("?te=0").trailExponential).toBe(false);
    expect(parseConfigFromSearch("?te=bogus").trailExponential).toBe(
      DEFAULT_TRAIL_EXPONENTIAL,
    );

    expect(parseConfigFromSearch("?zf=1").zoomFactor).toBe(1);
    expect(parseConfigFromSearch("?zf=2.25").zoomFactor).toBe(2.25);
    expect(parseConfigFromSearch("?zf=999").zoomFactor).toBe(16);
    expect(parseConfigFromSearch("?zf=0.001").zoomFactor).toBe(0.25);
    expect(parseConfigFromSearch("?zf=0").zoomFactor).toBe(DEFAULT_ZOOM_FACTOR);
    expect(parseConfigFromSearch("?zf=abc").zoomFactor).toBe(
      DEFAULT_ZOOM_FACTOR,
    );

    // Offsets are clamped so the view centre stays within the canvas.
    expect(parseConfigFromSearch("?zx=9999&zy=-9999").zoomX).toBe(320);
    expect(parseConfigFromSearch("?zx=9999&zy=-9999").zoomY).toBe(-180);
    expect(parseConfigFromSearch("?zx=abc&zy=1.5").zoomX).toBe(0);
    expect(parseConfigFromSearch("?zx=abc&zy=1.5").zoomY).toBe(1.5);
  });

  it("uppercases rule strings and accepts L, R, U, / and \\", () => {
    expect(parseConfigFromSearch("?rs=rlrlr").rules).toBe("RLRLR");
    expect(parseConfigFromSearch("?rs=r1l!xR").rules).toBe("RLR");
    expect(parseConfigFromSearch("?rs=r%2Fl%5CxR").rules).toBe("R/L\\R");
    expect(parseConfigFromSearch("?rs=u1R%2Fl").rules).toBe("UR/L");
    expect(parseConfigFromSearch("?rs=r0l%2Fu").rules).toBe("R0L/U");
    expect(parseConfigFromSearch("?rs=/\\/\\").rules).toBe("/\\/\\");
    expect(parseConfigFromSearch("?rs=LRRRRRRRRRRRR")).toEqual({
      ...defaults,
      rules: "LRRRRRRRRRRR",
    });
  });

  it("falls back per field when individual values are invalid", () => {
    expect(parseConfigFromSearch("?rs=RLX&w=320&h=200")).toEqual({
      ...defaults,
      rules: "RL",
      width: 320,
      height: 200,
    });
    expect(parseConfigFromSearch("?rs=&w=abc&h=200")).toEqual({
      ...defaults,
      rules: "RL",
      height: 200,
    });
    expect(parseConfigFromSearch("?rs=xyz&w=320")).toEqual({
      ...defaults,
      width: 320,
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

    expect(parseNonNegativeInteger("0")).toBe(0);
    expect(parseNonNegativeInteger("5000")).toBe(5000);
    expect(parseNonNegativeInteger("-1")).toBeNull();
    expect(parseNonNegativeInteger("1.5")).toBeNull();
    expect(parseNonNegativeInteger(null)).toBeNull();

    expect(parseConfigFromSearch("?w=0&h=-4")).toEqual(defaults);
  });

  it("falls back to default dimensions when the pixel budget is exceeded", () => {
    expect(parseConfigFromSearch("?rs=LLRR&w=4096&h=2048")).toEqual({
      ...defaults,
      rules: "LLRR",
    });

    // 4096 × 1024 is exactly the maximum allowed number of pixels.
    expect(parseConfigFromSearch("?w=4096&h=1024")).toEqual({
      ...defaults,
      width: 4096,
      height: 1024,
    });
  });
});

describe("normalizeTrailColor", () => {
  it("normalises hex colours and rejects invalid strings", () => {
    expect(normalizeTrailColor("#FF0000")).toBe("#ff0000");
    expect(normalizeTrailColor("0f0")).toBe("#00ff00");
    expect(normalizeTrailColor("zzzzzz")).toBeNull();
    expect(normalizeTrailColor(null)).toBeNull();
  });
});

describe("buildShareUrl", () => {
  it("writes all settings using abbreviated parameter names", () => {
    const config: AppConfig = {
      rules: "RLRLR",
      width: 800,
      height: 450,
      trailColor: "#ffaa00",
      trailFadeMs: 500,
      trailExponential: true,
      zoomFactor: 2,
      zoomX: 10.5,
      zoomY: -4.25,
      fullscreenMode: false,
    };
    const url = buildShareUrl("https://example.com/chicken/", config);

    expect(url.pathname).toBe("/chicken/");
    expect(url.searchParams.get("rs")).toBe("RLRLR");
    expect(url.searchParams.get("w")).toBe("800");
    expect(url.searchParams.get("h")).toBe("450");
    expect(url.searchParams.get("tc")).toBe("ffaa00");
    expect(url.searchParams.get("tf")).toBe("500");
    expect(url.searchParams.get("te")).toBe("1");
    expect(url.searchParams.get("zf")).toBe("2.0");
    expect(url.searchParams.get("zx")).toBe("10.5");
    expect(url.searchParams.get("zy")).toBe("-4.25");
    expect(url.search).toBe(
      "?rs=RLRLR&w=800&h=450&tc=ffaa00&tf=500&te=1&zf=2.0&zx=10.5&zy=-4.25",
    );
  });

  it("writes defaults for every parameter, including zf", () => {
    const url = buildShareUrl("https://example.com/", defaults);
    const trailColor = DEFAULT_TRAIL_COLOR.replace(/^#/, "").toLowerCase();
    const zoomText = formatParamNumber(DEFAULT_ZOOM_FACTOR);
    const zoomFactor = zoomText.includes(".") ? zoomText : `${zoomText}.0`;
    expect(url.search).toBe(
      `?rs=RL&w=640&h=360&tc=${trailColor}&tf=${DEFAULT_TRAIL_FADE_MS}&te=${
        DEFAULT_TRAIL_EXPONENTIAL ? "1" : "0"
      }&zf=${zoomFactor}&zx=0&zy=0`,
    );
  });

  it("includes fsm=true only when fullscreen mode is enabled", () => {
    const withFullscreen = buildShareUrl("https://example.com/", {
      ...defaults,
      fullscreenMode: true,
    });
    expect(withFullscreen.searchParams.get("fsm")).toBe("true");

    const withoutFullscreen = buildShareUrl(
      "https://example.com/?fsm=true&foo=bar",
      { ...defaults, fullscreenMode: false },
    );
    expect(withoutFullscreen.searchParams.get("fsm")).toBeNull();
    expect(withoutFullscreen.searchParams.get("foo")).toBe("bar");
  });

  it("round-trips rule strings containing slash and backslash", () => {
    const url = buildShareUrl("https://example.com/chicken/", {
      ...defaults,
      rules: "R/\\L",
    });
    expect(url.searchParams.get("rs")).toBe("R/\\L");
    expect(parseConfigFromSearch(url.search).rules).toBe("R/\\L");
  });

  it("updates existing parameters, removes legacy aliases, and preserves unrelated ones and the hash", () => {
    const url = buildShareUrl(
      "https://example.com/chicken/?rules=RL&width=640&height=360&theme=dark#stage",
      {
        ...defaults,
        rules: "LLRR",
        width: 1024,
        height: 768,
      },
    );

    expect(url.searchParams.get("rs")).toBe("LLRR");
    expect(url.searchParams.get("w")).toBe("1024");
    expect(url.searchParams.get("h")).toBe("768");
    expect(url.searchParams.get("rules")).toBeNull();
    expect(url.searchParams.get("width")).toBeNull();
    expect(url.searchParams.get("height")).toBeNull();
    expect(url.searchParams.get("theme")).toBe("dark");
    expect(url.searchParams.getAll("rs")).toHaveLength(1);
    expect(url.hash).toBe("#stage");
  });
});

describe("configsEqual", () => {
  it("compares every setting", () => {
    const base = { ...defaults };
    expect(configsEqual(base, { ...base })).toBe(true);
    expect(configsEqual(base, { ...base, rules: "R" })).toBe(false);
    expect(configsEqual(base, { ...base, width: 641 })).toBe(false);
    expect(configsEqual(base, { ...base, height: 361 })).toBe(false);
    expect(configsEqual(base, { ...base, trailColor: "#000000" })).toBe(false);
    expect(configsEqual(base, { ...base, trailFadeMs: 0 })).toBe(false);
    expect(
      configsEqual(base, {
        ...base,
        trailExponential: !DEFAULT_TRAIL_EXPONENTIAL,
      }),
    ).toBe(false);
    expect(
      configsEqual(base, { ...base, zoomFactor: DEFAULT_ZOOM_FACTOR + 1 }),
    ).toBe(false);
    expect(configsEqual(base, { ...base, zoomX: 1 })).toBe(false);
    expect(configsEqual(base, { ...base, zoomY: -1 })).toBe(false);
    expect(
      configsEqual(base, {
        ...base,
        fullscreenMode: !DEFAULT_FULLSCREEN_MODE,
      }),
    ).toBe(false);
  });
});
