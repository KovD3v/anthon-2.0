-- Deleting a message sets Routine."sourceAssistantMessageId" to null. The
-- unique key starts with "userId", so without this index every deleted
-- message goes through every routine.
-- CreateIndex
CREATE INDEX "Routine_sourceAssistantMessageId_idx" ON "Routine"("sourceAssistantMessageId");
