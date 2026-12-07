import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import Chat from "../models/Chat.js";
import { isChatMember } from "./chatAccess.js";

test("isChatMember rejects malformed chat IDs without querying MongoDB", async () => {
  const originalExists = Chat.exists;
  let wasQueried = false;

  Chat.exists = async () => {
    wasQueried = true;
    return true;
  };

  try {
    assert.equal(await isChatMember("not-a-valid-object-id", new mongoose.Types.ObjectId()), false);
    assert.equal(wasQueried, false);
  } finally {
    Chat.exists = originalExists;
  }
});

test("isChatMember queries for the authenticated user in the requested chat", async () => {
  const originalExists = Chat.exists;
  const chatId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  let receivedQuery;

  Chat.exists = async (query) => {
    receivedQuery = query;
    return { _id: chatId };
  };

  try {
    assert.equal(await isChatMember(chatId.toString(), userId), true);
    assert.deepEqual(receivedQuery, { _id: chatId.toString(), users: userId });
  } finally {
    Chat.exists = originalExists;
  }
});

test("isChatMember returns false when the user is not in the chat", async () => {
  const originalExists = Chat.exists;
  Chat.exists = async () => null;

  try {
    assert.equal(
      await isChatMember(new mongoose.Types.ObjectId().toString(), new mongoose.Types.ObjectId()),
      false,
    );
  } finally {
    Chat.exists = originalExists;
  }
});
