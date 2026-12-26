"use client";

import {
  cloneElement,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useState,
} from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** A text that has not changed for this long is parsed whole once more. */
const SETTLE_MS = 500;

/**
 * Renders Markdown exactly as `<Markdown remarkPlugins={[remarkGfm]}>` does,
 * but parses only the end of a growing text.
 *
 * A streamed answer arrives as ever longer prefixes. Parsing each prefix whole
 * makes the cost of an answer quadratic in its length. Here every top-level
 * block keeps the React element it had when it became final, and each update
 * parses only the text from the first block that is not final yet.
 *
 * A top-level block is final once the line that starts the block after it is
 * complete: Markdown decides the block structure line by line, and a closed
 * block never reopens. That line is the first one of a block, except for a
 * table, which its second line (`|---|`) splits from the paragraph above.
 * Around indented code the parser keeps some state, so the blocks next to
 * it stay open together with the code.
 * Only definitions act at a distance (`[a]: /url` and footnotes change text
 * anywhere in the answer), so a text that contains one is parsed whole, as
 * before.
 *
 * Once the text stops growing it is parsed whole one last time, so what stays
 * on screen never depends on the rules above.
 */
export function MarkdownRenderer({ content }: { content: string }) {
  const [parsed, setParsed] = useState(() => parseFrom(undefined, content));
  let current = parsed;
  if (parsed.content !== content) {
    current = parseFrom(parsed, content);
    setParsed(current);
  }

  const { pieced } = current;
  useEffect(() => {
    if (!pieced) return;
    const timeout = setTimeout(
      () => setParsed(parseFrom(undefined, content)),
      SETTLE_MS,
    );
    return () => clearTimeout(timeout);
  }, [content, pieced]);

  return current.blocks.map((block, index) => (
    // The position is the identity of a block: block 3 stays block 3 while the
    // text grows, so its DOM, a selection inside it and the scroll survive.
    // biome-ignore lint/suspicious/noArrayIndexKey: see the line above.
    <Fragment key={index}>
      {index > 0 ? "\n" : null}
      {block}
    </Fragment>
  ));
}

interface Parsed {
  content: string;
  /** One element per top-level block, as Markdown renders it. */
  blocks: ReactNode[];
  /** Blocks before this index are final. */
  finalCount: number;
  /** Where the text of the first block that is not final starts. */
  finalEnd: number;
  /** The text holds a definition, so it is always parsed whole. */
  whole: boolean;
  /** Some blocks come from an earlier parse. */
  pieced: boolean;
}

