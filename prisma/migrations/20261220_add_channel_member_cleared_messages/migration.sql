-- "Xóa cuộc trò chuyện" theo từng user (kiểu WhatsApp):
-- row chat + tin nhắn vẫn còn cho người kia, chỉ ẩn phía người xóa.
ALTER TABLE "channel_members" ADD COLUMN "cleared_up_to_message_id" BIGINT;
ALTER TABLE "channel_members" ADD COLUMN "cleared_at" TIMESTAMP(3);
