-- DropIndex
DROP INDEX "channels_is_default_idx";

-- AlterTable
ALTER TABLE "channels" DROP COLUMN "is_default";
