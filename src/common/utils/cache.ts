import { getRedisClient } from '../../config/redis';
import { sha256 } from './crypto';

const VERSION_KEY_PREFIX = 'cache:version:';

export async function getNamespaceVersion(namespace: string): Promise<string> {
  try {
    const redis = getRedisClient();
    const version = await redis.get(`${VERSION_KEY_PREFIX}${namespace}`);
    if (version) return version;
    await redis.set(`${VERSION_KEY_PREFIX}${namespace}`, '1');
    return '1';
  } catch {
    return '1';
  }
}

export async function invalidateNamespace(namespace: string): Promise<void> {
  try {
    const redis = getRedisClient();
    await redis.incr(`${VERSION_KEY_PREFIX}${namespace}`);
  } catch {
    // Cache invalidation degrades gracefully when Redis is unavailable
  }
}

export async function cacheAside<T>(
  namespace: string,
  keyParts: unknown,
  ttlSeconds: number,
  loader: () => Promise<T>
): Promise<{ data: T; cacheHit: boolean }> {
  const version = await getNamespaceVersion(namespace);
  const hash = sha256(JSON.stringify(keyParts));
  const key = `cache:${namespace}:v${version}:${hash}`;

  try {
    const redis = getRedisClient();
    const cached = await redis.get(key);
    if (cached) {
      return { data: JSON.parse(cached) as T, cacheHit: true };
    }
  } catch {
    // Fallback to direct DB load
  }

  const data = await loader();

  try {
    const redis = getRedisClient();
    await redis.set(key, JSON.stringify(data), 'EX', ttlSeconds);
  } catch {
    // Ignore cache write errors
  }

  return { data, cacheHit: false };
}
