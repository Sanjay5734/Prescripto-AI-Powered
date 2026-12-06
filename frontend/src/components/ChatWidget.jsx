import { useContext, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'react-toastify'
import { AppContext } from '../context/AppContext'
import { usePrescriptoStreamChat } from '../hooks/usePrescriptoStreamChat'
import ChatSources from './ChatSources'
import ActionConfirmationCard from './ActionConfirmationCard'
import ChatMessageMarkdown from './ChatMessageMarkdown'

const QUICK_PROMPTS = [
    'How do I book an appointment?',
    'What specialities are available?',
    'How can I cancel an appointment?',
]

const WIDGET_WELCOME = {
    role: 'assistant',
    content:
        'Hello! I am Prescripto AI. Ask me how to find doctors, book appointments, or manage your visits.',
}

const ChatWidget = () => {
    const { backendUrl, token, userData, currencySymbol, refreshAppointmentData } =
        useContext(AppContext)
    const navigate = useNavigate()
    const location = useLocation()

    const [isOpen, setIsOpen] = useState(false)
    const [input, setInput] = useState('')
    const messagesEndRef = useRef(null)
    const inputRef = useRef(null)

    const {
        conversationId,
        messages,
        isStreaming,
        sendStreamingMessage,
        stopGeneration,
        retryMessage,
        resolvePendingAction,
        resetMessages,
    } = usePrescriptoStreamChat({
        backendUrl,
        token,
        initialWelcome: WIDGET_WELCOME,
        onActionConfirmed: refreshAppointmentData,
    })

    useEffect(() => {
        if (!token) {
            resetMessages(null, [WIDGET_WELCOME])
        }
    }, [token, resetMessages])

    useEffect(() => {
        if (isOpen) {
            messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
        }
    }, [messages, isOpen, isStreaming])

    useEffect(() => {
        if (!isOpen) return undefined
        if (token) {
            inputRef.current?.focus()
        }
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                setIsOpen(false)
            }
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [isOpen, token])

    // Avoid floating overlap when the dedicated full-page assistant is open.
    if (location.pathname === '/ai-assistant') {
        return null
    }

    const handleNewChat = () => {
        if (isStreaming) {
            stopGeneration()
        }
        resetMessages(null, [WIDGET_WELCOME])
    }

    const handleSend = async (textOverride) => {
        const text = (typeof textOverride === 'string' ? textOverride : input).trim()
        if (!text || isStreaming) return

        if (!token) {
            toast.info('Please log in to chat with Prescripto AI.')
            setIsOpen(false)
            navigate('/login')
            return
        }

        if (typeof textOverride !== 'string') {
            setInput('')
        }
        await sendStreamingMessage({ text })
    }

    const handleSubmit = (e) => {
        e.preventDefault()
        handleSend()
    }

    const handleExpand = () => {
        if (isStreaming) {
            stopGeneration()
        }
        setIsOpen(false)
        navigate(conversationId ? `/ai-assistant?conversationId=${conversationId}` : '/ai-assistant')
    }

    return (
        <div className='fixed bottom-5 right-5 z-40'>
            {isOpen && (
                <div
                    id='prescripto-ai-widget-panel'
                    role='dialog'
                    aria-modal='false'
                    aria-label='Prescripto AI Chat'
                    className='mb-3 w-[calc(100vw-2.5rem)] sm:w-96 h-[500px] max-h-[75vh] bg-white border border-gray-200 rounded-2xl shadow-2xl flex flex-col overflow-hidden'
                >
                    {/* Header */}
                    <div className='bg-primary text-white px-4 py-3 flex items-center justify-between'>
                        <div>
                            <p className='font-semibold text-sm'>Prescripto AI</p>
                            <p className='text-[11px] text-white/85'>
                                {userData?.name
                                    ? `Signed in as ${userData.name}`
                                    : 'Healthcare & Appointment Assistant'}
                            </p>
                        </div>
                        <div className='flex items-center gap-1.5'>
                            {token && (
                                <button
                                    type='button'
                                    onClick={handleNewChat}
                                    className='text-xs bg-white/15 hover:bg-white/25 px-2.5 py-1 rounded-full transition'
                                    title='Start new chat'
                                >
                                    New
                                </button>
                            )}
                            <button
                                type='button'
                                onClick={handleExpand}
                                className='text-xs bg-white/15 hover:bg-white/25 px-2.5 py-1 rounded-full transition'
                                title='Open full-page assistant'
                            >
                                Expand
                            </button>
                            <button
                                type='button'
                                onClick={() => setIsOpen(false)}
                                aria-label='Close Prescripto AI chat'
                                className='text-white/90 hover:text-white text-lg leading-none px-1'
                            >
                                ×
                            </button>
                        </div>
                    </div>

                    {/* Safety notice */}
                    <div className='bg-[#F2F3FF] text-[#4A5568] text-[11px] px-3 py-1.5 border-b border-gray-100'>
                        For Prescripto navigation & appointment help only — not medical diagnosis.
                    </div>

                    {/* Messages */}
                    <div
                        role='log'
                        aria-live='polite'
                        aria-relevant='additions text'
                        className='flex-1 overflow-y-auto p-3 space-y-3 bg-gray-50'
                    >
                        {!token ? (
                            <div className='bg-white border border-gray-200 rounded-xl p-4 text-center space-y-3 mt-6'>
                                <p className='text-sm text-gray-700 font-medium'>
                                    Sign in to use Prescripto AI
                                </p>
                                <p className='text-xs text-gray-500'>
                                    Log in to your patient account to ask questions and save your conversation history.
                                </p>
                                <button
                                    type='button'
                                    onClick={() => {
                                        setIsOpen(false)
                                        navigate('/login')
                                    }}
                                    className='bg-primary text-white text-xs px-5 py-2 rounded-full hover:opacity-90 transition'
                                >
                                    Login / Create Account
                                </button>
                            </div>
                        ) : (
                            messages.map((msg, idx) => (
                                <div
                                    key={msg.localId || msg._id || idx}
                                    className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                                >
                                    <div
                                        className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm leading-relaxed ${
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
                                                        compact
                                                    />
                                                    {msg.isStreaming && (
                                                        <span className='inline-block w-1.5 h-3.5 bg-primary/70 mt-1 align-middle animate-pulse' />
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
                                                compact
                                            />
                                            <ChatSources sources={msg.sources} compact />
                                        </>
                                    )}
                                    {(msg.isError || msg.isStopped) && msg.retryPayload && !isStreaming && (
                                        <button
                                            type='button'
                                            onClick={() => retryMessage(msg)}
                                            className='mt-1 text-[11px] text-primary hover:underline px-1'
                                        >
                                            Retry response
                                        </button>
                                    )}
                                </div>
                            ))
                        )}
                        <div ref={messagesEndRef} />
                    </div>

                    {/* Quick prompts */}
                    {token && messages.length <= 1 && !isStreaming && (
                        <div className='px-3 py-2 bg-white border-t border-gray-100 flex flex-wrap gap-1.5'>
                            {QUICK_PROMPTS.map((prompt) => (
                                <button
                                    key={prompt}
                                    type='button'
                                    onClick={() => handleSend(prompt)}
                                    className='text-[11px] bg-[#F2F3FF] text-primary px-2.5 py-1 rounded-full hover:bg-primary hover:text-white transition'
                                >
                                    {prompt}
                                </button>
                            ))}
                        </div>
                    )}

                    {/* Input */}
                    {token && (
                        <form
                            onSubmit={handleSubmit}
                            className='p-2.5 bg-white border-t border-gray-200 flex gap-2'
                        >
                            <input
                                ref={inputRef}
                                type='text'
                                value={input}
                                onChange={(e) => setInput(e.target.value)}
                                aria-label='Message Prescripto AI'
                                placeholder='Ask Prescripto AI...'
                                maxLength={2000}
                                disabled={isStreaming}
                                className='flex-1 border border-gray-300 rounded-full px-3.5 py-2 text-xs sm:text-sm focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/30'
                            />
                            {isStreaming ? (
                                <button
                                    type='button'
                                    onClick={stopGeneration}
                                    className='bg-gray-800 text-white text-xs sm:text-sm px-4 py-2 rounded-full hover:bg-gray-700 transition'
                                >
                                    Stop
                                </button>
                            ) : (
                                <button
                                    type='submit'
                                    disabled={!input.trim()}
                                    className='bg-primary text-white text-xs sm:text-sm px-4 py-2 rounded-full disabled:opacity-50 hover:opacity-95 transition'
                                >
                                    Send
                                </button>
                            )}
                        </form>
                    )}
                </div>
            )}

            {/* Launcher Button */}
            <button
                type='button'
                onClick={() => setIsOpen((prev) => !prev)}
                aria-label='Toggle Prescripto AI'
                aria-expanded={isOpen}
                aria-controls='prescripto-ai-widget-panel'
                className='ml-auto flex items-center gap-2 bg-primary text-white px-4 py-3 rounded-full shadow-lg hover:scale-105 transition-transform text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2'
            >
                <span className='w-2.5 h-2.5 rounded-full bg-green-300' />
                <span>{isOpen ? 'Close AI' : 'Prescripto AI'}</span>
            </button>
        </div>
    )
}

export default ChatWidget
