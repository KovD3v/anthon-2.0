import {
  badRequest,
  jsonOk,
  notFound,
  serverError,
  unauthorized,
} from "@/lib/api/responses";
import { getAuthUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  isOnboardingRequired,
  onboardingRequiredResponse,
} from "@/lib/onboarding/gate";
import { getDefaultTechnicalMetricsPreference } from "@/lib/technical-metrics";

const preferencesLogger = createLogger("ai");

type PreferencesPatchBody = {
  voiceEnabled?: boolean | null;
  tone?: string | null;
  mode?: string | null;
  language?: string | null;
  push?: boolean | null;
  showTechnicalMetrics?: boolean | null;
};

function hasValidPreferenceTypes(body: PreferencesPatchBody): boolean {
  const isBooleanOrNull = (value: unknown) =>
    value === undefined || value === null || typeof value === "boolean";
  const isStringOrNull = (value: unknown) =>
    value === undefined || value === null || typeof value === "string";

  return (
    isBooleanOrNull(body.voiceEnabled) &&
    isBooleanOrNull(body.push) &&
    isStringOrNull(body.tone) &&
    isStringOrNull(body.mode) &&
    isStringOrNull(body.language) &&
    isBooleanOrNull(body.showTechnicalMetrics) &&
    Object.keys(body).every((key) =>
      [
        "voiceEnabled",
        "tone",
        "mode",
        "language",
        "push",
        "showTechnicalMetrics",
      ].includes(key),
    )
  );
}

/**
 * GET /api/preferences
 * Fetch the current user's preferences
 */
export async function GET() {
  try {
    const { user, error } = await getAuthUser();

    if (error || !user) {
      return unauthorized(error || "Non autorizzato");
    }
    if (isOnboardingRequired(user))
      return onboardingRequiredResponse("/profile");

    const [dbUser, storedPreferences] = await Promise.all([
      prisma.user.findUnique({
        where: { id: user.id },
        select: { role: true, deletedAt: true },
      }),
      prisma.preferences.findUnique({ where: { userId: user.id } }),
    ]);

    if (!dbUser) {
      return notFound("Utente non trovato");
    }

    // Return preferences or defaults
    const showTechnicalMetrics =
      storedPreferences?.showTechnicalMetrics ?? null;
    const effectiveShowTechnicalMetrics =
      showTechnicalMetrics ?? getDefaultTechnicalMetricsPreference(dbUser.role);
    const preferences = storedPreferences || {
      voiceEnabled: true,
      tone: null,
      mode: null,
      language: "IT",
      push: true,
    };

    return jsonOk({
      ...preferences,
      showTechnicalMetrics,
      effectiveShowTechnicalMetrics,
    });
  } catch (error) {
    preferencesLogger.error("get.error", "Failed to fetch preferences", {
      error,
    });
    return serverError("Errore interno del server");
  }
}

/**
 * PATCH /api/preferences
 * Update the current user's preferences
 */
export async function PATCH(request: Request) {
  try {
    const { user, error } = await getAuthUser();

    if (error || !user) {
      return unauthorized(error || "Non autorizzato");
    }
    if (isOnboardingRequired(user))
      return onboardingRequiredResponse("/profile");

    let body: PreferencesPatchBody;
    try {
      const parsedBody = await request.json();
      if (
        !parsedBody ||
        typeof parsedBody !== "object" ||
        Array.isArray(parsedBody)
      ) {
        return badRequest("Corpo richiesta non valido");
      }
      body = parsedBody as PreferencesPatchBody;
    } catch {
      return badRequest("Corpo richiesta non valido");
    }
    if (!hasValidPreferenceTypes(body)) {
      return badRequest("Preferenze non valide");
    }

    const { voiceEnabled, tone, mode, language, push, showTechnicalMetrics } =
      body;

    // Find the user by id
    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      include: { preferences: true },
    });

    if (!dbUser) {
      return notFound("Utente non trovato");
    }

    // Upsert preferences
    const preferences = await prisma.preferences.upsert({
      where: { userId: dbUser.id },
      update: {
        ...(voiceEnabled !== undefined && { voiceEnabled }),
        ...(tone !== undefined && { tone }),
        ...(mode !== undefined && { mode }),
        ...(language !== undefined && { language }),
        ...(push !== undefined && { push }),
        ...(showTechnicalMetrics !== undefined && { showTechnicalMetrics }),
      },
      create: {
        userId: dbUser.id,
        voiceEnabled: voiceEnabled ?? true,
        tone: tone ?? null,
        mode: mode ?? null,
        language: language ?? "IT",
        push: push ?? true,
        showTechnicalMetrics: showTechnicalMetrics ?? null,
      },
    });

    return jsonOk({
      ...preferences,
      showTechnicalMetrics: preferences.showTechnicalMetrics ?? null,
      effectiveShowTechnicalMetrics:
        preferences.showTechnicalMetrics ??
        getDefaultTechnicalMetricsPreference(dbUser.role),
    });
  } catch (error) {
    preferencesLogger.error("patch.error", "Failed to update preferences", {
      error,
    });
    return serverError("Errore interno del server");
  }
}
