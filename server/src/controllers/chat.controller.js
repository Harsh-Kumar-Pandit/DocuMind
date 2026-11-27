import { chatWithDocument } from "../services/chat.service.js";
import prisma from "../config/db.js";

export async function chatWithDocumentController(req, res) {
  const { id } = req.params;
  try {
    const document = await prisma.document.findFirst({
      where: { id, ownerId: req.user.id },
      select: { id: true, status: true },
    });
    if (!document) return res.status(404).json({ message: "Document not found." });
    if (document.status !== "COMPLETED") {
      return res.status(400).json({
        message: "Document is not ready for chat yet. Please finish processing it first.",
      });
    }

    const { question } = req.body || {};

    if (typeof question !== "string" || !question.trim()) {
      return res.status(400).json({
        message: "Question is required.",
      });
    }

    const result = await chatWithDocument(id, question.trim());

    return res.status(200).json(result);
  } catch (error) {
    const upstreamStatus = error?.upstreamStatus ?? error?.status ?? null;
    const statusCode =
      Number(error?.statusCode) >= 400 && Number(error?.statusCode) < 600
        ? Number(error.statusCode)
        : upstreamStatus === 429
          ? 429
          : 500;

    console.error("Chat request failed:", {
      documentId: id,
      statusCode,
      upstreamStatus,
      prismaCode: error?.code ?? null,
      message: error?.message,
      stack: error?.stack,
    });

    return res.status(statusCode).json({
      message:
        statusCode === 400 || statusCode === 404 || statusCode === 429
          ? error.message
          : "Could not answer the question.",
    });
  }
}
