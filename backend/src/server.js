import express from "express";
import dotenv from "dotenv";
import cors from "cors";
import http from "http";

import connectDB from "./config/db.js";
import authRoutes from "./routes/authRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import chatRoutes from "./routes/chatRoutes.js";
import messageRoutes from "./routes/messageRoutes.js";
import semanticRoutes from "./routes/semanticRoutes.js";
import setupSocket from "./socket/socket.js";
import uploadRoutes from "./routes/uploadRoutes.js";
import translateRoutes from "./routes/translateRoutes.js";

dotenv.config();

// Connect to MongoDB and ensure required indexes before serving traffic.
await connectDB();

const app = express();
const server = http.createServer(app);

// 🔌 Initialize socket
const io = setupSocket(server);

// 🔥 Attach io to every request (VERY IMPORTANT)
app.use((req, res, next) => {
  req.io = io;
  next();
});

// Middleware
const allowedOrigins = [
  "http://localhost:5173",
  "https://mern-chat-app-iota-seven.vercel.app"
];

app.use(cors({
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true
}));
app.use(express.json());

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/chats", chatRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/semantic", semanticRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/translate", translateRoutes);

// Test route
app.get("/", (req, res) => {
  res.send("API is running...");
});

// ❌ Optional: global error handler (good practice)
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ message: "Something went wrong" });
});

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
});