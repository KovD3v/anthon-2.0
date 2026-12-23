// @vitest-environment jsdom

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ForgotPasswordFlow } from "./forgot-password-flow";

const mocks = vi.hoisted(() => {
  const signIn = {
    status: "needs_identifier",
    supportedSecondFactors: [],
    create: vi.fn(),
    finalize: vi.fn(),
    reset: vi.fn(),
    resetPasswordEmailCode: {
      sendCode: vi.fn(),
      verifyCode: vi.fn(),
      submitPassword: vi.fn(),
    },
    mfa: { sendEmailCode: vi.fn() },
  };
  return {
    auth: { isLoaded: true, isSignedIn: false },
    signIn,
    router: { replace: vi.fn() },
  };
});

vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => mocks.auth,
  useSignIn: () => ({
    signIn: mocks.signIn,
    fetchStatus: "idle",
    errors: { fields: { identifier: null, password: null, code: null } },
  }),
}));

describe("ForgotPasswordFlow", () => {
  beforeEach(() => {
    mocks.auth.isSignedIn = false;
    mocks.signIn.status = "needs_identifier";
    mocks.signIn.create.mockReset().mockResolvedValue({ error: null });
    mocks.signIn.resetPasswordEmailCode.sendCode
      .mockReset()
      .mockResolvedValue({ error: null });
    mocks.signIn.resetPasswordEmailCode.verifyCode
      .mockReset()
      .mockImplementation(async () => {
        mocks.signIn.status = "needs_new_password";
        return { error: null };
      });
    mocks.signIn.resetPasswordEmailCode.submitPassword
      .mockReset()
      .mockImplementation(async () => {
        mocks.signIn.status = "complete";
        return { error: null };
      });
    mocks.signIn.finalize
      .mockReset()
      .mockImplementation(async ({ navigate }) => {
        navigate({
          session: { currentTask: null },
          decorateUrl: (url: string) => url,
        });
        return { error: null };
      });
    mocks.router.replace.mockReset();
  });

  it("completes the Clerk v7 email reset flow", async () => {
    const user = userEvent.setup();
    render(<ForgotPasswordFlow continuation={Promise.resolve("/profile")} />);

    await user.type(screen.getByLabelText("Email"), "coach@example.com");
    await user.click(screen.getByRole("button", { name: "Invia il codice" }));
    expect(mocks.signIn.create).toHaveBeenCalledWith({
      identifier: "coach@example.com",
    });
    expect(mocks.signIn.resetPasswordEmailCode.sendCode).toHaveBeenCalledOnce();

    await user.type(screen.getByLabelText("Codice di verifica"), "123456");
    await user.click(
      screen.getByRole("button", { name: "Verifica il codice" }),
    );

    await user.type(screen.getByLabelText("Nuova password"), "newpassword123");
    await user.type(
      screen.getByLabelText("Conferma nuova password"),
      "newpassword123",
    );
    await user.click(screen.getByRole("button", { name: "Salva e accedi" }));

    expect(
      mocks.signIn.resetPasswordEmailCode.submitPassword,
    ).toHaveBeenCalledWith({
      password: "newpassword123",
      signOutOfOtherSessions: true,
    });
    expect(mocks.router.replace).toHaveBeenCalledWith("/profile");
  });

  it("shows the form before the continuation is known, then links to it", async () => {
    let resolve = (_: string) => {};
    const continuation = new Promise<string>((done) => {
      resolve = done;
    });
    await act(async () => {
      render(<ForgotPasswordFlow continuation={continuation} />);
    });

    const email = screen.getByLabelText("Email");
    // A link to a default page would lose the page the visitor came from.
    expect(screen.getByText("Torna all’accesso")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();

    await act(async () => resolve("/admin?page=2"));
    expect(
      screen
        .getByRole("link", { name: "Torna all’accesso" })
        .getAttribute("href"),
    ).toBe("/sign-in?redirect_url=%2Fadmin%3Fpage%3D2");
    expect(screen.getByLabelText("Email")).toBe(email);
  });

  it("sends an already authenticated user to the continuation", async () => {
    mocks.auth.isSignedIn = true;
    await act(async () => {
      render(
        <ForgotPasswordFlow continuation={Promise.resolve("/settings")} />,
      );
    });
    expect(mocks.router.replace).toHaveBeenCalledWith("/settings");
  });

  it("does not redirect a visitor who has already left the page", async () => {
    mocks.auth.isSignedIn = true;
    const continuation = Promise.withResolvers<string>();
    const view = render(
      <ForgotPasswordFlow continuation={continuation.promise} />,
    );
    view.unmount();
    await act(async () => continuation.resolve("/settings"));

    expect(mocks.router.replace).not.toHaveBeenCalled();
  });
});
