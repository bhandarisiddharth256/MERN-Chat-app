import mongoose from "mongoose";
import Message from "../models/Message.js";
import Chat from "../models/Chat.js";
import ChatUser from "../models/ChatUser.js";
import { isChatMember } from "../utils/chatAccess.js";
import { embedMessageInBackground } from "../semantic-search/semanticService.js";

/**
 * @desc    Send a message
 * @route   POST /api/messages
 * @access  Private
 */
export const sendMessage = async (req, res) => {
  const { content, chatId, image, replyTo, clientMessageId } = req.body;

  if (!chatId || (!content && !image)) {
    return res.status(400).json({ message: "Message must have text or image" });
  }

  if (
    clientMessageId !== undefined &&
    (typeof clientMessageId !== "string" ||
      !clientMessageId.trim() ||
      clientMessageId.length > 100)
  ) {
    return res.status(400).json({ message: "Invalid clientMessageId" });
  }

  try {
    if (!(await isChatMember(chatId, req.user._id))) {
      return res.status(403).json({ message: "You are not a member of this chat" });
    }

    if (clientMessageId) {
      const existingMessage = await Message.findOne({
        sender: req.user._id,
        clientMessageId: clientMessageId.trim(),
      });

      if (existingMessage) {
        if (existingMessage.chat.toString() !== chatId.toString()) {
          return res.status(409).json({
            message: "clientMessageId has already been used for another chat",
          });
        }

        const existingResponse = await existingMessage
          .populate("sender", "name email avatar")
          .then((doc) => doc.populate("chat"))
          .then((doc) => doc.populate("replyTo", "content image sender isDeleted"));

        return res.status(200).json(existingResponse);
      }
    }

    if (replyTo) {
      const repliedMessage = await Message.findOne({ _id: replyTo, chat: chatId });
      if (!repliedMessage) {
        return res.status(400).json({ message: "Invalid reply target" });
      }
    }

    let message;
    try {
      message = await Message.create({
        sender: req.user._id,
        content: content || "",
        image: image || "",
        chat: chatId,
        seenBy: [],
        replyTo: replyTo || null,
        ...(clientMessageId ? { clientMessageId: clientMessageId.trim() } : {}),
      });
    } catch (createError) {
      // Two retries can race before either request sees the other's insert.
      if (createError.code !== 11000 || !clientMessageId) throw createError;

      const existingMessage = await Message.findOne({
        sender: req.user._id,
        clientMessageId: clientMessageId.trim(),
      });
      if (!existingMessage || existingMessage.chat.toString() !== chatId.toString()) {
        return res.status(409).json({ message: "Message idempotency conflict" });
      }

      const existingResponse = await existingMessage
        .populate("sender", "name email avatar")
        .then((doc) => doc.populate("chat"))
        .then((doc) => doc.populate("replyTo", "content image sender isDeleted"));
      return res.status(200).json(existingResponse);
    }

    message = await message.populate("sender", "name email avatar");
    message = await message.populate("chat");
    message = await message.populate("replyTo", "content image sender isDeleted");

    // The database write is the durable acceptance point. Secondary updates
    // and live notifications must not make the sender retry a stored message.
    const sideEffects = await Promise.allSettled([
      Chat.findByIdAndUpdate(chatId, { lastMessage: message._id }),
      ChatUser.updateMany(
        { chat: chatId, user: { $ne: req.user._id } },
        { $inc: { unreadCount: 1 } },
      ),
      ChatUser.findOneAndUpdate(
        { chat: chatId, user: req.user._id },
        { unreadCount: 0, lastSeenAt: new Date() },
      ),
      Chat.findById(chatId).select("users"),
    ]);

    sideEffects.forEach((result) => {
      if (result.status === "rejected") {
        console.error("Post-message side effect failed:", result.reason);
      }
    });

    // Emit from the server, not from a second client-originated socket event.
    // This guarantees retries do not broadcast the same message again.
    const recipientChat =
      sideEffects[3].status === "fulfilled" ? sideEffects[3].value : null;
    if (req.io && recipientChat) {
      const persistedMessage = message.toObject();
      recipientChat.users.forEach((memberId) => {
        if (memberId.toString() !== req.user._id.toString()) {
          req.io.to(memberId.toString()).emit("message received", persistedMessage);
        }
      });
    }

    res.status(201).json(message);

    // Best-effort embedding remains asynchronous; message persistence is not blocked.
    embedMessageInBackground(message._id, content || (image ? "[image]" : ""));
  } catch (error) {
    console.error("Send message error:", error);
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * @desc    Fetch all messages for a chat
 * @route   GET /api/messages/:chatId
 * @access  Private
 */
export const fetchMessages = async (req, res) => {
  try {
    const { chatId } = req.params;

    if (!(await isChatMember(chatId, req.user._id))) {
      return res.status(404).json({ message: "Chat not found" });
    }

    let messageFilter = { chat: chatId };
    const afterId = req.query.after;

    if (afterId) {
      if (!mongoose.isValidObjectId(afterId)) {
        return res.status(400).json({ message: "Invalid message cursor" });
      }

      const cursorMessage = await Message.findOne({
        _id: afterId,
        chat: chatId,
      }).select("_id createdAt");

      if (!cursorMessage) {
        return res.status(400).json({ message: "Message cursor not found in this chat" });
      }

      messageFilter = {
        chat: chatId,
        $or: [
          { createdAt: { $gt: cursorMessage.createdAt } },
          {
            createdAt: cursorMessage.createdAt,
            _id: { $gt: cursorMessage._id },
          },
        ],
      };
    }

    const messages = await Message.find(messageFilter)
      .populate("sender", "name email avatar")
      .populate("chat")
      .sort({ createdAt: 1, _id: 1 });

    const formattedMessages = messages.map((msg) => {
      if (msg.isDeleted) {
        return {
          ...msg._doc,
          content: "This message was deleted",
          image: null,
        };
      }
      return msg;
    });

    res.json(formattedMessages);
  } catch (error) {
    console.error("Fetch messages error:", error);
    res.status(500).json({ message: "Server error" });
  }
};

export const markMessagesSeen = async (req, res) => {
  const { chatId } = req.params;
  const userId = req.user._id;

  try {
    if (!(await isChatMember(chatId, userId))) {
      return res.status(404).json({ message: "Chat not found" });
    }

    await Message.updateMany(
      {
        chat: chatId,
        sender: { $ne: userId },
        seenBy: { $ne: userId },
      },
      { $addToSet: { seenBy: userId } },
    );

    await ChatUser.findOneAndUpdate(
      { chat: chatId, user: userId },
      { unreadCount: 0, lastSeenAt: new Date() },
    );

    res.json({ success: true });
  } catch (error) {
    console.error("Mark messages seen error:", error);
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * @desc    Delete a message (for everyone)
 * @route   PUT /api/messages/delete
 * @access  Private
 */
export const deleteMessage = async (req, res) => {
  const { messageId } = req.body;
  const userId = req.user._id;

  if (!messageId) {
    return res.status(400).json({ message: "Message ID required" });
  }

  try {
    const message = await Message.findById(messageId);
    if (!message) return res.status(404).json({ message: "Message not found" });

    if (!(await isChatMember(message.chat, userId))) {
      return res.status(404).json({ message: "Message not found" });
    }

    if (message.sender.toString() !== userId.toString()) {
      return res.status(403).json({ message: "Not allowed" });
    }

    message.isDeleted = true;
    message.deletedAt = new Date();
    message.deletedBy = userId;
    message.content = "";
    message.image = "";
    await message.save();

    if (req.io) {
      req.io.to(message.chat.toString()).emit("message deleted", {
        messageId: message._id,
        isDeleted: true,
        content: "This message was deleted",
      });
    }

    res.status(200).json({ message: "Message deleted successfully" });
  } catch (error) {
    console.error("Delete message error:", error);
    res.status(500).json({ message: "Server error" });
  }
};

export const reportMessage = async (req, res) => {
  const { messageId, reason } = req.body;
  const userId = req.user._id;

  if (!messageId || !reason) {
    return res.status(400).json({ message: "MessageId and reason required" });
  }

  try {
    const message = await Message.findById(messageId);
    if (!message) return res.status(404).json({ message: "Message not found" });

    if (!(await isChatMember(message.chat, userId))) {
      return res.status(404).json({ message: "Message not found" });
    }

    if (message.sender.toString() === userId.toString()) {
      return res.status(400).json({ message: "You cannot report your own message" });
    }

    const alreadyReported = message.reports.find(
      (report) => report.reportedBy.toString() === userId.toString(),
    );
    if (alreadyReported) {
      return res.status(400).json({ message: "Already reported" });
    }

    message.reports.push({ reportedBy: userId, reason });
    await message.save();

    res.status(200).json({ message: "Message reported successfully" });
  } catch (error) {
    console.error("Report message error:", error);
    res.status(500).json({ message: "Server error" });
  }
};

export const editMessage = async (req, res) => {
  const { messageId, newContent } = req.body;
  const userId = req.user._id;

  if (!messageId || !newContent) {
    return res.status(400).json({ message: "MessageId and newContent required" });
  }

  try {
    const message = await Message.findById(messageId);
    if (!message) return res.status(404).json({ message: "Message not found" });

    if (!(await isChatMember(message.chat, userId))) {
      return res.status(404).json({ message: "Message not found" });
    }

    if (message.sender.toString() !== userId.toString()) {
      return res.status(403).json({ message: "Not allowed" });
    }

    if (message.isDeleted) {
      return res.status(400).json({ message: "Cannot edit deleted message" });
    }

    const ageMs = Date.now() - new Date(message.createdAt).getTime();
    if (ageMs > 10 * 60 * 1000) {
      return res.status(400).json({ message: "Edit time expired" });
    }

    message.content = newContent;
    message.isEdited = true;
    message.editedAt = new Date();
    await message.save();

    if (req.io && message.chat) {
      req.io.to(message.chat.toString()).emit("message edited", {
        messageId: message._id,
        content: message.content,
        isEdited: true,
      });
    }

    res.status(200).json({ message: "Message updated", data: message });
  } catch (error) {
    console.error("Edit message error:", error);
    res.status(500).json({ message: "Server error" });
  }
};
