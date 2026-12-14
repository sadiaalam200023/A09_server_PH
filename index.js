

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


// ==========================================
// FEATURED SERVICES
// ==========================================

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


// ==========================================
// ALL PUBLIC SERVICES WITH SEARCH AND FILTER
// ==========================================

app.get("/services", async (req, res) => {
  try {
    const {
      search = "",
      category = "",
      serviceMode = "",
      sort = "newest",
    } = req.query;

    const query = {
      approvalStatus: "approved",
      isAvailable: true,
    };

    if (category && category !== "All") {
      query.category = category;
    }

    if (serviceMode) {
      query.serviceMode = serviceMode;
    }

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

    let sortOption = { createdAt: -1 };

    if (sort === "price-low") {
      sortOption = { basePrice: 1 };
    } else if (sort === "price-high") {
      sortOption = { basePrice: -1 };
    }

    console.log("REQUEST QUERY:", req.query);
    console.log("MONGODB FILTER:", query);

    const services = await db
      .collection("services")
      .find(query)
      .sort(sortOption)
      .toArray();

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


// ==========================================
// SINGLE SERVICE DETAILS
// ==========================================

app.get("/services/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(404).send({
        message: "Service not found",
      });
    }

    const service = await db.collection("services").findOne({
      _id: new ObjectId(id),
      approvalStatus: "approved",
      isAvailable: true,
    });

    if (!service) {
      return res.status(404).send({
        message: "Service not found or unavailable",
      });
    }

    res.send(service);
  } catch (error) {
    console.error("Error fetching service details:", error);

    res.status(500).send({
      message: "Failed to fetch service details",
    });
  }
});


// ==========================================
// ADMIN DASHBOARD STATISTICS
// ==========================================

app.get("/admin/dashboard-stats", async (req, res) => {
  try {
    const usersCollection = db.collection("users");
    const servicesCollection = db.collection("services");

    const [totalUsers, totalTechnicians, pendingServices] =
      await Promise.all([
        usersCollection.countDocuments({
          accountType: "customer",
        }),

        usersCollection.countDocuments({
          accountType: "technician",
        }),

        servicesCollection.countDocuments({
          approvalStatus: "pending",
        }),
      ]);

    res.send({
      totalUsers,
      totalTechnicians,
      pendingServices,
    });
  } catch (error) {
    console.error("Dashboard statistics error:", error);

    res.status(500).send({
      message: "Failed to fetch dashboard statistics",
    });
  }
});


// ==========================================
// TECHNICIAN: ADD A NEW SERVICE
// ==========================================

app.post("/technician/services", async (req, res) => {
  try {
    const {
      title,
      category,
      description,
      basePrice,
      estimatedDuration,
      serviceMode,
      serviceArea,
      image,
      technicianName,
      technicianEmail,
    } = req.body;

    // Validate required fields
    if (
      !title?.trim() ||
      !category ||
      !description?.trim() ||
      basePrice === undefined ||
      basePrice === "" ||
      !estimatedDuration?.trim() ||
      !serviceMode ||
      !serviceArea?.trim() ||
      !image?.trim() ||
      !technicianName?.trim() ||
      !technicianEmail?.trim()
    ) {
      return res.status(400).send({
        message: "Please provide all required fields.",
      });
    }

    // Validate category
    const allowedCategories = [
      "Smartphone",
      "Laptop & PC",
      "AC",
      "Refrigerator",
      "TV",
      "Washing Machine",
      "Electrical",
    ];

    if (!allowedCategories.includes(category)) {
      return res.status(400).send({
        message: "Invalid service category.",
      });
    }

    // Validate service mode
    const allowedModes = ["Home Visit", "Shop Drop-off"];

    if (!allowedModes.includes(serviceMode)) {
      return res.status(400).send({
        message: "Invalid service mode.",
      });
    }

    // Validate price
    const parsedPrice = Number(basePrice);

    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      return res.status(400).send({
        message: "Base price must be greater than zero.",
      });
    }

    // Validate image URL
    let imageUrl;

    try {
      imageUrl = new URL(image);
    } catch {
      return res.status(400).send({
        message: "Please provide a valid image URL.",
      });
    }

    if (!["http:", "https:"].includes(imageUrl.protocol)) {
      return res.status(400).send({
        message: "Image URL must use HTTP or HTTPS.",
      });
    }

    // Create service document
    const newService = {
      title: title.trim(),
      category,
      description: description.trim(),
      basePrice: parsedPrice,
      estimatedDuration: estimatedDuration.trim(),
      serviceMode,
      serviceArea: serviceArea.trim(),
      image: image.trim(),

      technicianName: technicianName.trim(),
      technicianEmail: technicianEmail.trim().toLowerCase(),

      approvalStatus: "pending",
      isAvailable: true,
      createdAt: new Date(),
    };

    const result = await db
      .collection("services")
      .insertOne(newService);

    res.status(201).send({
      message: "Service submitted successfully. Waiting for admin approval.",
      insertedId: result.insertedId,
    });
  } catch (error) {
    console.error("Add service error:", error);

    res.status(500).send({
      message: "Failed to add service.",
    });
  }
});


