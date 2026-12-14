-- Dual completion for delegated PED CONTENT items (additive, non-destructive).

ALTER TABLE "ped_items" ADD COLUMN IF NOT EXISTS "ownerCompleted" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ped_items" ADD COLUMN IF NOT EXISTS "assigneeCompleted" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ped_items" ADD COLUMN IF NOT EXISTS "ownerCompletedAt" TIMESTAMP(3);
ALTER TABLE "ped_items" ADD COLUMN IF NOT EXISTS "assigneeCompletedAt" TIMESTAMP(3);

-- Historical delegated CONTENT already DONE/FATTO: both checks completed (do not reopen finished work).
UPDATE "ped_items"
SET
  "ownerCompleted" = true,
  "assigneeCompleted" = true,
  "ownerCompletedAt" = COALESCE("ownerCompletedAt", "updatedAt"),
  "assigneeCompletedAt" = COALESCE("assigneeCompletedAt", "updatedAt")
WHERE "kind" = 'CONTENT'
  AND "assignedToUserId" IS NOT NULL
  AND "assignedToUserId" <> "ownerId"
  AND ("status" = 'DONE' OR "label" = 'FATTO');

-- Non-delegated (or self-assigned) already DONE: owner check only.
UPDATE "ped_items"
SET
  "ownerCompleted" = true,
  "assigneeCompleted" = false,
  "ownerCompletedAt" = COALESCE("ownerCompletedAt", "updatedAt"),
  "assigneeCompletedAt" = NULL
WHERE NOT (
    "kind" = 'CONTENT'
    AND "assignedToUserId" IS NOT NULL
    AND "assignedToUserId" <> "ownerId"
  )
  AND ("status" = 'DONE' OR "label" = 'FATTO');

-- Open delegated CONTENT: both checks false (defaults already).
-- Open non-delegated: defaults already.
