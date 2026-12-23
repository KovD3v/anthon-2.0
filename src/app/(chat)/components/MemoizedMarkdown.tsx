"use client";

import { memo, useState } from "react";
import {
  ServerHtml,
  useModuleForRender,
  useMountedFromServerHtml,
  useRetainedHtml,
} from "../lib/deferred-module";
import { getContentKey, retainHtml } from "../lib/retained-html";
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
  const key = getContentKey("markdown", content);
  const retained = useRetainedHtml(key);
  const hasServerHtml =
    (isFromServerHtml || retained !== undefined) &&
    typeof window !== "undefined" &&
    content === initialContent;
  const renderer = useModuleForRender(markdownRenderer, !hasServerHtml);

  if (renderer) {
    return (
      <div key="rendered" className={className} {...retainHtml(key)}>
        <renderer.MarkdownRenderer content={content} />
      </div>
    );
  }

  if (isFromServerHtml || retained) {
    return <ServerHtml key="server" className={className} html={retained} />;
  }

  return (
    <div key="plain" className={className}>
      <p className="whitespace-pre-wrap">{content}</p>
    </div>
  );
});
