// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { markdownCorpus } from "./MarkdownRenderer.corpus";

const parsedLengths = vi.hoisted(() => [] as number[]);

vi.mock("react-markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-markdown")>();
  return {
    ...actual,
    default: (options: Parameters<typeof actual.default>[0]) => {
      parsedLengths.push(options.children?.length ?? 0);
      return actual.default(options);
    },
  };
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  parsedLengths.length = 0;
});

/** Deterministic random chunk sizes, as a network delivers them. */
function chunkEnds(length: number, seed: number, maxChunk: number) {
  let state = seed;
  const ends: number[] = [];
  let end = 0;
  while (end < length) {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    end = Math.min(length, end + 1 + (state % maxChunk));
    ends.push(end);
  }
  return ends;
}

function everyCharacter(length: number) {
  return Array.from({ length }, (_, index) => index + 1);
}

/**
 * Streams `text` through the renderer and through a plain `Markdown` render
 * of the same prefix, and compares the two DOMs after every update.
 */
function stream(name: string, text: string, ends: number[]) {
  const expected = document.createElement("div");
  const actual = document.createElement("div");
  const expectedRoot = createRoot(expected);
  const actualRoot = createRoot(actual);
  let previousExpected: Element[] = [];
  let previousActual: Element[] = [];

  for (const end of ends) {
    const prefix = text.slice(0, end);
    act(() => {
      expectedRoot.render(
        <Markdown remarkPlugins={[remarkGfm]}>{prefix}</Markdown>,
      );
      actualRoot.render(<MarkdownRenderer content={prefix} />);
    });

    if (!actual.isEqualNode(expected)) {
      // The HTML shows the difference; equal HTML means split text nodes.
      expect(
        { name, end, html: actual.innerHTML },
        JSON.stringify(prefix),
      ).toEqual({ name, end, html: expected.innerHTML });
      expect.fail(`${name} at ${end}: same HTML, different text nodes`);
    }

    // A block that keeps its DOM element today keeps it here too.
    const expectedBlocks = [...expected.children];
    const actualBlocks = [...actual.children];
    expectedBlocks.forEach((block, index) => {
      if (block === previousExpected[index]) {
        expect(actualBlocks[index], `${name} at ${end}, block ${index}`).toBe(
          previousActual[index],
        );
      }
    });
    previousExpected = expectedBlocks;
    previousActual = actualBlocks;
  }

  act(() => {
    expectedRoot.unmount();
    actualRoot.unmount();
  });
}

describe("MarkdownRenderer while an answer streams", () => {
  for (const [name, text] of Object.entries(markdownCorpus)) {
    // Every character for short answers, random network chunks for long ones.
    it(
      `renders every prefix of ${name} as a whole parse would`,
      {
        timeout: 30_000,
      },
      () => {
        const ends =
          text.length <= 700
            ? everyCharacter(text.length)
            : [
                ...chunkEnds(text.length, 1, 8),
                ...chunkEnds(text.length, 2, 40),
              ];
        stream(name, text, ends);
      },
    );
  }

  it("parses only the blocks that are still open", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const text = markdownCorpus.longAnswer;
    const ends = chunkEnds(text.length, 4, 20);
    for (const end of ends) {
      act(() => root.render(<MarkdownRenderer content={text.slice(0, end)} />));
    }
    // A whole parse per update would read up to the full answer each time.
    expect(text.length).toBeGreaterThan(3000);
    expect(Math.max(...parsedLengths)).toBeLessThan(600);
    act(() => root.unmount());
  });

  it("keeps the DOM of finished blocks while later ones grow", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const text = markdownCorpus.longAnswer;
    act(() => root.render(<MarkdownRenderer content={text.slice(0, 400)} />));
    const first = container.firstElementChild;
    for (const end of chunkEnds(text.length, 3, 60)) {
      act(() => root.render(<MarkdownRenderer content={text.slice(0, end)} />));
    }
    expect(container.firstElementChild).toBe(first);
    expect(container.querySelectorAll("table")).toHaveLength(6);
    act(() => root.unmount());
  });

  it("parses the whole answer once after it stops growing", () => {
    vi.useFakeTimers();
    try {
      const container = document.createElement("div");
      const root = createRoot(container);
      const text = markdownCorpus.longAnswer;
      for (const end of chunkEnds(text.length, 5, 40)) {
        act(() =>
          root.render(<MarkdownRenderer content={text.slice(0, end)} />),
        );
        act(() => vi.advanceTimersByTime(100));
      }
      expect(parsedLengths).not.toContain(text.length);
      const blocks = [...container.children];
      const html = container.innerHTML;

      act(() => vi.advanceTimersByTime(500));
      expect(parsedLengths.at(-1)).toBe(text.length);
      expect(container.innerHTML).toBe(html);
      expect([...container.children]).toEqual(blocks);
      expect(container.firstElementChild).toBe(blocks[0]);

      const parses = parsedLengths.length;
      act(() => vi.advanceTimersByTime(5_000));
      expect(parsedLengths).toHaveLength(parses);
      act(() => root.unmount());
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts again when the answer is replaced or shortened", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const render = (content: string) =>
      act(() => root.render(<MarkdownRenderer content={content} />));
    const reference = (content: string) => {
      const element = document.createElement("div");
      const referenceRoot = createRoot(element);
      act(() =>
        referenceRoot.render(
          <Markdown remarkPlugins={[remarkGfm]}>{content}</Markdown>,
        ),
      );
      return element.innerHTML;
    };

    render("# Primo\n\nTesto lungo\n\n- a\n- b\n\nAltro\n");
    render("# Primo\n\nTesto");
    expect(container.innerHTML).toBe(reference("# Primo\n\nTesto"));
    render("Nuova risposta\n\n| a |\n|---|\n| 1 |\n\nfine\n");
    expect(container.innerHTML).toBe(
      reference("Nuova risposta\n\n| a |\n|---|\n| 1 |\n\nfine\n"),
    );
    // Same start, different end: a voice transcript corrected in place.
    render("Nuova risposta\n\n| a |\n|---|\n| 2 |\n\nfine\n");
    expect(container.innerHTML).toBe(
      reference("Nuova risposta\n\n| a |\n|---|\n| 2 |\n\nfine\n"),
    );
    act(() => root.unmount());
  });
});
