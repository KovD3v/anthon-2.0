// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fitWithin,
  MAX_IMAGE_SIDE,
  mayBeAnimated,
  prepareImageForUpload,
  renameForType,
} from "./resize-image";

const MB = 1024 * 1024;
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const uint32 = (n: number) => [
  n >>> 24,
  (n >>> 16) & 255,
  (n >>> 8) & 255,
  n & 255,
];
const pngChunk = (type: string, length = 0) => [
  ...uint32(length),
  ...ascii(type),
  ...new Array(length + 4).fill(0),
];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function webpHeader(chunk: "VP8 " | "VP8X", flags = 0) {
  const bytes = [
    ...ascii("RIFF"),
    0,
    0,
    0,
    0,
    ...ascii("WEBP"),
    ...ascii(chunk),
  ];
  return new Uint8Array([...bytes, 10, 0, 0, 0, flags, 0, 0, 0]);
}

describe("mayBeAnimated", () => {
  it("finds the APNG animation chunk before the image data", () => {
    const apng = new Uint8Array([
      ...PNG_SIGNATURE,
      ...pngChunk("IHDR", 13),
      ...pngChunk("acTL", 8),
      ...pngChunk("IDAT", 4),
    ]);
    const png = new Uint8Array([
      ...PNG_SIGNATURE,
      ...pngChunk("IHDR", 13),
      ...pngChunk("IDAT", 4),
    ]);

    expect(mayBeAnimated(apng, "image/png")).toBe(true);
    expect(mayBeAnimated(png, "image/png")).toBe(false);
  });

  it("treats a PNG header it cannot read to the image data as animated", () => {
    const truncated = new Uint8Array([
      ...PNG_SIGNATURE,
      ...pngChunk("IHDR", 13),
    ]);
    expect(mayBeAnimated(truncated, "image/png")).toBe(true);
  });

  it("reads the WebP animation flag", () => {
    expect(mayBeAnimated(webpHeader("VP8X", 0x02), "image/webp")).toBe(true);
    expect(mayBeAnimated(webpHeader("VP8X", 0x10), "image/webp")).toBe(false);
    expect(mayBeAnimated(webpHeader("VP8 "), "image/webp")).toBe(false);
    expect(mayBeAnimated(new Uint8Array(4), "image/webp")).toBe(true);
  });

  it("never reports JPEG as animated", () => {
    expect(mayBeAnimated(new Uint8Array(4), "image/jpeg")).toBe(false);
  });
});

describe("fitWithin and renameForType", () => {
  it("fits the longest side and never enlarges", () => {
    expect(fitWithin(4032, 3024, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3024, 4032, 2048)).toEqual({ width: 1536, height: 2048 });
    expect(fitWithin(800, 600, 2048)).toEqual({ width: 800, height: 600 });
  });

  it("gives the name the extension of the new bytes", () => {
    expect(renameForType("IMG_1.PNG", "image/jpeg")).toBe("IMG_1.jpg");
    expect(renameForType("logo.png", "image/webp")).toBe("logo.webp");
    expect(renameForType("scan.bmp", "image/png")).toBe("scan.png");
    expect(renameForType(".png", "image/jpeg")).toBe("foto.jpg");
  });
});

