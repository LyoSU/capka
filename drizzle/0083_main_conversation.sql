ALTER TABLE "chats" ADD COLUMN "kind" text DEFAULT 'branch' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_chats_main_personal" ON "chats" USING btree ("user_id") WHERE kind = 'main' AND project_id IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_chats_main_project" ON "chats" USING btree ("project_id") WHERE kind = 'main' AND project_id IS NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "ck_chats_kind" CHECK ("chats"."kind" in ('main','branch'));--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "ck_chats_main_shape" CHECK ("chats"."kind" <> 'main' OR (coalesce("chats"."archived", false) = false AND "chats"."visibility" = 'private'));--> statement-breakpoint
-- Backfill, every statement guarded so a re-run is a no-op. A Telegram user's live chat
-- BECOMES their personal main, so the Telegram thread continues unbroken. Its title is
-- kept (a main is named by the UI, never by its row), so nothing is lost for good.
UPDATE chats c SET kind = 'main', source = 'web', pinned = false
  FROM (SELECT DISTINCT ON (l.user_id) c2.id FROM telegram_links l
          JOIN chats c2 ON c2.id = l.active_chat_id AND c2.user_id = l.user_id
         WHERE c2.project_id IS NULL AND coalesce(c2.archived, false) = false AND c2.visibility = 'private'
         ORDER BY l.user_id, c2.updated_at DESC NULLS LAST) pick
 WHERE c.id = pick.id
   AND NOT EXISTS (SELECT 1 FROM chats m WHERE m.user_id = c.user_id AND m.kind = 'main' AND m.project_id IS NULL);--> statement-breakpoint
-- Everyone else gets an empty personal main, and every live project one of its own.
INSERT INTO chats (id, user_id, kind, source, created_at, updated_at, last_read_at)
SELECT 'main_' || replace(gen_random_uuid()::text, '-', ''), u.id, 'main', 'web', now(), now(), now() FROM "user" u
ON CONFLICT (user_id) WHERE kind = 'main' AND project_id IS NULL DO NOTHING;--> statement-breakpoint
INSERT INTO chats (id, user_id, project_id, kind, source, created_at, updated_at, last_read_at)
SELECT 'main_' || replace(gen_random_uuid()::text, '-', ''), p.user_id, p.id, 'main', 'web', now(), now(), now()
  FROM projects p WHERE p.deleted_at IS NULL
ON CONFLICT (project_id) WHERE kind = 'main' AND project_id IS NOT NULL DO NOTHING;
