import mongoose from "mongoose";

const messageSchema = mongoose.Schema(
  {
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    // Stable client-generated key used to make retried sends idempotent.
    clientMessageId: {
      type: String,
      trim: true,
      maxlength: 100,
    },

    content: {
      type: String,
      trim: true,
      default: "",
    },

    image: {
      type: String,
    },

    seenBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],

    chat: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Chat",
      required: true,
    },

    embedding: {
      type: [Number],
      default: undefined,
    },

    // ✅ DELETE FEATURE
    isDeleted: {
      type: Boolean,
      default: false,
    },

    deletedAt: {
      type: Date,
    },

    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },

    isEdited: { type: Boolean, default: false },
    editedAt: Date,

    replyTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Message",
    },

    // ✅ REPORT FEATURE
    reports: [
      {
        reportedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
        reason: {
          type: String,
          enum: ["spam", "abuse", "harassment", "other"],
        },
        createdAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
  },
  {
    timestamps: true,
  },
);

// A retry from the same sender must resolve to the original message.
messageSchema.index(
  { sender: 1, clientMessageId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientMessageId: { $type: "string" } },
  },
);

const Message = mongoose.model("Message", messageSchema);
export default Message;
