CREATE TYPE "public"."broadcast_method" AS ENUM('sendMessage', 'sendPhoto', 'sendDocument', 'copyMessage');--> statement-breakpoint
CREATE TYPE "public"."broadcast_recipient_status" AS ENUM('pending', 'processing', 'sent', 'retry_wait', 'blocked', 'failed');--> statement-breakpoint
CREATE TYPE "public"."broadcast_status" AS ENUM('pending', 'running', 'completed', 'completed_with_errors', 'cancelled', 'failed');--> statement-breakpoint
CREATE TYPE "public"."cron_rule_status" AS ENUM('active', 'paused', 'deleted');--> statement-breakpoint
CREATE TYPE "public"."job_source" AS ENUM('timer', 'cron');--> statement-breakpoint
CREATE TYPE "public"."project_status" AS ENUM('active', 'invalid_token', 'paused');--> statement-breakpoint
CREATE TYPE "public"."scheduled_job_status" AS ENUM('scheduled', 'queued', 'processing', 'sent', 'failed_retryable', 'failed_permanent', 'blocked', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."telegram_method" AS ENUM('sendMessage', 'sendPhoto', 'sendDocument', 'copyMessage', 'editMessageText', 'deleteMessage');--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"key_prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "blocked_chats" (
	"project_id" uuid NOT NULL,
	"chat_id" text NOT NULL,
	"reason" text NOT NULL,
	"blocked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blocked_chats_project_id_chat_id_pk" PRIMARY KEY("project_id","chat_id")
);
--> statement-breakpoint
CREATE TABLE "broadcast_recipients" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"broadcast_id" uuid NOT NULL,
	"chat_id" text NOT NULL,
	"status" "broadcast_recipient_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"error_code" integer,
	"error_message" text,
	"telegram_message_id" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "broadcasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"idempotency_key" text,
	"name" text,
	"method" "broadcast_method" NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "broadcast_status" DEFAULT 'pending' NOT NULL,
	"total_count" integer DEFAULT 0 NOT NULL,
	"skipped_blocked_count" integer DEFAULT 0 NOT NULL,
	"sent_count" integer DEFAULT 0 NOT NULL,
	"blocked_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"reserved_quota" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cron_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"cron_expression" text NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"method" "telegram_method" NOT NULL,
	"chat_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "cron_rule_status" DEFAULT 'active' NOT NULL,
	"last_triggered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "monthly_usage" (
	"user_id" uuid NOT NULL,
	"year_month" text NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monthly_usage_user_id_year_month_pk" PRIMARY KEY("user_id","year_month")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"telegram_bot_id" bigint NOT NULL,
	"bot_username" text NOT NULL,
	"bot_token_encrypted" text NOT NULL,
	"bot_token_iv" text NOT NULL,
	"bot_token_tag" text NOT NULL,
	"bot_token_masked" text NOT NULL,
	"status" "project_status" DEFAULT 'active' NOT NULL,
	"rate_limit_per_sec" integer DEFAULT 25 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduled_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"pgboss_job_id" text,
	"source" "job_source" DEFAULT 'timer' NOT NULL,
	"cron_rule_id" uuid,
	"idempotency_key" text,
	"method" "telegram_method" NOT NULL,
	"chat_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"status" "scheduled_job_status" DEFAULT 'scheduled' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error_code" integer,
	"last_error_message" text,
	"telegram_message_id" bigint,
	"executed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"monthly_limit" integer DEFAULT 5000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blocked_chats" ADD CONSTRAINT "blocked_chats_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcast_recipients" ADD CONSTRAINT "broadcast_recipients_broadcast_id_broadcasts_id_fk" FOREIGN KEY ("broadcast_id") REFERENCES "public"."broadcasts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cron_rules" ADD CONSTRAINT "cron_rules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monthly_usage" ADD CONSTRAINT "monthly_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_jobs" ADD CONSTRAINT "scheduled_jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_jobs" ADD CONSTRAINT "scheduled_jobs_cron_rule_id_cron_rules_id_fk" FOREIGN KEY ("cron_rule_id") REFERENCES "public"."cron_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_keys_project_id_idx" ON "api_keys" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "blocked_chats_project_blocked_at_idx" ON "blocked_chats" USING btree ("project_id","blocked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "broadcast_recipients_broadcast_chat_uidx" ON "broadcast_recipients" USING btree ("broadcast_id","chat_id");--> statement-breakpoint
CREATE INDEX "broadcast_recipients_poll_idx" ON "broadcast_recipients" USING btree ("broadcast_id","status","next_retry_at");--> statement-breakpoint
CREATE UNIQUE INDEX "broadcasts_project_idempotency_uidx" ON "broadcasts" USING btree ("project_id","idempotency_key") WHERE "broadcasts"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "broadcasts_project_status_created_idx" ON "broadcasts" USING btree ("project_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cron_rules_project_name_active_uidx" ON "cron_rules" USING btree ("project_id","name") WHERE "cron_rules"."status" != 'deleted';--> statement-breakpoint
CREATE INDEX "cron_rules_project_status_idx" ON "cron_rules" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "projects_user_id_idx" ON "projects" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scheduled_jobs_project_idempotency_uidx" ON "scheduled_jobs" USING btree ("project_id","idempotency_key") WHERE "scheduled_jobs"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "scheduled_jobs_project_status_run_idx" ON "scheduled_jobs" USING btree ("project_id","status","run_at");--> statement-breakpoint
CREATE INDEX "scheduled_jobs_created_at_idx" ON "scheduled_jobs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");