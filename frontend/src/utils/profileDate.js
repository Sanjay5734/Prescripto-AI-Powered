const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const LEGACY_DMY_RE = /^(\d{1,2})_(\d{1,2})_(\d{4})$/

export const isValidCalendarIsoDate = (value) => {
    if (typeof value !== 'string') return false
    const match = ISO_DATE_RE.exec(value.trim())
    if (!match) return false

    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    if (month < 1 || month > 12 || day < 1 || day > 31) return false

    const utc = new Date(Date.UTC(year, month - 1, day))
    return (
        utc.getUTCFullYear() === year &&
        utc.getUTCMonth() === month - 1 &&
        utc.getUTCDate() === day
    )
}

/**
 * Converts a stored DOB value (such as "Not Selected", "", null, or YYYY-MM-DD)
 * into a safe controlled value for `<input type="date">`.
 * Never returns "Not Selected" or an invalid non-ISO date string.
 */
export const toDateInputValue = (dob) => {
    if (typeof dob !== 'string') return ''
    const trimmed = dob.trim()
    if (!trimmed || /^(not selected|undefined|null|n\/a|invalid date)$/i.test(trimmed)) {
        return ''
    }

    if (isValidCalendarIsoDate(trimmed)) {
        return trimmed
    }

    const legacyMatch = LEGACY_DMY_RE.exec(trimmed)
    if (legacyMatch) {
        const day = legacyMatch[1].padStart(2, '0')
        const month = legacyMatch[2].padStart(2, '0')
        const year = legacyMatch[3]
        const iso = `${year}-${month}-${day}`
        return isValidCalendarIsoDate(iso) ? iso : ''
    }

    return ''
}

/**
 * Formats stored DOB for read-only display without timezone conversion.
 */
export const formatProfileDobDisplay = (dob) => {
    const validIso = toDateInputValue(dob)
    return validIso || 'Not Selected'
}

/**
 * Normalizes a DOB value before submitting profile updates to the backend.
 */
export const normalizeDobForSave = (dob) => {
    const validIso = toDateInputValue(dob)
    return validIso || 'Not Selected'
}

/**
 * Returns today's local calendar date as YYYY-MM-DD without UTC shift.
 */
export const getTodayLocalIso = (now = new Date()) => {
    const year = now.getFullYear()
    const month = String(now.getMonth() + 1).padStart(2, '0')
    const day = String(now.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}
