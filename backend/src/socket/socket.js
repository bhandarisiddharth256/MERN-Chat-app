import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import User from "../models/User.js";
import Chat from "../models/Chat.js";
import ChatUser from "../models/ChatUser.js";
import Message from "../models/Message.js";

const allowedOrigins = [
  "http://localhost:5173",
  "https://mern-chat-app-iota-seven.vercel.app",
];

const getId = (value) => {
  if (!value) return null;
  return value._id ? value._id.toString() : value.toString();
};

const setupSocket = (server) => {
  const io = new Server(server, {
    pingTimeout: 60000,
    cors: {
      origin: allowedOrigins,
      methods: ["GET", "POST"],
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error("Authentication required"));

      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.id).select("_id");
      if (!user) return next(new Error("User not found"));

      socket.data.userId = user._id.toString();
      next();
    } catch {
      next(new Error("Invalid or expired authentication token"));
    }
  });

  const isMember = async (chatId, userId) => {
    if (!mongoose.isValidObjectId(chatId)) return false;
    return Boolean(await Chat.exists({ _id: chatId, users: userId }));
  };

  const getCurrentChat = async (chatId) =>
    Chat.findById(chatId)
      .populate("users", "name email avatar")
      .populate("groupAdmin", "name email avatar")
      .populate("lastMessage");

  io.on("connection", async (socket) => {
    const userId = socket.data.userId;
    socket.join(userId);

    try {
      if (mongoose.connection.readyState === 1) {
        await User.findByIdAndUpdate(userId, { isOnline: true });
        const activeSockets = await io.in(userId).allSockets();
        if (activeSockets.size === 1) io.emit("user online", userId);
      }
    } catch (error) {
      console.error("Socket presence connect error:", error.message);
    }

    // Identity comes only from the verified handshake token.
    socket.on("setup", () => socket.emit("connected"));

    socket.on("join chat", async (chatId) => {
      try {
        if (!(await isMember(chatId, userId))) {
          socket.emit("chat access denied", { chatId });
          return;
        }
        socket.join(chatId);
      } catch (error) {
        console.error("Join chat error:", error.message);
      }
    });

    socket.on("leave chat", (chatId) => {
      if (typeof chatId === "string") socket.leave(chatId);
    });

    socket.on("new message", async (payload) => {
      try {
        const messageId = getId(payload);
        if (!messageId || !mongoose.isValidObjectId(messageId)) return;

        // Never relay client-authored message data. Re-read the persisted message
        // and verify that the authenticated sender owns it and belongs to its chat.
        const message = await Message.findOne({
          _id: messageId,
          sender: userId,
        })
          .populate("sender", "name email avatar")
          .populate("chat");

        if (!message || !(await isMember(message.chat._id, userId))) return;

        const chat = await Chat.findById(message.chat._id).select("users");
        if (!chat) return;

        const safeMessage = message.toObject();
        chat.users.forEach((memberId) => {
          const recipientId = getId(memberId);
          if (recipientId !== userId) {
            socket.to(recipientId).emit("message received", safeMessage);
          }
        });
      } catch (error) {
        console.error("New message socket event error:", error.message);
      }
    });

    socket.on("chat seen", async (chatId) => {
      try {
        if (mongoose.connection.readyState !== 1) return;
        if (!(await isMember(chatId, userId))) return;

        await ChatUser.findOneAndUpdate(
          { chat: chatId, user: userId },
          { unreadCount: 0, lastSeenAt: new Date() },
        );
      } catch (error) {
        console.error("Chat seen error:", error.message);
      }
    });

    socket.on("group rename", async (payload) => {
      try {
        const chatId = getId(payload?._id || payload?.chatId);
        if (!chatId || !(await isMember(chatId, userId))) return;

        const chat = await Chat.findById(chatId);
        if (!chat || !chat.isGroupChat || getId(chat.groupAdmin) !== userId) return;

        const currentChat = await getCurrentChat(chatId);
        socket.to(chatId).emit("group renamed", currentChat);
      } catch (error) {
        console.error("Group rename socket error:", error.message);
      }
    });

    socket.on("group updated", async (payload) => {
      try {
        const chatId = getId(payload?._id || payload?.chatId);
        if (!chatId || !(await isMember(chatId, userId))) return;

        const currentChat = await getCurrentChat(chatId);
        if (currentChat) socket.to(chatId).emit("group updated", currentChat);
      } catch (error) {
        console.error("Group update socket error:", error.message);
      }
    });

    socket.on("group left", async ({ chatId } = {}) => {
      try {
        if (!mongoose.isValidObjectId(chatId)) return;
        // The sender has already left, so only broadcast the current persisted
        // group state to the remaining members.
        const currentChat = await getCurrentChat(chatId);
        if (currentChat) socket.to(chatId).emit("group updated", currentChat);
      } catch (error) {
        console.error("Group leave socket error:", error.message);
      }
    });

    socket.on("typing", async (chatId, userName) => {
      try {
        if (await isMember(chatId, userId)) {
          socket.to(chatId).emit("typing", userName);
        }
      } catch (error) {
        console.error("Typing socket error:", error.message);
      }
    });

    socket.on("stop typing", async (chatId) => {
      try {
        if (await isMember(chatId, userId)) {
          socket.to(chatId).emit("stop typing");
        }
      } catch (error) {
        console.error("Stop typing socket error:", error.message);
      }
    });

    socket.on("disconnect", async () => {
      try {
        const activeSockets = await io.in(userId).allSockets();
        if (activeSockets.size !== 0) return;

        await User.findByIdAndUpdate(userId, {
          isOnline: false,
          lastSeen: new Date(),
        });
        io.emit("user offline", userId);
      } catch (error) {
        console.error("Socket presence disconnect error:", error.message);
      }
    });
  });

  return io;
};

export default setupSocket;
