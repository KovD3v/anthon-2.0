/**
 * Telegram `sendMessage` accepts 1-4096 characters
 * (https://core.telegram.org/bots/api#sendmessage) and WhatsApp `text.body`
 * at most 4096 (https://developers.facebook.com/docs/whatsapp/cloud-api/messages/text-messages).
 * Both send plain text, measured here in UTF-16 units, never fewer than
 * characters.
 */
export const CHANNEL_TEXT_LIMIT = 4096;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Where the next part ends: paragraph, line, word, then a whole grapheme. */
function findCut(text: string, limit: number): number {
  const window = text.slice(0, limit);
  const half = limit / 2;
  const paragraph = window.lastIndexOf("\n\n");
  if (paragraph >= half) return paragraph;
  const line = window.lastIndexOf("\n");
  if (line >= half) return line;
  const space = window.lastIndexOf(" ");
  if (space > 0) return space;
  // The code point after the limit is included so that cutting the text
  // does not move a boundary (for example after a joiner).
  let cut = 0;
  for (const { index } of graphemes.segment(text.slice(0, limit + 2))) {
    if (index > limit) break;
    cut = index;
  }
  if (cut > 0) return cut;
  // One cluster fills the window: still keep a surrogate pair whole.
  const high = text.charCodeAt(limit - 1);
  return high >= 0xd800 && high <= 0xdbff ? limit - 1 : limit;
}

/** Splits text into channel messages; text within the limit stays one part. */
export function splitChannelText(text: string, limit = CHANNEL_TEXT_LIMIT) {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const cut = findCut(rest, limit);
    const part = rest.slice(0, cut).trimEnd();
    if (part) parts.push(part);
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest || parts.length === 0) parts.push(rest);
  return parts;
}
