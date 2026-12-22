"use client";

import { deferDialog } from "../lib/deferred-module";

export const DeferredConfirmDialog = deferDialog(() =>
  import("@/components/ui/confirm-dialog").then(
    (module) => module.ConfirmDialog,
  ),
);

export const DeferredSearchDialog = deferDialog(() =>
  import("./SearchDialog").then((module) => module.SearchDialog),
);

export const DeferredMobileSidebarSheet = deferDialog(() =>
  import("./MobileSidebarSheet").then((module) => module.MobileSidebarSheet),
);
