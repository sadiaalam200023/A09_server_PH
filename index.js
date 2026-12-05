
import express from "express";
import { MongoClient, ObjectId } from "mongodb";
import "dotenv/config";
import cors from "cors";

const app = express();
const PORT = process.env.PORT || 8000;

app.use(cors());
app.use(express.json());

// MongoDB connection
const client = new MongoClient(process.env.MONGODB_URI);

let db;

async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");

    db = client.db("FixMate");

    return db;
  } catch (err) {
    console.error("MongoDB connection error:", err);
    process.exit(1);
  }
}

// Home route
app.get("/", (req, res) => {
  res.send({ message: "Server is running fine!" });
});

// Start server after connecting to MongoDB
async function startServer() {
  await connectToMongoDB();

  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
}

startServer();

app.get("/featured-services", async (req, res) => {
  try {
    const services = await db
      .collection("services")
      .find({
        approvalStatus: "approved",
        isAvailable: true,
      })
      .sort({ createdAt: -1 })
      .limit(6)
      .toArray();

    res.status(200).send(services);
  } catch (error) {
    console.error("Error fetching featured services:", error);
    res.status(500).send({
      message: "Failed to fetch featured services",
    });
  }
});
//all servuces
app.get("/services", async (req, res) => {
  try {
    const services = await db
      .collection("services")
      .find({
        approvalStatus: "approved",
        isAvailable: true
      })
      .toArray();

    res.status(200).send(services);

  } catch (error) {
    console.error(error);
    res.status(500).send({
      message: "Failed to fetch services"
    });
  }
});

 app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  })