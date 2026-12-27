import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { schema } from './schema.ts';

export const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, max: 20 })
  : null;

// Without a listener, a dropped idle connection crashes the process
pool?.on('error', (error) => console.error('Postgres connection error.', error));

export const db = pool ? drizzle(pool, { schema }) : null;

export async function checkDatabase(): Promise<boolean> {
  if (!pool) return false;
  await pool.query('select 1');
  return true;
}

export async function closeDatabase(): Promise<void> {
  if (pool) await pool.end();
}
