// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("./AudioPlayer", () => ({
  AudioPlayer: () => <div data-testid="audio-player" />,
}));

vi.mock("./MemoizedMarkdown", () => ({
  MemoizedMarkdown: ({
    className,
    content,
  }: {
    className?: string;
    content: string;
  }) => (
    <p data-testid="voice-transcript" className={className}>
      {content}
    </p>
  ),
}));

import { VoiceResponse } from "./VoiceResponse";

describe("VoiceResponse", () => {
  it("shows the player and transcript, then a fallback when both are missing", () => {
    const view = render(
      <VoiceResponse
        audioSrc="/api/voice/messages/voice-1"
        transcript="Trascrizione"
        messageId="voice-1"
      />,
    );

    expect(screen.getByTestId("audio-player")).toBeTruthy();
    expect(
      screen.getByText("Mostra trascrizione").closest("details")?.textContent,
    ).toContain("Trascrizione");

    view.rerender(<VoiceResponse transcript="" messageId="voice-1" />);

    expect(screen.queryByTestId("audio-player")).toBeNull();
    expect(
      screen.getByText("Audio non disponibile. Puoi leggere la trascrizione."),
    ).toBeTruthy();
  });
});
