import mongoose from "mongoose";
import userModel from "../models/userModel.js";
import conversationModel from "../models/conversationModel.js";
import {
    DEFAULT_GEMINI_MODEL,
    generateChatReply,
    streamChatReply,
} from "../services/geminiService.js";
import { retrieveRelevantContext } from "../services/ragService.js";
import { runKnowledgeIngestion } from "../scripts/ingestKnowledge.js";
import { executeAgentTool } from "../services/agentTools.js";
import { resolvePendingConfirmation } from "../services/confirmationService.js";
import { evaluatePrescriptoScope } from "../services/scopeGuard.js";

const MAX_MESSAGE_LENGTH = 2000;
const MAX_TITLE_LENGTH = 100;
const AUTO_TITLE_MAX_CHARS = 48;

export const SSE_EVENTS = Object.freeze({
    META: "meta",
    TOKEN: "token",
    TOOL_STATUS: "tool_status",
    CONFIRMATION_REQUIRED: "confirmation_required",
    DONE: "done",
    ERROR: "error",
});

export const formatSseEvent = (event, data) =>
    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export const buildConversationTitle = (message) => {
    const cleaned = String(message || "").replace(/\s+/g, " ").trim();
    if (!cleaned) return "New Chat";
    if (cleaned.length <= AUTO_TITLE_MAX_CHARS) return cleaned;

    const sliced = cleaned.slice(0, AUTO_TITLE_MAX_CHARS);
    const lastSpace = sliced.lastIndexOf(" ");
    const base = lastSpace > 16 ? sliced.slice(0, lastSpace) : sliced;
    return `${base}...`;
};

const sanitizeSourcesForStorage = (sources = []) =>
    Array.isArray(sources) && sources.length > 0
        ? sources.map((s) => ({
              sourceType: s.sourceType,
              category: s.category,
              title: s.title,
          }))
        : undefined;

const defaultConversationStore = {
    async listByUser(userId) {
        const docs = await conversationModel
            .find({ userId })
            .sort({ updatedAt: -1 })
            .select("title messages createdAt updatedAt")
            .lean();

        return docs.map((doc) => {
            const messages = Array.isArray(doc.messages) ? doc.messages : [];
            const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
            return {
                _id: doc._id,
                title: doc.title,
                createdAt: doc.createdAt,
                updatedAt: doc.updatedAt,
                messageCount: messages.length,
                lastMessagePreview: lastMsg
                    ? String(lastMsg.content || "").slice(0, 80)
                    : "",
            };
        });
    },

    async create({ userId, title = "New Chat", messages = [] }) {
        const doc = await conversationModel.create({
            userId,
            title,
            messages,
        });
        return doc.toObject();
    },

    async findByIdForUser(id, userId) {
        return conversationModel.findOne({ _id: id, userId }).lean();
    },

    async renameForUser(id, userId, title) {
        return conversationModel
            .findOneAndUpdate(
                { _id: id, userId },
                { $set: { title } },
                { new: true }
            )
            .select("title createdAt updatedAt")
            .lean();
    },

    async deleteForUser(id, userId) {
        return conversationModel.findOneAndDelete({ _id: id, userId }).lean();
    },

    async appendMessagesForUser(id, userId, newMessages, nextTitle = null) {
        const update = {
            $push: { messages: { $each: newMessages } },
        };
        if (nextTitle) {
            update.$set = { title: nextTitle };
        }
        return conversationModel
            .findOneAndUpdate({ _id: id, userId }, update, { new: true })
            .lean();
    },

    async updatePendingConfirmationStatus({
        userId,
        confirmationId,
        status,
        resultMessage,
    }) {
        return conversationModel.updateOne(
            {
                userId,
                "messages.pendingConfirmation.confirmationId": confirmationId,
            },
            {
                $set: {
                    "messages.$.pendingConfirmation.status": status,
                    "messages.$.pendingConfirmation.resultMessage": resultMessage || "",
                },
            }
        );
    },
};