// ==========================================
// TECHNICIAN DASHBOARD STATISTICS
// ==========================================

app.get("/technician/dashboard-stats", async (req, res) => {
  try {
    const email = req.query.email;

    if (!email || typeof email !== "string") {
      return res.status(400).send({
        message: "Technician email is required.",
      });
    }

    const technicianEmail = email.toLowerCase();

    const servicesCollection = db.collection("services");
    const bookingsCollection = db.collection("bookings");

    const [totalServices, approvedServices, pendingRequests] =
      await Promise.all([
        servicesCollection.countDocuments({
          technicianEmail,
        }),

        servicesCollection.countDocuments({
          technicianEmail,
          approvalStatus: "approved",
        }),

        bookingsCollection.countDocuments({
          technicianEmail,
          status: "requested",
        }),
      ]);

    res.send({
      totalServices,
      approvedServices,
      pendingRequests,
    });
  } catch (error) {
    console.error("Technician dashboard error:", error);

    res.status(500).send({
      message: "Failed to load technician dashboard statistics.",
    });
  }
});


// ==========================================
// ADMIN: GET ALL SERVICES
// ==========================================

app.get("/admin/services", async (req, res) => {
  try {
    const services = await db
      .collection("services")
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    res.send(services);
  } catch (error) {
    console.error("Admin services error:", error);

    res.status(500).send({
      message: "Failed to fetch services.",
    });
  }
});


// ==========================================
// ADMIN: APPROVE OR REJECT A SERVICE
// ==========================================

app.patch("/admin/services/:id/approval", async (req, res) => {
  try {
    const { id } = req.params;
    const { approvalStatus } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        message: "Invalid service ID.",
      });
    }

    if (!["approved", "rejected"].includes(approvalStatus)) {
      return res.status(400).send({
        message: "Invalid approval status.",
      });
    }

    const result = await db.collection("services").updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          approvalStatus,
          reviewedAt: new Date(),
        },
      }
    );

    if (result.matchedCount === 0) {
      return res.status(404).send({
        message: "Service not found.",
      });
    }

    res.send({
      message: `Service ${approvalStatus} successfully.`,
    });
  } catch (error) {
    console.error("Service approval error:", error);

    res.status(500).send({
      message: "Failed to update service approval status.",
    });
  }
});


// ==========================================
// CUSTOMER DASHBOARD STATISTICS
// ==========================================

app.get("/customer/dashboard-stats", async (req, res) => {
  try {
    const customerEmail = req.query.email;

    if (!customerEmail) {
      return res.status(400).send({
        message: "Customer email is required",
      });
    }

    const bookingsCollection = db.collection("bookings");

    const [totalRequests, activeJobs, completedJobs] =
      await Promise.all([
        bookingsCollection.countDocuments({
          customerEmail,
        }),

        bookingsCollection.countDocuments({
          customerEmail,
          status: { $in: ["accepted", "in-progress"] },
        }),

        bookingsCollection.countDocuments({
          customerEmail,
          status: "completed",
        }),
      ]);

    res.send({
      totalRequests,
      activeJobs,
      completedJobs,
    });
  } catch (error) {
    console.error("Customer dashboard stats error:", error);

    res.status(500).send({
      message: "Failed to load customer dashboard statistics",
    });
  }
});


// ==========================================
// CREATE BOOKING
// ==========================================

