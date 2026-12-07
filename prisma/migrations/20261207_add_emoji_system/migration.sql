-- ============================================================
-- Emoji system
--
-- Lưu ý: bảng "emojis" và "message_reactions" ĐÃ tồn tại trong DB dev
-- (do chạy `prisma db push` trước đây) nhưng chưa có migration nào tạo ra.
-- Migration này vừa tạo bảng (nếu chưa có) vừa đồng bộ lịch sử migration.
-- ============================================================

-- ---------- emojis ----------
CREATE TABLE IF NOT EXISTS "emojis" (
  "id" BIGSERIAL NOT NULL,
  "unicode" VARCHAR(64) NOT NULL,
  "shortcode" VARCHAR(100) NOT NULL,
  "image_url" VARCHAR(500),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "emojis_pkey" PRIMARY KEY ("id")
);

-- Nới độ dài "unicode": ZWJ sequence dài nhất là 21 ký tự ("1f3f4-e0067-200d-1f308")
ALTER TABLE "emojis" ALTER COLUMN "unicode" TYPE VARCHAR(64);

-- Thêm cột timestamp nếu bảng đã tồn tại từ `db push` (thiếu 2 cột này)
ALTER TABLE "emojis" ADD COLUMN IF NOT EXISTS "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "emojis" ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- `@unique` trên unicode — BẮT BUỘC để server `upsert({ where: { unicode } })`
-- đảm bảo cùng 1 emoji luôn map về cùng 1 row (tránh reaction bị tách đôi).
CREATE UNIQUE INDEX IF NOT EXISTS "emojis_unicode_key" ON "emojis"("unicode");

-- ---------- message_reactions ----------
CREATE TABLE IF NOT EXISTS "message_reactions" (
  "message_id" BIGINT NOT NULL,
  "user_id" BIGINT NOT NULL,
  "emoji_id" BIGINT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "message_reactions_pkey" PRIMARY KEY ("message_id", "user_id", "emoji_id")
);

ALTER TABLE "message_reactions" ADD COLUMN IF NOT EXISTS "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Foreign keys — dùng DO block vì Postgres không có "ADD CONSTRAINT IF NOT EXISTS"
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_reactions_message_id_fkey') THEN
    ALTER TABLE "message_reactions"
      ADD CONSTRAINT "message_reactions_message_id_fkey"
      FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_reactions_user_id_fkey') THEN
    ALTER TABLE "message_reactions"
      ADD CONSTRAINT "message_reactions_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_reactions_emoji_id_fkey') THEN
    ALTER TABLE "message_reactions"
      ADD CONSTRAINT "message_reactions_emoji_id_fkey"
      FOREIGN KEY ("emoji_id") REFERENCES "emojis"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "message_reactions_user_id_idx" ON "message_reactions"("user_id");
CREATE INDEX IF NOT EXISTS "message_reactions_emoji_id_idx" ON "message_reactions"("emoji_id");
