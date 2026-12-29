-- Migration 0024: deleting an account no longer deletes unions that account created
--
-- Unions.creator_id was ON DELETE CASCADE, so deleting the creator's account
-- removed the union, and with it every member's messages, documents and votes.
-- Nothing in the app reads creator_id, so it is simply cleared instead.
--
-- Documents.created_by and Votes.created_by were declared NOT NULL together with
-- ON DELETE SET NULL, which would refuse the deletion of anyone who had written
-- a document or started a vote.
--
-- Applied to the live database by hand in the Supabase SQL editor on
-- 2026-12-29. Safe to re-run.

BEGIN;

ALTER TABLE "Unions" ALTER COLUMN "creator_id" DROP NOT NULL;
ALTER TABLE "Unions" DROP CONSTRAINT IF EXISTS "Unions_creator_id_fkey";
ALTER TABLE "Unions" ADD CONSTRAINT "Unions_creator_id_fkey"
    FOREIGN KEY ("creator_id") REFERENCES "Users"("id") ON DELETE SET NULL;

ALTER TABLE "Documents" ALTER COLUMN "created_by" DROP NOT NULL;
ALTER TABLE "Votes" ALTER COLUMN "created_by" DROP NOT NULL;

COMMIT;
