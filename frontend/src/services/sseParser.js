/**
 * Parses an accumulated SSE text buffer into complete `{ event, data }` objects
 * and returns any trailing incomplete frame in `remainder`.
 */
export const parseSseBuffer = (buffer) => {
    const normalized = String(buffer || '').replace(/\r\n/g, '\n')
    const blocks = normalized.split('\n\n')
    const remainder = blocks.pop() ?? ''
    const events = []

    for (const block of blocks) {
        if (!block.trim()) continue

        let eventName = 'message'
        const dataLines = []

        for (const line of block.split('\n')) {
            if (!line || line.startsWith(':')) continue
            if (line.startsWith('event:')) {
                eventName = line.slice(6).trim()
            } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart())
            }
        }

        if (dataLines.length === 0) continue

        const rawData = dataLines.join('\n')
        try {
            events.push({
                event: eventName,
                data: JSON.parse(rawData),
            })
        } catch {
            events.push({
                event: eventName,
                data: { raw: rawData },
            })
        }
    }

    return { events, remainder }
}

/**
 * Consumes a ReadableStream of SSE bytes and dispatches structured events.
 */
export const consumeSseStream = async (
    bodyStream,
    {
        signal,
        onMeta = () => {},
        onToken = () => {},
        onToolStatus = () => {},
        onConfirmationRequired = () => {},
        onDone = () => {},
        onError = () => {},
    } = {}
) => {
    if (!bodyStream || typeof bodyStream.getReader !== 'function') {
        throw new Error('Streaming response body is unavailable.')
    }

    const reader = bodyStream.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let receivedDone = false
    let receivedError = false

    const dispatchEvent = (evt) => {
        switch (evt.event) {
            case 'meta':
                onMeta(evt.data)
                break
            case 'token':
                onToken(evt.data)
                break
            case 'tool_status':
                onToolStatus(evt.data)
                break
            case 'confirmation_required':
                onConfirmationRequired(evt.data)
                break
            case 'done':
                receivedDone = true
                onDone(evt.data)
                break
            case 'error':
                receivedError = true
                onError(evt.data)
                break
            default:
                break
        }
    }

    try {
        while (!signal?.aborted) {
            const { value, done } = await reader.read()
            if (done) break

            buffer += decoder.decode(value, { stream: true })
            const parsed = parseSseBuffer(buffer)
            buffer = parsed.remainder
            for (const evt of parsed.events) {
                dispatchEvent(evt)
            }
        }

        buffer += decoder.decode()
        if (buffer.trim()) {
            const parsed = parseSseBuffer(`${buffer}\n\n`)
            for (const evt of parsed.events) {
                dispatchEvent(evt)
            }
        }

        if (!signal?.aborted && !receivedDone && !receivedError) {
            const incompleteErr = {
                code: 'INCOMPLETE_STREAM',
                message: 'Response stream ended unexpectedly before completion.',
            }
            onError(incompleteErr)
            return { completed: false, aborted: false, error: incompleteErr }
        }

        return {
            completed: receivedDone,
            aborted: Boolean(signal?.aborted),
            error: receivedError,
        }
    } finally {
        try {
            reader.releaseLock()
        } catch {
            // Ignore lock release errors.
        }
    }
}
