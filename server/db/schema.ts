import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: varchar('id', { length: 64 }).primaryKey(),
  email: varchar('email', { length: 320 }).notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: varchar('name', { length: 40 }).notNull(),
  role: varchar('role', { length: 16 }).notNull().default('fan'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const matches = pgTable('matches', {
  id: varchar('id', { length: 64 }).primaryKey(),
  title: text('title').notNull(),
  venue: text('venue').notNull(),
  teams: jsonb('teams').notNull(),
  status: varchar('status', { length: 16 }).notNull().default('live'),
  currentLoop: integer('current_loop').notNull().default(1),
  innings: integer('innings').notNull().default(1),
  latestSeq: integer('latest_seq').notNull().default(0),
  state: jsonb('state').notNull(),
});

export const balls = pgTable(
  'balls',
  {
    matchId: varchar('match_id', { length: 64 }).notNull().references(() => matches.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    loop: integer('loop').notNull(),
    innings: integer('innings').notNull(),
    over: integer('over').notNull(),
    ball: integer('ball').notNull(),
    record: jsonb('record').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.matchId, table.seq] }),
    index('balls_match_loop_innings_over_idx').on(table.matchId, table.loop, table.innings, table.over),
    index('balls_created_at_idx').on(table.createdAt),
  ]
);

export const commentary = pgTable('commentary', {
  factsHash: varchar('facts_hash', { length: 64 }).primaryKey(),
  text: text('text').notNull(),
  source: varchar('source', { length: 16 }).notNull(),
});

export const predictions = pgTable(
  'predictions',
  {
    id: varchar('id', { length: 64 }).notNull().unique(),
    userId: varchar('user_id', { length: 64 }).notNull().references(() => users.id, { onDelete: 'cascade' }),
    matchId: varchar('match_id', { length: 64 }).notNull().references(() => matches.id, { onDelete: 'cascade' }),
    loop: integer('loop').notNull(),
    innings: integer('innings').notNull(),
    over: integer('over').notNull(),
    bucket: varchar('bucket', { length: 16 }).notNull(),
    actualRuns: integer('actual_runs'),
    points: integer('points'),
    status: varchar('status', { length: 16 }).notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('predictions_user_over_unique').on(table.userId, table.matchId, table.loop, table.innings, table.over),
    index('predictions_leaderboard_idx').on(table.matchId, table.status, table.points),
  ]
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    matchId: varchar('match_id', { length: 64 }).notNull().references(() => matches.id, { onDelete: 'cascade' }),
    userId: varchar('user_id', { length: 64 }).notNull().references(() => users.id, { onDelete: 'cascade' }),
    text: varchar('text', { length: 280 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('chat_match_created_idx').on(table.matchId, table.createdAt)]
);

export const inningsSummaries = pgTable(
  'innings_summaries',
  {
    id: serial('id').primaryKey(),
    matchId: varchar('match_id', { length: 64 }).notNull().references(() => matches.id, { onDelete: 'cascade' }),
    loop: integer('loop').notNull(),
    innings: integer('innings').notNull(),
    highlights: jsonb('highlights').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('innings_summaries_identity').on(table.matchId, table.loop, table.innings)]
);

export const workerLeases = pgTable('worker_leases', {
  name: varchar('name', { length: 64 }).primaryKey(),
  ownerId: varchar('owner_id', { length: 128 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const schema = {
  users,
  matches,
  balls,
  commentary,
  predictions,
  chatMessages,
  inningsSummaries,
  workerLeases,
};
