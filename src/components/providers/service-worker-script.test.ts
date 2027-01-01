import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const publicDir = path.join(process.cwd(), "public");
const swSource = readFileSync(path.join(publicDir, "sw.js"), "utf8");
const offlineHtml = readFileSync(path.join(publicDir, "offline.html"), "utf8");

type Listener = (event: Record<string, unknown>) => void;

function loadServiceWorker(existingCaches: string[] = []) {
  const listeners = new Map<string, Listener>();
  const cache = { addAll: vi.fn(async () => undefined) };
  const caches = {
    open: vi.fn(async () => cache),
    keys: vi.fn(async () => existingCaches),
    delete: vi.fn(async () => true),
    match: vi.fn(async () => undefined),
  };
  const self = {
    location: { origin: "https://anthon.test" },
    addEventListener: (type: string, listener: Listener) =>
      listeners.set(type, listener),
    skipWaiting: vi.fn(async () => undefined),
    clients: { claim: vi.fn(async () => undefined) },
  };
  runInNewContext(swSource, { self, caches, URL, Response, fetch: vi.fn() });

  async function dispatch(type: string, extra: Record<string, unknown> = {}) {
    let pending: Promise<unknown> = Promise.resolve();
    const respondWith = vi.fn();
    listeners.get(type)?.({
      ...extra,
      waitUntil: (promise: Promise<unknown>) => {
        pending = promise;
      },
      respondWith,
    });
    await pending;
    return { respondWith };
  }

  return { cache, caches, dispatch };
}

function localAssetsOf(html: string) {
  return [...html.matchAll(/\s(?:src|href)="(\/[^"]*)"/g)].map(
    (match) => match[1],
  );
}

describe("service worker precache", () => {
  it("installs only the offline page and the assets it loads", async () => {
    const { cache, caches, dispatch } = loadServiceWorker();

    await dispatch("install");

    const [cacheName] = caches.open.mock.calls[0] as unknown as [string];
    expect(cacheName).not.toBe("anthon-offline-v1");
    expect(localAssetsOf(offlineHtml)).toEqual(["/icon-192.png"]);
    expect(cache.addAll).toHaveBeenCalledWith([
      "/offline.html",
      ...localAssetsOf(offlineHtml),
    ]);
  });

  it("drops the previous offline cache on activation", async () => {
    const { caches, dispatch } = loadServiceWorker([
      "anthon-offline-v1",
      "unrelated-cache",
    ]);

    await dispatch("install");
    const [current] = caches.open.mock.calls[0] as unknown as [string];
    caches.keys.mockResolvedValue([
      "anthon-offline-v1",
      current,
      "unrelated-cache",
    ]);
    await dispatch("activate");

    expect(caches.delete.mock.calls).toEqual([["anthon-offline-v1"]]);
  });

  it("leaves the large app icons to the network", async () => {
    const { dispatch } = loadServiceWorker();

    for (const icon of [
      "/icon-512.png",
      "/icon-maskable-512.png",
      "/apple-icon.png",
    ]) {
      const { respondWith } = await dispatch("fetch", {
        request: {
          method: "GET",
          mode: "no-cors",
          url: `https://anthon.test${icon}`,
        },
      });
      expect(respondWith).not.toHaveBeenCalled();
    }
  });
});
