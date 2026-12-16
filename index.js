

import express from "express";
import { MongoClient, ObjectId } from "mongodb";
import "dotenv/config";
import cors from "cors";
import Stripe from "stripe";

const app = express();
const PORT = process.env.PORT || 8000;

app.use(cors());

const BDT_PER_USD = Number(process.env.BDT_PER_USD || 124.75);

function convertBdtToUsd(bdtAmount) {
  const usdAmount = Number(bdtAmount) / BDT_PER_USD;
  return Number(usdAmount.toFixed(2));
}

// MongoDB connection
const client = new MongoClient(process.env.MONGODB_URI);
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

let db;

// ==========================================
// STRIPE WEBHOOK
// Must be before express.json()
// ==========================================

app.post(
  "/webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    let event;

    try {
      const signature = req.headers["stripe-signature"];

      event = stripe.webhooks.constructEvent(
        req.body,
        signature,
        process.env.STRIPE_WEBHOOK_SECRET
      );
    } catch (error) {
      console.error("Webhook signature verification failed:", error.message);
      return res.status(400).send(`Webhook Error: ${error.message}`);
    }

    try {
      if (event.type === "checkout.session.completed") {
        const session = event.data.object;

        if (session.payment_status !== "paid") {
          return res.send({ received: true });
        }

        const bookingId = session.metadata?.bookingId;
        const amountUsd = Number(session.metadata?.amountUsd);
        const exchangeRate = Number(session.metadata?.exchangeRate);

        const transactionId =
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : session.payment_intent?.id;

        if (
          !bookingId ||
          !ObjectId.isValid(bookingId) ||
          !transactionId ||
          !Number.isFinite(amountUsd) ||
          amountUsd <= 0 ||
          !Number.isFinite(exchangeRate) ||
          exchangeRate <= 0
        ) {
          return res.status(400).send({
            message: "Missing or invalid payment information.",
          });
        }

        const booking = await db.collection("bookings").findOne({
          _id: new ObjectId(bookingId),
        });

        if (!booking) {
          return res.status(404).send({
            message: "Booking not found.",
          });
        }

        // Recalculate expected USD amount from the original BDT booking price.
        const expectedUsd = Number(
          (Number(booking.finalAmount) / exchangeRate).toFixed(2)
        );

        const expectedAmountInCents = Math.round(expectedUsd * 100);

        if (
          booking.status !== "completed" ||
          session.currency !== "usd" ||
          Math.round(amountUsd * 100) !== expectedAmountInCents ||
          session.amount_total !== expectedAmountInCents
        ) {
          return res.status(400).send({
            message: "Payment details do not match the booking.",
          });
        }

        // Check whether this booking already has a successful payment.
        const existingPayment = await db.collection("payments").findOne({
          bookingId: booking._id.toString(),
        });

        if (!existingPayment) {
          await db.collection("payments").insertOne({
            bookingId: booking._id.toString(),
            serviceTitle: booking.serviceTitle,
            customerName: booking.customerName,
            customerEmail: booking.customerEmail,
            technicianName: booking.technicianName,
            technicianEmail: booking.technicianEmail,
            amount: expectedUsd,
            currency: "usd",
            transactionId,
            stripeSessionId: session.id,
            paymentStatus: "paid",
            paidAt: new Date(),
          });
        }

        // Update booking payment status.
        await db.collection("bookings").updateOne(
          {
            _id: booking._id,
            paymentStatus: { $ne: "paid" },
          },
          {
            $set: {
              paymentStatus: "paid",
              updatedAt: new Date(),
            },
          }
        );
      }

      return res.send({ received: true });
    } catch (error) {
      if (error.code === 11000) {
        return res.send({ received: true });
      }

      console.error("Webhook processing error:", error);

      return res.status(500).send({
        message: "Webhook processing failed.",
      });
    }
  }
);

// JSON middleware must come after the Stripe webhook.
app.use(express.json());

async function connectToMongoDB() {
  try {
    await client.connect();

    console.log("You successfully connected to MongoDB!");

    db = client.db("FixMate");

    // Prevent duplicate records for the same Stripe Checkout Session.
    await db.collection("payments").createIndex(
      { stripeSessionId: 1 },
      { unique: true }
    );

    return db;
  } catch (error) {
    console.error("MongoDB connection error:", error);
    process.exit(1);
  }
}

// ==========================================
// HOME ROUTE
// ==========================================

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
// CUSTOMER: CREATE STRIPE CHECKOUT SESSION
// Frontend calls POST /customer/bookings/:bookingId/pay
// ==========================================