/** The parts of the Markdown syntax tree read here. */
interface SyntaxNode {
  type: string;
  children?: SyntaxNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

function parseFrom(previous: Parsed | undefined, content: string) {
  // A replaced or shortened text (a retry, an edit) starts again.
  const base =
    previous && content.startsWith(previous.content) ? previous : undefined;

  if (!base || base.whole) {
    return parseTail(content, 0, [], base?.whole ?? false);
  }
  return parseTail(
    content,
    base.finalEnd,
    base.blocks.slice(0, base.finalCount),
    false,
  );
}

function parseTail(
  content: string,
  finalEnd: number,
  finalBlocks: ReactNode[],
  whole: boolean,
): Parsed {
  if (whole) return parseWhole(content);

  const tail = content.slice(finalEnd);
  const { element, tree } = render(tail);
  const nodes = tree?.children ?? [];
  const tailBlocks = topLevelElements(element);
  const starts = nodes.map((node) => node.position?.start.offset);

  if (
    !tree ||
    !tailBlocks ||
    containsDefinition(tree) ||
    tailBlocks.length !== nodes.length ||
    starts.some((start) => start === undefined)
  ) {
    return parseWhole(content);
  }

  // Block `index` is final when the line that starts block `index + 1` is
  // complete, so the last block started that way is the first one that is
  // not final.
  let open = 0;
  for (let index = nodes.length - 1; index > 0; index -= 1) {
    const lines = nodes[index].type === "table" ? 2 : 1;
    if (endsLines(tail, starts[index] as number, lines)) {
      open = index;
      break;
    }
  }

  // How the parser reads the line after indented code depends on what came
  // before the code (`-` there is either text or a list), so the tail never
  // starts next to indented code.
  while (
    open > 0 &&
    (isIndentedCode(tail, nodes[open - 1]) || isIndentedCode(tail, nodes[open]))
  ) {
    open -= 1;
  }

  let nextEnd = finalEnd;
  if (open > 0) {
    const lineStart = startOfLine(tail, starts[open] as number);
    const previousEnd = nodes[open - 1].position?.end.offset ?? tail.length;
    // At the start of a document the parser drops a byte order mark, so the
    // tail must never start with one.
    if (lineStart < previousEnd || tail.charCodeAt(lineStart) === 0xfeff) {
      open = 0;
    } else {
      nextEnd = finalEnd + lineStart;
    }
  }

  return {
    content,
    blocks: finalBlocks.concat(tailBlocks),
    finalCount: finalBlocks.length + open,
    finalEnd: nextEnd,
    whole: false,
    pieced: finalBlocks.length > 0,
  };
}

function parseWhole(content: string): Parsed {
  const { element } = render(content);
  return {
    content,
    blocks: topLevelElements(element) ?? [element],
    finalCount: 0,
    finalEnd: 0,
    whole: true,
    pieced: false,
  };
}

function render(source: string) {
  let tree: SyntaxNode | undefined;
  const capture = () => (root: SyntaxNode) => {
    tree = root;
  };
  // `Markdown` is a plain function: the component and this call build the
  // same elements.
  const element = Markdown({
    children: source,
    remarkPlugins: [remarkGfm, capture],
  });
  return { element, tree };
}

/**
 * The root of the rendered tree lists the blocks with a line break between
 * each two of them, so the blocks are the children at even positions.
 * Anything else returns `undefined`.
 */
function topLevelElements(element: ReactElement) {
  const children = (element.props as { children?: ReactNode }).children;
  if (children === undefined || children === null) return [];
  const list: ReactNode[] = Array.isArray(children) ? children : [children];
  const blocks: ReactNode[] = [];
  for (let index = 0; index < list.length; index += 1) {
    if (index % 2 === 0) blocks.push(withSameKey(list[index]));
    else if (list[index] !== "\n") return undefined;
  }
  return list.length % 2 === 1 ? blocks : undefined;
}

/**
 * Markdown keys each element by its position in the parsed text, which
 * differs between the whole text and its tail. One key for every block keeps
 * React from replacing its DOM when the parse starts later.
 */
function withSameKey(block: ReactNode) {
  return isValidElement(block) ? cloneElement(block, { key: "block" }) : block;
}

function containsDefinition(node: SyntaxNode): boolean {
  if (node.type === "definition" || node.type === "footnoteDefinition") {
    return true;
  }
  return node.children?.some(containsDefinition) ?? false;
}

function isIndentedCode(text: string, node: SyntaxNode) {
  const start = node.position?.start.offset;
  if (node.type !== "code" || start === undefined) return false;
  const line = text.slice(startOfLine(text, start), start + 8);
  return !/^ {0,3}(?:```|~~~)/.test(line);
}

/** Whether `count` lines starting at `offset` are complete. */
function endsLines(text: string, offset: number, count: number) {
  let found = 0;
  for (let index = offset; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 10 || code === 13) {
      // A carriage return and a line feed end one line together.
      if (code === 13 && text.charCodeAt(index + 1) === 10) index += 1;
      found += 1;
      if (found === count) return true;
    }
  }
  return false;
}

function startOfLine(text: string, offset: number) {
  let index = offset;
  while (index > 0) {
    const previous = text.charCodeAt(index - 1);
    if (previous === 10 || previous === 13) break;
    index -= 1;
  }
  return index;
}