export const createAiController = ({
    replyGenerator = generateChatReply,
    streamReplyGenerator = streamChatReply,
    toolExecutor = executeAgentTool,
    confirmationResolver = resolvePendingConfirmation,
    ragRetriever = undefined,
    ingestRunner = runKnowledgeIngestion,
    findUserById = (id) => userModel.findById(id).select("name"),
    conversationStore = defaultConversationStore,
    isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id),
} = {}) => {
    const resolveRagContext = async (query) => {
        if (ragRetriever === null) {
            return { ragAttempted: false, contextText: "", sources: [] };
        }

        const retrieverFn =
            typeof ragRetriever === "function"
                ? ragRetriever
                : mongoose.connection.readyState === 1
                    ? retrieveRelevantContext
                    : null;

        if (!retrieverFn) {
            return { ragAttempted: false, contextText: "", sources: [] };
        }

        const ragResult = await retrieverFn({ query });
        const result = {
            ragAttempted: true,
            contextText: ragResult?.contextText || "",
            sources: Array.isArray(ragResult?.sources) ? ragResult.sources : [],
            retrievalMode: ragResult?.retrievalMode || "unknown",
        };
        console.info("[AI_RAG_PIPELINE]", {
            retrievalMode: result.retrievalMode,
            ragAttempted: result.ragAttempted,
            sourceCount: result.sources.length,
            sourceTitles: result.sources.map((s) => s.title),
            contextChars: result.contextText.length,
        });
        return result;
    };

    const validateAndPrepareChat = async (req) => {
        const userId = req.userId;
        if (!userId) {
            return {
                errorStatus: 401,
                errorMessage: "Not Authorized Login Again",
            };
        }

        const rawMessage = req.body?.message;
        if (typeof rawMessage !== "string" || !rawMessage.trim()) {
            return {
                errorStatus: 400,
                errorMessage: "Message is required.",
            };
        }

        const message = rawMessage.trim();
        if (message.length > MAX_MESSAGE_LENGTH) {
            return {
                errorStatus: 400,
                errorMessage: `Message must not exceed ${MAX_MESSAGE_LENGTH} characters.`,
            };
        }

        const conversationId = req.body?.conversationId;
        const rawClientMessageId = req.body?.clientMessageId;
        const clientMessageId =
            typeof rawClientMessageId === "string" && rawClientMessageId.trim()
                ? rawClientMessageId.trim().slice(0, 100)
                : null;

        let existingConversation = null;
        if (conversationId !== undefined && conversationId !== null && conversationId !== "") {
            if (typeof conversationId !== "string" || !isValidObjectId(conversationId)) {
                return {
                    errorStatus: 400,
                    errorMessage: "Invalid conversation ID.",
                };
            }

            existingConversation = await conversationStore.findByIdForUser(
                conversationId,
                userId
            );
            if (!existingConversation) {
                return {
                    errorStatus: 404,
                    errorMessage: "Conversation not found.",
                };
            }

            if (clientMessageId && Array.isArray(existingConversation.messages)) {
                const userIdx = existingConversation.messages.findIndex(
                    (m) => m.role === "user" && m.clientMessageId === clientMessageId
                );
                if (userIdx !== -1) {
                    const existingAssistant = existingConversation.messages[userIdx + 1];
                    if (existingAssistant && existingAssistant.role === "assistant") {
                        return {
                            userId,
                            message,
                            clientMessageId,
                            existingConversation,
                            duplicateResponse: {
                                reply: existingAssistant.content,
                                conversationId: existingConversation._id,
                                title: existingConversation.title,
                                messageId: existingAssistant._id || null,
                                sources: existingAssistant.sources || [],
                                pendingConfirmation:
                                    existingAssistant.pendingConfirmation || null,
                                model: process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
                                duplicate: true,
                            },
                        };
                    }
                }
            }
        }

        let userName = "";
        try {
            const user = await findUserById(userId);
            if (user?.name) {
                userName = user.name;
            }
        } catch {
            // Non-fatal: proceed without personalized name.
        }

        return {
            userId,
            message,
            clientMessageId,
            existingConversation,
            userName,
            duplicateResponse: null,
        };
    };

    const persistChatTurn = async ({
        existingConversation,
        userId,
        message,
        reply,
        sources = [],
        pendingConfirmation = null,
        clientMessageId,
    }) => {
        const now = new Date();
        const assistantMsg = {
            role: "assistant",
            content: reply,
            clientMessageId: null,
            createdAt: new Date(now.getTime() + 1),
        };
        const storedSources = sanitizeSourcesForStorage(sources);
        if (storedSources) {
            assistantMsg.sources = storedSources;
        }
        if (pendingConfirmation) {
            assistantMsg.pendingConfirmation = {
                confirmationId: pendingConfirmation.confirmationId,
                actionType: pendingConfirmation.actionType,
                status: pendingConfirmation.status || "pending",
                expiresAt: pendingConfirmation.expiresAt,
                payload: pendingConfirmation.payload,
                resultMessage: "",
            };
        }

        const newMessages = [
            {
                role: "user",
                content: message,
                clientMessageId,
                createdAt: now,
            },
            assistantMsg,
        ];

        if (!existingConversation) {
            return conversationStore.create({
                userId,
                title: buildConversationTitle(message),
                messages: newMessages,
            });
        }

        const shouldAutoTitle =
            (!existingConversation.messages || existingConversation.messages.length === 0) &&
            (!existingConversation.title || existingConversation.title === "New Chat");
        const nextTitle = shouldAutoTitle ? buildConversationTitle(message) : null;

        return conversationStore.appendMessagesForUser(
            existingConversation._id,
            userId,
            newMessages,
            nextTitle
        );
    };

    const listConversations = async (req, res) => {
        try {
            const conversations = await conversationStore.listByUser(req.userId);
            return res.status(200).json({
                success: true,
                conversations,
            });
        } catch (error) {
            console.error("List conversations error:", error?.message || "Unknown error");
            return res.status(500).json({
                success: false,
                message: "Unable to load conversations.",
            });
        }
    };

    const createConversation = async (req, res) => {
        try {
            const rawTitle = req.body?.title;
            let title = "New Chat";

            if (rawTitle !== undefined) {
                if (typeof rawTitle !== "string" || !rawTitle.trim()) {
                    return res.status(400).json({
                        success: false,
                        message: "Conversation title must be a non-empty string.",
                    });
                }
                if (rawTitle.trim().length > MAX_TITLE_LENGTH) {
                    return res.status(400).json({
                        success: false,
                        message: `Conversation title must not exceed ${MAX_TITLE_LENGTH} characters.`,
                    });
                }
                title = rawTitle.trim();
            }

            const conversation = await conversationStore.create({
                userId: req.userId,
                title,
                messages: [],
            });

            return res.status(201).json({
                success: true,
                conversation,
            });
        } catch (error) {
            console.error("Create conversation error:", error?.message || "Unknown error");
            return res.status(500).json({
                success: false,
                message: "Unable to create conversation.",
            });
        }
    };

    const getConversation = async (req, res) => {
        try {
            const { id } = req.params;
            if (!isValidObjectId(id)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid conversation ID.",
                });
            }

            const conversation = await conversationStore.findByIdForUser(id, req.userId);
            if (!conversation) {
                return res.status(404).json({
                    success: false,
                    message: "Conversation not found.",
                });
            }

            return res.status(200).json({
                success: true,
                conversation,
            });
        } catch (error) {
            console.error("Get conversation error:", error?.message || "Unknown error");
            return res.status(500).json({
                success: false,
                message: "Unable to load conversation.",
            });
        }
    };

    const renameConversation = async (req, res) => {
        try {
            const { id } = req.params;
            if (!isValidObjectId(id)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid conversation ID.",
                });
            }

            const rawTitle = req.body?.title;
            if (typeof rawTitle !== "string" || !rawTitle.trim()) {
                return res.status(400).json({
                    success: false,
                    message: "Title is required.",
                });
            }

            const title = rawTitle.trim();
            if (title.length > MAX_TITLE_LENGTH) {
                return res.status(400).json({
                    success: false,
                    message: `Title must not exceed ${MAX_TITLE_LENGTH} characters.`,
                });
            }

            const updated = await conversationStore.renameForUser(id, req.userId, title);
            if (!updated) {
                return res.status(404).json({
                    success: false,
                    message: "Conversation not found.",
                });
            }

            return res.status(200).json({
                success: true,
                conversation: updated,
            });
        } catch (error) {
            console.error("Rename conversation error:", error?.message || "Unknown error");
            return res.status(500).json({
                success: false,
                message: "Unable to rename conversation.",
            });
        }
    };

    const deleteConversation = async (req, res) => {
        try {
            const { id } = req.params;
            if (!isValidObjectId(id)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid conversation ID.",
                });
            }

            const deleted = await conversationStore.deleteForUser(id, req.userId);
            if (!deleted) {
                return res.status(404).json({
                    success: false,
                    message: "Conversation not found.",
                });
            }

            return res.status(200).json({
                success: true,
                message: "Conversation deleted.",
            });
        } catch (error) {
            console.error("Delete conversation error:", error?.message || "Unknown error");
            return res.status(500).json({
                success: false,
                message: "Unable to delete conversation.",
            });
        }
    };

    const chatWithAi = async (req, res) => {
        try {
            const prep = await validateAndPrepareChat(req);
            if (prep.errorStatus) {
                return res.status(prep.errorStatus).json({
                    success: false,
                    message: prep.errorMessage,
                });
            }

            if (prep.duplicateResponse) {
                return res.status(200).json({
                    success: true,
                    ...prep.duplicateResponse,
                });
            }

            const scope = evaluatePrescriptoScope(prep.message);
            if (!scope.allowed) {
                const savedConversation = await persistChatTurn({
                    existingConversation: prep.existingConversation,
                    userId: prep.userId,
                    message: prep.message,
                    reply: scope.refusalMessage,
                    sources: [],
                    pendingConfirmation: null,
                    clientMessageId: prep.clientMessageId,
                });
                const savedMessages = savedConversation?.messages || [];
                const lastSaved = savedMessages[savedMessages.length - 1];

                return res.status(200).json({
                    success: true,
                    reply: scope.refusalMessage,
                    model: process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
                    conversationId: savedConversation._id,
                    title: savedConversation.title,
                    messageId: lastSaved?._id || null,
                    sources: [],
                    pendingConfirmation: null,
                    toolsUsed: [],
                    scopeBlocked: true,
                });
            }

            const rag = await resolveRagContext(prep.message);
            const history = prep.existingConversation?.messages || [];

            const result = await replyGenerator({
                message: prep.message,
                history,
                userName: prep.userName,
                userId: prep.userId,
                conversationId: prep.existingConversation?._id || null,
                ragContext: rag.contextText,
                ragAttempted: rag.ragAttempted,
                toolExecutor,
            });

            const savedConversation = await persistChatTurn({
                existingConversation: prep.existingConversation,
                userId: prep.userId,
                message: prep.message,
                reply: result.reply,
                sources: rag.sources,
                pendingConfirmation: result.pendingConfirmation || null,
                clientMessageId: prep.clientMessageId,
            });

            return res.status(200).json({
                success: true,
                reply: result.reply,
                model: result.model,
                conversationId: savedConversation._id,
                title: savedConversation.title,
                sources: rag.sources,
                pendingConfirmation: result.pendingConfirmation || null,
                toolsUsed: Array.isArray(result.toolTrace)
                    ? result.toolTrace.map((t) => t.name)
                    : [],
            });
        } catch (error) {
            if (error?.code === "GEMINI_NOT_CONFIGURED") {
                return res.status(503).json({
                    success: false,
                    message:
                        "Prescripto AI is not configured yet. Please set GEMINI_API_KEY in backend/.env.",
                });
            }

            if (error?.code === "GEMINI_TIMEOUT") {
                return res.status(504).json({
                    success: false,
                    message: "Prescripto AI timed out. Please try again.",
                });
            }

            console.error("Prescripto AI chat error:", error?.message || "Unknown error");
            return res.status(500).json({
                success: false,
                message: "Unable to process your request right now. Please try again.",
            });
        }
    };

    const streamChatWithAi = async (req, res) => {
        let prep;
        try {
            prep = await validateAndPrepareChat(req);
        } catch (error) {
            console.error("Stream preparation error:", error?.message || "Unknown error");
            return res.status(500).json({
                success: false,
                message: "Unable to initialize chat stream.",
            });
        }

        if (prep.errorStatus) {
            return res.status(prep.errorStatus).json({
                success: false,
                message: prep.errorMessage,
            });
        }

        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders?.();

        const abortController = new AbortController();
        let clientDisconnected = false;

        const handleDisconnect = () => {
            if (!res.writableEnded) {
                clientDisconnected = true;
                abortController.abort();
            }
        };

        res.on("close", handleDisconnect);
        req.on("aborted", handleDisconnect);

        const safeWrite = (event, data) => {
            if (clientDisconnected || res.writableEnded || res.destroyed) {
                return false;
            }
            res.write(formatSseEvent(event, data));
            return true;
        };

        const activeModel = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

        try {
            safeWrite(SSE_EVENTS.META, {
                conversationId: prep.existingConversation?._id || null,
                title:
                    prep.existingConversation?.title ||
                    buildConversationTitle(prep.message),
                isNewConversation: !prep.existingConversation,
                model: activeModel,
                clientMessageId: prep.clientMessageId,
            });

            if (prep.duplicateResponse) {
                safeWrite(SSE_EVENTS.TOKEN, { text: prep.duplicateResponse.reply });
                if (prep.duplicateResponse.pendingConfirmation) {
                    safeWrite(
                        SSE_EVENTS.CONFIRMATION_REQUIRED,
                        prep.duplicateResponse.pendingConfirmation
                    );
                }
                safeWrite(SSE_EVENTS.DONE, {
                    ...prep.duplicateResponse,
                });
                return res.end();
            }

            const scope = evaluatePrescriptoScope(prep.message);
            if (!scope.allowed) {
                safeWrite(SSE_EVENTS.TOKEN, { text: scope.refusalMessage });
                const savedConversation = await persistChatTurn({
                    existingConversation: prep.existingConversation,
                    userId: prep.userId,
                    message: prep.message,
                    reply: scope.refusalMessage,
                    sources: [],
                    pendingConfirmation: null,
                    clientMessageId: prep.clientMessageId,
                });

                const savedMessages = savedConversation?.messages || [];
                const lastSaved = savedMessages[savedMessages.length - 1];

                safeWrite(SSE_EVENTS.DONE, {
                    conversationId: savedConversation._id,
                    title: savedConversation.title,
                    reply: scope.refusalMessage,
                    model: activeModel,
                    messageId: lastSaved?._id || null,
                    sources: [],
                    pendingConfirmation: null,
                    toolsUsed: [],
                    scopeBlocked: true,
                    duplicate: false,
                });
                return res.end();
            }

            const rag = await resolveRagContext(prep.message);
            if (clientDisconnected || abortController.signal.aborted) {
                if (!res.writableEnded) res.end();
                return;
            }

            const history = prep.existingConversation?.messages || [];
            const result = await streamReplyGenerator({
                message: prep.message,
                history,
                userName: prep.userName,
                userId: prep.userId,
                conversationId: prep.existingConversation?._id || null,
                ragContext: rag.contextText,
                ragAttempted: rag.ragAttempted,
                toolExecutor,
                model: activeModel,
                abortSignal: abortController.signal,
                onToken: (chunkText) => {
                    safeWrite(SSE_EVENTS.TOKEN, { text: chunkText });
                },
                onToolStatus: (statusPayload) => {
                    safeWrite(SSE_EVENTS.TOOL_STATUS, statusPayload);
                },
                onConfirmationRequired: (confirmationPayload) => {
                    safeWrite(SSE_EVENTS.CONFIRMATION_REQUIRED, confirmationPayload);
                },
            });

            if (clientDisconnected || abortController.signal.aborted) {
                if (!res.writableEnded) res.end();
                return;
            }

            const savedConversation = await persistChatTurn({
                existingConversation: prep.existingConversation,
                userId: prep.userId,
                message: prep.message,
                reply: result.reply,
                sources: rag.sources,
                pendingConfirmation: result.pendingConfirmation || null,
                clientMessageId: prep.clientMessageId,
            });

            const savedMessages = savedConversation?.messages || [];
            const lastSaved = savedMessages[savedMessages.length - 1];

            safeWrite(SSE_EVENTS.DONE, {
                conversationId: savedConversation._id,
                title: savedConversation.title,
                reply: result.reply,
                model: result.model || activeModel,
                messageId: lastSaved?._id || null,
                sources: rag.sources,
                pendingConfirmation: result.pendingConfirmation || null,
                toolsUsed: Array.isArray(result.toolTrace)
                    ? result.toolTrace.map((t) => t.name)
                    : [],
                duplicate: false,
            });
            return res.end();
        } catch (error) {
            const wasAborted =
                clientDisconnected ||
                abortController.signal.aborted ||
                error?.code === "STREAM_ABORTED" ||
                error?.name === "AbortError";

            if (wasAborted) {
                if (!res.writableEnded) res.end();
                return;
            }

            if (error?.code === "GEMINI_NOT_CONFIGURED") {
                safeWrite(SSE_EVENTS.ERROR, {
                    code: "GEMINI_NOT_CONFIGURED",
                    message:
                        "Prescripto AI is not configured yet. Please set GEMINI_API_KEY in backend/.env.",
                });
            } else if (error?.code === "STREAM_TIMEOUT" || error?.code === "GEMINI_TIMEOUT") {
                safeWrite(SSE_EVENTS.ERROR, {
                    code: "STREAM_TIMEOUT",
                    message: "Prescripto AI timed out while generating a response. Please try again.",
                });
            } else {
                console.error("Prescripto AI stream error:", error?.message || "Unknown error");
                safeWrite(SSE_EVENTS.ERROR, {
                    code: "STREAM_ERROR",
                    message: "Unable to complete response stream. Please try again.",
                });
            }
            if (!res.writableEnded) res.end();
        } finally {
            res.off("close", handleDisconnect);
            req.off("aborted", handleDisconnect);
        }
    };

    const confirmAiAction = async (req, res) => {
        try {
            const bodyObj = req.body;
            if (!bodyObj || typeof bodyObj !== "object" || Array.isArray(bodyObj)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid request payload.",
                });
            }

            const allowedKeys = new Set(["confirmationId", "decision"]);
            const unexpectedKeys = Object.keys(bodyObj).filter((k) => !allowedKeys.has(k));
            if (unexpectedKeys.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: "Unexpected fields in confirmation request.",
                });
            }

            const { statusCode, body } = await confirmationResolver({
                userId: req.userId,
                confirmationId: bodyObj.confirmationId,
                decision: bodyObj.decision,
            });

            if (
                body?.confirmationId &&
                body?.status &&
                typeof conversationStore.updatePendingConfirmationStatus === "function"
            ) {
                await conversationStore
                    .updatePendingConfirmationStatus({
                        userId: req.userId,
                        confirmationId: body.confirmationId,
                        status: body.status,
                        resultMessage: body.message,
                    })
                    .catch(() => {});
            }

            return res.status(statusCode).json(body);
        } catch (error) {
            console.error("Confirm action error:", error?.message || "Unknown error");
            return res.status(500).json({
                success: false,
                message: "Unable to process confirmation right now.",
            });
        }
    };

    const ingestRagKnowledge = async (_req, res) => {
        try {
            const summary = await ingestRunner();
            return res.status(200).json({
                success: true,
                summary: {
                    processedSources: summary.processedSources,
                    inserted: summary.inserted,
                    updated: summary.updated,
                    skipped: summary.skipped,
                    deletedChunks: summary.deletedChunks,
                    errorCount: summary.errors?.length || 0,
                },
            });
        } catch (error) {
            if (error?.code === "GEMINI_NOT_CONFIGURED") {
                return res.status(503).json({
                    success: false,
                    message:
                        "GEMINI_API_KEY is not configured. Unable to generate embeddings.",
                });
            }
            console.error("RAG ingestion error:", error?.message || "Unknown error");
            return res.status(500).json({
                success: false,
                message: "Knowledge ingestion failed.",
            });
        }
    };

    return {
        chatWithAi,
        streamChatWithAi,
        confirmAiAction,
        listConversations,
        createConversation,
        getConversation,
        renameConversation,
        deleteConversation,
        ingestRagKnowledge,
    };
};

// Keep createChatController export for clean factory compatibility.
export const createChatController = (options) => createAiController(options).chatWithAi;

const defaultController = createAiController();

export const {
    chatWithAi,
    streamChatWithAi,
    confirmAiAction,
    listConversations,
    createConversation,
    getConversation,
    renameConversation,
    deleteConversation,
    ingestRagKnowledge,
} = defaultController;
