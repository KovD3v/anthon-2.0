"use client";

import { memo, useEffect, useState } from "react";
import {
  ServerHtml,
  useModuleForRender,
  useMountedFromServerHtml,
} from "../lib/deferred-module";
import {
  forgetServerMarkdown,
  getMarkdownKey,
  getServerMarkdown,
} from "../lib/server-markdown";
import { markdownRenderer } from "./deferred-modules";

interface MemoizedMarkdownProps {
  content: string;
  className?: string;
}

/**
 * Memoized Markdown component to prevent unnecessary re-renders.
 * Only re-renders when the content string actually changes.
 *
 * A message that arrived as server HTML keeps that HTML until its content
 * changes, so opening a chat neither downloads nor runs the parser for it.
 */
export const MemoizedMarkdown = memo(function MemoizedMarkdown({
  content,
  className = "prose prose-sm max-w-none dark:prose-invert prose-p:leading-relaxed prose-pre:bg-black/30 prose-pre:border prose-pre:border-white/10 prose-pre:rounded-xl",
}: MemoizedMarkdownProps) {
  const isFromServerHtml = useMountedFromServerHtml();
  const [initialContent] = useState(content);
  const [retainedHtml] = useState(() =>
    isFromServerHtml ? undefined : getServerMarkdown(content),
  );
  // Runs after every message of the conversation has read its own HTML.
  useEffect(forgetServerMarkdown, []);
  const hasServerHtml =
    (isFromServerHtml || retainedHtml !== undefined) &&
    typeof window !== "undefined" &&
    content === initialContent;
  const renderer = useModuleForRender(markdownRenderer, !hasServerHtml);

  if (renderer) {
    return (
      <div
        key="rendered"
        className={className}
        data-markdown-key={
          typeof window === "undefined" ? getMarkdownKey(content) : undefined
        }
      >
        <renderer.MarkdownRenderer content={content} />
      </div>
    );
  }

  if (isFromServerHtml) {
    return <ServerHtml key="server" className={className} />;
  }

  if (retainedHtml) {
    return (
      <div
        key="retained"
        className={className}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: our own server HTML
        dangerouslySetInnerHTML={retainedHtml}
      />
    );
  }

  return (
    <div key="plain" className={className}>
      <p className="whitespace-pre-wrap">{content}</p>
    </div>
  );
});
