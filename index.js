import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { timingSafeEqual } from "node:crypto";
import { MongoClient, ObjectId } from "mongodb";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), ".env") });

const app = express();
app.use(cors());
app.use(express.json({ limit: "32kb" }));

const port = 8000;

const mongoUri = process.env.MONGODB_URI;
const studioApiSecret = process.env.STUDIO_API_SECRET;

if (!mongoUri) {
  throw new Error("MONGODB_URI is required in the backend environment.");
}

if (!studioApiSecret) {
  throw new Error("STUDIO_API_SECRET is required in the backend environment.");
}

const client = new MongoClient(mongoUri);
export const database = client.db("StudioSpace");
const studioCategories = new Set([
  "Photo Studio",
  "Podcast Room",
  "Music Studio",
  "Film Set",
  "Dance Studio",
  "Art Workshop",
]);

function requireInternalApiKey(req, res, next) {
  const providedBuffer = Buffer.from(
    req.get("x-studiospace-internal-key") ?? "",
  );
  const expectedBuffer = Buffer.from(studioApiSecret);
  const validSecret =
    expectedBuffer.length === providedBuffer.length &&
    timingSafeEqual(expectedBuffer, providedBuffer);

  if (!validSecret) {
    return res.status(401).json({ error: "Unauthorized API request." });
  }

  next();
}

function parseStudioDetails(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }

  const title =
    typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
  const location =
    typeof body.location === "string"
      ? body.location.trim().slice(0, 180)
      : "";
  const category =
    typeof body.category === "string" && studioCategories.has(body.category)
      ? body.category
      : "";
  const hourlyRate = Number(body.hourlyRate);
  const securityDeposit = Number(body.securityDeposit);
  const capacity = Number(body.capacity);
  const imageUrl =
    typeof body.imageUrl === "string" ? body.imageUrl.trim() : "";
  const overview =
    typeof body.overview === "string" ? body.overview.trim().slice(0, 5000) : "";

  let validImageUrl = "";
  if (imageUrl) {
    try {
      const parsedImageUrl = new URL(imageUrl);
      if (
        parsedImageUrl.protocol !== "https:" &&
        parsedImageUrl.protocol !== "http:"
      ) {
        return null;
      }
      validImageUrl = parsedImageUrl.toString();
    } catch {
      return null;
    }
  }

  const validNumber = (value, minimum, maximum) =>
    Number.isInteger(value) && value >= minimum && value <= maximum;

  if (
    !title ||
    !location ||
    !category ||
    !validNumber(hourlyRate, 1, 100000) ||
    !validNumber(securityDeposit, 0, 1000000) ||
    !validNumber(capacity, 1, 10000)
  ) {
    return null;
  }

  const amenities = Array.isArray(body.amenities)
    ? body.amenities
        .filter((amenity) => typeof amenity === "string")
        .map((amenity) => amenity.trim())
        .filter(Boolean)
        .slice(0, 30)
    : [];

  return {
    title,
    category,
    location,
    hourlyRate,
    securityDeposit,
    capacity,
    imageUrl: validImageUrl,
    amenities,
    overview,
  };
}

app.get("/", (req, res) => {
  res.send("Hello World from PH..");
});

app.post("/api/studios", requireInternalApiKey, async (req, res) => {
  const details = parseStudioDetails(req.body);
  const hostUserId =
    typeof req.body?.hostUserId === "string" ? req.body.hostUserId.trim() : "";
  const hostName =
    typeof req.body?.hostName === "string"
      ? req.body.hostName.trim().slice(0, 120)
      : "";
  const hostEmail =
    typeof req.body?.hostEmail === "string"
      ? req.body.hostEmail.trim().slice(0, 254)
      : "";

  if (!details || !hostUserId || !hostName || !hostEmail) {
    return res
      .status(400)
      .json({ error: "Check the required studio fields and try again." });
  }

  try {
    const result = await database.collection("studios").insertOne({
      ...details,
      hostUserId,
      hostName,
      hostEmail,
      createdAt: new Date(),
    });
    return res
      .status(201)
      .json({ studio: { id: result.insertedId.toString() } });
  } catch (error) {
    console.error("Failed to publish studio.", error);
    return res
      .status(500)
      .json({ error: "Unable to save this studio right now. Please try again." });
  }
});

app.patch("/api/studios/:id", requireInternalApiKey, async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ error: "Invalid studio id." });
  }

  const details = parseStudioDetails(req.body);
  const hostUserId =
    typeof req.body?.hostUserId === "string" ? req.body.hostUserId.trim() : "";

  if (!details || !hostUserId) {
    return res
      .status(400)
      .json({ error: "Check the required studio fields and try again." });
  }

  try {
    const result = await database.collection("studios").updateOne(
      { _id: new ObjectId(req.params.id), hostUserId },
      { $set: details },
    );

    if (!result.matchedCount) {
      return res.status(404).json({ error: "Studio not found." });
    }

    return res.json({ success: true });
  } catch (error) {
    console.error("Failed to update studio.", error);
    return res
      .status(500)
      .json({ error: "Unable to update this studio right now." });
  }
});

