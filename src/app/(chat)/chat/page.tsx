"use client";

import { useUser } from "@clerk/nextjs";
import {
  ArrowRight,
  Brain,
  CalendarClock,
  RotateCcw,
  Target,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageWrapper } from "@/components/ui/page-wrapper";
import { useConfirm } from "@/hooks/use-confirm";
import {
  archiveRoutine,
  createRoutineAttempt,
  type RoutineAttemptOutcome,
  RoutineClientError,
  saveRoutineOutcome,
} from "@/lib/coaching/routine-client";
import { ChatInput } from "../components/ChatInput";
import { DeferredConfirmDialog } from "../components/deferred-dialogs";
import { deferModule, useDeferredModule } from "../lib/deferred-module";
import { useChatContext } from "./layout-client";

const routineCheckInForm = deferModule(
  () => import("../components/RoutineCheckInForm"),
);

const starterPrompts = [
  {
    id: "gara-domani",
    title: "Ho una gara domani",
    description: "Prepara una routine breve per arrivare lucido alla partenza.",
    prompt:
      "Ho una gara domani. Aiutami a preparare una routine mentale breve per arrivare concentrato e gestire la pressione.",
    icon: CalendarClock,
  },
  {
    id: "errore",
    title: "Mi blocco dopo un errore",
    description: "Costruisci un reset mentale da usare durante la performance.",
    prompt:
      "Dopo un errore perdo concentrazione e fiducia. Voglio costruire un reset mentale semplice da usare durante la gara.",
    icon: RotateCcw,
  },
  {
    id: "fiducia",
    title: "Voglio ritrovare fiducia",
    description: "Parti da ciò che sta limitando la tua prestazione adesso.",
    prompt:
      "In questo periodo sento meno fiducia durante allenamenti e gare. Aiutami a capire da dove partire con domande concrete.",
    icon: Target,
  },
] as const;

/**
 * Chat landing page - shows when no chat is selected.
 * Supports both authenticated users and guests.
 */
