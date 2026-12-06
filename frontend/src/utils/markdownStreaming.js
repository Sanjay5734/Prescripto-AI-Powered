const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/**
 * Allows only safe external http/https/mailto URLs and safe relative paths.
 */
export const sanitizeMarkdownUrl = (url) => {
    if (typeof url !== 'string') return ''
    const trimmed = url.trim()
    if (!trimmed) return ''

    if (trimmed.startsWith('/') || trimmed.startsWith('#')) {
        // Disallow protocol-relative URLs like //evil.example
        if (trimmed.startsWith('//')) return ''
        return trimmed
    }

    try {
        const parsed = new URL(trimmed)
        return ALLOWED_PROTOCOLS.has(parsed.protocol) ? parsed.toString() : ''
    } catch {
        return ''
    }
}

/**
 * Safely closes incomplete trailing inline/block Markdown tokens while an SSE
 * response is actively streaming so partial chunks don't flash raw syntax.
 * Completed messages (isStreaming = false) are returned untouched.
 */
export const prepareMarkdownForDisplay = (rawText, { isStreaming = false } = {}) => {
    const normalized = String(rawText ?? '').replace(/\r\n/g, '\n')
    if (!isStreaming || !normalized) {
        return normalized
    }

    const fenceMatches = normalized.match(/```/g)
    if (fenceMatches && fenceMatches.length % 2 === 1) {
        return `${normalized}\n\`\`\``
    }

    const lastNewlineIdx = normalized.lastIndexOf('\n')
    const prefix = lastNewlineIdx === -1 ? '' : normalized.slice(0, lastNewlineIdx + 1)
    let tail = lastNewlineIdx === -1 ? normalized : normalized.slice(lastNewlineIdx + 1)

    // Handle dangling or unclosed inline code backtick on the active line
    const backticks = tail.match(/`/g)
    if (backticks && backticks.length % 2 === 1) {
        const lastTick = tail.lastIndexOf('`')
        const afterTick = tail.slice(lastTick + 1)
        if (!afterTick.trim()) {
            tail = tail.slice(0, lastTick)
        } else {
            tail = `${tail}\``
        }
    }

    // Handle dangling or unclosed **bold** marker on the active line
    const boldMarkers = tail.match(/\*\*/g)
    if (boldMarkers && boldMarkers.length % 2 === 1) {
        const lastBold = tail.lastIndexOf('**')
        const afterBold = tail.slice(lastBold + 2)
        if (!afterBold.trim()) {
            tail = tail.slice(0, lastBold)
        } else {
            tail = `${tail}**`
        }
    }

    return `${prefix}${tail}`
}
