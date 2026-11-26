import { Redis } from "ioredis";

const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379");

redis.on("ready", () => console.log("Worker connected to Redis."));
redis.on("error", () => console.error("Worker lost its Redis connection."));
process.once("SIGTERM", () => redis.disconnect());
process.once("SIGINT", () => redis.disconnect());
