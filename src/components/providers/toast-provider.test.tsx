// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { Activity } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { ToastProvider } from "./toast-provider";

vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));

vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
}));

afterEach(cleanup);

const page = (mode: "visible" | "hidden") => (
  <Activity mode={mode}>
    <ToastProvider />
  </Activity>
);

it("does not show an old message again when someone returns to the page", async () => {
  const view = render(page("visible"));
  act(() => {
    toast.success("Salvato");
  });
  expect(await screen.findByText("Salvato")).toBeTruthy();

  // Next keeps the pages it leaves mounted but hidden.
  view.rerender(page("hidden"));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  view.rerender(page("visible"));

  expect(screen.queryByText("Salvato")).toBeNull();
  act(() => {
    toast.success("Nuovo");
  });
  expect(await screen.findByText("Nuovo")).toBeTruthy();
});
