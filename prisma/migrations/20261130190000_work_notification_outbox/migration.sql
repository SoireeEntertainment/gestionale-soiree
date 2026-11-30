-- CreateTable
CREATE TABLE "work_notification_outbox" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "workId" TEXT,
    "recipientUserId" TEXT,
    "recipientEmail" TEXT NOT NULL,
    "payloadSnapshot" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 8,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "providerMessageId" TEXT,
    "lastErrorCode" TEXT,
    "lastErrorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),

    CONSTRAINT "work_notification_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brevo_webhook_events" (
    "id" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "messageId" TEXT,
    "event" TEXT NOT NULL,
    "email" TEXT,
    "payload" JSONB,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brevo_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "work_notification_outbox_eventId_recipientEmail_key" ON "work_notification_outbox"("eventId", "recipientEmail");

-- CreateIndex
CREATE INDEX "work_notification_outbox_status_nextAttemptAt_idx" ON "work_notification_outbox"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "work_notification_outbox_recipientEmail_createdAt_idx" ON "work_notification_outbox"("recipientEmail", "createdAt");

-- CreateIndex
CREATE INDEX "work_notification_outbox_workId_idx" ON "work_notification_outbox"("workId");

-- CreateIndex
CREATE INDEX "work_notification_outbox_eventType_createdAt_idx" ON "work_notification_outbox"("eventType", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "brevo_webhook_events_providerEventId_key" ON "brevo_webhook_events"("providerEventId");

-- CreateIndex
CREATE INDEX "brevo_webhook_events_messageId_idx" ON "brevo_webhook_events"("messageId");
