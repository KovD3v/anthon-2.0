import { instant } from "@next/playwright";
import { expect, type Page, test } from "@playwright/test";

const CHAT_CONVERSATION_SHELL = '[data-testid="chat-conversation-shell"]';
const CHAT_LAYOUT_SHELL = '[data-testid="chat-layout-shell"]';

async function createGuestChat(page: Page) {
  await page.goto("/chat");
  await expect(page.getByRole("heading", { name: "Benvenuto!" })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Scrivi un messaggio" })
    .fill("Crea una conversazione E2E");
  await page.getByRole("button", { name: "Invia messaggio" }).click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);

  const chatId = new URL(page.url()).pathname.split("/").at(-1);
  if (!chatId) throw new Error("Guest chat id was not present in the URL");
  return chatId;
}

test.describe("instant navigation: guest chat conversation", () => {
  test.describe.configure({ retries: 0 });

  test("/chat link commits the conversation shell under instant()", async ({
    page,
  }) => {
    const chatId = await createGuestChat(page);
    // Next 16.3 rejects a shell prefetched before the lock and then requests it
    // forever, so hold the prefetch until the lock owns it.
    let releasePrefetch: () => void = () => undefined;
    const locked = new Promise<void>((resolve) => {
      releasePrefetch = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/chat/${chatId}` && url.searchParams.has("_rsc"),
      async (route) => {
        await locked;
        await route.continue();
      },
    );
    await page.goto("/chat");

    const openSidebar = page.getByRole("button", {
      name: "Apri la barra laterale",
    });
    if (await openSidebar.isVisible()) {
      await openSidebar.click();
    }

    const trigger = page.getByTestId(`chat-link-${chatId}`);
    await expect(trigger).toBeVisible();

    await instant(page, async () => {
      await trigger.click();
      releasePrefetch();
      await expect(page.locator(CHAT_CONVERSATION_SHELL)).toBeVisible();
      await expect(page.getByTestId("chat-conversation-content")).toHaveCount(
        0,
      );
    });
    await expect(page.getByTestId("chat-conversation-content")).toBeVisible();
  });

  test("direct conversation load serves the shell under instant()", async ({
    browser,
  }) => {
    const baseURL = test.info().project.use.baseURL as string;
    const setupContext = await browser.newContext({ baseURL });
    const setupPage = await setupContext.newPage();
    const chatId = await createGuestChat(setupPage);
    const storageState = await setupContext.storageState();
    await setupContext.close();

    const context = await browser.newContext({ baseURL, storageState });
    const page = await context.newPage();
    await instant(
      page,
      async () => {
        // The document also carries the conversation, and React may keep it on
        // screen. The shell that the browser reads on its own must not.
        const shellResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === `/chat/${chatId}` &&
            response.request().headers()["next-router-segment-prefetch"] ===
              "/_full",
        );
        await page.goto(`/chat/${chatId}`);
        await expect(page.locator(CHAT_LAYOUT_SHELL)).toBeVisible();
        const shell = await (await shellResponse).text();
        expect(shell).toContain("chat-conversation-shell");
        expect(shell).not.toContain("chat-conversation-content");
      },
      { baseURL },
    );
    await context.close();
  });
});
