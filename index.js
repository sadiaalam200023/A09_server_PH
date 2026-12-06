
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
    const {
      search = "",
      category = "",
      serviceMode = "",
      sort = "newest",
    } = req.query;

    // Build MongoDB filter
    const query = {
      approvalStatus: "approved",
      isAvailable: true,
    };

    // Filter by category
    if (category && category !== "All") {
      query.category = category;
    }

    // Filter by service mode
    if (serviceMode) {
      query.serviceMode = serviceMode;
    }

    // Search by title OR category
    if (typeof search === "string" && search.trim()) {
      const escapedSearch = search.trim().replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
      );

      query.$or = [
        { title: { $regex: escapedSearch, $options: "i" } },
        { category: { $regex: escapedSearch, $options: "i" } },
      ];
    }

    // Sort options
    let sortOption = { createdAt: -1 };

    if (sort === "price-low") {
      sortOption = { basePrice: 1 };
    } else if (sort === "price-high") {
      sortOption = { basePrice: -1 };
    }

    // Debugging logs BEFORE database query
    console.log("REQUEST QUERY:", req.query);
    console.log("MONGODB FILTER:", query);

    // Fetch matching services
    const services = await db
      .collection("services")
      .find(query)
      .sort(sortOption)
      .toArray();

    // Debugging logs AFTER database query
    console.log("RESULT COUNT:", services.length);
    console.log(
      "RESULT MODES:",
      services.map((service) => service.serviceMode)
    );

    res.status(200).send(services);

  } catch (error) {
    console.error("Error fetching services:", error);

    res.status(500).send({
      message: "Failed to fetch services",
    });
  }
});



 app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  })