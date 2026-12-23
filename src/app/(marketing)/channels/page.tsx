import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ToastProvider } from "@/components/providers/toast-provider";
import { PageWrapper } from "@/components/ui/page-wrapper";
import { getAuthUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { requireCompletedOnboardingPage } from "@/lib/onboarding/gate";
import { ChannelsPageClient } from "./client";

// TODO: Cache Components adoption. Refactor this route so this opt-out can be removed.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export default async function ChannelsPage() {
  const { userId } = await auth();
  if (!userId) {
    redirect("/sign-in?redirect_url=/channels");
  }

  const authResult = await getAuthUser();
  const dbUser = authResult.user;
  if (!dbUser) {
    redirect("/sign-in?redirect_url=/channels");
  }
  requireCompletedOnboardingPage(dbUser, "/channels");

  const [connectedChannels, linkTokens] = await Promise.all([
    prisma.channelIdentity.findMany({
      where: { userId: dbUser.id },
      orderBy: { createdAt: "desc" },
    }),
    prisma.channelLinkToken.findMany({
      where: {
        consumedByUserId: dbUser.id,
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
  ]);

  // Serialize dates for client component
  const serializedChannels = connectedChannels.map((c) => ({
    id: c.id,
    channel: c.channel,
    externalId: c.externalId,
    createdAt: c.createdAt.toISOString(),
  }));

  const serializedTokens = linkTokens.map((t) => ({
    id: t.id,
    channel: t.channel,
    expiresAt: t.expiresAt.toISOString(),
    consumedAt: t.consumedAt?.toISOString() || null,
  }));

  return (
    <>
      <PageWrapper>
        <ChannelsPageClient
          connectedChannels={serializedChannels}
          linkTokens={serializedTokens}
          userCreatedAt={dbUser.createdAt.toISOString()}
        />
      </PageWrapper>
      <ToastProvider />
    </>
  );
}
