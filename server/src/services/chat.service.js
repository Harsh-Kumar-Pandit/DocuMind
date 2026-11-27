
import { GoogleGenAI } from "@google/genai";
import prisma from "../config/db.js";
import { searchDocument } from "./search.service.js";

const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";
const DEFAULT_OPENROUTER_MODEL = "openrouter/free";
const DEFAULT_GEMINI_TIMEOUT_MS = 25_000;
const GEMINI_COOLDOWN_MS = 60_000;

let geminiUnavailableUntil = 0;

function getGeminiTimeoutMs() {
  const parsed = Number(process.env.GEMINI_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_GEMINI_TIMEOUT_MS;
}

const SYSTEM_PROMPT = `
You are DocuMind, a PDF question-answering assistant.
Answer using only the supplied document passages.
Be concise and direct.
Cite page numbers when available.
If the passages do not contain the answer,
say that the answer could not be found in the retrieved passages.
Do not invent facts.
`;

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error("GEMINI_API_KEY is missing from .env");
    err.statusCode = 500;
    throw err;
  }
  return new GoogleGenAI({ apiKey });
}

function getGeminiChatModel() {
  return (process.env.GEMINI_CHAT_MODEL || DEFAULT_GEMINI_MODEL).trim();
}

function getOpenRouterModel() {
  return (process.env.OPENROUTER_FALLBACK_MODEL || DEFAULT_OPENROUTER_MODEL).trim();
}

function isRateLimitOrQuotaError(error) {
  const status = Number(error?.status ?? error?.statusCode ?? error?.code);
  const message = String(error?.message || error);

  return (
    status === 429 ||
    /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(message)
  );
}

