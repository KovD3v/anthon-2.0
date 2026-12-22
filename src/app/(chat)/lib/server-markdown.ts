/**
 * The formatted messages that came with the page. React discards server HTML
 * when a provider above it changes before it hydrates, as the theme provider
 * does for a system theme other than the default. Showing the same HTML again
 * avoids a return to the skeleton while the parser loads.
 *
 * The chat layout imports this module, so that it reads the page before React
 * can discard anything.
 */
const serverMarkdown = new Map<string, { __html: string }>();

if (typeof document !== "undefined") {
  for (const element of document.querySelectorAll<HTMLElement>(
    "[data-markdown-key]",
  )) {
    serverMarkdown.set(element.dataset.markdownKey ?? "", {
      __html: element.innerHTML,
    });
  }
}

export function getMarkdownKey(content: string) {
  let hash = 0;
  for (let index = 0; index < content.length; index += 1) {
    hash = (Math.imul(hash, 31) + content.charCodeAt(index)) | 0;
  }
  return `${content.length}-${hash}`;
}

export function getServerMarkdown(content: string) {
  return serverMarkdown.get(getMarkdownKey(content));
}

/** Called once the conversation is on screen: the HTML serves that page only. */
export function forgetServerMarkdown() {
  serverMarkdown.clear();
}
