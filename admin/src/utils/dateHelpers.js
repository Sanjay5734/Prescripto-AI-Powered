export const FULL_MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

/**
 * Parses a date string in `D_M_YYYY`, `YYYY-MM-DD`, or `D-M-YYYY` / `D/M/YYYY`
 * into `{ year, month, day }` (1-based month) after validating calendar correctness.
 */
const parseCalendarParts = (rawDate) => {
    if (typeof rawDate !== "string") return null;
    const input = rawDate.trim();
    if (!input || /^(not selected|undefined|null|n\/a|invalid date)$/i.test(input)) {
        return null;
    }

    let day;
    let month;
    let year;

    const underscoreMatch = /^(\d{1,2})_(\d{1,2})_(\d{4})$/.exec(input);
    const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(input);
    const dmySlashOrDashMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(input);

    if (underscoreMatch) {
        day = Number(underscoreMatch[1]);
        month = Number(underscoreMatch[2]);
        year = Number(underscoreMatch[3]);
    } else if (isoMatch) {
        year = Number(isoMatch[1]);
        month = Number(isoMatch[2]);
        day = Number(isoMatch[3]);
    } else if (dmySlashOrDashMatch) {
        day = Number(dmySlashOrDashMatch[1]);
        month = Number(dmySlashOrDashMatch[2]);
        year = Number(dmySlashOrDashMatch[3]);
    } else {
        return null;
    }

    if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900) {
        return null;
    }

    const check = new Date(year, month - 1, day);
    if (
        check.getFullYear() !== year ||
        check.getMonth() !== month - 1 ||
        check.getDate() !== day
    ) {
        return null;
    }

    return { year, month, day };
};

/**
 * Formats an appointment slotDate (e.g., `6_12_2026` -> `6 December 2026`).
 * Handles 1-based month indexing safely and returns `'N/A'` for missing or invalid dates.
 */
export const formatSlotDate = (slotDate) => {
    const parts = parseCalendarParts(slotDate);
    if (!parts) {
        return "N/A";
    }
    const monthName = FULL_MONTHS[parts.month - 1];
    if (!monthName) {
        return "N/A";
    }
    return `${parts.day} ${monthName} ${parts.year}`;
};

/**
 * Calculates accurate age in years from a DOB string (`YYYY-MM-DD` or `D_M_YYYY`).
 * Never returns `NaN`; returns `'N/A'` when DOB is `'Not Selected'`, missing, future, or invalid.
 */
export const calculatePatientAge = (dob, referenceDate = new Date()) => {
    const parts = parseCalendarParts(dob);
    if (!parts) {
        return "N/A";
    }

    const todayYear = referenceDate.getFullYear();
    const todayMonth = referenceDate.getMonth() + 1;
    const todayDay = referenceDate.getDate();

    let age = todayYear - parts.year;
    if (todayMonth < parts.month || (todayMonth === parts.month && todayDay < parts.day)) {
        age -= 1;
    }

    if (!Number.isFinite(age) || age < 0 || age > 150) {
        return "N/A";
    }

    return age;
};
