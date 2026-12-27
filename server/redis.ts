import Redis from 'ioredis';

export const redis = process.env.REDIS_URL
  ? new Redis(process.env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 500, 5000),
    })
  : null;

export async function checkRedis(): Promise<boolean> {
  if (!redis) return false;
  if (redis.status === 'wait') await redis.connect();
  return (await redis.ping()) === 'PONG';
}

export async function closeRedis(): Promise<void> {
  if (redis && redis.status !== 'end') await redis.quit();
}
