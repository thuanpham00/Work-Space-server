-- ChannelCreationPolicy: mặc định owner_only để tránh spam channel.
CREATE TYPE "channel_creation_policy" AS ENUM ('owner_only', 'all_members');

ALTER TABLE "workspaces"
  ADD COLUMN "channel_creation_policy" "channel_creation_policy" NOT NULL DEFAULT 'owner_only';

-- Channel lưu người tạo (owner channel hiện tại).
ALTER TABLE "channels" ADD COLUMN "created_by_id" BIGINT;

ALTER TABLE "channels"
  ADD CONSTRAINT "channels_created_by_id_fkey"
  FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "channels_created_by_id_idx" ON "channels"("created_by_id");

-- Backfill: channel cũ coi workspace owner là người tạo.
UPDATE "channels" AS c
SET "created_by_id" = w."owner_id"
FROM "workspaces" AS w
WHERE c."workspace_id" = w."id";

-- Backfill role: creator của channel cũ thành owner; giữ admin nếu có nhiều admin cũ.
UPDATE "channel_members" AS cm
SET "role" = 'owner'
FROM "channels" AS c
WHERE cm."channel_id" = c."id"
  AND cm."user_id" = c."created_by_id"
  AND cm."role" = 'admin';
