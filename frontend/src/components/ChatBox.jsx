import { useEffect, useRef, useState } from "react";
import { useChat } from "../context/ChatContext";
import { useAuth } from "../context/AuthContext";
import api from "../api/axios";
import MessageInput from "./MessageInput";
import { socket } from "../socket/socket";
import GroupRenameModal from "./GroupRenameModal";
import GroupInfoModal from "./GroupInfoModal";
import ImageViewer from "./ImageViewer";
import { languages } from "../constants/languages";
import LanguageDropdown from "./LanguageDropdown";

function ChatBox() {
  const {
    chats,
    setChats,
    selectedChat,
    setSelectedChat,
    onlineUsers,
    setOnlineUsers,
  } = useChat();

  const { user } = useAuth();

  const [messages, setMessages] = useState([]);
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [showGroupInfo, setShowGroupInfo] = useState(false);
  const [typingUser, setTypingUser] = useState("");
  const [viewerImage, setViewerImage] = useState(null);

  const [replyMessage, setReplyMessage] = useState(null);

  const [selectedMessage, setSelectedMessage] = useState(null);
  const [menuPosition, setMenuPosition] = useState({ x: 0, y: 0 });

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);

  const [editingMessageId, setEditingMessageId] = useState(null);
  const [editText, setEditText] = useState("");
  const [translatedMessages, setTranslatedMessages] = useState({});
  const [targetLang, setTargetLang] = useState("es");
  const [showTranslateUI, setShowTranslateUI] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchThreshold, setSearchThreshold] = useState(0.6);
  const [highlightedMessageId, setHighlightedMessageId] = useState(null);

  const bottomRef = useRef(null);
  const messagesRef = useRef([]);
  const translateRef = useRef(null);
  const searchTimeoutRef = useRef(null);
  const highlightTimeoutRef = useRef(null);
  const isSemanticSearchEnabled =
    import.meta.env.VITE_SEMANTIC_SEARCH_ENABLED !== "false";

  useEffect(() => {
    if (!selectedChat?._id) return;

    const currentChatId = selectedChat._id;
    messagesRef.current = [];
    setMessages([]);

    // Reset reply and edit states when chat changes
    setReplyMessage(null);
    setEditingMessageId(null);
    setEditText("");

    let active = true;

    const fetchMessages = async () => {
      try {
        const latestMessageId = messagesRef.current.at(-1)?._id;
        const cursor = latestMessageId ? `?after=${latestMessageId}` : "";
        const res = await api.get(`/api/messages/${currentChatId}${cursor}`);
        if (!active) return;

        if (res.data.length) {
          // Merge rather than replace: a live message can arrive while the
          // initial history request is still in flight.
          setMessages((prev) => {
            const merged = new Map(prev.map((message) => [message._id, message]));
            res.data.forEach((message) => merged.set(message._id, message));
            const recovered = [...merged.values()].sort(
              (a, b) =>
                new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
                a._id.localeCompare(b._id),
            );
            messagesRef.current = recovered;
            return recovered;
          });
        }

        if (socket.connected) socket.emit("join chat", currentChatId);
      } catch (err) {
        console.error("Error fetching messages:", err);
      }
    };

    // Initial history load and reconnect sync: the database is the source
    // of truth, so missed Socket.IO notifications are recovered here.
    fetchMessages();
    socket.on("connect", fetchMessages);

    return () => {
      active = false;
      socket.off("connect", fetchMessages);
      socket.emit("leave chat", currentChatId);
    };
  }, [selectedChat?._id]);

  /* ================= SEMANTIC SEARCH ================= */
  useEffect(() => {
    if (!isSemanticSearchEnabled || !selectedChat?._id) {
      setSearchResults([]);
      setSearchError("");
      return;
    }

    if (!searchQuery.trim()) {
      setSearchResults([]);
      setSearchError("");
      clearTimeout(searchTimeoutRef.current);
      return;
    }

    clearTimeout(searchTimeoutRef.current);
    searchTimeoutRef.current = setTimeout(async () => {
      setSearchLoading(true);
      try {
        const res = await api.post("/api/semantic/search", {
          query: searchQuery,
          chatId: selectedChat._id,
          limit: 8,
          minScore: searchThreshold,
        });
        setSearchResults(res.data.results || []);
        setSearchError("");
      } catch (err) {
        setSearchResults([]);
        const message =
          err.response?.data?.message || err.message || "Search failed";
        setSearchError(message);
        console.error("Semantic search request failed:", message, err);
      } finally {
        setSearchLoading(false);
      }
    }, 400);

    return () => clearTimeout(searchTimeoutRef.current);
  }, [searchQuery, selectedChat?._id, isSemanticSearchEnabled, searchThreshold]);

  useEffect(() => {
    return () => clearTimeout(highlightTimeoutRef.current);
  }, []);

  /* ================= SOCKET EVENT LISTENERS ================= */
  useEffect(() => {
    const handleMessageReceived = (newMessage) => {
      const chatOfMessage = newMessage.chat;
      const chatId = chatOfMessage._id || chatOfMessage;

      // 1. Update active chat messages list
      if (selectedChat?._id === chatId) {
        setMessages((prev) => {
          if (prev.some((m) => m._id === newMessage._id)) return prev;
          return [...prev, newMessage];
        });

        // Mark chat as read on server
        api.put(`/api/chats/${chatId}/read`).catch((err) => {
          console.error("Failed to mark chat as read on message receive", err);
        });
      }

      // 2. Update sidebar chats list
      setChats((prevChats) => {
        const existingChatIndex = prevChats.findIndex((c) => c._id === chatId);

        if (existingChatIndex !== -1) {
          const existingChat = prevChats[existingChatIndex];
          const updatedChat = {
            ...existingChat,
            lastMessage: newMessage,
            unreadCount:
              selectedChat?._id === chatId
                ? 0
                : existingChat.unreadCount + 1,
          };

          const newChatsList = [...prevChats];
          newChatsList.splice(existingChatIndex, 1);
          return [updatedChat, ...newChatsList];
        } else {
          // If the chat doesn't exist in sidebar yet, fetch chat list
          api.get("/api/chats")
            .then((res) => setChats(res.data))
            .catch((err) => console.error("Error fetching chats on new message:", err));
          return prevChats;
        }
      });
    };

    const handleMessageDeleted = (data) => {
      console.log("🔥 RECEIVED DELETE EVENT:", data);

      // Update active messages list
      setMessages((prev) =>
        prev.map((msg) =>
          msg._id === data.messageId
            ? { ...msg, isDeleted: true, content: "This message was deleted", image: null }
            : msg,
        ),
      );

      // Update reply preview if deleted message is targeted for reply
      setReplyMessage((prev) =>
        prev?._id === data.messageId
          ? { ...prev, isDeleted: true, content: "This message was deleted", image: null }
          : prev
      );

      // Update sidebar chats list
      setChats((prevChats) =>
        prevChats.map((chat) =>
          chat.lastMessage?._id === data.messageId
            ? {
                ...chat,
                lastMessage: {
                  ...chat.lastMessage,
                  isDeleted: true,
                  content: "This message was deleted",
                  image: null,
                },
              }
            : chat,
        ),
      );
    };

    const handleMessageEdited = (data) => {
      console.log("🔥 RECEIVED EDIT EVENT:", data);

      // Update active messages list
      setMessages((prev) =>
        prev.map((msg) =>
          msg._id === data.messageId
            ? { ...msg, content: data.content, isEdited: true }
            : msg,
        ),
      );

      // Update reply preview if edited message is targeted for reply
      setReplyMessage((prev) =>
        prev?._id === data.messageId
          ? { ...prev, content: data.content, isEdited: true }
          : prev
      );

      // Update sidebar chats list
      setChats((prevChats) =>
        prevChats.map((chat) =>
          chat.lastMessage?._id === data.messageId
            ? {
                ...chat,
                lastMessage: {
                  ...chat.lastMessage,
                  content: data.content,
                  isEdited: true,
                },
              }
            : chat,
        ),
      );
    };

    const handleTyping = (userName) => {
      setTypingUser(userName);
    };

    const handleStopTyping = () => {
      setTypingUser("");
    };

    // Register all listeners
    socket.on("message received", handleMessageReceived);
    socket.on("message deleted", handleMessageDeleted);
    socket.on("message edited", handleMessageEdited);
    socket.on("typing", handleTyping);
    socket.on("stop typing", handleStopTyping);

    // Clean up all listeners on dependency change/unmount
    return () => {
      socket.off("message received", handleMessageReceived);
      socket.off("message deleted", handleMessageDeleted);
      socket.off("message edited", handleMessageEdited);
      socket.off("typing", handleTyping);
      socket.off("stop typing", handleStopTyping);
    };
  }, [selectedChat?._id, setChats]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  /* ================= SCROLL ================= */
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const scrollToMessage = (messageId) => {
    const target = document.getElementById(`message-${messageId}`);
    if (!target) return;

    target.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedMessageId(messageId);
    clearTimeout(highlightTimeoutRef.current);
    highlightTimeoutRef.current = setTimeout(() => {
      setHighlightedMessageId(null);
    }, 3000);
  };

  /* ================= CLOSE MENU ================= */
  useEffect(() => {
    const close = (e) => {
      // ❗ Ignore clicks inside translate UI
      if (translateRef.current && translateRef.current.contains(e.target)) {
        return;
      }

      setSelectedMessage(null);
      setShowTranslateUI(false);
    };

    if (selectedMessage) {
      window.addEventListener("click", close);
    }

    return () => window.removeEventListener("click", close);
  }, [selectedMessage]);

  // Validate that reply target belongs to current chat
  useEffect(() => {
    if (replyMessage) {
      const replyChatId = replyMessage.chat?._id || replyMessage.chat;
      if (replyChatId !== selectedChat?._id) {
        setReplyMessage(null);
      }
    }
  }, [selectedChat?._id, replyMessage]);

  /* ================= HANDLERS ================= */
  const handleMessageClick = (e, msg) => {
    if (msg.isDeleted) return;
    e.stopPropagation();
    setSelectedMessage(msg);
    setMenuPosition({ x: e.clientX, y: e.clientY });
  };

  const canEditMessage = (msg) => {
    const createdAt = new Date(msg.createdAt).getTime();
    const now = Date.now();

    return now - createdAt <= 10 * 60 * 1000; // 10 mins
  };

  // ✅ PASS MESSAGE DIRECTLY
  const handleDeleteClick = (msg) => {
    setSelectedMessage(msg);
    setShowDeleteModal(true);
  };

  const handleTranslate = async (msg) => {
    if (!msg?.content) return;

    try {
      const res = await api.post("/api/translate", {
        text: msg.content,
        targetLang: targetLang,
      });

      console.log("🔥 API RESPONSE:", "how are you");

      setTranslatedMessages((prev) => ({
        ...prev,
        [msg._id]: res.data.translatedText,
      }));

      setSelectedMessage(null);

      // ✅ HIDE UI after success
      setShowTranslateUI(false);
    } catch (err) {
      console.error("Translation error:", err);

      // optional: also hide on error
      setShowTranslateUI(false);
    }
  };

  const handleTranslateClick = (msg) => {
    setSelectedMessage(msg);
    setShowTranslateUI(true); // 👈 THIS WAS MISSING
  };

  const handleReportClick = (msg) => {
    setSelectedMessage(msg);
    setShowReportModal(true);
  };

  const confirmDelete = async () => {
    if (!selectedMessage?._id) {
      console.log("❌ No message selected");
      return;
    }

    try {
      await api.put("/api/messages/delete", {
        messageId: selectedMessage._id,
      });

      // Update state locally for the sender immediately
      setMessages((prev) =>
        prev.map((msg) =>
          msg._id === selectedMessage._id
            ? { ...msg, isDeleted: true, content: "This message was deleted", image: null }
            : msg,
        ),
      );

      setChats((prevChats) =>
        prevChats.map((chat) =>
          chat.lastMessage?._id === selectedMessage._id
            ? {
                ...chat,
                lastMessage: {
                  ...chat.lastMessage,
                  isDeleted: true,
                  content: "This message was deleted",
                  image: null,
                },
              }
            : chat,
        ),
      );

      setReplyMessage((prev) =>
        prev?._id === selectedMessage._id
          ? { ...prev, isDeleted: true, content: "This message was deleted", image: null }
          : prev
      );

      setShowDeleteModal(false);
      setSelectedMessage(null);
    } catch (err) {
      console.error("❌ Delete error:", err.response?.data || err);
    }
  };

  const handleEditClick = () => {
    setEditingMessageId(selectedMessage._id);
    setEditText(selectedMessage.content || "");
    setSelectedMessage(null);
  };

  const onTranslateClick = (msg) => {
    setSelectedMessage(msg);
    setShowTranslateUI(true); // 👈 SHOW UI
  };

  const saveEdit = async (messageId) => {
    if (!editText.trim()) return;

    if (editText === selectedMessage?.content) {
      setEditingMessageId(null);
      return;
    }

    try {
      await api.put("/api/messages/edit", {
        messageId,
        newContent: editText,
      });

      // Update state locally for the sender immediately
      setMessages((prev) =>
        prev.map((msg) =>
          msg._id === messageId
            ? { ...msg, content: editText, isEdited: true }
            : msg,
        ),
      );

      setChats((prevChats) =>
        prevChats.map((chat) =>
          chat.lastMessage?._id === messageId
            ? {
                ...chat,
                lastMessage: {
                  ...chat.lastMessage,
                  content: editText,
                  isEdited: true,
                },
              }
            : chat,
        ),
      );

      setReplyMessage((prev) =>
        prev?._id === messageId
          ? { ...prev, content: editText, isEdited: true }
          : prev
      );

      setEditingMessageId(null);
      setEditText("");
    } catch (err) {
      console.error("Edit error:", err);
    }
  };

  const confirmReport = async (reason) => {
    if (!selectedMessage?._id) {
      console.log("❌ No message selected");
      return;
    }

    try {
      const res = await api.post("/api/messages/report", {
        messageId: selectedMessage._id,
        reason,
      });

      console.log("✅ Report:", res.data);

      setShowReportModal(false);
      setSelectedMessage(null);
      alert("Reported successfully");
    } catch (err) {
      console.error("❌ Report error:", err.response?.data || err);
    }
  };
  /* ================= EARLY RETURN ================= */
  if (!selectedChat) {
    return (
      <div className="flex-1 flex items-center justify-center bg-gray-900 text-gray-400">
        <p className="text-base">Select a conversation to start</p>
      </div>
    );
  }

  const otherUser = !selectedChat.isGroupChat
    ? selectedChat.users.find((u) => u._id !== user._id)
    : null;

  const chatName = selectedChat.isGroupChat
    ? selectedChat.chatName
    : otherUser?.name;

  const selectedLang = languages.find((l) => l.value === targetLang);
  /* ================= UI ================= */
  return (
    <div className="flex-1 flex flex-col bg-gray-900">
      {/* HEADER */}
      <div className="p-5 border-b border-gray-700 flex flex-col gap-4">
        <div className="flex justify-between items-center">
          <div>
            <h2 className="text-lg font-semibold text-white">{chatName}</h2>
            <p className="text-xs text-gray-500 mt-1">
              {typingUser
                ? `${typingUser} is typing...`
                : selectedChat.isGroupChat
                ? `${selectedChat.users.length} members`
                : onlineUsers.includes(otherUser?._id)
                ? "Active now"
                : "Offline"}
            </p>
          </div>

          <div className="flex gap-2">
            {/* ✅ Rename (only admin) */}
            {selectedChat.isGroupChat &&
              selectedChat.groupAdmin?._id === user._id && (
                <button
                  onClick={() => setShowRenameModal(true)}
                  className="px-3 py-1.5 text-sm text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors"
                >
                  Rename
                </button>
              )}

            {/* ✅ Info */}
            {selectedChat.isGroupChat && (
              <button
                onClick={() => setShowGroupInfo(true)}
                className="px-3 py-1.5 text-sm text-white bg-gray-700 hover:bg-gray-600 rounded-md transition-colors"
              >
                Info
              </button>
            )}
          </div>
        </div>

        {isSemanticSearchEnabled && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search messages..."
                  className="w-full rounded-md bg-gray-800 border border-gray-600 px-3 py-2 pr-9 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setSearchResults([]);
                      setSearchError("");
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition-colors"
                  >
                    ✕
                  </button>
                )}
              </div>

              <select
                value={searchThreshold}
                onChange={(e) => setSearchThreshold(Number(e.target.value))}
                className="rounded-md bg-gray-800 border border-gray-600 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 transition-colors"
              >
                <option value={0.10}>0.10</option>
                <option value={0.20}>0.20</option>
                <option value={0.30}>0.30</option>
                <option value={0.40}>0.40</option>
                <option value={0.45}>0.45</option>
              </select>
            </div>
            <p className="text-xs text-gray-400">
              Showing results with similarity ≥ {searchThreshold.toFixed(2)}
            </p>
            {searchLoading && (
              <p className="text-xs text-gray-400">Searching messages...</p>
            )}
            {searchError && (
              <p className="text-xs text-red-400">{searchError}</p>
            )}
            {searchResults.length > 0 ? (
              <div className="max-h-48 overflow-y-auto rounded-md border border-gray-700 bg-gray-950 p-2 text-sm space-y-1">
                {searchResults.map((result) => (
                  <button
                    key={result._id}
                    type="button"
                    onClick={() => scrollToMessage(result._id)}
                    className="w-full text-left p-2 rounded-md bg-gray-800 hover:bg-gray-700 transition-colors"
                  >
                    <p className="truncate font-medium text-white">
                      {result.content || "📷 Image"}
                    </p>
                    <p className="text-[11px] text-gray-400">
                      Score: {result.similarityScore?.toFixed(3)}
                    </p>
                  </button>
                ))}
              </div>
            ) : (
              searchQuery.trim() && !searchLoading && !searchError && (
                <p className="text-xs text-gray-400">
                  No matching messages found.
                </p>
              )
            )}
          </div>
        )}
      </div>

      {/* MESSAGES */}
      <div className="flex-1 p-5 overflow-y-auto space-y-3">
        {messages.map((msg) => {
          const isSender = msg?.sender?._id === user?._id;
          const isHighlighted = highlightedMessageId === msg._id;

          return (
            <div
              key={msg._id}
              id={`message-${msg._id}`}
              className={`flex ${isSender ? "justify-end" : "justify-start"}`}
            >
              <div
                onClick={(e) => handleMessageClick(e, msg)}
                className={`px-4 py-3 rounded-lg max-w-[70%] sm:max-w-[75%] md:max-w-[65%] lg:max-w-[60%] w-fit cursor-pointer shadow-sm hover:shadow-md transition-shadow ${
                  isSender ? "bg-blue-600 hover:bg-blue-700 text-white" : "bg-gray-700 hover:bg-gray-600 text-white"
                } ${isHighlighted ? "ring-2 ring-yellow-400" : ""}`}
              >
                {/* 🔥 REPLY BLOCK (CORRECT PLACE) */}
                {msg.replyTo && (
                  <div className="bg-gray-900 bg-opacity-60 p-2.5 rounded-md mb-2 border-l-3 border-blue-400">
                    <p className="text-xs text-blue-300 font-medium">
                      {msg.replyTo.sender?.name || "User"}
                    </p>

                    <p className="text-xs text-gray-300 truncate">
                      {msg.replyTo.isDeleted
                        ? "This message was deleted"
                        : msg.replyTo.content || "📷 Image"}
                    </p>
                  </div>
                )}

                {/* ✅ DELETED */}
                {msg.isDeleted ? (
                  <p className="italic text-gray-300 text-sm">
                    This message was deleted
                  </p>
                ) : editingMessageId === msg._id ? (
                  <input
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    autoFocus
                    className="bg-gray-800 text-white px-3 py-2 rounded-md w-full text-sm border border-gray-600 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    onClick={(e) => e.stopPropagation()}
                    onFocus={(e) =>
                      e.target.setSelectionRange(
                        e.target.value.length,
                        e.target.value.length,
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        saveEdit(msg._id);
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setEditingMessageId(null);
                      }
                    }}
                    onBlur={() => {
                      if (
                        editingMessageId === msg._id &&
                        editText.trim() &&
                        editText !== msg.content
                      ) {
                        saveEdit(msg._id);
                      } else {
                        setEditingMessageId(null);
                      }
                    }}
                  />
                ) : (
                  <>
                    {msg.image && (
                      <img
                        src={
                          msg.image.startsWith("http")
                            ? msg.image
                            : `${import.meta.env.VITE_API_URL}/${msg.image}`
                        }
                        onClick={(e) => {
                          if (msg.isDeleted) return;
                          e.stopPropagation();
                          setViewerImage(msg.image);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          handleMessageClick(e, msg);
                        }}
                        className="max-w-[200px] rounded-md mb-2 cursor-pointer shadow-md hover:shadow-lg transition-shadow"
                      />
                    )}

                    {msg.content && (
                      <p className="text-sm break-words whitespace-pre-wrap leading-relaxed">
                        {msg.content}
                        {msg.isEdited && (
                          <span className="text-xs text-gray-300 ml-2 opacity-75">
                            (edited)
                          </span>
                        )}
                      </p>
                    )}

                    {/* 🔥 TRANSLATION SHOW HERE */}
                    {translatedMessages[msg._id] !== undefined && (
                      <p
                        className="text-sm text-green-300 mt-2 cursor-pointer hover:text-green-200 transition-colors"
                        onClick={() => {
                          setTranslatedMessages((prev) => {
                            const copy = { ...prev };
                            delete copy[msg._id]; // 🔥 remove
                            return copy;
                          });
                        }}
                      >
                        → {translatedMessages[msg._id] || "⚠️ No translation"}
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}

        <div ref={bottomRef} />
      </div>

      {replyMessage && (
        <div className="mx-5 mb-3 bg-gray-800 p-3 border-l-3 border-blue-500 rounded-md flex justify-between items-center shadow-sm">
          <div>
            <p className="text-xs text-blue-300 font-medium">
              Replying to {replyMessage?.sender?.name}
            </p>
            <p className="text-sm text-gray-300 truncate">
              {replyMessage.content || "📷 Image"}
            </p>
          </div>

          <button
            onClick={() => setReplyMessage(null)}
            className="ml-3 text-gray-400 hover:text-white transition-colors flex-shrink-0"
          >
            ✕
          </button>
        </div>
      )}

      {showTranslateUI && selectedMessage && (
        <div ref={translateRef} className="bg-gray-800 border-t border-gray-700 p-4">
          <p className="text-sm text-gray-300 mb-3 font-medium">Translate to:</p>
          <div className="flex items-center gap-3">
            <LanguageDropdown
              targetLang={targetLang}
              setTargetLang={setTargetLang}
            />

            <p className="text-sm text-gray-400">
              {selectedLang?.label}
            </p>

            <button
              onClick={() => handleTranslate(selectedMessage)}
              className="ml-auto px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-md font-medium transition-colors"
            >
              Translate
            </button>
          </div>
        </div>
      )}

      {/* INPUT */}
      <MessageInput
        messages={messages}
        setMessages={setMessages}
        replyMessage={replyMessage}
        setReplyMessage={setReplyMessage}
      />

      {/* IMAGE VIEW */}
      {viewerImage && (
        <ImageViewer src={viewerImage} onClose={() => setViewerImage(null)} />
      )}

      {/* SMALL MENU */}

      {selectedMessage && (
        <div
          style={{
            position: "fixed",
            top: menuPosition.y,
            left: menuPosition.x,
          }}
          className="bg-gray-800 border border-gray-700 rounded-md shadow-lg z-[9999] min-w-[140px] overflow-hidden"
        >
          {/* ✅ Reply for ALL messages */}
          <button
            onClick={() => {
              setReplyMessage(selectedMessage);
              setSelectedMessage(null);
            }}
            className="w-full px-4 py-2 text-left text-sm text-white hover:bg-gray-700 transition-colors border-b border-gray-700"
          >
            Reply
          </button>

          {/* 🔥 NEW: TRANSLATE BUTTON */}
          {!selectedMessage?.isDeleted && selectedMessage?.content && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onTranslateClick(selectedMessage);
              }}
              className="w-full px-4 py-2 text-left text-sm text-purple-300 hover:bg-gray-700 transition-colors border-b border-gray-700"
            >
              Translate
            </button>
          )}

          {/* ✅ Only YOUR messages */}
          {selectedMessage?.sender?._id === user?._id && (
            <>
              <button
                onClick={
                  canEditMessage(selectedMessage) ? handleEditClick : undefined
                }
                disabled={!canEditMessage(selectedMessage)}
                title={
                  canEditMessage(selectedMessage)
                    ? "Edit message"
                    : "Edit time expired"
                }
                className={`w-full px-4 py-2 text-left text-sm border-b border-gray-700 transition-colors ${
                  canEditMessage(selectedMessage)
                    ? "text-blue-300 hover:bg-gray-700"
                    : "text-gray-500 cursor-not-allowed"
                }`}
              >
                Edit
              </button>

              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleDeleteClick(selectedMessage);
                }}
                className="w-full px-4 py-2 text-left text-sm text-red-400 hover:bg-gray-700 transition-colors"
              >
                Delete
              </button>
            </>
          )}

          {/* ✅ Others */}
          {selectedMessage?.sender?._id !== user?._id && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleReportClick(selectedMessage);
              }}
              className="w-full px-4 py-2 text-left text-sm text-yellow-400 hover:bg-gray-700 transition-colors"
            >
              Report
            </button>
          )}
        </div>
      )}

      {/* DELETE MODAL */}
      {showDeleteModal && (
        <div className="fixed inset-0 bg-black/50 flex justify-center items-center z-[9999]">
          <div className="bg-gray-800 w-[380px] rounded-lg shadow-xl p-6 border border-gray-700">
            {/* Title */}
            <h2 className="text-white text-lg font-semibold mb-2">
              Delete Message
            </h2>

            {/* Description */}
            <p className="text-gray-400 text-sm mb-6 leading-relaxed">
              Are you sure you want to delete this message? This action cannot be undone.
            </p>

            {/* Buttons */}
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowDeleteModal(false)}
                className="px-4 py-2 rounded-md bg-gray-700 hover:bg-gray-600 text-white font-medium transition-colors"
              >
                Cancel
              </button>

              <button
                onClick={confirmDelete}
                className="px-4 py-2 rounded-md bg-red-600 hover:bg-red-700 text-white font-medium transition-colors"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* REPORT MODAL */}
      {showReportModal && (
        <div className="fixed inset-0 bg-black/50 flex justify-center items-center z-[9999]">
          <div className="bg-gray-800 w-[380px] rounded-lg shadow-xl p-6 border border-gray-700">
            {/* Title */}
            <h2 className="text-white text-lg font-semibold mb-4">
              Report Message
            </h2>

            {/* Options */}
            <div className="flex flex-col gap-2 mb-6">
              {["Spam", "Abuse", "Harassment", "Other"].map((type) => (
                <button
                  key={type}
                  onClick={() => confirmReport(type.toLowerCase())}
                  className="w-full text-left px-4 py-2.5 rounded-md bg-gray-700 hover:bg-gray-600 text-white font-medium transition-colors"
                >
                  {type}
                </button>
              ))}
            </div>

            {/* Footer Buttons */}
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowReportModal(false)}
                className="px-4 py-2 rounded-md bg-gray-700 hover:bg-gray-600 text-white font-medium transition-colors"
              >
                Cancel
              </button>
            </div>
            </div>
          </div>
      )}

      {showRenameModal && (
        <GroupRenameModal
          chat={selectedChat}
          onClose={() => setShowRenameModal(false)}
        />
      )}

      {showGroupInfo && (
        <GroupInfoModal
          chat={selectedChat}
          onClose={() => setShowGroupInfo(false)}
        />
      )}
    </div>
  )}

export default ChatBox;
