import prisma from "../config/db.js";
import { chatWithDocument } from "../services/chat.service.js";

export async function createConversation(req, res) {
  try {
    const { id: documentId } = req.params;

    const document = await prisma.document.findFirst({
      where: { id: documentId, ownerId: req.user.id },
      select: { id: true },
    });

    if (!document) {
      return res.status(404).json({
        message: "Document not found.",
      });
    }

    const conversation = await prisma.conversation.create({
      data: {
        documentId,
        title: "New Chat",
      },
    });

    return res.status(201).json({ conversation });
  } catch (error) {
    console.error("Create conversation failed:", error.message);
    return res.status(500).json({
      message: "Could not create conversation.",
    });
  }
}

export async function listConversations(req, res) {
  try {
    const { id: documentId } = req.params;

    const document = await prisma.document.findFirst({
      where: { id: documentId, ownerId: req.user.id },
      select: { id: true },
    });

    if (!document) {
      return res.status(404).json({
        message: "Document not found.",
      });
    }

    const conversations = await prisma.conversation.findMany({
      where: { documentId, document: { ownerId: req.user.id } },
      orderBy: { updatedAt: "desc" },
      include: {
        _count: {
          select: { messages: true },
        },
      },
    });

    return res.status(200).json({ conversations });
  } catch (error) {
    console.error("List conversations failed:", error.message);
    return res.status(500).json({
      message: "Could not load conversations.",
    });
  }
}

export async function getConversationMessages(req, res) {
  try {
    const { conversationId } = req.params;
    const { documentId } = req.query;

    const conversation = await prisma.conversation.findFirst({
      where: {
        id: conversationId,
        document: { ownerId: req.user.id },
      },
      select: { id: true, documentId: true },
    });

    if (!conversation) {
      return res.status(404).json({
        message: "Conversation not found.",
      });
    }

    if (documentId && conversation.documentId !== documentId) {
      return res.status(400).json({
        message: "Conversation does not belong to the specified document.",
      });
    }

    const messages = await prisma.chatMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
    });

    return res.status(200).json({
      conversationId,
      documentId: conversation.documentId,
      messages,
    });
  } catch (error) {
    console.error("Load messages failed:", error.message);
    return res.status(500).json({
      message: "Could not load messages.",
    });
  }
}

export async function deleteConversation(req, res) {
  try {
    const { conversationId } = req.params;
    const { documentId } = req.query;

    const conversation = await prisma.conversation.findFirst({
      where: {
        id: conversationId,
        document: { ownerId: req.user.id },
      },
      select: { id: true, documentId: true },
    });

    if (!conversation) {
      return res.status(404).json({
        message: "Conversation not found.",
      });
    }

    if (documentId && conversation.documentId !== documentId) {
      return res.status(400).json({
        message: "Conversation does not belong to the specified document.",
      });
    }

    await prisma.conversation.delete({
      where: { id: conversationId },
    });

    return res.status(200).json({
      message: "Conversation deleted.",
    });
  } catch (error) {
    console.error("Delete conversation failed:", error.message);
    return res.status(500).json({
      message: "Could not delete conversation.",
    });
  }
}

export async function deleteAllConversations(req, res) {
  try {
    const result = await prisma.conversation.deleteMany({
      where: { document: { ownerId: req.user.id } },
    });
    return res.status(200).json({ deleted: result.count });
  } catch (error) {
    console.error("Delete all conversations failed:", error.message);
    return res.status(500).json({ message: "Could not clear chat history." });
  }
}


function isMissingConversationParam(value) {
  return (
    !value ||
    value === "undefined" ||
    value === "null" ||
    !String(value).trim()
  );
}

