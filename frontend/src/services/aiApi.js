import axios from 'axios'
import { consumeSseStream, parseSseBuffer } from './sseParser'

export { consumeSseStream, parseSseBuffer }

const getErrorMessage = (error, fallback) =>
    error?.response?.data?.message || error?.message || fallback

/**
 * Streams a Prescripto AI chat response over POST /api/ai/chat/stream using Fetch + ReadableStream.
 */
export const streamAiChatMessage = async ({
    backendUrl,
    token,
    message,
    conversationId = null,
    clientMessageId = null,
    signal = undefined,
    onMeta = () => {},
    onToken = () => {},
    onToolStatus = () => {},
    onConfirmationRequired = () => {},
    onDone = () => {},
    onError = () => {},
}) => {
    try {
        const payload = { message }
        if (conversationId) payload.conversationId = conversationId
        if (clientMessageId) payload.clientMessageId = clientMessageId

        const response = await fetch(`${backendUrl}/api/ai/chat/stream`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                token,
            },
            body: JSON.stringify(payload),
            signal,
        })

        const contentType = response.headers.get('content-type') || ''
        if (!response.ok || !contentType.includes('text/event-stream')) {
            let errorMessage = 'Unable to stream response from Prescripto AI.'
            try {
                const errJson = await response.json()
                if (errJson?.message) errorMessage = errJson.message
            } catch {
                // Keep default message if body is not JSON.
            }
            onError({ code: 'HTTP_ERROR', message: errorMessage })
            return { completed: false, aborted: false, error: errorMessage }
        }

        return await consumeSseStream(response.body, {
            signal,
            onMeta,
            onToken,
            onToolStatus,
            onConfirmationRequired,
            onDone,
            onError,
        })
    } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) {
            return { completed: false, aborted: true, error: null }
        }
        const messageText = error?.message || 'Network error while streaming response.'
        onError({ code: 'NETWORK_ERROR', message: messageText })
        return { completed: false, aborted: false, error: messageText }
    }
}

/**
 * Non-streaming fallback endpoint (preserved for compatibility).
 */
export const sendAiChatMessage = async ({
    backendUrl,
    token,
    message,
    conversationId = null,
    clientMessageId = null,
}) => {
    try {
        const payload = { message }
        if (conversationId) payload.conversationId = conversationId
        if (clientMessageId) payload.clientMessageId = clientMessageId

        const { data } = await axios.post(`${backendUrl}/api/ai/chat`, payload, {
            headers: { token },
        })
        return data
    } catch (error) {
        return {
            success: false,
            message: getErrorMessage(error, 'Unable to reach Prescripto AI.'),
        }
    }
}

export const listConversations = async ({ backendUrl, token }) => {
    try {
        const { data } = await axios.get(`${backendUrl}/api/ai/conversations`, {
            headers: { token },
        })
        return data
    } catch (error) {
        return {
            success: false,
            message: getErrorMessage(error, 'Unable to load conversations.'),
            conversations: [],
        }
    }
}

export const createConversation = async ({ backendUrl, token, title }) => {
    try {
        const payload = title ? { title } : {}
        const { data } = await axios.post(`${backendUrl}/api/ai/conversations`, payload, {
            headers: { token },
        })
        return data
    } catch (error) {
        return {
            success: false,
            message: getErrorMessage(error, 'Unable to create conversation.'),
        }
    }
}

export const getConversation = async ({ backendUrl, token, id }) => {
    try {
        const { data } = await axios.get(`${backendUrl}/api/ai/conversations/${id}`, {
            headers: { token },
        })
        return data
    } catch (error) {
        return {
            success: false,
            message: getErrorMessage(error, 'Unable to load conversation.'),
        }
    }
}

export const renameConversation = async ({ backendUrl, token, id, title }) => {
    try {
        const { data } = await axios.patch(
            `${backendUrl}/api/ai/conversations/${id}`,
            { title },
            { headers: { token } }
        )
        return data
    } catch (error) {
        return {
            success: false,
            message: getErrorMessage(error, 'Unable to rename conversation.'),
        }
    }
}

export const deleteConversation = async ({ backendUrl, token, id }) => {
    try {
        const { data } = await axios.delete(`${backendUrl}/api/ai/conversations/${id}`, {
            headers: { token },
        })
        return data
    } catch (error) {
        return {
            success: false,
            message: getErrorMessage(error, 'Unable to delete conversation.'),
        }
    }
}

/**
 * Submits explicit patient confirmation ('confirm' or 'cancel') for a pending action.
 */
export const confirmAiAction = async ({
    backendUrl,
    token,
    confirmationId,
    decision,
}) => {
    try {
        const { data } = await axios.post(
            `${backendUrl}/api/ai/confirm-action`,
            { confirmationId, decision },
            { headers: { token } }
        )
        return data
    } catch (error) {
        const responseData = error?.response?.data
        return {
            success: false,
            status: responseData?.status || 'failed',
            code: responseData?.code || 'CONFIRMATION_FAILED',
            message: getErrorMessage(error, 'Unable to process confirmation.'),
        }
    }
}
