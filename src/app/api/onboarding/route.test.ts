import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthUser: vi.fn(),
  getSession: vi.fn(),
  answer: vi.fn(),
  edit: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getAuthUser: mocks.getAuthUser }));
vi.mock("@/lib/onboarding/persistence", () => ({
  getOnboardingSessionDto: mocks.getSession,
  applyOnboardingAnswer: mocks.answer,
  editOnboardingField: mocks.edit,
  confirmOnboarding: mocks.confirm,
  OnboardingAlreadyCompleteError: class extends Error {},
  OnboardingModelUnavailableError: class extends Error {},
  OnboardingNotReadyError: class extends Error {},
  OnboardingStepStaleError: class extends Error {},
}));

import {
  OnboardingAlreadyCompleteError,
  OnboardingStepStaleError,
} from "@/lib/onboarding/persistence";
import { POST as ANSWER } from "./answer/route";
import { POST as CONFIRM } from "./confirm/route";
import { POST as EDIT } from "./edit/route";
import { GET } from "./route";

const dto = {
  status: "IN_PROGRESS" as const,
  currentStep: 0,
  totalSteps: 5 as const,
  currentField: "name" as const,
  question: "Come vuoi che ti chiami?",
  skipLabel: "Preferisco non dirlo",
  draft: {
    name: null,
    age: null,
    occupation: null,
    sport: null,
    experience: null,
    goal: null,
  },
  skippedFields: [],
  messages: [],
};

describe("onboarding API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthUser.mockResolvedValue({
      user: { id: "user-1", isGuest: false },
      error: null,
    });
    mocks.getSession.mockResolvedValue(dto);
    mocks.answer.mockResolvedValue(dto);
    mocks.confirm.mockResolvedValue({ ...dto, status: "REVIEW" });
  });

  it("rejects signed-out and guest reads", async () => {
    mocks.getAuthUser.mockResolvedValueOnce({
      user: null,
      error: "Not authenticated",
    });
    expect((await GET()).status).toBe(401);

    mocks.getAuthUser.mockResolvedValueOnce({
      user: { id: "guest-1", isGuest: true },
      error: null,
    });
    expect((await GET()).status).toBe(403);
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it("resumes the authenticated account session", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(dto);
    expect(mocks.getSession).toHaveBeenCalledWith("user-1");
  });

  it("rejects malformed answers before state changes", async () => {
    const response = await ANSWER(
      new Request("http://localhost/api/onboarding/answer", {
        method: "POST",
        body: JSON.stringify({ expectedStep: 8, text: "Giulia" }),
      }),
    );
    expect(response.status).toBe(400);
    expect(mocks.answer).not.toHaveBeenCalled();
  });

  it("forwards a valid answer and confirms only through the final route", async () => {
    const requestId = crypto.randomUUID();
    const answer = await ANSWER(
      new Request("http://localhost/api/onboarding/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedStep: 0,
          text: "Giulia",
          skip: false,
          requestId,
        }),
      }),
    );
    expect(answer.status).toBe(200);
    expect(mocks.answer).toHaveBeenCalledWith({
      userId: "user-1",
      expectedStep: 0,
      userText: "Giulia",
      skip: false,
      requestId,
    });

    expect((await CONFIRM()).status).toBe(200);
    expect(mocks.confirm).toHaveBeenCalledWith("user-1");
  });

  const post = (path: string, body: object) =>
    new Request(`http://localhost/api/onboarding/${path}`, {
      method: "POST",
      body: JSON.stringify(body),
    });

  it("tells every request that the onboarding is already complete", async () => {
    for (const mock of [
      mocks.getSession,
      mocks.answer,
      mocks.edit,
      mocks.confirm,
    ]) {
      mock.mockRejectedValueOnce(new OnboardingAlreadyCompleteError());
    }

    const responses = await Promise.all([
      GET(),
      ANSWER(
        post("answer", {
          expectedStep: 0,
          text: "Giulia",
          skip: false,
          requestId: crypto.randomUUID(),
        }),
      ),
      EDIT(post("edit", { field: "name" })),
      CONFIRM(),
    ]);

    for (const response of responses) {
      expect(response?.status).toBe(409);
      await expect(response?.json()).resolves.toEqual({
        code: "ONBOARDING_ALREADY_COMPLETE",
      });
    }
  });

  it("reports a conflict when another request changed the session first", async () => {
    mocks.answer.mockRejectedValue(new OnboardingStepStaleError());
    mocks.edit.mockRejectedValue(new OnboardingStepStaleError());

    const responses = await Promise.all([
      ANSWER(
        post("answer", {
          expectedStep: 0,
          text: "Giulia",
          skip: false,
          requestId: crypto.randomUUID(),
        }),
      ),
      EDIT(post("edit", { field: "name" })),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        code: "ONBOARDING_STEP_STALE",
      });
    }
  });
});