describe("prepareImageForUpload", () => {
  let alpha: number;
  let encodedSize: number;
  let supportedTypes: Set<string>;
  const canvasSizes: Array<[number, number]> = [];
  const bitmapClose = vi.fn();

  function stubImage(width: number, height: number) {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width, height, close: bitmapClose }),
    );
  }

  beforeEach(() => {
    alpha = 255;
    encodedSize = 300_000;
    supportedTypes = new Set(["image/jpeg", "image/webp", "image/png"]);
    canvasSizes.length = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      function (this: HTMLCanvasElement) {
        canvasSizes.push([this.width, this.height]);
        return {
          drawImage: vi.fn(),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4).fill(alpha),
          }),
        } as unknown as CanvasRenderingContext2D;
      } as unknown as HTMLCanvasElement["getContext"],
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      (callback, type = "image/png") => {
        const actual = supportedTypes.has(type) ? type : "image/png";
        callback(new Blob([new Uint8Array(encodedSize)], { type: actual }));
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("re-encodes a large opaque photo as a JPEG within the longest side", async () => {
    stubImage(4032, 3024);
    const file = new File([new Uint8Array(3 * MB)], "IMG_1.jpeg", {
      type: "image/jpeg",
      lastModified: 7,
    });

    const result = await prepareImageForUpload(file);

    expect(result).not.toBe(file);
    expect(result).toMatchObject({
      name: "IMG_1.jpg",
      type: "image/jpeg",
      size: encodedSize,
      lastModified: 7,
    });
    expect(canvasSizes.at(-1)).toEqual([MAX_IMAGE_SIDE, 1536]);
    expect(createImageBitmap).toHaveBeenCalledWith(file, {
      imageOrientation: "from-image",
    });
    expect(bitmapClose).toHaveBeenCalled();
  });

  it("halves a very large photo before the final draw", async () => {
    stubImage(8064, 6048);
    const file = new File([new Uint8Array(8 * MB)], "big.jpg", {
      type: "image/jpeg",
    });

    await prepareImageForUpload(file);

    expect(canvasSizes).toEqual([
      [4032, 3024],
      [2048, 1536],
    ]);
  });

  it("keeps transparency as WebP, or PNG where WebP cannot be encoded", async () => {
    stubImage(3000, 3000);
    alpha = 0;
    const file = new File([new Uint8Array(5 * MB)], "logo.png", {
      type: "image/png",
    });
    const header = new Uint8Array([
      ...PNG_SIGNATURE,
      ...pngChunk("IHDR", 13),
      ...pngChunk("IDAT", 4),
    ]);
    const png = new File([header, new Uint8Array(5 * MB)], "logo.png", {
      type: "image/png",
    });

    expect(await prepareImageForUpload(png)).toMatchObject({
      name: "logo.webp",
      type: "image/webp",
    });
    supportedTypes.delete("image/webp");
    expect(await prepareImageForUpload(png)).toMatchObject({
      name: "logo.png",
      type: "image/png",
    });
    expect(file.size).toBe(5 * MB);
  });

  it("sends the original when the copy would not be smaller", async () => {
    stubImage(4032, 3024);
    const file = new File([new Uint8Array(1_500_000)], "a.jpg", {
      type: "image/jpeg",
    });
    encodedSize = 1_500_000;

    expect(await prepareImageForUpload(file)).toBe(file);
  });

  it("leaves a photo that already fits untouched", async () => {
    stubImage(1600, 1200);
    const file = new File([new Uint8Array(2 * MB)], "a.jpg", {
      type: "image/jpeg",
    });

    expect(await prepareImageForUpload(file)).toBe(file);
    expect(canvasSizes).toEqual([]);
  });

  it("sends the original when the browser cannot decode the photo", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockRejectedValue(new DOMException("bad", "InvalidStateError")),
    );
    const file = new File([new Uint8Array(3 * MB)], "broken.jpg", {
      type: "image/jpeg",
    });

    expect(await prepareImageForUpload(file)).toBe(file);
  });

  it("sends the original when the canvas runs out of memory", async () => {
    stubImage(4032, 3024);
    const file = new File([new Uint8Array(3 * MB)], "a.jpg", {
      type: "image/jpeg",
    });
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(
      (callback) => callback(null),
    );

    expect(await prepareImageForUpload(file)).toBe(file);
  });

  it("does not decode an animated WebP", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    const file = new File(
      [webpHeader("VP8X", 0x02), new Uint8Array(2 * MB)],
      "a.webp",
      {
        type: "image/webp",
      },
    );

    expect(await prepareImageForUpload(file)).toBe(file);
    expect(decode).not.toHaveBeenCalled();
  });
});