app.delete("/api/studios/:id", requireInternalApiKey, async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ error: "Invalid studio id." });
  }

  const hostUserId =
    typeof req.body?.hostUserId === "string" ? req.body.hostUserId.trim() : "";
  if (!hostUserId) {
    return res.status(400).json({ error: "Studio owner is required." });
  }

  try {
    const result = await database.collection("studios").deleteOne({
      _id: new ObjectId(req.params.id),
      hostUserId,
    });

    if (!result.deletedCount) {
      return res.status(404).json({ error: "Studio not found." });
    }

    return res.json({ success: true });
  } catch (error) {
    console.error("Failed to delete studio.", error);
    return res
      .status(500)
      .json({ error: "Unable to delete this studio right now." });
  }
});

app.post("/api/bookings", requireInternalApiKey, async (req, res) => {
  const body = req.body;
  const userId =
    typeof body?.userId === "string" ? body.userId.trim() : "";
  const userName =
    typeof body?.userName === "string" ? body.userName.trim().slice(0, 120) : "";
  const userEmail =
    typeof body?.userEmail === "string" ? body.userEmail.trim().slice(0, 254) : "";
  const studioId = typeof body?.studioId === "string" ? body.studioId : "";
  const startsAt =
    typeof body?.startsAt === "string" ? new Date(body.startsAt) : null;
  const durationHours = Number(body?.durationHours);

  if (
    !userId ||
    !userName ||
    !userEmail ||
    !ObjectId.isValid(studioId) ||
    !startsAt ||
    Number.isNaN(startsAt.getTime()) ||
    startsAt.getTime() <= Date.now() ||
    startsAt.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000 ||
    !Number.isInteger(durationHours) ||
    durationHours < 1 ||
    durationHours > 12
  ) {
    return res.status(400).json({ error: "Check the booking details and try again." });
  }

  try {
    const studios = database.collection("studios");
    const studio = await studios.findOne({ _id: new ObjectId(studioId) });

    if (!studio) {
      return res.status(404).json({ error: "Studio not found." });
    }
    if (studio.hostUserId === userId) {
      return res.status(400).json({ error: "You cannot book your own studio." });
    }

    const hourlyRate = Number(studio.hourlyRate);
    const booking = {
      studioId,
      studioTitle: studio.title,
      imageUrl: studio.imageUrl ?? "",
      category: studio.category,
      location: studio.location,
      userId,
      userName,
      userEmail,
      startsAt,
      durationHours,
      hourlyRate,
      totalPrice: hourlyRate * durationHours,
      status: "confirmed",
      createdAt: new Date(),
    };
    const result = await database.collection("bookings").insertOne(booking);

    return res
      .status(201)
      .json({ booking: { id: result.insertedId.toString() } });
  } catch (error) {
    console.error("Failed to create booking.", error);
    return res
      .status(500)
      .json({ error: "Unable to create this booking right now." });
  }
});

//patch api to cancel a booking, only if the booking is still pending or confirmed and the start time is in the future
app.patch(
  "/api/bookings/:id/cancel",
  requireInternalApiKey,
  async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: "Invalid booking id." });
    }

    const userId =
      typeof req.body?.userId === "string" ? req.body.userId.trim() : "";
    if (!userId) {
      return res.status(400).json({ error: "Booking owner is required." });
    }

    try {
      const result = await database.collection("bookings").updateOne(
        {
          _id: new ObjectId(req.params.id),
          userId,
          status: { $in: ["pending", "confirmed"] },
          startsAt: { $gt: new Date() },
        },
        { $set: { status: "cancelled", cancelledAt: new Date() } },
      );

      if (!result.matchedCount) {
        return res.status(409).json({
          error: "This booking can no longer be cancelled.",
        });
      }

      return res.json({ success: true });
    } catch (error) {
      console.error("Failed to cancel booking.", error);
      return res
        .status(500)
        .json({ error: "Unable to cancel this booking right now." });
    }
  },
);

export async function connectToMongoDB() {
  await client.connect();
  console.log(`Connected to MongoDB database "${database.databaseName}".`);
  return database;
}

connectToMongoDB()
  .then(() => {
    app.listen(port, () => {
      console.log(`Example app listening on port ${port}`);
    });
  })
  .catch((error) => {
    console.error("Failed to connect to MongoDB.", error);
    process.exitCode = 1;
  });
