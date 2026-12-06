/* eslint-disable react/prop-types */

const ChatSources = ({ sources, compact = false }) => {
    if (!Array.isArray(sources) || sources.length === 0) {
        return null
    }

    return (
        <div
            className={`mt-1.5 flex flex-wrap items-center gap-1.5 ${
                compact ? 'max-w-[85%]' : 'max-w-[85%] sm:max-w-[75%]'
            }`}
        >
            <span className='text-[10px] font-medium uppercase tracking-wide text-gray-400'>
                Sources:
            </span>
            {sources.map((src, idx) => (
                <span
                    key={`${src.sourceType || 'src'}-${src.title || idx}-${idx}`}
                    className='inline-flex items-center gap-1 rounded-full bg-[#F2F3FF] border border-primary/20 px-2 py-0.5 text-[11px] text-gray-600'
                    title={src.category ? `${src.category}: ${src.title}` : src.title}
                >
                    {src.category && (
                        <span className='font-medium text-primary'>{src.category}:</span>
                    )}
                    <span className='truncate max-w-[180px]'>{src.title}</span>
                </span>
            ))}
        </div>
    )
}

export default ChatSources
