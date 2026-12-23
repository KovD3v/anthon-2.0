import { createLogger } from "@/lib/logger";

const qstashLogger = createLogger("qstash");

async function getQStashClient() {
  const token = process.env.QSTASH_TOKEN;
  const baseUrl = process.env.QSTASH_URL;

  if (!token || !baseUrl) {
    throw new Error("QStash environment variables missing");
  }

  const { Client } = await import("@upstash/qstash");
  return new Client({ token, baseUrl });
}

async function getQStashReceiver() {
  const currentSigningKey = process.env.QSTASH_CURRENT_SIGNING_KEY;
  const nextSigningKey = process.env.QSTASH_NEXT_SIGNING_KEY;

  if (!currentSigningKey || !nextSigningKey) {
    throw new Error("QStash signing keys missing");
  }

  const { Receiver } = await import("@upstash/qstash");
  return new Receiver({ currentSigningKey, nextSigningKey });
}

function isLoopbackUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return (
      hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1"
    );
  } catch {
    return false;
  }
}

function getQueueBaseUrl(): string {
  const configuredUrl = process.env.APP_URL?.trim();
  const vercelHost =
    process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim() ||
    process.env.VERCEL_URL?.trim();

  if (configuredUrl && (!isLoopbackUrl(configuredUrl) || !vercelHost)) {
    return configuredUrl.replace(/\/+$/, "");
  }

  if (vercelHost) {
    const vercelUrl = vercelHost.startsWith("http")
      ? vercelHost
      : `https://${vercelHost}`;
    return vercelUrl.replace(/\/+$/, "");
  }

  return "http://localhost:3000";
}

/**
 * Verifies that the request is coming from QStash.
 * Throws an error if invalid.
 */
export async function verifyQStashAuth(req: Request) {
  const body = await req.text();
  const signature = req.headers.get("Upstash-Signature") || "";

  const receiver = await getQStashReceiver();
  const isValid = await receiver.verify({
    signature,
    body,
    // Bind the signed payload to this exact endpoint. Without the URL, a
    // valid QStash signature could be replayed against another queue route.
    url: req.url,
  });

  if (!isValid) {
    throw new Error("Invalid QStash signature");
  }

  // If body is empty, return empty object, otherwise parse JSON
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    return { rawBody: body };
  }
}

/**
 * Publish a JSON message to a QStash queue (or topic).
 * Since we are using an API route as the receiver, we publish directly to the URL.
 */
export async function publishToQueue(
  endpoint: string,
  body: unknown,
  options?: {
    delay?: number;
    deduplicationId?: string;
    retries?: number;
    retryDelay?: string;
  },
) {
  const appUrl = getQueueBaseUrl();
  const destinationUrl = `${appUrl}/${endpoint}`;

  qstashLogger.info("publish", "Publishing to queue", { destinationUrl });

  const client = await getQStashClient();
  return client.publishJSON({
    url: destinationUrl,
    body,
    delay: options?.delay, // seamless delay support
    deduplicationId: options?.deduplicationId?.replaceAll(":", "-"),
    retries: options?.retries,
    retryDelay: options?.retryDelay,
  });
}

/**
 * Fetch recent events from QStash for the admin dashboard.
 */
export async function getQStashEvents(cursor?: string) {
  try {
    const client = await getQStashClient();
    return await client.events({ cursor });
  } catch (error) {
    qstashLogger.error("events.fetch_failed", "Failed to fetch QStash events", {
      error,
    });
    return { events: [], cursor: undefined };
  }
}
