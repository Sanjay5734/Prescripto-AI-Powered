import express from "express";
import authAiUser from "../middleware/authAiUser.js";
import authAdmin from "../middleware/authAdmin.js";
import {
    aiChatRateLimiter,
    aiConfirmRateLimiter,
    aiConversationRateLimiter,
    aiIngestRateLimiter,
} from "../middleware/aiRateLimit.js";
import {
    chatWithAi,
    streamChatWithAi,
    confirmAiAction,
    listConversations,
    createConversation,
    getConversation,
    renameConversation,
    deleteConversation,
    ingestRagKnowledge,
} from "../controllers/aiController.js";

const aiRouter = express.Router();

// Admin-only knowledge base refresh endpoint (uses existing authAdmin)
aiRouter.post("/rag/ingest", aiIngestRateLimiter, authAdmin, ingestRagKnowledge);

// Patient-authenticated AI endpoints
aiRouter.use(authAiUser);

aiRouter.post("/chat", aiChatRateLimiter, chatWithAi);
aiRouter.post("/chat/stream", aiChatRateLimiter, streamChatWithAi);
aiRouter.post("/confirm-action", aiConfirmRateLimiter, confirmAiAction);
aiRouter.get("/conversations", aiConversationRateLimiter, listConversations);
aiRouter.post("/conversations", aiConversationRateLimiter, createConversation);
aiRouter.get("/conversations/:id", aiConversationRateLimiter, getConversation);
aiRouter.patch("/conversations/:id", aiConversationRateLimiter, renameConversation);
aiRouter.delete("/conversations/:id", aiConversationRateLimiter, deleteConversation);

export default aiRouter;
