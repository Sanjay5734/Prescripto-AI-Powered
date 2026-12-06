import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'react-toastify'
import { AppContext } from '../context/AppContext'
import {
    createConversation,
    deleteConversation,
    getConversation,
    listConversations,
    renameConversation,
} from '../services/aiApi'
import { usePrescriptoStreamChat, WELCOME_MESSAGE } from '../hooks/usePrescriptoStreamChat'
import ChatSources from '../components/ChatSources'
import ActionConfirmationCard from '../components/ActionConfirmationCard'
import ChatMessageMarkdown from '../components/ChatMessageMarkdown'

const STARTER_QUESTIONS = [
    'How do I book an appointment on Prescripto?',
    'What medical specialities can I browse here?',
    'How do online payments and cancellations work?',
    'Where can I view my upcoming appointments?',
]

const AiAssistant = () => {
    const { backendUrl, token, userData, currencySymbol, refreshAppointmentData } =
        useContext(AppContext)
    const navigate = useNavigate()
    const [searchParams, setSearchParams] = useSearchParams()

    const [conversations, setConversations] = useState([])
    const [input, setInput] = useState('')
    const [isLoadingList, setIsLoadingList] = useState(false)
    const [isLoadingChat, setIsLoadingChat] = useState(false)
    const [sidebarOpen, setSidebarOpen] = useState(false)

    const [editingId, setEditingId] = useState(null)
    const [editingTitle, setEditingTitle] = useState('')

    const bottomRef = useRef(null)

    const syncAfterCompletion = useCallback(
        async (doneEvt) => {
            if (!token) return
            if (doneEvt?.conversationId) {
                setSearchParams({ conversationId: doneEvt.conversationId }, { replace: true })
            }
            const listRes = await listConversations({ backendUrl, token })
            if (listRes.success) {
                setConversations(listRes.conversations || [])
            }
        },
        [backendUrl, token, setSearchParams]
    )

    const {
        conversationId: activeConversationId,
        messages,
        isStreaming,
        sendStreamingMessage,
        stopGeneration,
        retryMessage,
        resolvePendingAction,
        resetMessages,
        abortActiveStream,
    } = usePrescriptoStreamChat({
        backendUrl,
        token,
        initialWelcome: WELCOME_MESSAGE,
        onCompleted: syncAfterCompletion,
        onActionConfirmed: refreshAppointmentData,
    })

    useEffect(() => {
        bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }, [messages, isStreaming])

    const loadConversationMessages = useCallback(
        async (id) => {
            if (!token || !id) return
            abortActiveStream()
            setIsLoadingChat(true)
            const data = await getConversation({ backendUrl, token, id })
            if (data.success && data.conversation) {
                const loaded = Array.isArray(data.conversation.messages)
                    ? data.conversation.messages
                    : []
                resetMessages(data.conversation._id, loaded)
                setSearchParams({ conversationId: data.conversation._id }, { replace: true })
            } else {
                toast.error(data.message || 'Unable to load conversation')
            }
            setIsLoadingChat(false)
        },
        [backendUrl, token, setSearchParams, abortActiveStream, resetMessages]
    )

    const refreshConversations = useCallback(
        async (preferredId = null) => {
            if (!token) return
            setIsLoadingList(true)
            const data = await listConversations({ backendUrl, token })
            if (data.success) {
                const list = data.conversations || []
                setConversations(list)
                const targetId = preferredId || searchParams.get('conversationId')
                if (targetId && list.some((c) => c._id === targetId)) {
                    await loadConversationMessages(targetId)
                }
            } else {
                toast.error(data.message || 'Unable to load conversations')
            }
            setIsLoadingList(false)
        },
        [backendUrl, token, searchParams, loadConversationMessages]
    )

    useEffect(() => {
        if (!token) {
            setConversations([])
            resetMessages(null, [WELCOME_MESSAGE])
            return
        }
        refreshConversations()
        // Intentionally run when auth/backend changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token, backendUrl])

    const handleNewChat = async () => {
        if (!token || isStreaming) return
        const data = await createConversation({ backendUrl, token })
        if (data.success && data.conversation) {
            setConversations((prev) => [
                {
                    _id: data.conversation._id,
                    title: data.conversation.title,
                    createdAt: data.conversation.createdAt,
                    updatedAt: data.conversation.updatedAt,
                    messageCount: 0,
                    lastMessagePreview: '',
                },
                ...prev,
            ])
            resetMessages(data.conversation._id, [WELCOME_MESSAGE])
            setSearchParams({ conversationId: data.conversation._id }, { replace: true })
            setSidebarOpen(false)
        } else {
            toast.error(data.message || 'Failed to create new chat')
        }
    }

    const handleSelectConversation = async (id) => {
        if (id === activeConversationId && !isStreaming) {
            setSidebarOpen(false)
            return
        }
        await loadConversationMessages(id)
        setSidebarOpen(false)
    }

    const startRename = (conv, e) => {
        e.stopPropagation()
        setEditingId(conv._id)
        setEditingTitle(conv.title || 'New Chat')
    }

    const cancelRename = (e) => {
        e?.stopPropagation()
        setEditingId(null)
        setEditingTitle('')
    }

    const submitRename = async (id, e) => {
        e.preventDefault()
        e.stopPropagation()
        const trimmed = editingTitle.trim()
        if (!trimmed) {
            toast.error('Conversation title cannot be empty')
            return
        }

        const data = await renameConversation({ backendUrl, token, id, title: trimmed })
        if (data.success && data.conversation) {
            setConversations((prev) =>
                prev.map((c) => (c._id === id ? { ...c, title: data.conversation.title } : c))
            )
            setEditingId(null)
            setEditingTitle('')
            toast.success('Conversation renamed')
        } else {
            toast.error(data.message || 'Failed to rename conversation')
        }
    }

    const handleDeleteConversation = async (id, e) => {
        e.stopPropagation()
        if (isStreaming && id === activeConversationId) {
            stopGeneration()
        }
        const data = await deleteConversation({ backendUrl, token, id })
        if (data.success) {
            const remaining = conversations.filter((c) => c._id !== id)
            setConversations(remaining)
            if (activeConversationId === id) {
                if (remaining.length > 0) {
                    await loadConversationMessages(remaining[0]._id)
                } else {
                    resetMessages(null, [WELCOME_MESSAGE])
                    setSearchParams({}, { replace: true })
                }
            }
            toast.success('Conversation deleted')
        } else {
            toast.error(data.message || 'Failed to delete conversation')
        }
    }

    const handleSend = async (overrideText) => {
        const text = (typeof overrideText === 'string' ? overrideText : input).trim()
        if (!text || isStreaming) return

        if (!token) {
            toast.info('Please log in to chat with Prescripto AI.')
            navigate('/login')
            return
        }

        if (typeof overrideText !== 'string') {
            setInput('')
        }
        await sendStreamingMessage({ text })
    }

    const handleSubmit = (e) => {
        e.preventDefault()
        handleSend()
    }

    const activeConvObj = conversations.find((c) => c._id === activeConversationId)

    return (
        <div className='my-6 border border-gray-200 rounded-2xl bg-white shadow-sm overflow-hidden flex flex-col h-[78vh] min-h-[540px]'>
            {/* Top Bar */}
            <div className='px-4 sm:px-5 py-3.5 border-b border-gray-200 flex items-center justify-between gap-3 bg-[#F8F9FF]'>
                <div className='flex items-center gap-3 min-w-0'>
                    {token && (
                        <button
                            type='button'
                            onClick={() => setSidebarOpen((prev) => !prev)}
                            className='md:hidden text-xs border border-gray-300 px-3 py-1.5 rounded-full text-gray-700 bg-white'
                        >
                            {sidebarOpen ? 'Close Chats' : 'Chats'}
                        </button>
                    )}
                    <div className='min-w-0'>
                        <h1 className='text-base sm:text-lg font-semibold text-gray-800 flex items-center gap-2 truncate'>
                            <span className='w-2.5 h-2.5 rounded-full bg-primary inline-block flex-shrink-0' />
                            <span className='truncate'>
                                {activeConvObj?.title || 'Prescripto AI Assistant'}
                            </span>
                        </h1>
                        <p className='text-xs text-gray-500 mt-0.5 truncate'>
                            {userData?.name
                                ? `Helping ${userData.name} with doctors & appointments`
                                : 'Platform & appointment guidance (not for medical diagnosis)'}
                        </p>
                    </div>
                </div>

                {token && (
                    <button
                        type='button'
                        onClick={handleNewChat}
                        disabled={isStreaming}
                        className='text-xs bg-primary text-white px-4 py-1.5 rounded-full hover:opacity-95 disabled:opacity-50 transition flex-shrink-0'
                    >
                        + New Chat
                    </button>
                )}
            </div>

            {/* Medical Disclaimer Banner */}
            <div className='px-5 py-2 bg-[#F2F3FF] text-xs text-gray-600 border-b border-gray-100'>
                Prescripto AI assists with platform workflows and appointment queries. It does not diagnose medical conditions.
            </div>

            {!token ? (
                <div className='flex-1 flex flex-col items-center justify-center p-8 text-center gap-4'>
                    <div className='max-w-md space-y-2'>
                        <h2 className='text-xl font-semibold text-gray-800'>
                            Sign in to use Prescripto AI
                        </h2>
                        <p className='text-sm text-gray-500'>
                            Log in to your patient account to chat and keep your saved conversation history.
                        </p>
                    </div>
                    <button
                        type='button'
                        onClick={() => navigate('/login')}
                        className='bg-primary text-white px-7 py-2.5 rounded-full text-sm font-medium hover:opacity-95 transition'
                    >
                        Login / Create Account
                    </button>
                </div>
            ) : (
                <div className='flex-1 flex min-h-0 relative'>
                    {/* Sidebar */}
                    <aside
                        className={`${
                            sidebarOpen ? 'flex absolute inset-y-0 left-0 z-20 w-72 shadow-xl' : 'hidden'
                        } md:flex md:static md:w-72 flex-col border-r border-gray-200 bg-[#FAFAFF] flex-shrink-0`}
                    >
                        <div className='p-3 border-b border-gray-200 flex items-center justify-between'>
                            <span className='text-xs font-semibold uppercase tracking-wider text-gray-500'>
                                Conversations
                            </span>
                            <button
                                type='button'
                                onClick={handleNewChat}
                                disabled={isStreaming}
                                className='text-xs text-primary font-medium hover:underline disabled:opacity-50'
                            >
                                + New
                            </button>
                        </div>

                        <div className='flex-1 overflow-y-auto p-2 space-y-1'>
                            {isLoadingList ? (
                                <p className='text-xs text-gray-400 p-3'>Loading chats...</p>
                            ) : conversations.length === 0 ? (
                                <p className='text-xs text-gray-400 p-3'>
                                    No saved conversations yet. Send a message to start one!
                                </p>
                            ) : (
                                conversations.map((conv) => {
                                    const isActive = conv._id === activeConversationId
                                    const isEditing = editingId === conv._id
                                    return (
                                        <div
                                            key={conv._id}
                                            role='button'
                                            tabIndex={isEditing ? -1 : 0}
                                            aria-current={isActive ? 'true' : undefined}
                                            onClick={() => !isEditing && handleSelectConversation(conv._id)}
                                            onKeyDown={(e) => {
                                                if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                                                    e.preventDefault()
                                                    handleSelectConversation(conv._id)
                                                }
                                            }}
                                            className={`group rounded-xl px-3 py-2.5 cursor-pointer transition border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                                                isActive
                                                    ? 'bg-[#EEF0FF] border-primary/40 text-gray-900'
                                                    : 'bg-transparent border-transparent hover:bg-gray-100 text-gray-700'
                                            }`}
                                        >
                                            {isEditing ? (
                                                <form
                                                    onSubmit={(e) => submitRename(conv._id, e)}
                                                    onClick={(e) => e.stopPropagation()}
                                                    className='flex flex-col gap-1.5'
                                                >
                                                    <input
                                                        type='text'
                                                        value={editingTitle}
                                                        onChange={(e) => setEditingTitle(e.target.value)}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Escape') cancelRename(e)
                                                        }}
                                                        aria-label='Rename conversation title'
                                                        maxLength={100}
                                                        autoFocus
                                                        className='w-full text-xs border border-primary rounded px-2 py-1 bg-white focus:outline-none'
                                                    />
                                                    <div className='flex gap-2 justify-end'>
                                                        <button
                                                            type='button'
                                                            onClick={cancelRename}
                                                            className='text-[11px] text-gray-500 hover:text-gray-800'
                                                        >
                                                            Cancel
                                                        </button>
                                                        <button
                                                            type='submit'
                                                            className='text-[11px] text-primary font-medium'
                                                        >
                                                            Save
                                                        </button>
                                                    </div>
                                                </form>
                                            ) : (
                                                <div className='flex items-start justify-between gap-2'>
                                                    <div className='min-w-0 flex-1'>
                                                        <p className='text-xs font-medium truncate'>
                                                            {conv.title || 'New Chat'}
                                                        </p>
                                                        {conv.lastMessagePreview && (
                                                            <p className='text-[11px] text-gray-400 truncate mt-0.5'>
                                                                {conv.lastMessagePreview}
                                                            </p>
                                                        )}
                                                    </div>
                                                    <div className='flex items-center gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity flex-shrink-0'>
                                                        <button
                                                            type='button'
                                                            onClick={(e) => startRename(conv, e)}
                                                            title='Rename conversation'
                                                            className='text-[11px] text-gray-500 hover:text-primary px-1'
                                                        >
                                                            Edit
                                                        </button>
                                                        <button
                                                            type='button'
                                                            onClick={(e) => handleDeleteConversation(conv._id, e)}
                                                            title='Delete conversation'
                                                            className='text-[11px] text-gray-500 hover:text-red-600 px-1'
                                                        >
                                                            Del
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )
                                })
                            )}
                        </div>
                    </aside>

                    {/* Chat Area */}
                    <div className='flex-1 flex flex-col min-w-0'>
                        <div
                            role='log'
                            aria-live='polite'
                            aria-relevant='additions text'
                            className='flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 bg-gray-50/70'
                        >
                            {isLoadingChat ? (
                                <p className='text-sm text-gray-400 text-center mt-8'>
                                    Loading conversation...
                                </p>
                            ) : (
                                messages.map((msg, idx) => (
                                    <div
                                        key={msg.localId || msg._id || idx}
                                        className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                                    >
                                        <div
                                            className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                                                msg.role === 'user'
                                                    ? 'bg-primary text-white rounded-br-sm whitespace-pre-wrap'
                                                    : msg.isError
                                                        ? 'bg-red-50 text-red-700 border border-red-200 rounded-bl-sm whitespace-pre-wrap'
                                                        : 'bg-white text-gray-700 border border-gray-200 rounded-bl-sm shadow-sm'
                                            }`}
                                        >
                                            {msg.role === 'assistant' && !msg.isError ? (
                                                msg.content ? (
                                                    <>
                                                        <ChatMessageMarkdown
                                                            content={msg.content}
                                                            isStreaming={Boolean(msg.isStreaming)}
                                                        />
                                                        {msg.isStreaming && (
                                                            <span className='inline-block w-1.5 h-4 bg-primary/70 mt-1 align-middle animate-pulse' />
                                                        )}
                                                    </>
                                                ) : (
                                                    <span>
                                                        {msg.isStreaming
                                                            ? msg.toolStatus || 'Prescripto AI is typing...'
                                                            : ''}
                                                    </span>
                                                )
                                            ) : (
                                                msg.content
                                            )}
                                        </div>
                                        {msg.role === 'assistant' && !msg.isStreaming && (
                                            <>
                                                <ActionConfirmationCard
                                                    pendingConfirmation={msg.pendingConfirmation}
                                                    currencySymbol={currencySymbol}
                                                    onResolve={resolvePendingAction}
                                                />
                                                <ChatSources sources={msg.sources} />
                                            </>
                                        )}
                                        {(msg.isError || msg.isStopped) && msg.retryPayload && !isStreaming && (
                                            <button
                                                type='button'
                                                onClick={() => retryMessage(msg)}
                                                className='mt-1.5 text-xs text-primary hover:underline px-1'
                                            >
                                                Retry response
                                            </button>
                                        )}
                                    </div>
                                ))
                            )}
                            <div ref={bottomRef} />
                        </div>

                        {/* Starter Chips */}
                        {messages.length <= 1 && !isLoadingChat && !isStreaming && (
                            <div className='px-5 py-3 bg-white border-t border-gray-100 flex flex-wrap gap-2'>
                                {STARTER_QUESTIONS.map((q) => (
                                    <button
                                        key={q}
                                        type='button'
                                        onClick={() => handleSend(q)}
                                        className='text-xs bg-[#F2F3FF] text-primary px-3.5 py-1.5 rounded-full hover:bg-primary hover:text-white transition'
                                    >
                                        {q}
                                    </button>
                                ))}
                            </div>
                        )}

                        {/* Input Form */}
                        <form
                            onSubmit={handleSubmit}
                            className='p-4 bg-white border-t border-gray-200 flex gap-3'
                        >
                            <input
                                type='text'
                                value={input}
                                onChange={(e) => setInput(e.target.value)}
                                aria-label='Message Prescripto AI'
                                placeholder='Ask Prescripto AI about doctors, booking, or your appointments...'
                                maxLength={2000}
                                disabled={isStreaming}
                                className='flex-1 border border-gray-300 rounded-full px-4 py-2.5 text-sm focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/30'
                            />
                            {isStreaming ? (
                                <button
                                    type='button'
                                    onClick={stopGeneration}
                                    className='bg-gray-800 text-white px-6 py-2.5 rounded-full text-sm font-medium hover:bg-gray-700 transition'
                                >
                                    Stop
                                </button>
                            ) : (
                                <button
                                    type='submit'
                                    disabled={!input.trim()}
                                    className='bg-primary text-white px-6 py-2.5 rounded-full text-sm font-medium disabled:opacity-50 hover:opacity-95 transition'
                                >
                                    Send
                                </button>
                            )}
                        </form>
                    </div>
                </div>
            )}
        </div>
    )
}

export default AiAssistant
