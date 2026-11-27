import { GoogleGenAI } from "@google/genai";

const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001";
const EMBEDDING_DIMENSIONS = 768;

function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error("GEMINI_API_KEY is missing from .env");
    err.statusCode = 500;
    throw err;
  }
  return new GoogleGenAI({ apiKey });
}

function getEmbeddingModel() {
  return (process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL).trim();
}

function extractUpstreamStatus(error) {
  const rawStatus =
    error?.status ??
    error?.statusCode ??
    error?.response?.status ??
    error?.cause?.status;
  const numeric = Number(rawStatus);
  if (Number.isFinite(numeric) && numeric >= 400 && numeric < 600) {
    return numeric;
  }

  const msg = String(error?.message || "");
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) return 429;
  if (/401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) return 502;
  if (/404|NOT_FOUND/i.test(msg)) return 502;
  if (/503|UNAVAILABLE|overloaded/i.test(msg)) return 503;
  if (/timeout|ETIMEDOUT|AbortError/i.test(msg)) return 504;
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function generateEmbedding(text) {
  if (typeof text !== "string" || !text.trim()) {
    const err = new Error("Cannot generate embedding for empty text.");
    err.statusCode = 400;
    throw err;
  }

  const ai = getAiClient();
  const model = getEmbeddingModel();
  let lastError = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await ai.models.embedContent({
        model,
        contents: text,
        config: {
          outputDimensionality: EMBEDDING_DIMENSIONS,
        },
      });

      const values = result?.embeddings?.[0]?.values;
      if (
        !Array.isArray(values) ||
        values.length !== EMBEDDING_DIMENSIONS ||
        values.some((v) => typeof v !== "number" || !Number.isFinite(v))
      ) {
        const err = new Error("Gemini returned an invalid embedding.");
        err.statusCode = 502;
        throw err;
      }

      return values;
    } catch (error) {
      lastError = error;
      const upstreamStatus = extractUpstreamStatus(error);
      if ((upstreamStatus === 429 || upstreamStatus === 503) && attempt === 0) {
        await sleep(600);
        continue;
      }

      const wrapped = new Error(
        upstreamStatus === 429
          ? "Embedding rate limit reached. Please wait a moment and try again."
          : error?.message || "Failed to generate text embedding.",
      );
      wrapped.upstreamStatus = upstreamStatus;
      wrapped.statusCode =
        error?.statusCode ||
        (upstreamStatus === 429
          ? 429
          : upstreamStatus && upstreamStatus >= 500
            ? 503
            : 502);
      wrapped.cause = error;
      throw wrapped;
    }
  }

  throw lastError;
}