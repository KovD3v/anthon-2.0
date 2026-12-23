/**
 * The parts of a conversation that came formatted with the page while their
 * code is deferred. React discards server HTML when a provider above it changes
 * before it hydrates, as the theme provider does for a system theme other than
 * the default. Showing the same HTML again avoids a return to the skeleton
 * while that code loads.
 *
 * The chat layout imports this module, so that it reads the page before React
 * can discard anything.
 */
export interface RetainedHtml {
  __html: string;
}

const retainedHtml = new Map<string, RetainedHtml>();

if (typeof document !== "undefined") {
  for (const element of document.querySelectorAll<HTMLElement>(
    "[data-retained-html]",
  )) {
    retainedHtml.set(element.dataset.retainedHtml ?? "", {
      __html: element.innerHTML,
    });
  }
}

export function getRetainedHtml(key: string) {
  return retainedHtml.get(key);
}

/** Called once the conversation is on screen: the HTML serves that page only. */
export function forgetRetainedHtml() {
  retainedHtml.clear();
}

/** Marks an element of the server HTML. The browser never renders the mark. */
export function retainHtml(key: string) {
  return typeof window === "undefined" ? { "data-retained-html": key } : null;
}

/** A key for HTML that depends on nothing but `content`. */
export function getContentKey(kind: string, content: string) {
  let hash = 0;
  for (let index = 0; index < content.length; index += 1) {
    hash = (Math.imul(hash, 31) + content.charCodeAt(index)) | 0;
  }
  return `${kind}:${content.length}:${hash}`;
}

export function getRoutineKey(sourceAssistantMessageId: string) {
  return `routine:${sourceAssistantMessageId}`;
}
