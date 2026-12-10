ALTER TABLE "messages" ADD COLUMN "pinned_at" timestamp;--> statement-breakpoint
CREATE INDEX "idx_messages_pinned" ON "messages" USING btree ("chat_id") WHERE pinned_at IS NOT NULL;