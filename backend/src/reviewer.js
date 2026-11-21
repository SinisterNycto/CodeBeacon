const { GoogleGenerativeAI } = require('@google/generative-ai');
const { normalizeReview } = require('./diffLines');

if (!process.env.GEMINI_API_KEY) {
  console.warn("WARNING: GEMINI_API_KEY is missing.");
}

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || 'missing');
const PRIMARY_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || 'gemini-2.5-flash';

const SYSTEM_PROMPT = `You are a senior software engineer doing a code review.
Analyze the provided git diff and return your response EXCLUSIVELY as a JSON object matching the schema below. Do not include any markdown formatting like \`\`\`json.

{
  "summary": "A one-paragraph overall summary of what this PR does",
  "verdict": "APPROVE" | "REQUEST_CHANGES" | "COMMENT",
  "issues": [
    {
      "file": "path/to/file.js",
      "line": 12,
      "severity": "critical" | "warning" | "suggestion",
      "message": "A clear explanation of the issue (bug, security risk, bad practice, performance problem)"
    }
  ]
}

Be constructive, specific, and concise. Do not praise trivially.
The line value must be a new-file line number that appears in a diff hunk (an added line or an unchanged context line). Do not invent line numbers. Use the path exactly as given after "File:".`;

const FAILED_REVIEW = {
  summary: "AI Review failed due to an internal error or parsing issue.",
  verdict: "COMMENT",
  issues: []
};

function parseModelJson(responseText) {
  const cleanText = String(responseText || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  return normalizeReview(JSON.parse(cleanText));
}

function modelUnavailable(error) {
  const msg = String(error?.message || error).toLowerCase();
  return msg.includes('not found')
    || msg.includes('not supported')
    || msg.includes('is not available')
    || msg.includes('404');
}

async function generateText(modelName, diffText, jsonMode) {
  const model = genAI.getGenerativeModel({
    model: modelName,
    systemInstruction: SYSTEM_PROMPT,
    ...(jsonMode ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
  });
  const result = await model.generateContent(diffText);
  return result.response.text();
}

async function generateWithModel(modelName, diffText) {
  try {
    return parseModelJson(await generateText(modelName, diffText, true));
  } catch (jsonModeError) {
    if (modelUnavailable(jsonModeError)) throw jsonModeError;
    console.warn(`JSON mode failed on ${modelName}. Retrying as plain text.`, jsonModeError?.message || jsonModeError);
    return parseModelJson(await generateText(modelName, diffText, false));
  }
}

async function reviewPRDiff(diffText) {
  try {
    try {
      return await generateWithModel(PRIMARY_MODEL, diffText);
    } catch (primaryError) {
      if (PRIMARY_MODEL === FALLBACK_MODEL || !modelUnavailable(primaryError)) throw primaryError;
      console.warn(`${PRIMARY_MODEL} is unavailable. Falling back to ${FALLBACK_MODEL}.`);
      return await generateWithModel(FALLBACK_MODEL, diffText);
    }
  } catch (error) {
    console.error("Error generating or parsing Gemini review:", error);
    return FAILED_REVIEW;
  }
}

module.exports = { reviewPRDiff, PRIMARY_MODEL, FALLBACK_MODEL };
