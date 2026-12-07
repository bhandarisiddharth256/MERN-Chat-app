import mongoose from "mongoose";
import Message from "../models/Message.js";

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGO_URI);

    // Ensure the unique sender/clientMessageId index exists before accepting
    // requests; idempotency depends on the database enforcing this constraint.
    await Message.createIndexes();

    console.log("MongoDB Atlas Connected:", conn.connection.host);
    console.log("Message idempotency index is ready.");
  } catch (error) {
    console.error("MongoDB connection failed:", error.message);
    process.exit(1);
  }
};

export default connectDB;
