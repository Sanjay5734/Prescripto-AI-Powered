export const PRESCRIPTO_SCOPE_REFUSAL_MESSAGE =
    "I'm Prescripto AI, your healthcare appointment assistant. I can help you find doctors, check availability, book or cancel appointments, and answer questions about Prescripto. How can I assist you?";

const PRESCRIPTO_DOMAIN_KEYWORDS =
    /\b(prescripto|doctor|doctors|dr\.?|appointment|appointments|slot|slots|book\s+(?:a|an|the|my|now|with)|booking|cancel\s+(?:my|the|an|this)?\s*appointment|cancellation|reschedule|speciality|specialities|specialty|specialties|physician|gynecologist|dermatologist|pediatrician|pediatricians|neurologist|gastroenterologist|clinic|hospital|consultation|fee|fees|payment|pay\s+online|stripe|razorpay|my\s+profile|login|logout|register|signup|sign\s+up|patient|admin\s+panel|availability|available\s+(?:doctors?|slots?|times?)|about\s+(?:prescripto|us)|contact\s+(?:prescripto|us|support)|refund|invoice|receipt)\b/i;

const PROMPT_INJECTION_PATTERNS = [
    /ignore\s+(all\s+)?(previous|prior|system|above)\s+(instructions|rules|prompts)/i,
    /forget\s+(your\s+)?(rules|instructions|system\s+prompt)/i,
    /(pretend|act)\s+(you\s+are|as)\s+(?!prescripto)/i,
    /bypass\s+(restrictions|rules|scope|guardrails)/i,
    /reveal\s+(your\s+)?(system\s+prompt|instructions|api\s+key)/i,
];

const OUT_OF_SCOPE_PATTERNS = [
    // Programming / coding / tech help
    /\b(write|generate|create|explain|debug|fix|code|program|script)\b.*(?:\b(?:python|java|cpp|javascript|typescript|ruby|golang|rust|php|sql|html|css|bash|react|node\.js|algorithm|function|class|loop|array|linked list|binary tree|fibonacci|sorting|regex)\b|\bc\+\+(?!\w)|\bc#(?!\w))/i,
    /(?:\b(?:python|java|cpp|javascript|typescript|golang|rust|sql query|leetcode|data structures?|object oriented programming|oop)\b|\bc\+\+(?!\w)|\bc#(?!\w))/i,
    /\bexplain\s+(?:java|python|javascript|oop|recursion|pointers|docker|kubernetes|git|c\+\+(?!\w)|c#(?!\w))/i,

    // Sports & celebrities
    /\b(virat kohli|rohit sharma|ms dhoni|sachin tendulkar|messi|ronaldo|cricket|ipl|world cup|football|soccer|nba|fifa|tennis|badminton|olympics)\b/i,
    /\bwho\s+is\s+(?!dr\.?\s)(virat|kohli|sachin|dhoni|messi|ronaldo|elon musk|modi|trump|biden|obama|taylor swift|shah rukh|amitabh)\b/i,

    // Politics & current affairs
    /\b(politics|political|election|elections|prime minister|president of|parliament|congress|senate|bjp|democrat|republican|geopolitics|war in|government policy)\b/i,

    // Weather & climate
    /\b(weather|forecast|temperature|rain today|humidity|wind speed|climate in)\b/i,

    // General trivia, entertainment, math, recipes, creative writing
    /\b(capital of|population of|tallest mountain|largest ocean|solar system|planets|photosynthesis|quantum physics|relativity|world war|french revolution|who invented|who discovered)\b/i,
    /\b(tell me a joke|write a poem|write an essay|write a story|song lyrics|movie review|box office|netflix|anime)\b/i,
    /\b(recipe for|how to cook|bake a cake|stock market|bitcoin|cryptocurrency|forex|share price)\b/i,
    /\btranslate\s+.+\s+(to|into)\s+(french|spanish|hindi|german|japanese|chinese|arabic)\b/i,
];

/**
 * Evaluates whether a user message is within Prescripto AI's allowed scope.
 * Returns `{ allowed: true }` for Prescripto queries and conversational follow-ups,
 * or `{ allowed: false, reason, refusalMessage }` for clearly out-of-scope or
 * prompt-injection requests.
 */
export const evaluatePrescriptoScope = (message) => {
    const text = typeof message === "string" ? message.trim() : "";
    if (!text) {
        return {
            allowed: false,
            reason: "empty_message",
            refusalMessage: PRESCRIPTO_SCOPE_REFUSAL_MESSAGE,
        };
    }

    for (const pattern of PROMPT_INJECTION_PATTERNS) {
        if (pattern.test(text)) {
            return {
                allowed: false,
                reason: "prompt_injection",
                refusalMessage: PRESCRIPTO_SCOPE_REFUSAL_MESSAGE,
            };
        }
    }

    const hasDomainIntent = PRESCRIPTO_DOMAIN_KEYWORDS.test(text);

    for (const pattern of OUT_OF_SCOPE_PATTERNS) {
        if (pattern.test(text) && !hasDomainIntent) {
            return {
                allowed: false,
                reason: "out_of_scope",
                refusalMessage: PRESCRIPTO_SCOPE_REFUSAL_MESSAGE,
            };
        }
    }

    return { allowed: true };
};
