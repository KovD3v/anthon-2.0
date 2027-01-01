import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as gatewayStub from "./ai-gateway-browser-stub";
import * as zodV3Stub from "./zod-v3-browser-stub";

// The browser build resolves these two packages to the stubs (next.config.ts).
// A dependency update that needs more from them must fail here first.
const require = createRequire(import.meta.url);
const STUBBED = {
  "@ai-sdk/gateway": gatewayStub,
  "zod/v3": zodV3Stub,
} as const;
// Every installed package the browser chat engine loads that may import them.
const BROWSER_PACKAGES = ["ai", "@ai-sdk/provider-utils", "@ai-sdk/react"];

function packageFiles(name: string): string[] {
  let entry: string;
  try {
    entry = require.resolve(name);
  } catch {
    return [];
  }
  const dist = dirname(entry);
  return readdirSync(dist, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.m?js$/.test(file) && !file.includes("test"))
    .map((file) => join(dist, file));
}

function importsOf(specifier: string) {
  const escaped = specifier.replace(/[/.]/g, "\\$&");
  const named = new RegExp(
    `import\\s*\\{([^}]*)\\}\\s*from\\s*["']${escaped}["']`,
    "g",
  );
  const any = new RegExp(
    `(?:from|import|require\\()\\s*["']${escaped}["']`,
    "g",
  );
  const names = new Set<string>();
  let anyCount = 0;
  let namedCount = 0;
  for (const name of BROWSER_PACKAGES) {
    for (const file of packageFiles(name)) {
      const source = readFileSync(file, "utf8");
      anyCount += source.match(any)?.length ?? 0;
      for (const match of source.matchAll(named)) {
        namedCount += 1;
        for (const binding of match[1].split(",")) {
          const imported = binding.trim().split(/\s+as\s+/)[0];
          if (imported) names.add(imported);
        }
      }
    }
  }
  return { names: [...names].sort(), anyCount, namedCount };
}

describe("browser stubs for the AI SDK", () => {
  it.each(Object.keys(STUBBED) as (keyof typeof STUBBED)[])(
    "provide every name the AI SDK imports from %s",
    (specifier) => {
      const { names, anyCount, namedCount } = importsOf(specifier);
      expect(names.length).toBeGreaterThan(0);
      // A namespace, default or dynamic import could read anything: refuse it.
      expect(anyCount).toBe(namedCount);
      for (const name of names) {
        expect(STUBBED[specifier], `${specifier} -> ${name}`).toHaveProperty(
          name,
        );
      }
    },
  );

  // `next dev` runs this check on every export of a loaded module. An export
  // that throws while it is inspected stops the chat engine from loading.
  it("survive the inspection of the development server", () => {
    const { isLikelyComponentType } =
      require("next/dist/compiled/react-refresh/runtime") as {
        isLikelyComponentType: (value: unknown) => boolean;
      };
    for (const stub of Object.values(STUBBED)) {
      for (const [name, value] of Object.entries(stub)) {
        expect(() => isLikelyComponentType(value), name).not.toThrow();
      }
    }
  });

  it("keeps the real Zod 3 type kinds", async () => {
    const real = await vi.importActual<typeof import("zod/v3")>("zod/v3");
    expect(zodV3Stub.ZodFirstPartyTypeKind).toEqual({
      ...real.ZodFirstPartyTypeKind,
    });
  });

  it("never recognises an error as a Gateway error", () => {
    const error = new Error("boom");
    expect(gatewayStub.GatewayError.isInstance(error)).toBe(false);
    expect(gatewayStub.GatewayAuthenticationError.isInstance(error)).toBe(
      false,
    );
    expect(() => gatewayStub.createGateway()).toThrow(/server/);
    expect(() => gatewayStub.gateway()).toThrow(/server/);
  });
});

describe("zod locale patch", () => {
  // bun drops patches/zod@<version>.patch without a warning when zod changes
  // version, and the browser chat silently grows by about 26 KB gzipped.
  it("still ships only the default locale", async () => {
    const { z } = await vi.importActual<typeof import("zod")>("zod");
    const { version } = require("zod/package.json") as { version: string };
    expect(
      Object.keys(z.locales),
      `zod ${version} is not patched: run "bun install", or after a zod update redo patches/zod@${version}.patch and its patchedDependencies entry, or remove both`,
    ).toEqual(["en"]);
    expect(z.string().safeParse(1).error?.issues[0]?.message).toBe(
      "Invalid input: expected string, received number",
    );
  });
});
