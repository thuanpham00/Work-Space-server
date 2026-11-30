-- Workspace chỉ còn 2 role: owner, member.
-- Chuyển các row admin (nếu có) về member trước khi xoá giá trị enum.
UPDATE "workspace_members"
SET "role" = 'member'
WHERE "role" = 'admin';

-- Bỏ default cũ (nếu có) để tránh bị cast sang enum type cũ.
ALTER TABLE "workspace_members" ALTER COLUMN "role" DROP DEFAULT;

ALTER TYPE "workspace_member_role" RENAME TO "workspace_member_role_old";
CREATE TYPE "workspace_member_role" AS ENUM ('owner', 'member');
ALTER TABLE "workspace_members"
  ALTER COLUMN "role" TYPE "workspace_member_role"
  USING "role"::text::"workspace_member_role";
ALTER TABLE "workspace_members" ALTER COLUMN "role" SET DEFAULT 'member';
DROP TYPE "workspace_member_role_old";

-- Channel có thêm owner (người tạo kênh), giữ admin và member.
ALTER TYPE "channel_member_role" ADD VALUE IF NOT EXISTS 'owner' AFTER 'member';