app.post("/customer/bookings/:bookingId/pay", async (req, res) => {
  try {
    const { bookingId } = req.params;
    const { email } = req.body;

    if (!ObjectId.isValid(bookingId)) {
      return res.status(400).send({
        message: "Invalid booking ID.",
      });
    }

    if (!email || typeof email !== "string") {
      return res.status(400).send({
        message: "Customer email is required.",
      });
    }

    const booking = await db.collection("bookings").findOne({
      _id: new ObjectId(bookingId),
      customerEmail: email.toLowerCase(),
    });

    if (!booking) {
      return res.status(404).send({
        message: "Booking not found.",
      });
    }

    if (booking.status !== "completed") {
      return res.status(400).send({
        message: "Only completed bookings can be paid.",
      });
    }

    if (booking.paymentStatus === "paid") {
      return res.status(400).send({
        message: "This booking has already been paid.",
      });
    }

    const bdtAmount = Number(booking.finalAmount);

    if (!Number.isFinite(bdtAmount) || bdtAmount <= 0) {
      return res.status(400).send({
        message: "Invalid booking amount.",
      });
    }

    if (!Number.isFinite(BDT_PER_USD) || BDT_PER_USD <= 0) {
      return res.status(500).send({
        message: "The BDT to USD exchange rate is not configured correctly.",
      });
    }

    // Keep the original booking amount in BDT.
    // Convert only the Stripe payment amount to USD.
    const amountUsd = convertBdtToUsd(bdtAmount);
    const amountInCents = Math.round(amountUsd * 100);

    if (amountInCents < 50) {
      return res.status(400).send({
        message: "The converted amount is below Stripe's minimum charge.",
      });
    }

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
       allowed_payment_method_types: ["card"],

      customer_email: booking.customerEmail,

      client_reference_id: booking._id.toString(),

      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: `FixMate Repair - ${booking.serviceTitle}`,
              description: `Original service price: BDT ${bdtAmount}`,
            },
            unit_amount: amountInCents,
          },
          quantity: 1,
        },
      ],

      metadata: {
        bookingId: booking._id.toString(),
        amountUsd: amountUsd.toFixed(2),
        exchangeRate: BDT_PER_USD.toString(),
      },

      success_url: `${process.env.CLIENT_URL}/success?session_id={CHECKOUT_SESSION_ID}`,

      cancel_url: `${process.env.CLIENT_URL}/payment/cancel`,
    });

    return res.send({
      url: session.url,
    });
  } catch (error) {
    console.error("Stripe Checkout error:", error);

    return res.status(500).send({
      message: "Failed to create Stripe Checkout Session.",
    });
  }
});

// CUSTOMER: GET PAYMENT HISTORY
// ==========================================