app.post("/bookings", async (req, res) => {
  try {
    const {
      serviceId,
      customerName,
      customerEmail,
      customerPhone,
      address,
      preferredDate,
      problemDescription,
    } = req.body;

    // Validate required fields
    if (
      !serviceId ||
      !customerName ||
      !customerEmail ||
      !customerPhone ||
      !address ||
      !preferredDate ||
      !problemDescription
    ) {
      return res.status(400).send({
        message: "Please fill in all required fields.",
      });
    }

    // Validate service ID
    if (!ObjectId.isValid(serviceId)) {
      return res.status(404).send({
        message: "Service not found.",
      });
    }

    // Find approved and available service
    const service = await db.collection("services").findOne({
      _id: new ObjectId(serviceId),
      approvalStatus: "approved",
      isAvailable: true,
    });

    if (!service) {
      return res.status(404).send({
        message: "This service is no longer available.",
      });
    }

    // Validate preferred date
    const bookingDate = new Date(preferredDate);

    if (Number.isNaN(bookingDate.getTime())) {
      return res.status(400).send({
        message: "Invalid preferred date.",
      });
    }

    // Create booking document
    const newBooking = {
      serviceId: service._id.toString(),

      serviceTitle: service.title,
      serviceImage: service.image,
      category: service.category,
      basePrice: service.basePrice,

      technicianName: service.technicianName,
      technicianEmail: service.technicianEmail,

      customerName,
      customerEmail,
      customerPhone,

      address,
      preferredDate: bookingDate,
      problemDescription,

      status: "requested",
      finalAmount: service.basePrice,
      paymentStatus: "unpaid",
    };

    const result = await db
      .collection("bookings")
      .insertOne(newBooking);

    res.status(201).send({
      message: "Booking request submitted successfully!",
      bookingId: result.insertedId,
    });
  } catch (error) {
    console.error("Booking creation error:", error);

    res.status(500).send({
      message: "Failed to submit booking request.",
    });
  }
});
//



app.get("/technician/requests", async (req, res) => {
  try {
    const { email, status } = req.query;

    if (!email) {
      return res.status(400).send({
        message: "Technician email is required.",
      });
    }

    const query = {
      technicianEmail: email,
    };

    if (status && status !== "All") {
      query.status = status;
    }

    const requests = await db
      .collection("bookings")
      .find(query)
      .sort({ preferredDate: -1 })
      .toArray();

    res.send(requests);
  } catch (error) {
    console.error(error);
    res.status(500).send({
      message: "Failed to fetch booking requests.",
    });
  }
});

app.patch("/technician/requests/:id/status", async (req, res) => {
  try {
    const { id } = req.params;
    const { technicianEmail, status, finalAmount } = req.body;

    // Validate booking ID
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        message: "Invalid booking ID.",
      });
    }

    // Validate technician email
    if (!technicianEmail) {
      return res.status(400).json({
        message: "Technician email is required.",
      });
    }

    // Validate requested status
    const allowedStatuses = [
      "accepted",
      "rejected",
      "in-progress",
      "completed",
    ];

    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        message: "Invalid booking status.",
      });
    }

    // Find booking assigned to this technician
    const booking = await db.collection("bookings").findOne({
      _id: new ObjectId(id),
      technicianEmail: technicianEmail,
    });

    if (!booking) {
      return res.status(404).json({
        message: "Booking not found or you are not authorized to update it.",
      });
    }

    // Validate status transitions
    const validTransitions = {
      requested: ["accepted", "rejected"],
      accepted: ["in-progress"],
      "in-progress": ["completed"],
    };

    if (!validTransitions[booking.status]?.includes(status)) {
      return res.status(400).json({
        message: `Cannot change booking status from ${booking.status} to ${status}.`,
      });
    }

    // Prepare update fields
    const updateFields = {
      status: status,
      updatedAt: new Date(),
    };

    // Validate and save final amount when completing a job
    if (status === "completed") {
      const amount = Number(finalAmount);

      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({
          message: "Please provide a valid final amount.",
        });
      }

      updateFields.finalAmount = amount;
    }

    // Update booking
    const result = await db.collection("bookings").updateOne(
      {
        _id: new ObjectId(id),
        technicianEmail: technicianEmail,
        status: booking.status,
      },
      {
        $set: updateFields,
      }
    );

    if (result.matchedCount === 0) {
      return res.status(409).json({
        message: "Booking was updated by another request. Please refresh.",
      });
    }

    return res.status(200).json({
      message: "Booking status updated successfully.",
    });
  } catch (error) {
    console.error("Update technician booking error:", error);

    return res.status(500).json({
      message: "Internal server error while updating booking.",
    });
  }
});


app.get("/customer/bookings", async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({
        message: "Customer email is required.",
      });
    }

    const bookings = await db.collection("bookings")
      .find({ customerEmail: email })
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json(bookings);
  } catch (error) {
    console.error("Fetch customer bookings error:", error);

    return res.status(500).json({
      message: "Failed to fetch bookings.",
    });
  }
});

