/**
 * Creates an in-memory sliding-window rate limiter middleware.
 * For multi-instance production deployments, replace the in-memory Map
 * with a shared store (such as Redis) so limits apply across all instances.
 */
export const createRateLimiter = ({
    windowMs = 15 * 60 * 1000,
    maxRequests = 30,
    keyGenerator = (req) => req.userId || req.ip || "anonymous",
    message = "Too many requests. Please wait a moment before trying again.",
} = {}) => {
    const hits = new Map();

    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [key, timestamps] of hits.entries()) {
            const valid = timestamps.filter((ts) => now - ts < windowMs);
            if (valid.length === 0) {
                hits.delete(key);
            } else {
                hits.set(key, valid);
            }
        }
    }, Math.max(30_000, Math.min(windowMs, 5 * 60 * 1000)));

    cleanupTimer.unref?.();

    const middleware = (req, res, next) => {
        const now = Date.now();
        const key = String(keyGenerator(req));
        const existing = hits.get(key) || [];
        const recent = existing.filter((ts) => now - ts < windowMs);

        if (recent.length >= maxRequests) {
            const oldest = recent[0];
            const retryAfterSeconds = Math.max(
                1,
                Math.ceil((windowMs - (now - oldest)) / 1000)
            );
            res.setHeader("Retry-After", String(retryAfterSeconds));
            res.setHeader("X-RateLimit-Limit", String(maxRequests));
            res.setHeader("X-RateLimit-Remaining", "0");
            return res.status(429).json({
                success: false,
                code: "RATE_LIMIT_EXCEEDED",
                message,
                retryAfterSeconds,
            });
        }

        recent.push(now);
        hits.set(key, recent);

        res.setHeader("X-RateLimit-Limit", String(maxRequests));
        res.setHeader("X-RateLimit-Remaining", String(Math.max(0, maxRequests - recent.length)));
        return next();
    };

    middleware.clearStore = () => hits.clear();
    return middleware;
};

export const aiChatRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: Number(process.env.AI_CHAT_RATE_LIMIT_MAX) || 30,
    message: "You have sent too many AI chat requests. Please wait a minute and try again.",
});

export const aiConfirmRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: Number(process.env.AI_CONFIRM_RATE_LIMIT_MAX) || 30,
    message: "Too many confirmation attempts. Please wait a moment and try again.",
});

export const aiConversationRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: Number(process.env.AI_CONV_RATE_LIMIT_MAX) || 90,
    message: "Too many conversation requests. Please try again shortly.",
});

export const aiIngestRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: Number(process.env.AI_INGEST_RATE_LIMIT_MAX) || 5,
    keyGenerator: (req) => `admin:${req.ip || "local"}`,
    message: "Too many knowledge ingestion requests. Please wait before re-indexing.",
});
