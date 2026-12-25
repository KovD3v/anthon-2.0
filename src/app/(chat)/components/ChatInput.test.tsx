// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_ATTACHMENT_ACCEPT } from "@/lib/uploads/chat-file-types";
import type { AttachmentData } from "@/types/chat";
import { ChatInput } from "./ChatInput";

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  prepareImageForUpload: vi.fn(),
}));

vi.mock("@/lib/uploads/resize-image", () => ({
  prepareImageForUpload: mocks.prepareImageForUpload,
}));

const recordedAudio: AttachmentData = {
  id: "recording-1",
  name: "recording_123.wav",
  contentType: "audio/wav",
  size: 2048,
  url: "/recording.wav",
};

const defaultInnerWidth = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
}

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  m: {
    div: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  },
}));

vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}));

vi.mock("./Attachments", () => ({
  AttachmentButton: ({ onClick }: { onClick: () => void }) => (
    <button type="button" onClick={onClick}>
      Allega file
    </button>
  ),
  AttachmentPreview: ({ attachment }: { attachment: AttachmentData }) => (
    <div>Documento: {attachment.name}</div>
  ),
}));

vi.mock("./AudioPlayer", () => ({
  AudioPlayer: ({ name, variant }: { name: string; variant: string }) => (
    <div data-testid="audio-preview" data-variant={variant}>
      {name}
    </div>
  ),
}));

vi.mock("./AudioRecorder", () => ({
  AudioRecorder: ({
    onRecordingComplete,
    onRecordingStateChange,
  }: {
    onRecordingComplete: (attachment: AttachmentData) => void;
    onRecordingStateChange?: (isBusy: boolean) => void;
  }) => (
    <>
      <button type="button" onClick={() => onRecordingComplete(recordedAudio)}>
        Registra messaggio vocale
      </button>
      <button
        type="button"
        aria-label="Simula registrazione in corso"
        onClick={() => onRecordingStateChange?.(true)}
      />
    </>
  ),
}));

function renderChatInput(input = "") {
  const props = {
    input,
    isLoading: false,
    setInput: vi.fn(),
    onSubmit: vi.fn(),
    onStop: vi.fn(),
  };

  return { ...render(<ChatInput {...props} />), props };
}

beforeEach(() => {
  setViewportWidth(defaultInnerWidth);
});

afterEach(() => {
  cleanup();
  mocks.toastError.mockReset();
  setViewportWidth(defaultInnerWidth);
  vi.unstubAllGlobals();
});