function withTimeout(promise, ms) {
  let timer;

  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Gemini request timed out after ${ms}ms.`);
      err.status = 504;
      err.statusCode = 504;
      reject(err);
    }, ms);
  });

  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

async function askGemini(question, context) {
  const gemini = getGeminiClient();
  const model = getGeminiChatModel();

  const response = await withTimeout(
    gemini.models.generateContent({
      model,
      contents: `Document passages:\n${context}\n\nQuestion:\n${question}`,
      config: {
        systemInstruction: SYSTEM_PROMPT.trim(),
        temperature: 0.2,
        maxOutputTokens: 1200,
      },
    }),
    getGeminiTimeoutMs()
  );

  const rawText =
    typeof response?.text === "function" ? response.text() : response?.text;
  const fallbackPartsText = response?.candidates?.[0]?.content?.parts
    ?.map((part) => part?.text || "")
    .join("");
  const answer = String(rawText || fallbackPartsText || "").trim();

  if (!answer) {
    const finishReason = response?.candidates?.[0]?.finishReason || "UNKNOWN";
    const err = new Error(
      `Gemini returned an empty answer (finishReason: ${finishReason}).`
    );
    err.status = 502;
    err.statusCode = 502;
    throw err;
  }

  return {
    answer,
    provider: "gemini",
    usage: response.usageMetadata
      ? {
          promptTokens: response.usageMetadata.promptTokenCount,
          outputTokens: response.usageMetadata.candidatesTokenCount,
          totalTokens: response.usageMetadata.totalTokenCount,
        }
      : null,
  };
}

async function askOpenRouter(question, context) {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const model = getOpenRouterModel();

  if (!apiKey) {
    const err = new Error("OPENROUTER_API_KEY is missing from .env");
    err.statusCode = 500;
    throw err;
  }

  let response;
  try {
    response = await fetch(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "X-OpenRouter-Title": "DocuMind",
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: SYSTEM_PROMPT.trim() },
            {
              role: "user",
              content: `Document passages:\n${context}\n\nQuestion:\n${question}`,
            },
          ],
          temperature: 0.2,
          // Some free OpenRouter models spend part of the budget on hidden
          // reasoning, so 500 can leave no room for visible answer content.
          max_tokens: 1200,
        }),
        signal: AbortSignal.timeout(45_000),
      }
    );
  } catch (networkError) {
    const err = new Error(
      networkError?.name === "TimeoutError"
        ? "AI provider request timed out. Please try again."
        : `AI provider connection failed: ${networkError?.message || "Network error"}`
    );
    err.upstreamStatus = networkError?.name === "TimeoutError" ? 504 : 502;
    err.statusCode = err.upstreamStatus;
    err.cause = networkError;
    throw err;
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const err = new Error(
      response.status === 429
        ? "AI rate limit reached. Please wait a moment and try again."
        : `OpenRouter error (${response.status}): ${
            data?.error?.message || "Request failed"
          }`
    );
    err.upstreamStatus = response.status;
    err.statusCode =
      response.status === 429
        ? 429
        : response.status >= 500
          ? 503
          : 502;
    throw err;
  }

  const rawAnswer = data.choices?.[0]?.message?.content;
  const answer = Array.isArray(rawAnswer)
    ? rawAnswer
        .map((part) => (typeof part === "string" ? part : part?.text || ""))
        .join("")
    : rawAnswer;

  if (
    typeof answer !== "string" ||
    !answer.trim() ||
    /^User Safety:\s*safe\.?$/i.test(answer.trim())
  ) {
    const err = new Error(
      `OpenRouter returned an invalid answer. Model: ${data.model || model}`
    );
    err.upstreamStatus = 502;
    err.statusCode = 502;
    throw err;
  }

  return {
    answer: answer.trim(),
    provider: "openrouter",
    usage: data.usage
      ? {
          promptTokens: data.usage.prompt_tokens,
          outputTokens: data.usage.completion_tokens,
          totalTokens: data.usage.total_tokens,
        }
      : null,
  };
}


const QUOTE_STOP_WORDS = new Set([
  "about", "after", "again", "against", "almost", "along", "also", "although",
  "always", "among", "another", "around", "because", "before", "being",
  "below", "between", "could", "doing", "during", "each", "either", "every",
  "first", "found", "further", "having", "hence", "here", "however", "into",
  "itself", "just", "later", "least", "likely", "many", "might", "more",
  "most", "much", "must", "neither", "never", "often", "only", "other",
  "others", "over", "perhaps", "quite", "rather", "really", "several",
  "shall", "should", "since", "some", "someone", "something", "sometimes",
  "still", "such", "than", "that", "their", "theirs", "them", "then",
  "there", "therefore", "these", "they", "this", "those", "though",
  "through", "thus", "under", "until", "upon", "using", "very", "were",
  "what", "whatever", "when", "where", "which", "while", "will", "with",
  "within", "without", "would", "your", "yours",
]);

function extractPrimaryQuote(content, answer = "", question = "") {
  const text = String(content || "").replace(/\s+/g, " ").trim();
  if (!text) return "";

  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 15);

  if (sentences.length === 0) {
    return text.slice(0, 240).trim();
  }
  if (sentences.length === 1) {
    return sentences[0];
  }

  const targetTokens = new Set(
    `${answer} ${question}`
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !QUOTE_STOP_WORDS.has(w))
  );

  let bestSentence = sentences[0];
  let bestScore = -1;

  for (const sentence of sentences) {
    const words = sentence.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    let score = 0;
    for (const word of words) {
      if (targetTokens.has(word)) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestSentence = sentence;
    }
  }

  return bestSentence;
}

export async function chatWithDocument(documentId, question, responseLength = "balanced") {
  if (!documentId || typeof documentId !== "string") {
    const err = new Error("Document ID is required.");
    err.statusCode = 400;
    throw err;
  }

  if (typeof question !== "string" || !question.trim()) {
    const err = new Error("Question is required.");
    err.statusCode = 400;
    throw err;
  }

  const cleanQuestion = question.trim();

  // 1. Retrieve relevant chunks from Neon (with fallback if embeddings are missing).
  const [docRecord, initialResults] = await Promise.all([
    prisma.document.findUnique({
      where: { id: documentId },
      select: { originalName: true },
    }),
    searchDocument(documentId, cleanQuestion, 3),
  ]);
  const documentTitle = docRecord?.originalName || "Document";
  let results = initialResults;

  if (results.length === 0) {
    const fallbackChunks = await prisma.documentChunk.findMany({
      where: { documentId },
      orderBy: { chunkIndex: "asc" },
      take: 3,
      select: {
        id: true,
        content: true,
        pageNumber: true,
        chunkIndex: true,
      },
    });

    if (fallbackChunks.length === 0) {
      return {
        answer:
          "No readable text chunks were found in this document. Please ensure the PDF contains selectable text or re-index the document.",
        provider: "fallback",
        sources: [],
        usage: null,
      };
    }

    results = fallbackChunks.map((chunk) => ({
      ...chunk,
      similarity: null,
    }));
  }

  // 2. Build compact context with source page numbers.
  const context = results
    .map(
      (chunk, index) =>
        `[Source ${index + 1} | Page ${
          chunk.pageNumber ?? "Unknown"
        }]\n${chunk.content}`
    )
    .join("\n\n")
    .slice(0, 10_000);

  // 3. Try primary Gemini chat model first, with structured error logging and OpenRouter fallback.
  const lengthInstruction = {
    concise: "Keep the answer very concise, using only the essential points.",
    balanced: "Give a clear answer with a reasonable amount of detail.",
    detailed: "Give a thorough answer with helpful detail while staying focused.",
  }[responseLength] || "Give a clear answer with a reasonable amount of detail.";
  const promptQuestion = `${cleanQuestion}\n\nResponse preference: ${lengthInstruction}`;

  let aiResult;
  if (Date.now() >= geminiUnavailableUntil) {
    try {
      aiResult = await askGemini(promptQuestion, context);
    } catch (err) {
      console.error("Primary Gemini failed, falling back to OpenRouter:", {
        model: getGeminiChatModel(),
        status: err?.status || err?.statusCode || err?.code,
        message: err?.message,
      });

      if (isRateLimitOrQuotaError(err)) {
        geminiUnavailableUntil = Date.now() + GEMINI_COOLDOWN_MS;
      }

      aiResult = await askOpenRouter(promptQuestion, context);
    }
  } else {
    console.warn("Primary Gemini chat skipped during cooldown; using OpenRouter fallback.", {
      cooldownRemainingMs: geminiUnavailableUntil - Date.now(),
    });
    aiResult = await askOpenRouter(promptQuestion, context);
  }

  return {
    answer: aiResult.answer,
    provider: aiResult.provider,
    sources: results.map((chunk) => {
      const numericSimilarity =
        chunk.similarity == null ? null : Number(chunk.similarity);
      const snippet = String(chunk.content || "");
      return {
        chunkId: chunk.id ? String(chunk.id) : null,
        documentId,
        documentTitle,
        pageNumber: chunk.pageNumber != null ? Number(chunk.pageNumber) : 1,
        chunkIndex: chunk.chunkIndex != null ? Number(chunk.chunkIndex) : 0,
        similarity:
          numericSimilarity !== null && Number.isFinite(numericSimilarity)
            ? numericSimilarity
            : null,
        snippet,
        content: snippet,
        quote: extractPrimaryQuote(snippet, aiResult.answer, cleanQuestion),
      };
    }),
    usage: aiResult.usage,
  };
}
