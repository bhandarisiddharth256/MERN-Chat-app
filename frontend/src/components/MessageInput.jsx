import { useState, useRef } from "react";
import api from "../api/axios";
import { useChat } from "../context/ChatContext";
import { useAuth } from "../context/AuthContext";
import { socket } from "../socket/socket";

function MessageInput({
  messages,
  setMessages,
  replyMessage,
  setReplyMessage,
}) {
  const { selectedChat, setChats } = useChat();
  const { user } = useAuth();

  const [content, setContent] = useState("");
  const [images, setImages] = useState([]); // files
  const [previews, setPreviews] = useState([]); // urls
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [sendError, setSendError] = useState("");

  const pendingIdsRef = useRef(new Map());
  const uploadedImagesRef = useRef(new WeakMap());
  const fileRef = useRef(null);
  const typingTimeoutRef = useRef(null);

  /* =========================
     IMAGE SELECT (MULTIPLE)
     ========================= */
  const handleImageSelect = (e) => {
    const files = Array.from(e.target.files);
    if (!files.length) return;

    setImages((prev) => [...prev, ...files]);
    setPreviews((prev) => [
      ...prev,
      ...files.map((f) => URL.createObjectURL(f)),
    ]);

    e.target.value = null;
  };

  /* =========================
     REMOVE IMAGE
     ========================= */
  const removeImage = (index) => {
    setImages((prev) => prev.filter((_, i) => i !== index));
    setPreviews((prev) => prev.filter((_, i) => i !== index));
  };

  const createClientMessageId = () => {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  };

  const getPendingId = (key) => {
    if (!pendingIdsRef.current.has(key)) {
      pendingIdsRef.current.set(key, createClientMessageId());
    }
    return pendingIdsRef.current.get(key);
  };

  const postWithRetry = async (payload) => {
    const delays = [500, 1000, 2000];
    let lastError;

    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        return await api.post("/api/messages", payload);
      } catch (error) {
        lastError = error;
        const status = error.response?.status;
        const retryable = !error.response || status >= 500;
        if (!retryable || attempt === delays.length) throw error;

        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
    }

    throw lastError;
  };

  /* =========================
     SEND MESSAGE
     ========================= */
  const sendMessage = async () => {
    if (!selectedChat || uploading) return;
    if (!content.trim() && images.length === 0) return;

    const chatId = selectedChat._id;
    const replyToId = replyMessage?._id || null;

    try {
      socket.emit("stop typing", chatId);
      setUploading(true);
      setSendError("");

      const updateSidebar = (newMessage) => {
        setChats((prev) => {
          const existing = prev.find((c) => c._id === chatId);
          if (!existing) return prev;

          return [
            { ...existing, lastMessage: newMessage },
            ...prev.filter((c) => c._id !== chatId),
          ];
        });
      };

      const addConfirmedMessage = (message) => {
        setMessages((prev) =>
          prev.some((item) => item._id === message._id)
            ? prev
            : [...prev, message],
        );
        updateSidebar(message);
        // Socket.IO is a notification channel; the HTTP response is the
        // durable server acknowledgement that the message was stored.
        socket.emit("new message", message);
      };

      for (let i = 0; i < images.length; i += 1) {
        const file = images[i];
        let imageUrl = uploadedImagesRef.current.get(file);

        if (!imageUrl) {
          const formData = new FormData();
          formData.append("image", file);

          const uploadRes = await api.post("/api/upload/image", formData, {
            headers: { "Content-Type": "multipart/form-data" },
            onUploadProgress: (event) => {
              if (!event.total) return;
              const percent = Math.round(
                ((i + event.loaded / event.total) / images.length) * 100,
              );
              setProgress(percent);
            },
          });

          imageUrl = uploadRes.data.imageUrl;
          uploadedImagesRef.current.set(file, imageUrl);
        }

        const idempotencyKey = `image:${chatId}:${replyToId || "none"}:${file.name}:${file.size}:${file.lastModified}`;
        const res = await postWithRetry({
          content: "",
          image: imageUrl,
          chatId,
          replyTo: replyToId,
          clientMessageId: getPendingId(idempotencyKey),
        });

        addConfirmedMessage(res.data);
        pendingIdsRef.current.delete(idempotencyKey);
      }

      if (content.trim()) {
        const idempotencyKey = `text:${chatId}:${replyToId || "none"}:${content}`;
        const res = await postWithRetry({
          content,
          chatId,
          replyTo: replyToId,
          clientMessageId: getPendingId(idempotencyKey),
        });

        addConfirmedMessage(res.data);
        pendingIdsRef.current.delete(idempotencyKey);
      }

      setContent("");
      setImages([]);
      setPreviews([]);
      setProgress(0);
      setReplyMessage(null);
      setSendError("");
    } catch (err) {
      const message =
        err.response?.data?.message ||
        "Message could not be confirmed. Your draft is kept—press Send to retry safely.";
      setSendError(message);
      console.error("Send message error:", err);
    } finally {
      setUploading(false);
    }
  };

  /* =========================
     TYPING
     ========================= */
  const handleTyping = (e) => {
    setContent(e.target.value);

    if (!selectedChat) return;
    socket.emit("typing", selectedChat._id, user.name);

    clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      socket.emit("stop typing", selectedChat._id);
    }, 1500);
  };

  return (
    <div className="border-t border-gray-700 p-3">
      {/* 🔥 IMAGE PREVIEW STRIP */}
      {previews.length > 0 && (
        <div className="flex gap-2 mb-2 overflow-x-auto">
          {previews.map((src, i) => (
            <div key={i} className="relative">
              <img
                src={src}
                alt="preview"
                className="w-24 h-24 object-cover rounded"
              />
              <button
                onClick={() => removeImage(i)}
                className="absolute top-1 right-1 bg-red-600 text-white text-xs rounded-full w-5 h-5"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 🔥 UPLOAD PROGRESS */}
      {uploading && (
        <div className="w-full h-1 bg-gray-600 rounded mb-2">
          <div
            className="h-full bg-blue-500 rounded"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {sendError && (
        <p role="alert" className="text-xs text-red-400 mb-2">
          {sendError}
        </p>
      )}

      {/* {replyMessage && (
        <div className="bg-gray-800 p-2 mb-2 rounded border-l-4 border-green-400 flex justify-between">
          <div>
            <p className="text-xs text-gray-400">
              Replying to {replyMessage.sender?.name}
            </p>
            <p className="text-sm truncate">
              {replyMessage.content || "📷 Image"}
            </p>
          </div>

          <button
            onClick={() => setReplyMessage(null)}
            className="text-red-400"
          >
            ✕
          </button>
        </div>
      )} */}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => fileRef.current.click()}
          className="text-xl text-gray-400 hover:text-white"
        >
          📷
        </button>

        <input
          ref={fileRef}
          type="file"
          hidden
          multiple
          accept="image/*"
          onChange={handleImageSelect}
        />

        <input
          value={content}
          onChange={handleTyping}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              sendMessage();
            }
          }}
          placeholder="Type a message..."
          className="flex-1 px-4 py-2 rounded bg-gray-700"
        />

        <button
          onClick={sendMessage}
          disabled={uploading}
          className="px-4 py-2 rounded bg-blue-600 disabled:opacity-50"
        >
          Send
        </button>
      </div>
    </div>
  );
}

export default MessageInput;
