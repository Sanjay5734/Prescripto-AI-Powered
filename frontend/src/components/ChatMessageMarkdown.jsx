/* eslint-disable react/prop-types */
import { useMemo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { prepareMarkdownForDisplay, sanitizeMarkdownUrl } from '../utils/markdownStreaming'

const ALLOWED_MARKDOWN_ELEMENTS = [
    'p',
    'br',
    'strong',
    'em',
    'del',
    'h1',
    'h2',
    'h3',
    'h4',
    'ul',
    'ol',
    'li',
    'code',
    'pre',
    'blockquote',
    'a',
    'hr',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
]

const createComponents = (compact) => ({
    p: ({ children }) => (
        <p className={`${compact ? 'my-1' : 'my-1.5'} first:mt-0 last:mb-0 leading-relaxed`}>
            {children}
        </p>
    ),
    strong: ({ children }) => (
        <strong className='font-semibold text-gray-900'>{children}</strong>
    ),
    em: ({ children }) => <em className='italic'>{children}</em>,
    h1: ({ children }) => (
        <h1 className={`${compact ? 'text-sm' : 'text-base'} font-semibold text-gray-900 mt-2.5 mb-1 first:mt-0`}>
            {children}
        </h1>
    ),
    h2: ({ children }) => (
        <h2 className={`${compact ? 'text-xs sm:text-sm' : 'text-sm sm:text-base'} font-semibold text-gray-900 mt-2.5 mb-1 first:mt-0`}>
            {children}
        </h2>
    ),
    h3: ({ children }) => (
        <h3 className={`${compact ? 'text-xs sm:text-sm' : 'text-sm'} font-semibold text-gray-900 mt-2 mb-1 first:mt-0`}>
            {children}
        </h3>
    ),
    h4: ({ children }) => (
        <h4 className='text-xs sm:text-sm font-medium text-gray-900 mt-2 mb-0.5 first:mt-0'>
            {children}
        </h4>
    ),
    ul: ({ children }) => (
        <ul className='list-disc pl-5 my-1.5 space-y-1 marker:text-gray-500'>
            {children}
        </ul>
    ),
    ol: ({ children }) => (
        <ol className='list-decimal pl-5 my-1.5 space-y-1 marker:text-gray-600 marker:font-medium'>
            {children}
        </ol>
    ),
    li: ({ children }) => (
        <li className='leading-relaxed [&>p]:my-0 [&>ul]:my-1 [&>ol]:my-1'>
            {children}
        </li>
    ),
    pre: ({ children }) => (
        <pre className='bg-gray-900 text-gray-100 rounded-lg p-2.5 my-2 overflow-x-auto text-xs font-mono [&_code]:bg-transparent [&_code]:text-inherit [&_code]:p-0'>
            {children}
        </pre>
    ),
    code: ({ className, children }) => {
        const isBlock = Boolean(className)
        return (
            <code
                className={
                    isBlock
                        ? 'font-mono text-xs'
                        : 'bg-gray-100 text-gray-800 px-1.5 py-0.5 rounded text-[0.85em] font-mono break-words'
                }
            >
                {children}
            </code>
        )
    },
    blockquote: ({ children }) => (
        <blockquote className='border-l-2 border-primary/40 pl-3 my-1.5 text-gray-600 italic'>
            {children}
        </blockquote>
    ),
    a: ({ href, children }) => {
        const safeHref = sanitizeMarkdownUrl(href || '')
        if (!safeHref) {
            return <span className='text-gray-700'>{children}</span>
        }
        const isExternal = /^https?:/i.test(safeHref) || /^mailto:/i.test(safeHref)
        return (
            <a
                href={safeHref}
                target={isExternal ? '_blank' : undefined}
                rel={isExternal ? 'noopener noreferrer' : undefined}
                className='text-primary underline underline-offset-2 hover:opacity-80 break-words'
            >
                {children}
            </a>
        )
    },
    hr: () => <hr className='my-2 border-gray-200' />,
    table: ({ children }) => (
        <div className='my-2 overflow-x-auto'>
            <table className='min-w-full border-collapse border border-gray-200 text-xs'>
                {children}
            </table>
        </div>
    ),
    thead: ({ children }) => <thead className='bg-gray-50'>{children}</thead>,
    th: ({ children }) => (
        <th className='border border-gray-200 px-2 py-1 text-left font-semibold text-gray-800'>
            {children}
        </th>
    ),
    td: ({ children }) => (
        <td className='border border-gray-200 px-2 py-1 text-gray-700'>
            {children}
        </td>
    ),
})

const ChatMessageMarkdown = ({ content, isStreaming = false, compact = false }) => {
    const formatted = useMemo(
        () => prepareMarkdownForDisplay(content, { isStreaming }),
        [content, isStreaming]
    )

    const components = useMemo(() => createComponents(compact), [compact])

    return (
        <div className='break-words min-w-0'>
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                skipHtml
                allowedElements={ALLOWED_MARKDOWN_ELEMENTS}
                urlTransform={sanitizeMarkdownUrl}
                components={components}
            >
                {formatted}
            </ReactMarkdown>
        </div>
    )
}

export default ChatMessageMarkdown
