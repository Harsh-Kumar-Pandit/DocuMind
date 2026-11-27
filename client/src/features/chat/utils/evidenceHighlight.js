const STOP_WORDS = new Set([
  "about",
  "after",
  "again",
  "against",
  "almost",
  "along",
  "already",
  "also",
  "although",
  "always",
  "among",
  "another",
  "around",
  "because",
  "before",
  "being",
  "below",
  "between",
  "could",
  "doing",
  "during",
  "each",
  "either",
  "every",
  "first",
  "found",
  "further",
  "having",
  "hence",
  "here",
  "herself",
  "himself",
  "however",
  "into",
  "itself",
  "just",
  "large",
  "later",
  "least",
  "likely",
  "makes",
  "making",
  "many",
  "might",
  "more",
  "most",
  "mostly",
  "much",
  "must",
  "neither",
  "never",
  "often",
  "only",
  "other",
  "others",
  "ought",
  "ourselves",
  "over",
  "perhaps",
  "quite",
  "rather",
  "really",
  "several",
  "shall",
  "should",
  "since",
  "some",
  "someone",
  "something",
  "sometimes",
  "still",
  "such",
  "than",
  "that",
  "their",
  "theirs",
  "them",
  "themselves",
  "then",
  "there",
  "therefore",
  "these",
  "they",
  "thing",
  "things",
  "this",
  "those",
  "though",
  "through",
  "thus",
  "together",
  "under",
  "until",
  "upon",
  "using",
  "very",
  "want",
  "were",
  "what",
  "whatever",
  "when",
  "where",
  "whereas",
  "whether",
  "which",
  "while",
  "whom",
  "whose",
  "will",
  "with",
  "within",
  "without",
  "would",
  "your",
  "yours",
]);

const MARK_OPEN =
  '<mark class="evidence-highlight" style="background-color: rgba(250, 204, 21, 0.35); color: transparent; padding: 1px 2px; border-radius: 2px;">';
const MARK_CLOSE = "</mark>";

function escapeHtml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isMeaningfulPhrase(phrase, allowSingleShort = false) {
  const trimmed = phrase.trim();
  if (trimmed.length <= 4) return false;
  if (!/[a-z0-9]/i.test(trimmed)) return false;

  const words = trimmed.split(/\s+/);
  const contentWords = words.filter((word) => {
    const clean = word.replace(/[^a-z0-9]/gi, "").toLowerCase();
    return clean.length > 4 && !STOP_WORDS.has(clean);
  });

  if (words.length === 1) {
    if (allowSingleShort) return trimmed.length > 4;
    const clean = words[0].replace(/[^a-z0-9]/gi, "").toLowerCase();
    return clean.length >= 7 && !STOP_WORDS.has(clean);
  }

  return (
    trimmed.length >= 12 ||
    words.length >= 3 ||
    contentWords.length >= 1
  );
}

function extractCandidatePhrases(normalizedSnippet) {
  const seen = new Set();
  const phrases = [];
  const words = normalizedSnippet.split(/\s+/).filter(Boolean);
  const isSingleWordSnippet = words.length === 1;

  const addPhrase = (raw) => {
    const phrase = raw.trim();
    if (!phrase || phrase.length <= 4) return;
    const key = phrase.toLowerCase();
    if (seen.has(key)) return;
    if (!isMeaningfulPhrase(phrase, isSingleWordSnippet)) return;
    seen.add(key);
    phrases.push(phrase);
  };

  normalizedSnippet.split(/[.!?;:\n]+/).forEach((clause) => {
    addPhrase(clause);
  });

  for (const size of [6, 5, 4, 3, 2]) {
    if (words.length < size) continue;
    for (let i = 0; i <= words.length - size; i += 1) {
      addPhrase(words.slice(i, i + size).join(" "));
    }
  }

  if (isSingleWordSnippet) {
    addPhrase(words[0]);
  }

  return phrases.sort((a, b) => b.length - a.length).slice(0, 80);
}

function buildPhraseRegex(phrases) {
  if (!phrases.length) return null;

  const patterns = phrases.map((phrase) => {
    const tokenPattern = phrase
      .split(/\s+/)
      .map(escapeRegExp)
      .join("\\s+");
    const startBoundary = /^\w/.test(phrase) ? "\\b" : "";
    const endBoundary = /\w$/.test(phrase) ? "\\b" : "";
    return `${startBoundary}${tokenPattern}${endBoundary}`;
  });

  return new RegExp(`(${patterns.join("|")})`, "gi");
}

/**
 * Builds a react-pdf `customTextRenderer` callback for highlighting phrases
 * from one or more evidence quote/snippet strings. Returns `undefined` when empty.
 */
export function buildEvidenceTextRenderer(highlightInput) {
  const rawList = Array.isArray(highlightInput)
    ? highlightInput
    : [highlightInput];

  const normalizedSnippets = rawList
    .filter((item) => typeof item === "string")
    .map((item) => item.replace(/\s+/g, " ").trim())
    .filter((item) => item.length > 4);

  if (normalizedSnippets.length === 0) return undefined;

  const normalizedSnippetsLower = normalizedSnippets.map((s) => s.toLowerCase());
  const singleWordMode =
    normalizedSnippets.length === 1 && !/\s/.test(normalizedSnippets[0]);

  const seenPhraseKeys = new Set();
  const combinedPhrases = [];
  for (const snippet of normalizedSnippets) {
    for (const phrase of extractCandidatePhrases(snippet)) {
      const key = phrase.toLowerCase();
      if (seenPhraseKeys.has(key)) continue;
      seenPhraseKeys.add(key);
      combinedPhrases.push(phrase);
    }
  }

  const topPhrases = combinedPhrases
    .sort((a, b) => b.length - a.length)
    .slice(0, 140);
  const phraseRegex = buildPhraseRegex(topPhrases);

  return ({ str }) => {
    if (!str || str.trim().length <= 4) {
      return escapeHtml(str || "");
    }

    const normalizedStr = str.replace(/\s+/g, " ").trim();
    if (normalizedStr.length <= 4) {
      return escapeHtml(str);
    }

    const normalizedStrLower = normalizedStr.toLowerCase();
    if (
      isMeaningfulPhrase(normalizedStr, singleWordMode) &&
      normalizedSnippetsLower.some((s) => s.includes(normalizedStrLower))
    ) {
      return `${MARK_OPEN}${escapeHtml(str)}${MARK_CLOSE}`;
    }

    if (!phraseRegex) {
      return escapeHtml(str);
    }

    phraseRegex.lastIndex = 0;
    let lastIndex = 0;
    let result = "";
    let match = phraseRegex.exec(str);

    while (match !== null) {
      const matchedText = match[0];
      if (matchedText.trim().length > 4) {
        result += escapeHtml(str.slice(lastIndex, match.index));
        result += `${MARK_OPEN}${escapeHtml(matchedText)}${MARK_CLOSE}`;
        lastIndex = match.index + matchedText.length;
      }
      if (match.index === phraseRegex.lastIndex) {
        phraseRegex.lastIndex += 1;
      }
      match = phraseRegex.exec(str);
    }

    if (lastIndex === 0) {
      return escapeHtml(str);
    }

    result += escapeHtml(str.slice(lastIndex));
    return result;
  };
}
