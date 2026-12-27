-- Tin nhắn chờ: trạng thái request DM riêng theo từng ChannelMember.
-- Channel group/workspace dùng giá trị mặc định "none" (không áp dụng).
CREATE TYPE "dm_request_status" AS ENUM ('none', 'pending', 'accepted', 'declined');

ALTER TABLE "channel_members"
ADD COLUMN "dm_request_status" "dm_request_status" NOT NULL DEFAULT 'none';

-- Backfill: mọi channelMember hiện tại thuộc DM -> 'accepted' (DM đang có sẵn là chat bình thường).
-- Channel group/workspace giữ nguyên 'none'.
UPDATE "channel_members" cm
SET "dm_request_status" = 'accepted'
FROM "channels" c
WHERE cm."channel_id" = c."id" AND c."type" = 'dm';

CREATE INDEX "channel_members_user_id_dm_request_status_idx" ON "channel_members"("user_id", "dm_request_status");
