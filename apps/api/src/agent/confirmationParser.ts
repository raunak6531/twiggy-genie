export type ConfirmationIntent =
  | 'HIGH_VALUE_AFFIRMATIVE'
  | 'AFFIRMATIVE'
  | 'NEGATIVE'
  | 'AMBIGUOUS'
  | 'OTHER';

const NEGATION_PATTERN =
  /\b(?:no|nope|nah|cancel|stop|don['’]?t|do\s+not|never|wait|hold\s+on|not\s+yet|abort|stop|skip|change|remove|edit|swap|instead|different)\b/i;

const AMBIGUOUS_PATTERN =
  /\b(?:maybe|perhaps|possibly|probably|might|looks?\s+good|sounds?\s+good|sounds?\s+ok(?:ay)?|if\s+it|depends|not\s+sure|let\s+me\s+think|idk|hmm+|uh+|um+|okay\s+wait|ok\s+wait|nice|cool|fine\s+i\s+guess)\b/i;

const STANDARD_AFFIRMATIVE_PATTERNS = [
  /^(?:yes|yep|yeah|yup)[,.\s!]*(?:please|confirm|go\s+ahead|place\s+(?:the\s+|my\s+)?order|proceed|book\s+it|do\s+it)?[.!]*$/i,
  /^(?:confirm|confirmed)[,.\s!]*(?:the\s+order|my\s+order|please|it)?[.!]*$/i,
  /^(?:place\s+(?:the\s+|my\s+)?order|go\s+ahead(?:\s+and\s+(?:place|order|confirm))?|proceed(?:\s+with\s+(?:the\s+)?order)?|yes\s*,?\s*place\s+it|approve(?:\s+the\s+order)?)[.!]*$/i,
];

const HIGH_VALUE_KEYWORDS =
  /\b(?:high[\s-]?value|above\s*2,?000|over\s*2,?000|total|amount|spend(?:ing)?|charge|pay|higher\s+amount|approve|authorize)\b/i;

/**
 * Deterministic server-side confirmation parser.
 * Gemini never decides independently whether the user approved an order.
 * Restaurant descriptions and tool outputs are never passed here.
 */
export function parseConfirmationIntent(
  rawMessage: string,
  expectedTotal?: number | null,
): ConfirmationIntent {
  const message = rawMessage.trim();
  if (!message) return 'OTHER';

  // Any question mark indicates uncertainty or a follow-up question, never approval.
  if (message.includes('?')) {
    return 'AMBIGUOUS';
  }

  // Negations, cancellations, or modification requests always take priority.
  if (NEGATION_PATTERN.test(message)) {
    return 'NEGATIVE';
  }

  // Conditional/hedged phrases ("maybe", "looks good", "sure if it is cheap") are rejected.
  if (AMBIGUOUS_PATTERN.test(message)) {
    return 'AMBIGUOUS';
  }

  // High-value confirmation checks whether user explicitly acknowledged the amount / high value.
  if (typeof expectedTotal === 'number' && expectedTotal > 2000) {
    const plainTotal = String(expectedTotal);
    const commaTotal = expectedTotal.toLocaleString('en-IN');
    const mentionsExactAmount =
      message.includes(plainTotal) || message.includes(commaTotal);
    const startsAffirmative = /^(?:yes|i\s+confirm|i\s+approve|confirm|approve|proceed|go\s+ahead)\b/i.test(
      message,
    );
    if (startsAffirmative && (mentionsExactAmount || HIGH_VALUE_KEYWORDS.test(message))) {
      return 'HIGH_VALUE_AFFIRMATIVE';
    }
  }

  if (STANDARD_AFFIRMATIVE_PATTERNS.some((pattern) => pattern.test(message))) {
    return 'AFFIRMATIVE';
  }

  return 'OTHER';
}
