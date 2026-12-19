-- Soft delete cho workspace (đóng workspace): đánh cờ thay vì xóa hẳn data.
ALTER TABLE "workspaces" ADD COLUMN "deleted_at" TIMESTAMP(3);
ALTER TABLE "workspaces" ADD COLUMN "deleted_by_id" BIGINT;

CREATE INDEX "workspaces_deleted_at_idx" ON "workspaces"("deleted_at");