export default function ChatPage() {
  const { user } = useUser();
  const {
    createChat,
    navigateToChat,
    chats,
    coachingGoal,
    isCreatingChat,
    isGuest,
    activeRoutine,
    chatNavigationEpoch,
    refreshActiveRoutine,
    updateActiveRoutine,
    openRoutineCheckIn,
  } = useChatContext();
  const router = useRouter();
  const searchParams = useSearchParams();
  const startedPrefilledChatRef = useRef(false);
  const handledCheckInParamRef = useRef<string | null>(null);
  const routineAttemptActionIdsRef = useRef(new Map<string, string>());
  const { confirm, isOpen, options, handleConfirm, handleCancel, setIsOpen } =
    useConfirm();
  const [isArchivingRoutine, setIsArchivingRoutine] = useState(false);
  const [archiveRoutineError, setArchiveRoutineError] = useState<string | null>(
    null,
  );
  const [landingCheckInRequest, setLandingCheckInRequest] = useState<{
    routineId: string;
    navigationEpoch: number;
  } | null>(null);
  const [landingInput, setLandingInput] = useState("");
  const prefilledPrompt = searchParams.get("q")?.trim() ?? "";
  const checkInRoutineId = searchParams.get("checkInRoutineId")?.trim() ?? "";
  const returningActiveRoutine =
    !isGuest && activeRoutine?.status === "ACTIVE" ? activeRoutine : null;
  const returningPendingCheckInRoutine =
    returningActiveRoutine?.latestAttempt?.outcome === null
      ? returningActiveRoutine
      : null;

  useEffect(() => {
    if (
      checkInRoutineId ||
      !prefilledPrompt ||
      startedPrefilledChatRef.current
    ) {
      return;
    }
    startedPrefilledChatRef.current = true;
    createChat({
      initialMessage: prefilledPrompt,
      title: "Percorso dalla home",
    });
  }, [checkInRoutineId, createChat, prefilledPrompt]);

  useEffect(() => {
    if (!checkInRoutineId) {
      handledCheckInParamRef.current = null;
      return;
    }
    if (handledCheckInParamRef.current === checkInRoutineId) return;
    handledCheckInParamRef.current = checkInRoutineId;

    if (
      !returningPendingCheckInRoutine ||
      returningPendingCheckInRoutine.id !== checkInRoutineId
    ) {
      router.replace("/chat");
      return;
    }

    setLandingCheckInRequest({
      routineId: returningPendingCheckInRoutine.id,
      navigationEpoch: chatNavigationEpoch,
    });
  }, [
    chatNavigationEpoch,
    checkInRoutineId,
    returningPendingCheckInRoutine,
    router,
  ]);

  const handleCreateRoutineAttempt = useCallback(
    async (
      routineId: string,
      outcome?: RoutineAttemptOutcome,
      outcomeNote?: string | null,
    ) => {
      const normalizedOutcomeNote = outcomeNote?.trim() || null;
      const actionKey = JSON.stringify({
        routineId,
        outcome: outcome ?? null,
        outcomeNote: normalizedOutcomeNote,
      });
      let clientActionId = routineAttemptActionIdsRef.current.get(actionKey);
      if (!clientActionId) {
        clientActionId = crypto.randomUUID();
        routineAttemptActionIdsRef.current.set(actionKey, clientActionId);
      }

      const routine = await createRoutineAttempt(
        routineId,
        clientActionId,
        outcome,
        normalizedOutcomeNote,
      );
      routineAttemptActionIdsRef.current.delete(actionKey);
      await refreshActiveRoutine();
      return routine;
    },
    [refreshActiveRoutine],
  );

  const handleSaveRoutineOutcome = useCallback(
    async (
      attemptId: string,
      outcome: RoutineAttemptOutcome,
      outcomeNote?: string | null,
    ) => {
      const routine = await saveRoutineOutcome(attemptId, outcome, outcomeNote);
      await refreshActiveRoutine();
      return routine;
    },
    [refreshActiveRoutine],
  );

  const handleArchiveLandingRoutine = useCallback(
    async (routineId: string) => {
      const confirmed = await confirm({
        title: "Archiviare la routine?",
        description:
          "La routine resterà nello storico, ma non sarà più disponibile per nuovi tentativi.",
        confirmText: "Archivia",
        cancelText: "Annulla",
        variant: "destructive",
      });
      if (!confirmed) return;

      setIsArchivingRoutine(true);
      setArchiveRoutineError(null);
      let archivedRoutine: Awaited<ReturnType<typeof archiveRoutine>>;
      try {
        archivedRoutine = await archiveRoutine(routineId);
      } catch (cause) {
        setArchiveRoutineError(
          cause instanceof RoutineClientError
            ? cause.message
            : "Non siamo riusciti ad archiviare la routine. Riprova.",
        );
        setIsArchivingRoutine(false);
        return;
      }

      updateActiveRoutine(archivedRoutine);
      await refreshActiveRoutine().catch(() => null);
      setLandingCheckInRequest(null);
      router.replace("/chat");
      setIsArchivingRoutine(false);
    },
    [confirm, refreshActiveRoutine, router, updateActiveRoutine],
  );

  const greeting = isGuest
    ? "Benvenuto!"
    : `Ciao${user?.firstName ? `, ${user.firstName}` : ""}!`;
  const mostRecentChat =
    !isGuest && chats.length > 0
      ? [...chats].sort(
          (left, right) =>
            Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
            left.id.localeCompare(right.id),
        )[0]
      : null;
  const landingCheckInRoutine =
    returningPendingCheckInRoutine?.id === landingCheckInRequest?.routineId &&
    landingCheckInRequest?.navigationEpoch === chatNavigationEpoch
      ? returningPendingCheckInRoutine
      : null;
  const checkIn = useDeferredModule(
    routineCheckInForm,
    landingCheckInRoutine !== null,
    () => {
      // Close the request, so that the next click starts a new one.
      setLandingCheckInRequest(null);
      router.replace("/chat");
      toast.error("Connessione non disponibile. Controlla la rete e riprova.");
    },
  );
  const hasReturningPath =
    mostRecentChat !== null || returningActiveRoutine !== null;

  return (
    <PageWrapper
      motion={false}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-none min-w-0">
        <div className="flex min-h-full flex-col items-center justify-center px-4 py-8 sm:p-8">
          <div className="w-full min-w-0 max-w-4xl text-center">
            <div className="mb-6 sm:mb-8">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-primary/40 bg-primary/10">
                <Brain className="h-7 w-7 text-primary" />
              </div>
              <h1 className="font-display mt-4 text-3xl font-bold uppercase leading-none sm:text-4xl">
                {greeting}
              </h1>
              <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground sm:text-lg">
                <span className="md:hidden">
                  Partiamo da ciò che sta succedendo davvero. Scrivi qui sotto e
                  iniziamo.
                </span>
                <span className="hidden md:inline">
                  Partiamo da ciò che sta succedendo davvero. Scegli una
                  situazione o apri una conversazione libera.
                </span>
              </p>
            </div>

            {landingCheckInRoutine && checkIn && (
              <section className="mb-6 rounded-2xl border border-primary/30 bg-primary/5 p-5 text-left shadow-sm">
                <p className="font-mono text-[0.65rem] uppercase tracking-[0.18em] text-primary">
                  Check-in routine
                </p>
                <h2 className="font-display mt-2 text-2xl font-bold uppercase leading-none">
                  {landingCheckInRoutine.proposal.title}
                </h2>
                <checkIn.RoutineCheckInForm
                  routine={landingCheckInRoutine}
                  onCreateAttempt={handleCreateRoutineAttempt}
                  onSaveOutcome={handleSaveRoutineOutcome}
                  onFocused={() => router.replace("/chat")}
                  onSuccess={() => setLandingCheckInRequest(null)}
                />
                <div className="mt-4 border-border/70 border-t pt-4">
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    disabled={isArchivingRoutine}
                    onClick={() =>
                      void handleArchiveLandingRoutine(landingCheckInRoutine.id)
                    }
                  >
                    Archivia routine
                  </Button>
                  {archiveRoutineError && (
                    <p className="mt-2 text-sm text-destructive" role="alert">
                      {archiveRoutineError}
                    </p>
                  )}
                </div>
              </section>
            )}

            {hasReturningPath && (
              <div className="mb-4 rounded-2xl border border-primary/30 bg-primary/5 p-4 text-left shadow-sm sm:mb-6 sm:p-5">
                <p className="font-mono text-[0.65rem] uppercase tracking-[0.18em] text-primary">
                  Riprendi il percorso
                </p>
                <h2 className="font-display mt-1.5 text-xl font-bold uppercase leading-none sm:mt-2 sm:text-2xl">
                  {mostRecentChat?.title ??
                    returningActiveRoutine?.proposal.title}
                </h2>
                {coachingGoal && (
                  <p className="mt-1.5 text-sm text-muted-foreground sm:mt-2">
                    Il tuo obiettivo: {coachingGoal}
                  </p>
                )}
                <p className="mt-1.5 text-xs text-muted-foreground sm:mt-2">
                  Ultimo aggiornamento{" "}
                  {mostRecentChat
                    ? new Intl.DateTimeFormat("it-IT", {
                        day: "numeric",
                        month: "short",
                      }).format(new Date(mostRecentChat.updatedAt))
                    : "routine salvata"}
                </p>
                <div className="mt-4 flex flex-wrap gap-2 sm:mt-5">
                  {mostRecentChat && (
                    <Button
                      className="gap-2"
                      onClick={() => navigateToChat(mostRecentChat.id)}
                    >
                      Riprendi
                      <ArrowRight className="h-4 w-4" />
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    onClick={() => {
                      if (returningActiveRoutine) {
                        openRoutineCheckIn(returningActiveRoutine);
                        return;
                      }
                      createChat({
                        title: "Check-in sul percorso",
                        initialMessage:
                          "Vorrei fare un check-in sul mio percorso dall'ultima conversazione. Fammi una domanda alla volta per capire cosa è successo, cosa ha funzionato e dove mi sono bloccato.",
                      });
                    }}
                  >
                    Com&apos;è andata?
                  </Button>
                </div>
              </div>
            )}

            <div className="hidden grid-cols-2 gap-2 text-left md:grid md:gap-3 md:grid-cols-3">
              {starterPrompts.map((starter) => (
                <button
                  key={starter.id}
                  type="button"
                  onClick={() =>
                    createChat({
                      initialMessage: starter.prompt,
                      title: starter.title,
                    })
                  }
                  className="group flex min-h-28 flex-col rounded-2xl border border-border bg-card p-3 text-left shadow-sm transition-[background-color,border-color,box-shadow,transform] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] [@media(hover:hover)_and_(pointer:fine)_and_(prefers-reduced-motion:no-preference)]:hover:-translate-y-1 hover:border-primary/60 hover:shadow-lg focus-visible:border-primary motion-reduce:transition-[background-color,border-color,box-shadow] sm:min-h-40 sm:p-5"
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground sm:h-10 sm:w-10">
                    <starter.icon className="h-4 w-4 sm:h-5 sm:w-5" />
                  </span>
                  <span className="font-display mt-3 text-base font-bold uppercase leading-none sm:mt-5 sm:text-xl">
                    {starter.title}
                  </span>
                  <span className="mt-1 text-xs leading-snug text-muted-foreground sm:mt-2 sm:text-sm sm:leading-relaxed">
                    {starter.description}
                  </span>
                </button>
              ))}
            </div>

            {chats.length > 0 && !mostRecentChat && (
              <p className="mt-6 text-sm text-muted-foreground">
                Hai {chats.length} conversazion
                {chats.length !== 1 ? "i" : "e"}. Puoi riprenderle dalla barra
                laterale.
              </p>
            )}
          </div>
        </div>
      </div>
      <ChatInput
        input={landingInput}
        setInput={setLandingInput}
        onSubmit={(_event, attachments) => {
          void createChat({
            initialMessage: landingInput,
            ...(attachments?.length ? { initialAttachments: attachments } : {}),
          });
        }}
        isLoading={false}
        onStop={() => undefined}
        disableAttachments={isGuest}
        disabledReason={
          isCreatingChat ? "Apertura della conversazione…" : undefined
        }
      />
      <DeferredConfirmDialog
        open={isOpen}
        onOpenChange={(open) => {
          if (open) {
            setIsOpen(true);
          } else {
            handleCancel();
          }
        }}
        onConfirm={handleConfirm}
        title={options.title}
        description={options.description}
        confirmText={options.confirmText}
        cancelText={options.cancelText}
        variant={options.variant}
      />
    </PageWrapper>
  );
}
