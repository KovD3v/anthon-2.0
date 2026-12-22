import { badRequest, serverError } from "@/lib/api/responses";
import { getOnboardingApiUser } from "@/lib/onboarding/api";
import {
  editOnboardingField,
  OnboardingAlreadyCompleteError,
  OnboardingStepStaleError,
} from "@/lib/onboarding/persistence";
import { onboardingEditSchema } from "@/lib/onboarding/schemas";

export async function POST(request: Request) {
  const auth = await getOnboardingApiUser();
  if (auth.response || !auth.user) return auth.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest("Corpo richiesta non valido");
  }
  const parsed = onboardingEditSchema.safeParse(body);
  if (!parsed.success) return badRequest("Campo onboarding non valido");
  try {
    return Response.json(
      await editOnboardingField({
        userId: auth.user.id,
        field: parsed.data.field,
      }),
    );
  } catch (error) {
    if (error instanceof OnboardingStepStaleError) {
      return Response.json({ code: "ONBOARDING_STEP_STALE" }, { status: 409 });
    }
    if (error instanceof OnboardingAlreadyCompleteError) {
      return Response.json(
        { code: "ONBOARDING_ALREADY_COMPLETE" },
        { status: 409 },
      );
    }
    return serverError("Impossibile modificare il campo");
  }
}
