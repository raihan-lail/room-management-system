-- DropForeignKey
ALTER TABLE "Resident" DROP CONSTRAINT "Resident_userId_fkey";

-- Preserve existing resident email addresses before removing the account link.
ALTER TABLE "Resident" ADD COLUMN "email" TEXT;
UPDATE "Resident" AS resident
SET "email" = account."email"
FROM "User" AS account
WHERE account."id" = resident."userId";

-- DropIndex
DROP INDEX "Resident_userId_key";

-- AlterTable
ALTER TABLE "Resident" DROP COLUMN "userId",
ALTER COLUMN "gender" DROP NOT NULL;
