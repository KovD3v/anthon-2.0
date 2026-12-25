// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatList } from "./ChatList";

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  m: {
    div: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    li: ({ children }: { children: ReactNode }) => <li>{children}</li>,
    p: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  },
  useReducedMotion: () => true,
}));

const linkMocks = vi.hoisted(() => ({ navigations: [] as string[] }));

// Follows the click contract of next/link 16.3: onClick runs first; a
// prevented, modified or middle click stops there; otherwise onNavigate runs
// and the Link navigates unless onNavigate prevents it.
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    onClick,
    onNavigate,
    prefetch: _prefetch,
    ...props
  }: ComponentProps<"a"> & {
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
    prefetch?: boolean;
  }) => (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          event.button !== 0
        ) {
          return;
        }
        event.preventDefault();
        let navigationPrevented = false;
        onNavigate?.({
          preventDefault: () => {
            navigationPrevented = true;
          },
        });
        if (!navigationPrevented) linkMocks.navigations.push(href);
      }}
    >
      {children}
    </a>
  ),
}));

const now = new Date(2026, 7, 7, 12);

function localIso(daysAgo: number) {
  const date = new Date(now);
  date.setDate(date.getDate() - daysAgo);
  return date.toISOString();
}

function chatList(
  chats: ComponentProps<typeof ChatList>["chats"],
  onSelect: (id: string) => void = vi.fn(),
) {
  return (
    <ChatList
      chats={chats}
      isLoading={false}
      isCreatingChat={false}
      currentChatId={null}
      deletingChatId={null}
      onDelete={vi.fn()}
      onSelect={onSelect}
      onCreate={vi.fn()}
      onRename={vi.fn(async () => true)}
    />
  );
}

function renderChatList(chats: ComponentProps<typeof ChatList>["chats"]) {
  return render(chatList(chats));
}

function chat(id: string, daysAgo: number) {
  return {
    id,
    title: id,
    icon: "FOOTPRINTS" as const,
    updatedAt: localIso(daysAgo),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now });
  linkMocks.navigations.length = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ChatList period sections", () => {
  it("renders non-empty period headings in recency order", () => {
    renderChatList([chat("oggi", 0), chat("ieri", 1), chat("vecchia", 31)]);

    expect(
      screen
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["Oggi", "Ieri", "Precedenti"]);
    expect(
      screen.queryByRole("heading", { name: "Ultimi 7 giorni" }),
    ).toBeNull();
    expect(screen.getByRole("link", { name: "oggi" })).toBeTruthy();
    expect(
      screen
        .getByTestId("chat-link-oggi")
        .querySelector('[data-chat-icon="FOOTPRINTS"]'),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "vecchia" })).toBeTruthy();
  });
});

// Opening the phone sidebar mounts the whole list. The first pass has to stay
// short, and the server render shows exactly that pass.
it("renders the rows below the fold in a second pass", () => {
  const chats = Array.from({ length: 80 }, (_, index) =>
    chat(`chat-${index}`, 0),
  );

  expect(renderToString(chatList(chats)).match(/<li>/g)).toHaveLength(30);

  renderChatList(chats);
  expect(screen.getAllByRole("listitem")).toHaveLength(80);
});

// onSelect navigates with router.push. If the Link navigated as well, one
// click would fetch and render the chat page twice.
describe("ChatList chat links", () => {
  it("navigates once per click, through onSelect only", () => {
    const onSelect = vi.fn();
    render(chatList([chat("oggi", 0)], onSelect));

    fireEvent.click(screen.getByTestId("chat-link-oggi"));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("oggi");
    expect(linkMocks.navigations).toEqual([]);
  });

  it.each([
    ["cmd", { metaKey: true }],
    ["ctrl", { ctrlKey: true }],
    ["shift", { shiftKey: true }],
    ["middle", { button: 1 }],
  ])("leaves a %s click to the browser's new tab or window", (_, init) => {
    const onSelect = vi.fn();
    render(chatList([chat("oggi", 0)], onSelect));

    fireEvent.click(screen.getByTestId("chat-link-oggi"), init);

    expect(onSelect).not.toHaveBeenCalled();
    expect(linkMocks.navigations).toEqual([]);
  });
});
