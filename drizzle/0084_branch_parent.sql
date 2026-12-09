ALTER TABLE "chats" ADD COLUMN "parent_chat_id" text;--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "chats_parent_chat_id_chats_id_fk" FOREIGN KEY ("parent_chat_id") REFERENCES "public"."chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_chats_parent" ON "chats" USING btree ("parent_chat_id") WHERE parent_chat_id IS NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "ck_chats_parent" CHECK ("chats"."parent_chat_id" IS NULL OR ("chats"."kind" = 'branch' AND "chats"."parent_chat_id" <> "chats"."id"));