describe("ChatInput keyboard behavior", () => {
  it("allows the next draft during streaming while blocking another submission", () => {
    const { props, rerender } = renderChatInput("Bozza successiva");
    rerender(<ChatInput {...props} isLoading />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Scrivi un messaggio",
    });
    expect(textarea.disabled).toBe(false);
    fireEvent.change(textarea, { target: { value: "Bozza modificata" } });
    expect(props.setInput).toHaveBeenCalledWith("Bozza modificata");
    fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    fireEvent.submit(textarea.closest("form") as HTMLFormElement);
    expect(props.onSubmit).not.toHaveBeenCalled();
  });
  it("focuses the textarea when a new external focus request arrives", () => {
    const props = {
      input: "Inizio ora la routine",
      isLoading: false,
      focusRequestId: 0,
      setInput: vi.fn(),
      onSubmit: vi.fn(),
      onStop: vi.fn(),
    };
    const view = render(<ChatInput {...props} />);
    const textarea = screen.getByRole("textbox", {
      name: "Scrivi un messaggio",
    });
    textarea.blur();

    view.rerender(<ChatInput {...props} focusRequestId={1} />);

    expect(document.activeElement).toBe(textarea);
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it("keeps a focus request pending while audio hides the textarea", async () => {
    const props = {
      input: "Inizio ora la routine",
      isLoading: false,
      focusRequestId: 0,
      setInput: vi.fn(),
      onSubmit: vi.fn(),
      onStop: vi.fn(),
    };
    const user = userEvent.setup();
    const view = render(<ChatInput {...props} />);

    await user.click(
      screen.getByRole("button", { name: "Registra messaggio vocale" }),
    );
    expect(
      screen.queryByRole("textbox", { name: "Scrivi un messaggio" }),
    ).toBeNull();

    view.rerender(<ChatInput {...props} focusRequestId={1} />);
    await user.click(
      screen.getByRole("button", { name: `Rimuovi ${recordedAudio.name}` }),
    );

    const restoredTextarea = await screen.findByRole("textbox", {
      name: "Scrivi un messaggio",
    });
    await waitFor(() => expect(document.activeElement).toBe(restoredTextarea));
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it("keeps a focus request pending while the textarea is disabled", async () => {
    const props = {
      input: "Inizio ora la routine",
      isLoading: false,
      disabledReason: "Chat non disponibile",
      focusRequestId: 0,
      setInput: vi.fn(),
      onSubmit: vi.fn(),
      onStop: vi.fn(),
    };
    const view = render(<ChatInput {...props} />);
    const textarea = screen.getByRole("textbox", {
      name: "Scrivi un messaggio",
    });

    view.rerender(<ChatInput {...props} focusRequestId={1} />);
    expect(document.activeElement).not.toBe(textarea);

    view.rerender(
      <ChatInput {...props} disabledReason={undefined} focusRequestId={1} />,
    );

    await waitFor(() => expect(document.activeElement).toBe(textarea));
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it("resizes the textarea when an external routine prefill changes input", async () => {
    const props = {
      input: "",
      isLoading: false,
      focusRequestId: 0,
      setInput: vi.fn(),
      onSubmit: vi.fn(),
      onStop: vi.fn(),
    };
    const view = render(<ChatInput {...props} />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Scrivi un messaggio",
    });
    Object.defineProperty(textarea, "scrollHeight", {
      configurable: true,
      value: 144,
    });

    view.rerender(
      <ChatInput
        {...props}
        input="Inizio ora la routine: Reset rapido. Ti aggiorno dopo il tentativo."
        focusRequestId={1}
      />,
    );

    await waitFor(() => expect(textarea.style.height).toBe("144px"));
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it("does not remeasure or refocus for an unrelated parent rerender", () => {
    const props = {
      input: "Inizio ora la routine",
      isLoading: false,
      focusRequestId: 0,
      onInputWarmup: vi.fn(),
      setInput: vi.fn(),
      onSubmit: vi.fn(),
      onStop: vi.fn(),
    };
    const view = render(<ChatInput {...props} />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Scrivi un messaggio",
    });
    const focusSpy = vi.spyOn(textarea, "focus");
    textarea.style.height = "77px";

    view.rerender(
      <ChatInput {...props} onInputWarmup={vi.fn()} onStop={vi.fn()} />,
    );

    expect(textarea.style.height).toBe("77px");
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it("keeps Enter available for a new line on mobile", () => {
    setViewportWidth(390);
    const { props } = renderChatInput("Prima riga");
    const textarea = screen.getByRole("textbox", {
      name: "Scrivi un messaggio",
    });

    expect(fireEvent.keyDown(textarea, { key: "Enter" })).toBe(true);
    expect(props.onSubmit).not.toHaveBeenCalled();

    fireEvent.change(textarea, {
      target: { value: "Prima riga\nSeconda riga" },
    });
    expect(props.setInput).toHaveBeenCalledWith("Prima riga\nSeconda riga");
  });

  it("submits with Enter on desktop", () => {
    setViewportWidth(1024);
    const { props } = renderChatInput("Messaggio");
    const textarea = screen.getByRole("textbox", {
      name: "Scrivi un messaggio",
    });

    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(props.onSubmit).toHaveBeenCalledOnce();
  });

  it("still submits from the send button", () => {
    const { props } = renderChatInput("Messaggio");

    fireEvent.click(screen.getByRole("button", { name: "Invia messaggio" }));

    expect(props.onSubmit).toHaveBeenCalledOnce();
  });

  it("keeps the composer compact and fully inside the mobile viewport", () => {
    renderChatInput("Messaggio");

    const form = screen
      .getByRole("button", { name: "Invia messaggio" })
      .closest("form");
    expect(form?.className).toContain("min-w-0");
    expect(form?.className).toContain("max-w-full");
    expect(
      screen.getByRole("button", { name: "Invia messaggio" }).className,
    ).toContain("h-11");
  });

  it("keeps mobile input text at 16px to prevent focus zoom", () => {
    renderChatInput("Messaggio");

    const textarea = screen.getByRole("textbox", {
      name: "Scrivi un messaggio",
    });

    expect(textarea.className).toContain("text-base");
    expect(textarea.className).toContain("sm:text-sm");
  });
});

describe("ChatInput audio attachments", () => {
  it("shows only the recorder controls while recording is active", () => {
    renderChatInput();

    fireEvent.click(
      screen.getByRole("button", { name: "Simula registrazione in corso" }),
    );

    expect(screen.queryByRole("button", { name: "Allega file" })).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: "Scrivi un messaggio" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Invia messaggio" }),
    ).toBeNull();
  });

  it("replaces the text composer with uploaded audio and submits it alone", async () => {
    const uploadedAudio: AttachmentData = {
      id: "audio-1",
      name: "nota-vocale.wav",
      contentType: "audio/wav",
      size: 4096,
      url: "/nota-vocale.wav",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(uploadedAudio), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const { props } = renderChatInput("bozza da non inviare");
    const file = new File(["audio"], uploadedAudio.name, {
      type: uploadedAudio.contentType,
    });

    fireEvent.change(screen.getByLabelText("Scegli un file da allegare"), {
      target: { files: [file] },
    });

    expect((await screen.findByTestId("audio-preview")).textContent).toBe(
      uploadedAudio.name,
    );
    expect(screen.getByTestId("audio-preview").dataset.variant).toBe(
      "composer",
    );
    expect(
      screen.queryByRole("textbox", { name: "Scrivi un messaggio" }),
    ).toBeNull();
    expect(screen.queryByText(`Documento: ${uploadedAudio.name}`)).toBeNull();
    expect(screen.queryByRole("button", { name: "Allega file" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Registra messaggio vocale" }),
    ).toBeNull();
    expect(props.setInput).toHaveBeenCalledWith("");

    fireEvent.click(screen.getByRole("button", { name: "Invia messaggio" }));

    expect(props.onSubmit).toHaveBeenCalledOnce();
    expect(props.onSubmit.mock.calls[0]?.[1]).toEqual([uploadedAudio]);
    expect(screen.queryByTestId("audio-preview")).toBeNull();
  });

  it("gives the attachment back when nothing was sent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          id: "audio-1",
          name: "nota-vocale.wav",
          contentType: "audio/wav",
          size: 4096,
          url: "/nota-vocale.wav",
        }),
      ),
    );
    const { props, rerender } = renderChatInput();
    fireEvent.change(screen.getByLabelText("Scegli un file da allegare"), {
      target: {
        files: [new File(["audio"], "nota-vocale.wav", { type: "audio/wav" })],
      },
    });
    await screen.findByTestId("audio-preview");

    fireEvent.click(screen.getByRole("button", { name: "Invia messaggio" }));

    expect(screen.queryByTestId("audio-preview")).toBeNull();
    const returnedAttachments = props.onSubmit.mock.calls[0]?.[1];
    rerender(
      <ChatInput {...props} returnedAttachments={returnedAttachments} />,
    );
    expect(screen.getByTestId("audio-preview")).toBeTruthy();
    // Sent for good: the same array does not come back with the next render.
    fireEvent.click(screen.getByRole("button", { name: "Invia messaggio" }));
    rerender(
      <ChatInput {...props} returnedAttachments={returnedAttachments} />,
    );
    expect(screen.queryByTestId("audio-preview")).toBeNull();
  });

  it("uses the same inline composer state for a completed recording", async () => {
    const { props } = renderChatInput("testo precedente");

    fireEvent.click(
      screen.getByRole("button", { name: "Registra messaggio vocale" }),
    );

    expect(screen.getByTestId("audio-preview").textContent).toBe(
      recordedAudio.name,
    );
    expect(
      screen.queryByRole("textbox", { name: "Scrivi un messaggio" }),
    ).toBeNull();
    expect(props.setInput).toHaveBeenCalledWith("");

    fireEvent.click(
      screen.getByRole("button", { name: `Rimuovi ${recordedAudio.name}` }),
    );

    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Scrivi un messaggio" }),
      ).toBeTruthy(),
    );
  });
});

describe("ChatInput file selection", () => {
  it("uses explicit extensions so Finder does not enable HEIC or HEIF", () => {
    renderChatInput();

    const input = screen.getByLabelText("Scegli un file da allegare");
    expect(input.getAttribute("accept")).toBe(CHAT_ATTACHMENT_ACCEPT);
    expect(CHAT_ATTACHMENT_ACCEPT).toContain(".jpg");
    expect(CHAT_ATTACHMENT_ACCEPT).toContain(".png");
    expect(CHAT_ATTACHMENT_ACCEPT).not.toContain("image/*");
    expect(CHAT_ATTACHMENT_ACCEPT).not.toContain(".heic");
    expect(CHAT_ATTACHMENT_ACCEPT).not.toContain(".heif");
  });

  it("rejects an unsupported iPhone photo before starting the upload", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderChatInput();
    const input = screen.getByLabelText<HTMLInputElement>(
      "Scegli un file da allegare",
    );
    const file = new File(["photo"], "IMG_1234.HEIC", {
      type: "image/heic",
    });

    fireEvent.change(input, { target: { files: [file] } });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Formato non supportato. Per le foto iPhone usa JPG o PNG, non HEIC/HEIF.",
    );
    expect(input.value).toBe("");
  });

  it("shows the pricing action when an upload requires paid access", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: "Paid access required",
            upgradeUrl: "/pricing",
          }),
          { status: 402, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    renderChatInput();

    fireEvent.change(screen.getByLabelText("Scegli un file da allegare"), {
      target: {
        files: [new File(["notes"], "notes.txt", { type: "text/plain" })],
      },
    });

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Per allegare file serve un piano attivo.",
        expect.objectContaining({
          action: expect.objectContaining({ label: "Vedi i piani" }),
        }),
      ),
    );
  });
});

