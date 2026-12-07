import mongoose from "mongoose";
import Chat from "../models/Chat.js";

// Centralized membership check for routes and realtime event handlers.
export const isChatMember = async (chatId, userId) => {
  if (!mongoose.isValidObjectId(chatId)) return false;
  return Boolean(await Chat.exists({ _id: chatId, users: userId }));
};
