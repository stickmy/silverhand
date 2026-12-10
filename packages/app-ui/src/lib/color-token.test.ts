import { afterEach, describe, expect, it } from "vitest";
import { readColorToken, toLegacyColor } from "./color-token";

const origDocument = globalThis.document;
const origGetComputedStyle = globalThis.getComputedStyle;

afterEach(() => {
  globalThis.document = origDocument;
  globalThis.getComputedStyle = origGetComputedStyle;
});

function installDomStub(tokens: Record<string, string>, probeColor: (raw: string) => string): void {
  const probe = {
    isConnected: true,
    parentNode: null as unknown,
    style: { color: "", display: "" },
    setAttribute() {},
  };
  const root = {
    appendChild(child: typeof probe) {
      child.parentNode = root;
    },
  };
  globalThis.document = {
    documentElement: root,
    createElement: () => probe,
  } as unknown as Document;
  globalThis.getComputedStyle = ((el: unknown) => {
    if (el === root) {
      return {
        getPropertyValue: (name: string) => tokens[name] ?? "",
      };
    }
    return {
      color: probeColor(probe.style.color),
    };
  }) as unknown as typeof getComputedStyle;
}

describe("toLegacyColor", () => {
  it("converts opaque color(srgb ...) to rgba()", () => {
    expect(toLegacyColor("color(srgb 1 0.5 0)")).toBe("rgba(255, 128, 0, 1)");
  });

  it("converts translucent color(srgb ... / a) and clamps out-of-range channels", () => {
    expect(toLegacyColor("color(srgb 0.0941176 0.0941176 0.105882 / 0.12)")).toBe(
      "rgba(24, 24, 27, 0.12)",
    );
    expect(toLegacyColor("color(srgb 1.2 -0.1 0 / 0.5)")).toBe("rgba(255, 0, 0, 0.5)");
  });

  it("passes through hex and rgb/rgba strings untouched", () => {
    expect(toLegacyColor("#18181b")).toBe("#18181b");
    expect(toLegacyColor("rgb(24, 24, 27)")).toBe("rgb(24, 24, 27)");
    expect(toLegacyColor("rgba(24, 24, 27, 0.5)")).toBe("rgba(24, 24, 27, 0.5)");
  });
});

describe("readColorToken", () => {
  it("returns fallback when document is absent or token is unset", () => {
    expect(readColorToken("--border", "#abcdef")).toBe("#abcdef");
    installDomStub({}, () => "");
    expect(readColorToken("--border", "#abcdef")).toBe("#abcdef");
  });

  it("resolves derived color-mix tokens via probe and normalizes color(srgb ...)", () => {
    installDomStub(
      { "--border": "color-mix(in srgb, var(--text-primary) 12%, transparent)" },
      (raw) => (raw === "var(--border)" ? "color(srgb 0 0.5 1 / 0.25)" : ""),
    );
    expect(readColorToken("--border", "#000000")).toBe("rgba(0, 128, 255, 0.25)");
  });

  it("falls back to declared literal when probe does not evaluate var()", () => {
    installDomStub({ "--bg-base": "#112233" }, () => "");
    expect(readColorToken("--bg-base", "#000000")).toBe("#112233");
  });
});
