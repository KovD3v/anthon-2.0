// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { MessageActionsMenu } from "./MessageActionsMenu";

afterEach(cleanup);

function Conversation({ isVisible }: { isVisible: boolean }) {
  return (
    <>
      <input aria-label="Scrivi" />
      <Activity mode={isVisible ? "visible" : "hidden"}>
        <MessageActionsMenu
          isUser
          isLoading={false}
          isDeleting={false}
          isCopied={false}
          openingKey="Enter"
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
      </Activity>
    </>
  );
}

it("repeats the opening action once, not on every return to the conversation", async () => {
  const user = userEvent.setup();
  const view = render(<Conversation isVisible />);
  await screen.findByRole("menu");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  view.rerender(<Conversation isVisible={false} />);
  screen.getByRole("textbox").focus();
  view.rerender(<Conversation isVisible />);
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));

  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("textbox"));
});