app.get("/customer/payments", async (req, res) => {
  try {
    const { email } = req.query;

    if (!email || typeof email !== "string") {
      return res.status(400).send({
        message: "Customer email is required.",
      });
    }

    const payments = await db
      .collection("payments")
      .find({
        customerEmail: email.trim().toLowerCase(),
        paymentStatus: "paid",
      })
      .sort({ paidAt: -1 })
      .toArray();

    res.status(200).send(payments);
  } catch (error) {
    console.error("Customer payment history error:", error);

    res.status(500).send({
      message: "Failed to fetch payment history.",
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

    const allowedModes = ["Home Visit", "Shop Drop-off"];

    if (!allowedModes.includes(serviceMode)) {
      return res.status(400).send({
        message: "Invalid service mode.",
      });
    }

    const parsedPrice = Number(basePrice);

    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      return res.status(400).send({
        message: "Base price must be greater than zero.",
      });
    }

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
// TECHNICIAN: GET EARNINGS
// ==========================================

app.get("/technician/earnings", async (req, res) => {
  try {
    const { email } = req.query;

    if (!email || typeof email !== "string") {
      return res.status(400).send({
        message: "Technician email is required.",
      });
    }

    const payments = await db
      .collection("payments")
      .find({
        technicianEmail: email.trim().toLowerCase(),
        paymentStatus: "paid",
      })
      .sort({ paidAt: -1 })
      .toArray();

    const totalEarnings = payments.reduce(
      (total, payment) => total + Number(payment.amount || 0),
      0
    );

    res.status(200).send({
      totalEarnings: Number(totalEarnings.toFixed(2)),
      totalPayments: payments.length,
      payments,
    });
  } catch (error) {
    console.error("Technician earnings error:", error);

    res.status(500).send({
      message: "Failed to fetch technician earnings.",
    });
  }
});

// ==========================================
// ADMIN: GET ALL TRANSACTIONS
// ==========================================

app.get("/admin/transactions", async (req, res) => {
  try {
    // Fetch every payment document, newest first.
    const payments = await db
      .collection("payments")
      .find({})
      .sort({ paidAt: -1 })
      .toArray();

    // Calculate revenue from successful payments only.
    const totalRevenue = payments.reduce((total, payment) => {
      if (payment.paymentStatus !== "paid") {
        return total;
      }

      return total + Number(payment.amount || 0);
    }, 0);

    res.status(200).send({
      payments,
      totalRevenue: Number(totalRevenue.toFixed(2)),
      totalTransactions: payments.length,
    });
  } catch (error) {
    console.error("Admin transactions error:", error);

    res.status(500).send({
      message: "Failed to fetch transactions.",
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

    if (!ObjectId.isValid(serviceId)) {
      return res.status(404).send({
        message: "Service not found.",
      });
    }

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

    const bookingDate = new Date(preferredDate);

    if (Number.isNaN(bookingDate.getTime())) {
      return res.status(400).send({
        message: "Invalid preferred date.",
      });
    }

    const newBooking = {
      serviceId: service._id.toString(),

      serviceTitle: service.title,
      serviceImage: service.image,
      category: service.category,
      basePrice: service.basePrice,

      technicianName: service.technicianName,
      technicianEmail: service.technicianEmail,

      customerName,
      customerEmail: customerEmail.toLowerCase(),
      customerPhone,

      address,
      preferredDate: bookingDate,
      problemDescription,

      status: "requested",
      finalAmount: service.basePrice,
      paymentStatus: "unpaid",

      createdAt: new Date(),
      updatedAt: new Date(),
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


// ==========================================
// TECHNICIAN: GET BOOKING REQUESTS
// ==========================================

app.get("/technician/requests", async (req, res) => {
  try {
    const { email, status } = req.query;

    if (!email || typeof email !== "string") {
      return res.status(400).send({
        message: "Technician email is required.",
      });
    }

    const query = {
      technicianEmail: email.toLowerCase(),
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
    console.error("Error fetching technician requests:", error);

    res.status(500).send({
      message: "Failed to fetch booking requests.",
    });
  }
});

// ==========================================
// TECHNICIAN: UPDATE BOOKING STATUS
// ==========================================

app.patch("/technician/requests/:id/status", async (req, res) => {
  try {
    const { id } = req.params;
    const { technicianEmail, status, finalAmount } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        message: "Invalid booking ID.",
      });
    }

    if (!technicianEmail) {
      return res.status(400).json({
        message: "Technician email is required.",
      });
    }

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

    const booking = await db.collection("bookings").findOne({
      _id: new ObjectId(id),
      technicianEmail: technicianEmail.toLowerCase(),
    });

    if (!booking) {
      return res.status(404).json({
        message: "Booking not found or you are not authorized to update it.",
      });
    }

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

    const updateFields = {
      status,
      updatedAt: new Date(),
    };

    if (status === "completed") {
      const amount = Number(finalAmount);

      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({
          message: "Please provide a valid final amount.",
        });
      }

      // Final amount is stored in BDT.
      updateFields.finalAmount = amount;
    }

    const result = await db.collection("bookings").updateOne(
      {
        _id: new ObjectId(id),
        technicianEmail: technicianEmail.toLowerCase(),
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

// ==========================================
// CUSTOMER: GET ALL BOOKINGS
// ==========================================

app.get("/customer/bookings", async (req, res) => {
  try {
    const { email } = req.query;

    if (!email || typeof email !== "string") {
      return res.status(400).json({
        message: "Customer email is required.",
      });
    }

    const bookings = await db
      .collection("bookings")
      .find({
        customerEmail: email.toLowerCase(),
      })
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

// ==========================================
// CUSTOMER: CANCEL BOOKING
// ==========================================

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
        customerEmail: email.toLowerCase(),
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
// TECHNICIAN: GET OWN SERVICES
// ==========================================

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
      .find({
        technicianEmail: email.toLowerCase(),
      })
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

// ==========================================
// TECHNICIAN: UPDATE SERVICE
// ==========================================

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
        technicianEmail: technicianEmail.toLowerCase(),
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

          // Edited services require admin approval again.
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

// ==========================================
// TECHNICIAN: DELETE SERVICE
// ==========================================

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
      technicianEmail: email.toLowerCase(),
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

// ==========================================
// TECHNICIAN: TOGGLE SERVICE AVAILABILITY
// ==========================================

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
          technicianEmail: technicianEmail.toLowerCase(),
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

// ==========================================
// START SERVER
// Keep this at the very bottom.
// ==========================================

async function startServer() {
  if (!process.env.STRIPE_SECRET_KEY) {
    throw new Error(
      "STRIPE_SECRET_KEY is missing from the backend .env file."
    );
  }

  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    console.warn(
      "STRIPE_WEBHOOK_SECRET is missing. Stripe webhooks will not work."
    );
  }

  if (!Number.isFinite(BDT_PER_USD) || BDT_PER_USD <= 0) {
    throw new Error("BDT_PER_USD must be a positive number.");
  }

  await connectToMongoDB();

  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
}

startServer();