app.patch("/customer/bookings/:id/cancel", async (req, res) => {
  try {
    const { id } = req.params;
    const { email } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        message: "Invalid booking ID.",
      });
    }

    if (!email) {
      return res.status(400).json({
        message: "Customer email is required.",
      });
    }

    const result = await db.collection("bookings").updateOne(
      {
        _id: new ObjectId(id),
        customerEmail: email,
        status: "requested",
      },
      {
        $set: {
          status: "cancelled",
          updatedAt: new Date(),
        },
      }
    );

    if (result.matchedCount === 0) {
      return res.status(400).json({
        message: "Booking cannot be cancelled. It may no longer be requested.",
      });
    }

    return res.status(200).json({
      message: "Booking cancelled successfully.",
    });
  } catch (error) {
    console.error("Cancel booking error:", error);

    return res.status(500).json({
      message: "Failed to cancel booking.",
    });
  }
});

// ==========================================
// START SERVER
// ==========================================

async function startServer() {
  await connectToMongoDB();

  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
}

//
// GET: Fetch services created by a technician
app.get("/technician/my-services", async (req, res) => {
  try {
    const { email } = req.query;

    if (!email || typeof email !== "string") {
      return res.status(400).send({
        message: "Technician email is required.",
      });
    }

    const services = await db
      .collection("services")
      .find({ technicianEmail: email })
      .sort({ createdAt: -1 })
      .toArray();

    res.send(services);
  } catch (error) {
    console.error("Error fetching technician services:", error);
    res.status(500).send({
      message: "Failed to fetch services.",
    });
  }
});

// UPDATE: Edit a service
app.patch("/technician/my-services/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const {
      technicianEmail,
      title,
      category,
      description,
      image,
      basePrice,
      estimatedDuration,
      serviceMode,
      serviceArea,
    } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        message: "Invalid service ID.",
      });
    }

    if (!technicianEmail) {
      return res.status(400).send({
        message: "Technician email is required.",
      });
    }

    if (
      !title?.trim() ||
      !category ||
      !description?.trim() ||
      !image?.trim() ||
      !estimatedDuration?.trim() ||
      !serviceMode ||
      !serviceArea?.trim() ||
      !Number.isFinite(Number(basePrice)) ||
      Number(basePrice) <= 0
    ) {
      return res.status(400).send({
        message: "Please provide all required service details.",
      });
    }

    const result = await db.collection("services").updateOne(
      {
        _id: new ObjectId(id),
        technicianEmail,
      },
      {
        $set: {
          title: title.trim(),
          category,
          description: description.trim(),
          image: image.trim(),
          basePrice: Number(basePrice),
          estimatedDuration: estimatedDuration.trim(),
          serviceMode,
          serviceArea: serviceArea.trim(),

          // Every edited service must be reviewed again.
          approvalStatus: "pending",
          updatedAt: new Date(),
        },
      }
    );

    if (result.matchedCount === 0) {
      return res.status(404).send({
        message: "Service not found or you do not own this service.",
      });
    }

    res.send({
      message: "Service updated. It is now pending admin approval.",
    });
  } catch (error) {
    console.error("Error updating service:", error);
    res.status(500).send({
      message: "Failed to update service.",
    });
  }
});

// DELETE: Remove a service
app.delete("/technician/my-services/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const { email } = req.query;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        message: "Invalid service ID.",
      });
    }

    if (!email || typeof email !== "string") {
      return res.status(400).send({
        message: "Technician email is required.",
      });
    }

    const result = await db.collection("services").deleteOne({
      _id: new ObjectId(id),
      technicianEmail: email,
    });

    if (result.deletedCount === 0) {
      return res.status(404).send({
        message: "Service not found or you do not own this service.",
      });
    }

    res.send({
      message: "Service deleted successfully.",
    });
  } catch (error) {
    console.error("Error deleting service:", error);
    res.status(500).send({
      message: "Failed to delete service.",
    });
  }
});

// UPDATE: Toggle service availability
app.patch(
  "/technician/my-services/:id/availability",
  async (req, res) => {
    try {
      const { id } = req.params;
      const { technicianEmail, isAvailable } = req.body;

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({
          message: "Invalid service ID.",
        });
      }

      if (
        !technicianEmail ||
        typeof isAvailable !== "boolean"
      ) {
        return res.status(400).send({
          message: "Technician email and availability are required.",
        });
      }

      const result = await db.collection("services").updateOne(
        {
          _id: new ObjectId(id),
          technicianEmail,
        },
        {
          $set: {
            isAvailable,
            updatedAt: new Date(),
          },
        }
      );

      if (result.matchedCount === 0) {
        return res.status(404).send({
          message: "Service not found or you do not own this service.",
        });
      }

      res.send({
        message: `Service is now ${
          isAvailable ? "available" : "unavailable"
        }.`,
        isAvailable,
      });
    } catch (error) {
      console.error("Error updating availability:", error);
      res.status(500).send({
        message: "Failed to update availability.",
      });
    }
  }
);

startServer();

