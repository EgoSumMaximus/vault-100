import { Redis } from "@upstash/redis";

export const KEY = "vault100:state";
export const LOCK = "vault100:lock";

// Vercel's Upstash integration may name the variables either way.
export function getRedis() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token });
}
