
import prisma from "../config/db.js";
import { generateEmbedding } from "./embedding.services.js";

export async function searchDocument(documentId, question, limit = 5) {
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

  const questionEmbedding = await generateEmbedding(question.trim());
  const vector = `[${questionEmbedding.join(",")}]`;
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 5));

  const results = await prisma.$queryRaw`
    SELECT
      dc.id,
      dc.content,
      dc."pageNumber",
      dc."chunkIndex",
      1 - (ce.embedding <=> ${vector}::vector) AS similarity
    FROM "ChunkEmbedding" ce
    JOIN "DocumentChunk" dc
      ON dc.id = ce."chunkId"
    WHERE dc."documentId" = ${documentId}
    ORDER BY ce.embedding <=> ${vector}::vector
    LIMIT ${safeLimit}
  `;

  return Array.isArray(results) ? results : [];
}
