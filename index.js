import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient } from "mongodb";

const app = express();
app.use(cors());

const port = 8000;

const mongoUri = process.env.MONGODB_URI;

if (!mongoUri) {
  throw new Error("MONGODB_URI is required in the backend environment.");
}

const client = new MongoClient(mongoUri);
export const database = client.db("StudioSpace");

app.get("/", (req, res) => {
  res.send("Hello World from PH..");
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
