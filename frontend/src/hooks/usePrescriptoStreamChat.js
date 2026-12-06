import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'react-toastify'
import { confirmAiAction, streamAiChatMessage } from '../services/aiApi'

export const WELCOME_MESSAGE = {
    role: 'assistant',
    content:
        'Welcome to Prescripto AI! I can help you navigate doctors, specialities, appointment booking, payments, and managing your profile.',
}

export const generateClientMessageId = () =>
    typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

/**
 * Shared streaming chat state & concurrency-safe SSE orchestrator
 * used by both AiAssistant and ChatWidget.
 */
export const usePrescriptoStreamChat = ({
    backendUrl,
    token,
    initialWelcome = WELCOME_MESSAGE,
    onCompleted = null,
    onActionConfirmed = null,
}) => {
    const [conversationId, setConversationId] = useState(null)
    const [messages, setMessages] = useState([initialWelcome])
    const [isStreaming, setIsStreaming] = useState(false)

    const abortControllerRef = useRef(null)
    const activeRequestIdRef = useRef(0)

    const abortActiveStream = useCallback(() => {
        activeRequestIdRef.current += 1
        if (abortControllerRef.current) {
            abortControllerRef.current.abort()
            abortControllerRef.current = null
        }
        setIsStreaming(false)
    }, [])

    useEffect(() => {
        return () => {
            abortActiveStream()
        }
    }, [abortActiveStream])

    const resetMessages = useCallback(
        (nextConversationId = null, nextMessages = null) => {
            abortActiveStream()
            setConversationId(nextConversationId)
            setMessages(
                nextMessages && nextMessages.length > 0 ? nextMessages : [initialWelcome]
            )
        },
        [abortActiveStream, initialWelcome]
    )

    const stopGeneration = useCallback(() => {
        if (!abortControllerRef.current) return
        const controller = abortControllerRef.current
        abortControllerRef.current = null
        controller.abort()
        setIsStreaming(false)
        setMessages((prev) =>
            prev.map((msg) =>
                msg.isStreaming
                    ? {
                          ...msg,
                          isStreaming: false,
                          isStopped: true,
                          content:
                              msg.content ||
                              'Generation stopped before completion.',
                      }
                    : msg
            )
        )
    }, [])

    const sendStreamingMessage = useCallback(
        async ({
            text,
            overrideConversationId = undefined,
            retryClientMessageId = null,
            replaceAssistantLocalId = null,
        }) => {
            const cleanText = String(text || '').trim()
            if (!cleanText || !token || isStreaming) return { ok: false }

            const requestId = activeRequestIdRef.current + 1
            activeRequestIdRef.current = requestId

            const controller = new AbortController()
            abortControllerRef.current = controller

            const targetConversationId =
                overrideConversationId !== undefined
                    ? overrideConversationId
                    : conversationId
            const clientMessageId = retryClientMessageId || generateClientMessageId()
            const assistantLocalId = `assistant-${requestId}-${Date.now()}`

            setIsStreaming(true)

            setMessages((prev) => {
                if (replaceAssistantLocalId) {
                    return prev.map((msg) =>
                        msg.localId === replaceAssistantLocalId
                            ? {
                                  localId: assistantLocalId,
                                  role: 'assistant',
                                  content: '',
                                  isStreaming: true,
                                  isError: false,
                                  isStopped: false,
                                  retryPayload: {
                                      text: cleanText,
                                      clientMessageId,
                                      conversationId: targetConversationId,
                                  },
                              }
                            : msg
                    )
                }

                const base =
                    !targetConversationId &&
                    prev.length === 1 &&
                    prev[0] === initialWelcome
                        ? []
                        : prev.filter((m) => m !== initialWelcome)

                return [
                    ...base,
                    {
                        localId: `user-${requestId}`,
                        role: 'user',
                        content: cleanText,
                        clientMessageId,
                    },
                    {
                        localId: assistantLocalId,
                        role: 'assistant',
                        content: '',
                        isStreaming: true,
                        isError: false,
                        isStopped: false,
                        retryPayload: {
                            text: cleanText,
                            clientMessageId,
                            conversationId: targetConversationId,
                        },
                    },
                ]
            })

            const isCurrentRequest = () => activeRequestIdRef.current === requestId

            let resolvedConversationId = targetConversationId

            const result = await streamAiChatMessage({
                backendUrl,
                token,
                message: cleanText,
                conversationId: targetConversationId,
                clientMessageId,
                signal: controller.signal,
                onMeta: (meta) => {
                    if (!isCurrentRequest()) return
                    if (meta?.conversationId) {
                        resolvedConversationId = meta.conversationId
                        setConversationId(meta.conversationId)
                    }
                },
                onToolStatus: (toolEvt) => {
                    if (!isCurrentRequest()) return
                    const statusMessage = toolEvt?.message
                    if (!statusMessage) return
                    setMessages((prev) =>
                        prev.map((msg) =>
                            msg.localId === assistantLocalId
                                ? { ...msg, toolStatus: statusMessage }
                                : msg
                        )
                    )
                },
                onConfirmationRequired: (confirmationEvt) => {
                    if (!isCurrentRequest() || !confirmationEvt?.confirmationId) return
                    setMessages((prev) =>
                        prev.map((msg) =>
                            msg.localId === assistantLocalId
                                ? { ...msg, pendingConfirmation: confirmationEvt }
                                : msg
                        )
                    )
                },
                onToken: (tokenEvt) => {
                    if (!isCurrentRequest()) return
                    const delta = tokenEvt?.text || ''
                    if (!delta) return
                    setMessages((prev) =>
                        prev.map((msg) =>
                            msg.localId === assistantLocalId
                                ? {
                                      ...msg,
                                      toolStatus: null,
                                      content: `${msg.content}${delta}`,
                                  }
                                : msg
                        )
                    )
                },
                onDone: async (doneEvt) => {
                    if (!isCurrentRequest()) return
                    const finalConvId =
                        doneEvt?.conversationId || resolvedConversationId
                    if (finalConvId) {
                        setConversationId(finalConvId)
                    }
                    setMessages((prev) =>
                        prev.map((msg) =>
                            msg.localId === assistantLocalId
                                ? {
                                      ...msg,
                                      _id: doneEvt?.messageId || msg._id,
                                      content: doneEvt?.reply || msg.content,
                                      sources: Array.isArray(doneEvt?.sources)
                                          ? doneEvt.sources
                                          : msg.sources,
                                      pendingConfirmation:
                                          doneEvt?.pendingConfirmation ||
                                          msg.pendingConfirmation,
                                      isStreaming: false,
                                      isError: false,
                                      isStopped: false,
                                      toolStatus: null,
                                      retryPayload: null,
                                  }
                                : msg
                        )
                    )
                    if (typeof onCompleted === 'function') {
                        await onCompleted(doneEvt)
                    }
                },
                onError: (errEvt) => {
                    if (!isCurrentRequest()) return
                    const errText =
                        errEvt?.message ||
                        'Unable to complete response stream. Please try again.'
                    toast.error(errText)
                    setMessages((prev) =>
                        prev.map((msg) =>
                            msg.localId === assistantLocalId
                                ? {
                                      ...msg,
                                      content: msg.content
                                          ? `${msg.content}\n\n[${errText}]`
                                          : errText,
                                      isStreaming: false,
                                      isError: true,
                                  }
                                : msg
                        )
                    )
                },
            })

            if (isCurrentRequest()) {
                if (abortControllerRef.current === controller) {
                    abortControllerRef.current = null
                }
                setIsStreaming(false)
            }

            return { ok: Boolean(result?.completed), result }
        },
        [backendUrl, token, isStreaming, conversationId, initialWelcome, onCompleted]
    )

    const retryMessage = useCallback(
        (assistantMsg) => {
            if (!assistantMsg?.retryPayload || isStreaming) return
            return sendStreamingMessage({
                text: assistantMsg.retryPayload.text,
                overrideConversationId: assistantMsg.retryPayload.conversationId,
                retryClientMessageId: assistantMsg.retryPayload.clientMessageId,
                replaceAssistantLocalId: assistantMsg.localId,
            })
        },
        [isStreaming, sendStreamingMessage]
    )

    const resolvePendingAction = useCallback(
        async ({ confirmationId, decision }) => {
            if (!token || !confirmationId) return
            const data = await confirmAiAction({
                backendUrl,
                token,
                confirmationId,
                decision,
            })

            const nextStatus = data.status || (data.success ? 'confirmed' : 'failed')

            setMessages((prev) =>
                prev.map((msg) =>
                    msg.pendingConfirmation?.confirmationId === confirmationId
                        ? {
                              ...msg,
                              pendingConfirmation: {
                                  ...msg.pendingConfirmation,
                                  status: nextStatus,
                                  resultMessage: data.message,
                              },
                          }
                        : msg
                )
            )

            if (data.success) {
                toast.success(data.message)
                if (nextStatus === 'confirmed' && typeof onActionConfirmed === 'function') {
                    onActionConfirmed(data)
                }
            } else {
                toast.error(data.message || 'Unable to confirm request')
            }

            return data
        },
        [backendUrl, token, onActionConfirmed]
    )

    return {
        conversationId,
        setConversationId,
        messages,
        setMessages,
        isStreaming,
        sendStreamingMessage,
        stopGeneration,
        retryMessage,
        resolvePendingAction,
        resetMessages,
        abortActiveStream,
    }
}
