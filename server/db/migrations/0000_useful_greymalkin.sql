CREATE TABLE "balls" (
	"match_id" varchar(64) NOT NULL,
	"seq" integer NOT NULL,
	"loop" integer NOT NULL,
	"innings" integer NOT NULL,
	"over" integer NOT NULL,
	"ball" integer NOT NULL,
	"record" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "balls_match_id_seq_pk" PRIMARY KEY("match_id","seq")
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"match_id" varchar(64) NOT NULL,
	"user_id" varchar(64) NOT NULL,
	"text" varchar(280) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commentary" (
	"facts_hash" varchar(64) PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"source" varchar(16) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "innings_summaries" (
	"id" serial PRIMARY KEY NOT NULL,
	"match_id" varchar(64) NOT NULL,
	"loop" integer NOT NULL,
	"innings" integer NOT NULL,
	"highlights" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"venue" text NOT NULL,
	"teams" jsonb NOT NULL,
	"status" varchar(16) DEFAULT 'live' NOT NULL,
	"current_loop" integer DEFAULT 1 NOT NULL,
	"innings" integer DEFAULT 1 NOT NULL,
	"latest_seq" integer DEFAULT 0 NOT NULL,
	"state" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "predictions" (
	"id" varchar(64) NOT NULL,
	"user_id" varchar(64) NOT NULL,
	"match_id" varchar(64) NOT NULL,
	"loop" integer NOT NULL,
	"innings" integer NOT NULL,
	"over" integer NOT NULL,
	"bucket" varchar(16) NOT NULL,
	"actual_runs" integer,
	"points" integer,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "predictions_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"email" varchar(320) NOT NULL,
	"password_hash" text NOT NULL,
	"name" varchar(40) NOT NULL,
	"role" varchar(16) DEFAULT 'fan' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "worker_leases" (
	"name" varchar(64) PRIMARY KEY NOT NULL,
	"owner_id" varchar(128) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings_summaries" ADD CONSTRAINT "innings_summaries_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "balls_match_loop_innings_over_idx" ON "balls" USING btree ("match_id","loop","innings","over");--> statement-breakpoint
CREATE INDEX "balls_created_at_idx" ON "balls" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "chat_match_created_idx" ON "chat_messages" USING btree ("match_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "innings_summaries_identity" ON "innings_summaries" USING btree ("match_id","loop","innings");--> statement-breakpoint
CREATE UNIQUE INDEX "predictions_user_over_unique" ON "predictions" USING btree ("user_id","match_id","loop","innings","over");--> statement-breakpoint
CREATE INDEX "predictions_leaderboard_idx" ON "predictions" USING btree ("match_id","status","points");