export async function sendConversationMessage(req, res) {
  let resolvedDocumentId = req.body?.documentId || null;
  let resolvedConversationId = req.params?.conversationId || null;

  try {
    const { conversationId } = req.params;
    const { question, documentId, responseLength } = req.body || {};

    if (typeof question !== "string" || !question.trim()) {
      return res.status(400).json({
        message: "Question is required.",
      });
    }

    let conversation = null;

    if (isMissingConversationParam(conversationId)) {
      if (!documentId || typeof documentId !== "string") {
        return res.status(400).json({
          message: "Conversation ID or document ID is required.",
        });
      }

      const document = await prisma.document.findFirst({
        where: { id: documentId, ownerId: req.user.id },
        select: { id: true, status: true },
      });

      if (!document) {
        return res.status(404).json({
          message: "Document not found.",
        });
      }

      if (document.status !== "COMPLETED") {
        return res.status(400).json({
          message: "Document is not ready for chat yet. Please finish processing it first.",
        });
      }

      conversation =
        (await prisma.conversation.findFirst({
          where: { documentId: document.id, document: { ownerId: req.user.id } },
          orderBy: { updatedAt: "desc" },
          select: {
            id: true,
            documentId: true,
            document: { select: { ownerId: true, status: true } },
          },
        })) ||
        (await prisma.conversation.create({
          data: {
            documentId: document.id,
            title: "New Chat",
          },
          select: {
            id: true,
            documentId: true,
            document: { select: { ownerId: true, status: true } },
          },
        }));
    } else {
      conversation = await prisma.conversation.findFirst({
        where: {
          id: conversationId,
          document: { ownerId: req.user.id },
        },
        select: {
          id: true,
          documentId: true,
          document: { select: { ownerId: true, status: true } },
        },
      });
    }

    if (!conversation) {
      return res.status(404).json({
        message: "Conversation not found.",
      });
    }

    resolvedConversationId = conversation.id;
    resolvedDocumentId = conversation.documentId;

    if (documentId && conversation.documentId !== documentId) {
      return res.status(400).json({
        message: "Conversation does not belong to the specified document.",
      });
    }

    if (conversation.document?.status !== "COMPLETED") {
      return res.status(400).json({
        message: "Document is not ready for chat yet. Please finish processing it first.",
      });
    }

    const cleanQuestion = question.trim();

    // Generate the answer using the existing RAG service.
    const result = await chatWithDocument(
      conversation.documentId,
      cleanQuestion,
      responseLength
    );

    const safeAnswer =
      typeof result?.answer === "string" && result.answer.trim()
        ? result.answer.trim()
        : "No answer could be generated for this document.";
    const safeSources = Array.isArray(result?.sources) ? result.sources : [];

    // Save the question and answer together.
    const response = await prisma.$transaction(async (tx) => {
      const userMessage = await tx.chatMessage.create({
        data: {
          conversationId: conversation.id,
          role: "USER",
          content: cleanQuestion,
        },
      });

      const assistantMessage = await tx.chatMessage.create({
        data: {
          conversationId: conversation.id,
          role: "ASSISTANT",
          content: safeAnswer,
          sources: safeSources,
        },
      });

      // Use the first question as the conversation title.
      const existingUserMessages = await tx.chatMessage.count({
        where: {
          conversationId: conversation.id,
          role: "USER",
        },
      });

      const title =
        existingUserMessages === 1
          ? cleanQuestion.slice(0, 80)
          : undefined;

      await tx.conversation.update({
        where: { id: conversation.id },
        data: {
          updatedAt: new Date(),
          ...(title ? { title } : {}),
        },
      });

      return { userMessage, assistantMessage };
    });

    return res.status(200).json({
      conversationId: conversation.id,
      userMessage: response.userMessage,
      assistantMessage: response.assistantMessage,
      provider: result.provider,
      usage: result.usage,
    });
  } catch (error) {
    const upstreamStatus = error?.upstreamStatus ?? error?.status ?? null;
    const statusCode =
      Number(error?.statusCode) >= 400 && Number(error?.statusCode) < 600
        ? Number(error.statusCode)
        : upstreamStatus === 429
          ? 429
          : 500;

    console.error("Send conversation message failed:", {
      documentId: resolvedDocumentId,
      conversationId: resolvedConversationId,
      statusCode,
      upstreamStatus,
      prismaCode: error?.code ?? null,
      message: error?.message,
      stack: error?.stack,
    });

    const clientMessage =
      statusCode === 400 || statusCode === 404 || statusCode === 429
        ? error.message
        : statusCode >= 502 && statusCode <= 504
          ? error.message || "AI service is temporarily unavailable. Please try again."
          : "Could not process the message.";

    return res.status(statusCode).json({
      message: clientMessage,
    });
  }
}