describe("ChatInput photo resizing", () => {
  const MB = 1024 * 1024;
  const photo = (bytes: number, name = "IMG_0001.jpg") =>
    new File([new Uint8Array(bytes)], name, { type: "image/jpeg" });
  const uploaded = (file: File): AttachmentData => ({
    id: "photo-1",
    name: file.name,
    contentType: file.type,
    size: file.size,
    url: `/${file.name}`,
  });
  const uploadedFile = (fetchMock: ReturnType<typeof vi.fn>) =>
    (fetchMock.mock.calls[0]?.[1]?.body as FormData).get("file") as File;
  const pick = (file: File) =>
    fireEvent.change(screen.getByLabelText("Scegli un file da allegare"), {
      target: { files: [file] },
    });

  it("uploads the smaller copy of a large photo", async () => {
    const original = photo(6 * MB);
    const resized = new File([new Uint8Array(400_000)], "IMG_0001.jpg", {
      type: "image/jpeg",
    });
    mocks.prepareImageForUpload.mockResolvedValue(resized);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json(uploaded(resized)));
    vi.stubGlobal("fetch", fetchMock);
    renderChatInput();

    pick(original);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(mocks.prepareImageForUpload).toHaveBeenCalledWith(original);
    expect(uploadedFile(fetchMock).size).toBe(400_000);
  });

  it("accepts a photo over 10 MB when its copy fits the limit", async () => {
    const resized = new File([new Uint8Array(500_000)], "IMG_0002.jpg", {
      type: "image/jpeg",
    });
    mocks.prepareImageForUpload.mockResolvedValue(resized);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json(uploaded(resized)));
    vi.stubGlobal("fetch", fetchMock);
    renderChatInput();

    pick(photo(12 * MB, "IMG_0002.jpg"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(uploadedFile(fetchMock).size).toBe(500_000);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("still rejects a photo over 10 MB that could not be shrunk", async () => {
    const original = photo(12 * MB);
    mocks.prepareImageForUpload.mockResolvedValue(original);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderChatInput();

    pick(original);

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "File troppo grande. Dimensione massima: 10MB.",
      ),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the original when the resize code fails", async () => {
    const original = photo(3 * MB);
    mocks.prepareImageForUpload.mockRejectedValue(new Error("chunk failed"));
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json(uploaded(original)));
    vi.stubGlobal("fetch", fetchMock);
    renderChatInput();

    pick(original);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(uploadedFile(fetchMock)).toBe(original);
  });

  it("leaves small photos and other files out of the resize step", async () => {
    const small = photo(200_000);
    const fetchMock = vi.fn().mockResolvedValue(Response.json(uploaded(small)));
    vi.stubGlobal("fetch", fetchMock);
    renderChatInput();

    pick(small);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(mocks.prepareImageForUpload).not.toHaveBeenCalled();
    expect(uploadedFile(fetchMock)).toBe(small);
  });

  it("blocks a second pick while the first photo is resizing", async () => {
    let finish: (file: File) => void = () => {};
    mocks.prepareImageForUpload.mockReturnValue(
      new Promise<File>((resolve) => {
        finish = resolve;
      }),
    );
    const first = photo(4 * MB);
    const fetchMock = vi.fn().mockResolvedValue(Response.json(uploaded(first)));
    vi.stubGlobal("fetch", fetchMock);
    renderChatInput();

    pick(first);

    const input = screen.getByLabelText<HTMLInputElement>(
      "Scegli un file da allegare",
    );
    await waitFor(() => expect(input.disabled).toBe(true));
    expect(screen.getByText("Carico il file: IMG_0001.jpg")).toBeTruthy();
    finish(first);
    await waitFor(() => expect(input.disabled).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not upload when the composer closes during the resize", async () => {
    let finish: (file: File) => void = () => {};
    mocks.prepareImageForUpload.mockReturnValue(
      new Promise<File>((resolve) => {
        finish = resolve;
      }),
    );
    const original = photo(4 * MB);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const view = renderChatInput();

    pick(original);
    await waitFor(() =>
      expect(mocks.prepareImageForUpload).toHaveBeenCalledTimes(1),
    );
    view.unmount();
    finish(original);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
