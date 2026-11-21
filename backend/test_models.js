const { GoogleGenerativeAI } = require('@google/generative-ai');
require('dotenv').config();
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
async function run() {
  const model = genAI.getGenerativeModel({ model: process.env.GEMINI_MODEL || "gemini-3.8-flash" });
  try {
    await model.generateContent("hello");
    console.log("gemini-1.5-flash-latest works!");
  } catch (e) {
    console.error(e.message);
  }
}
run();
