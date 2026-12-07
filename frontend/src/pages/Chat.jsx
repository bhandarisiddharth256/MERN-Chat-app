import { useEffect } from "react";
import Sidebar from "../components/Sidebar";
import ChatBox from "../components/ChatBox";
import { useAuth } from "../context/AuthContext";
import { useChat } from "../context/ChatContext";
import { socket } from "../socket/socket";

function Chat() {
  const { user } = useAuth();
  const { setOnlineUsers } = useChat();

  useEffect(() => {
    if (!user?.token) return undefined;

    const handleUserOnline = (userId) => {
      setOnlineUsers((prev) => (
        prev.includes(userId) ? prev : [...prev, userId]
      ));
    };

    const handleUserOffline = (userId) => {
      setOnlineUsers((prev) => prev.filter((id) => id !== userId));
    };

    socket.auth = { token: user.token };
    socket.on("user online", handleUserOnline);
    socket.on("user offline", handleUserOffline);
    socket.connect();
    socket.emit("setup");

    return () => {
      socket.off("user online", handleUserOnline);
      socket.off("user offline", handleUserOffline);
      socket.disconnect();
    };
  }, [user?.token, setOnlineUsers]);

  return (
    <div className="h-screen flex bg-gray-900 text-white">
      <Sidebar />
      <ChatBox />
    </div>
  );
}

export default Chat;
