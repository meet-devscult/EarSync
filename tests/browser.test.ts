import { afterEach, describe, expect, it, vi } from "vitest";
import { detectCaptureBrowser } from "../src/lib/ui";

const stub = (userAgent: string, brands?: { brand: string }[]) =>
  vi.stubGlobal("navigator", { userAgent, userAgentData: brands ? { brands } : undefined });

afterEach(() => vi.unstubAllGlobals());

describe("detectCaptureBrowser", () => {
  it("allows Chrome (UA-CH brands)", () => {
    stub("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131.0 Safari/537.36", [{ brand: "Google Chrome" }, { brand: "Chromium" }]);
    expect(detectCaptureBrowser().canShareTabAudio).toBe(true);
  });
  it("allows Chromium-based browsers without brands (UA fallback)", () => {
    stub("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131.0 Safari/537.36");
    expect(detectCaptureBrowser().canShareTabAudio).toBe(true);
  });
  it("blocks Zen / Firefox", () => {
    stub("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0");
    const r = detectCaptureBrowser();
    expect(r.canShareTabAudio).toBe(false);
    expect(r.name).toMatch(/Firefox/);
  });
  it("blocks desktop Safari", () => {
    stub("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15");
    expect(detectCaptureBrowser()).toEqual({ canShareTabAudio: false, name: "Safari" });
  });
});
