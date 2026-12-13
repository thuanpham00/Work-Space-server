-- Soft delete cho channel (đóng kênh): đánh cờ thay vì xóa hẳn data.
ALTER TABLE "channels" ADD COLUMN "deleted_at" TIMESTAMP(3);
ALTER TABLE "channels" ADD COLUMN "deleted_by_id" BIGINT;

CREATE INDEX "channels_workspace_id_deleted_at_idx" ON "channels"("workspace_id", "deleted_at");
