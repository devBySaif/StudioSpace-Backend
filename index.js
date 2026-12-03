import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { timingSafeEqual } from "node:crypto";
import { MongoClient } from "mongodb";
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

app.get("/", (req, res) => {
  res.send("Hello World from PH..");
});

app.post("/api/studios", async (req, res) => {
  const providedSecret = req.get("x-studiospace-internal-key");
  const expectedBuffer = Buffer.from(studioApiSecret);
  const providedBuffer = Buffer.from(providedSecret ?? "");
  const validSecret =
    expectedBuffer.length === providedBuffer.length &&
    timingSafeEqual(expectedBuffer, providedBuffer);

  if (!validSecret) {
    return res.status(401).json({ error: "Unauthorized studio API request." });
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ error: "Invalid studio details." });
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
  const hostUserId =
    typeof body.hostUserId === "string" ? body.hostUserId.trim() : "";
  const hostName =
    typeof body.hostName === "string" ? body.hostName.trim().slice(0, 120) : "";
  const hostEmail =
    typeof body.hostEmail === "string" ? body.hostEmail.trim().slice(0, 254) : "";

  let validImageUrl = "";
  if (imageUrl) {
    try {
      const parsedImageUrl = new URL(imageUrl);
      if (parsedImageUrl.protocol !== "https:" && parsedImageUrl.protocol !== "http:") {
        throw new Error("Unsupported image URL protocol.");
      }
      validImageUrl = parsedImageUrl.toString();
    } catch {
      return res
        .status(400)
        .json({ error: "Enter a valid http or https image URL." });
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
    !validNumber(capacity, 1, 10000) ||
    !hostUserId ||
    !hostName ||
    !hostEmail
  ) {
    return res
      .status(400)
      .json({ error: "Check the required studio fields and try again." });
  }

  const amenities = Array.isArray(body.amenities)
    ? body.amenities
        .filter((amenity) => typeof amenity === "string")
        .map((amenity) => amenity.trim())
        .filter(Boolean)
        .slice(0, 30)
    : [];
  const studio = {
    title,
    category,
    location,
    hourlyRate,
    securityDeposit,
    capacity,
    imageUrl: validImageUrl,
    amenities,
    overview,
    hostUserId,
    hostName,
    hostEmail,
    createdAt: new Date(),
  };

  try {
    const result = await database.collection("studios").insertOne(studio);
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
