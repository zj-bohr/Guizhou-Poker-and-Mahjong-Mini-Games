import Redis from 'ioredis';

export function createRedis(url: string, onError?: (error: Error) => void): Redis {
  const redis = new Redis(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
  });
  redis.on('error', (error: Error) => {
    onError?.(error);
  });
  return redis;
}
