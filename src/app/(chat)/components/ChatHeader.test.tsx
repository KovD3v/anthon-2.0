// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatHeader } from "./ChatHeader";

describe("ChatHeader", () => {
  it("keeps the export action available from tablet and desktop", () => {
    render(<ChatHeader chatId="chat-1" title="Allenamento" icon="DUMBBELL" />);

    const exportButton = screen.getByRole("button", {
      name: "Esporta conversazione",
    });
    expect(exportButton).toBeTruthy();
    expect(
      screen.getByTestId("chat-header-icon").getAttribute("data-chat-icon"),
    ).toBe("DUMBBELL");
    expect(
      screen.getByRole("button", {
        name: "Rinomina conversazione: Allenamento",
      }),
    ).toBeTruthy();
  });

  it("keeps the compact guest registration status visible", () => {
    render(
      <ChatHeader
        chatId="chat-1"
        title="Allenamento"
        icon="DUMBBELL"
        onOpenSidebar={() => undefined}
        guestConversationNotice={{
          remaining: 2,
          registrationHref: "/sign-up?redirect_url=%2Fchat%2Fchat-1",
        }}
      />,
    );

    expect(
      screen.getByRole("link", {
        name: "Registrati: 2 messaggi rimasti",
      }),
    ).toBeTruthy();
    expect(screen.getByText("2 rimasti")).toBeTruthy();
  });
});
