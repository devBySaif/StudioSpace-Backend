import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { timingSafeEqual } from "node:crypto";
import { MongoClient, ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), ".env") });

const app = express();
app.use(cors());
app.use(express.json({ limit: "32kb" }));

const port = Number(process.env.PORT) || 8000;

const mongoUri = process.env.MONGODB_URI;
const studioApiSecret = process.env.STUDIO_API_SECRET;
const clientUrl =
  process.env.CLIENT_URL ||
  process.env.BETTER_AUTH_URL ||
  (process.env.NODE_ENV === "production"
    ? undefined
    : "http://localhost:3000");

if (!mongoUri) {
  throw new Error("MONGODB_URI is required in the backend environment.");
}

if (!studioApiSecret) {
  throw new Error("STUDIO_API_SECRET is required in the backend environment.");
}

if (!clientUrl) {
  throw new Error(
    "CLIENT_URL (or BETTER_AUTH_URL) is required in the backend environment.",
  );
}

let jwksUrl;
try {
  jwksUrl = new URL("/api/auth/jwks", clientUrl);
} catch {
  throw new Error(
    "CLIENT_URL must be an absolute URL, such as http://localhost:3000.",
  );
}
const JWKS = createRemoteJWKSet(jwksUrl);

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

async function verifyToken(req, res, next) {
  const authorization = req.get("authorization") ?? "";
  const [scheme, token, ...extra] = authorization.trim().split(/\s+/);

  if (scheme !== "Bearer" || !token || extra.length > 0) {
    return res.status(401).json({ error: "A valid Bearer token is required." });
  }

  try {
    const { payload } = await jwtVerify(token, JWKS);
    if (typeof payload.sub !== "string" || !payload.sub) {
      return res.status(401).json({ error: "The Bearer token has no user identity." });
    }

    req.auth = { userId: payload.sub };
    return next();
  } catch (error) {
    console.error("Failed to verify Better Auth JWT.", error);
    return res.status(401).json({ error: "The Bearer token is invalid or expired." });
  }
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

let mongoConnectionPromise;

function ensureMongoConnection() {
  if (!mongoConnectionPromise) {
    mongoConnectionPromise = connectToMongoDB();
  }

  return mongoConnectionPromise;
}

// Vercel starts the HTTP server for us. Connect lazily when an API request
// arrives instead of starting an Express listener with app.listen().
app.use("/api", async (req, res, next) => {
  try {
    await ensureMongoConnection();
    next();
  } catch (error) {
    console.error("Failed to connect to MongoDB.", error);
    res.status(503).json({ error: "Database is unavailable. Please try again." });
  }
});

app.get("/", (req, res) => {
  res.send("Hello World from PH..");
});

app.post("/api/studios", requireInternalApiKey, verifyToken, async (req, res) => {
  const details = parseStudioDetails(req.body);
  const hostUserId = req.auth.userId;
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

app.patch("/api/studios/:id", requireInternalApiKey, verifyToken, async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ error: "Invalid studio id." });
  }

  const details = parseStudioDetails(req.body);
  const hostUserId = req.auth.userId;

  if (!details) {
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

app.delete("/api/studios/:id", requireInternalApiKey, verifyToken, async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ error: "Invalid studio id." });
  }

  const hostUserId = req.auth.userId;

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

app.post("/api/bookings", requireInternalApiKey, verifyToken, async (req, res) => {
  const body = req.body;
  const userId = req.auth.userId;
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
    startsAt.getUTCMinutes() % 15 !== 0 ||
    startsAt.getUTCSeconds() !== 0 ||
    startsAt.getUTCMilliseconds() !== 0 ||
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

    const bookings = database.collection("bookings");
    const endsAt = new Date(
      startsAt.getTime() + durationHours * 60 * 60 * 1000,
    );
    const possibleConflicts = await bookings
      .find({
        studioId,
        status: { $in: ["pending", "confirmed"] },
        startsAt: { $lt: endsAt },
      })
      .project({ startsAt: 1, durationHours: 1 })
      .toArray();
    const hasConflictingBooking = possibleConflicts.some((existing) => {
      const existingStart = new Date(existing.startsAt).getTime();
      const existingDuration = Number(existing.durationHours);
      return (
        !Number.isFinite(existingStart) ||
        !Number.isFinite(existingDuration) ||
        existingStart + existingDuration * 60 * 60 * 1000 > startsAt.getTime()
      );
    });

    if (hasConflictingBooking) {
      return res.status(409).json({
        error: "This studio is already booked for part of that time. Choose another slot.",
      });
    }

    const hourlyRate = Number(studio.hourlyRate);
    const slotDurationMs = 15 * 60 * 1000;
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
      slotStarts: Array.from(
        { length: durationHours * 4 },
        (_, index) =>
          new Date(startsAt.getTime() + index * slotDurationMs),
      ),
      durationHours,
      hourlyRate,
      totalPrice: hourlyRate * durationHours,
      status: "confirmed",
      createdAt: new Date(),
    };
    const result = await bookings.insertOne(booking);

    return res
      .status(201)
      .json({ booking: { id: result.insertedId.toString() } });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === 11000
    ) {
      return res.status(409).json({
        error: "This studio is already booked for part of that time. Choose another slot.",
      });
    }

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
  verifyToken,
  async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: "Invalid booking id." });
    }

    const userId = req.auth.userId;

    try {
      const result = await database.collection("bookings").updateOne(
        {
          _id: new ObjectId(req.params.id),
          userId,
          status: { $in: ["pending", "confirmed"] },
          startsAt: { $gt: new Date() },
        },
        {
          $set: { status: "cancelled", cancelledAt: new Date() },
          $unset: { slotStarts: "" },
        },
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
  await database.collection("bookings").createIndex(
    { studioId: 1, slotStarts: 1 },
    {
      unique: true,
      partialFilterExpression: {
        slotStarts: { $exists: true },
      },
      name: "unique_active_studio_booking_slots",
    },
  );
  await database.collection("bookings").createIndex(
    { studioId: 1, status: 1, startsAt: 1 },
    { name: "studio_booking_conflict_lookup" },
  );
  console.log(`Connected to MongoDB database "${database.databaseName}".`);
  return database;
}

// Vercel invokes this exported Express app as a serverless function.
// Do not call app.listen() here: that is only for a long-running local server.
export default app;
