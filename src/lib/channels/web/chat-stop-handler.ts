import { resolveAuthenticatedClerkId } from "@/lib/auth-identity";
import { isValidWebClientMessageId } from "@/lib/channel-flow/web-inbound";
import { prisma } from "@/lib/db";
import { requestAiUsageStop } from "@/lib/rate-limit";

/** A running turn reads its Stop mark once a second; this allows two reads. */
const STOP_WAIT_MS = 2500;
const STOP_POLL_MS = 250;
/** No answer text is longer; a larger number is not a length on screen. */
const MAX_SHOWN_CHARS = 1_000_000;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The person pressed Stop on the answer to one of their own messages.
 *
 * The turn may run on another server instance, so this request only marks the
 * turn's usage reservation and waits for the turn to end itself: it keeps the
 * text the person saw, saves it and is charged as one message. Nothing here
 * ends or charges a turn, so a request for a turn that is not running, or for
 * a message of someone else, changes nothing.
 *
 * `stopped: true` means the turn is settled and the next message is accepted.
 */
export async function handleWebChatStop(request: Request) {
  const clerkId = await resolveAuthenticatedClerkId(request);
  if (!clerkId) return new Response("Unauthorized", { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    clientMessageId?: unknown;
    shownChars?: unknown;
  } | null;
  const clientMessageId = body?.clientMessageId;
  if (!isValidWebClientMessageId(clientMessageId)) {
    return Response.json(
      { error: "A valid user message id is required" },
      { status: 400 },
    );
  }
  const shownChars = body?.shownChars;
  if (
    shownChars !== undefined &&
    !(
      typeof shownChars === "number" &&
      Number.isSafeInteger(shownChars) &&
      shownChars >= 0 &&
      shownChars <= MAX_SHOWN_CHARS
    )
  ) {
    return Response.json({ error: "Invalid shownChars" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { clerkId },
    select: { id: true },
  });
  if (!user) return new Response("Unauthorized", { status: 401 });

  // Stop can arrive before the message is stored or its usage reserved.
  const deadline = Date.now() + STOP_WAIT_MS;
  let requestKey: string | undefined;
  while (true) {
    requestKey ??= (
      await prisma.message.findUnique({
        where: {
          userId_channel_clientMessageId: {
            userId: user.id,
            channel: "WEB",
            clientMessageId,
          },
        },
        select: { id: true },
      })
    )?.id;
    const outcome = requestKey
      ? await requestAiUsageStop({
          userId: user.id,
          requestKey,
          ...(shownChars === undefined ? {} : { shownChars }),
        })
      : "missing";
    if (outcome === "settled") return Response.json({ stopped: true });
    if (outcome === "ended" || Date.now() + STOP_POLL_MS > deadline) {
      // 202: the turn was not stopped. It ends by itself, as before.
      return Response.json({ stopped: false }, { status: 202 });
    }
    await sleep(STOP_POLL_MS);
  }
}
