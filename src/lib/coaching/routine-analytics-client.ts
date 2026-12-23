"use client";

import { initializePosthog } from "@/lib/posthog-client";
import type { RoutineAnalyticsClientEvent } from "./routine-analytics-event";

export type { RoutineAnalyticsClientEvent };

export function trackRoutineAnalytics(input: RoutineAnalyticsClientEvent) {
  void import("./routine-analytics-event")
    .then(async ({ routineAnalyticsClientEventSchema }) => {
      const parsed = routineAnalyticsClientEventSchema.safeParse(input);
      if (!parsed.success) return;
      const posthog = await initializePosthog();
      posthog.capture(parsed.data.event, {
        routine_id: parsed.data.routineId,
        format_version: parsed.data.formatVersion,
        widget_kind: parsed.data.widgetKind,
        ...(parsed.data.durationSeconds !== undefined
          ? { duration_seconds: parsed.data.durationSeconds }
          : {}),
        ...(parsed.data.technicalState
          ? { technical_state: parsed.data.technicalState }
          : {}),
        ...(parsed.data.temporalWindowDays
          ? { temporal_window_days: parsed.data.temporalWindowDays }
          : {}),
      });
    })
    .catch(() => {
      // Analytics must never affect routine interactions when its client fails to load.
    });
}
