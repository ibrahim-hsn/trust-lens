/**
 * Pure text analysis utilities: tokenization, 3-word shingles,
 * Jaccard similarity, lexicon sentiment, and CSV/text review parsing.
 */

const POSITIVE_WORDS = new Set([
  "good", "great", "excellent", "amazing", "awesome", "love", "loved", "perfect",
  "quality", "fast", "genuine", "authentic", "comfortable", "durable", "happy",
  "satisfied", "recommend", "recommended", "best", "nice", "sturdy", "clean",
  "smooth", "worth", "helpful", "responsive", "legit", "original", "fantastic",
  "solid", "reliable", "impressed", "accurate", "soft", "warm", "bright", "neat"
]);

const NEGATIVE_WORDS = new Set([
  "bad", "terrible", "horrible", "worst", "fake", "scam", "fraud", "broken",
  "damaged", "cheap", "poor", "slow", "rude", "never", "missing", "wrong",
  "defective", "useless", "waste", "disappointed", "disappointing", "awful",
  "refund", "returned", "ripoff", "counterfeit", "plastic", "smelled", "torn",
  "delay", "delayed", "ignored", "blocked", "unresponsive", "trash", "junk"
]);

const GENERIC_PHRASES = [
  "game changer",
  "game-changer",
  "exceeded all expectations",
  "exceeded my expectations",
  "must have",
  "must-have",
  "best product ever",
  "highly recommend to everyone",
  "look no further",
  "worth every penny",
  "worth every single penny",
  "truly remarkable",
  "i was skeptical at first",
  "five stars all the way",
  "top notch quality",
  "life changing",
  "100% satisfied",
  "amazing product fast shipping"
];

export function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(text) {
  const norm = normalizeText(text);
  return norm ? norm.split(" ") : [];
}

export function buildShingles(text, k = 3) {
  const words = tokenize(text);
  const set = new Set();
  if (words.length < k) {
    if (words.length > 0) set.add(words.join(" "));
    return set;
  }
  for (let i = 0; i <= words.length - k; i++) {
    set.add(words.slice(i, i + k).join(" "));
  }
  return set;
}

export function jaccardSimilarity(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const item of small) {
    if (large.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function scoreSentiment(text) {
  const words = tokenize(text);
  if (!words.length) return 0;
  let pos = 0;
  let neg = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const prevNeg = i > 0 && (words[i - 1] === "not" || words[i - 1] === "no" || words[i - 1] === "never");
    if (POSITIVE_WORDS.has(w)) {
      if (prevNeg) neg++;
      else pos++;
    } else if (NEGATIVE_WORDS.has(w)) {
      if (prevNeg) pos++;
      else neg++;
    }
  }
  const total = pos + neg;
  if (total === 0) return 0;
  return Number(((pos - neg) / total).toFixed(2));
}

export function findGenericPhrases(text) {
  const lower = String(text || "").toLowerCase();
  return GENERIC_PHRASES.filter((phrase) => lower.includes(phrase));
}

/**
 * Parses CSV text (with header row: rating,date,author,text or similar)
 * into normalized review objects.
 */
export function parseCsvReviews(csvText) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  const input = String(csvText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"' && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }

  if (rows.length === 0) return [];

  const firstLower = rows[0].map((c) => c.toLowerCase());
  const hasHeader = firstLower.some((c) =>
    ["review", "text", "body", "comment", "rating", "stars", "date"].includes(c)
  );

  let idxRating = -1;
  let idxDate = -1;
  let idxAuthor = -1;
  let idxText = -1;

  if (hasHeader) {
    firstLower.forEach((h, i) => {
      if (idxRating < 0 && (h.includes("rating") || h.includes("star"))) idxRating = i;
      if (idxDate < 0 && h.includes("date")) idxDate = i;
      if (idxAuthor < 0 && (h.includes("author") || h.includes("name") || h.includes("user"))) idxAuthor = i;
      if (idxText < 0 && (h.includes("text") || h.includes("body") || h.includes("review") || h.includes("comment"))) {
        idxText = i;
      }
    });
  }

  const dataRows = hasHeader ? rows.slice(1) : rows;
  const out = [];

  for (const cols of dataRows) {
    let text = "";
    let rating = null;
    let date = null;
    let author = null;

    if (idxText >= 0) {
      text = cols[idxText] || "";
      if (idxRating >= 0 && cols[idxRating]) {
        const r = Number(cols[idxRating]);
        if (r >= 1 && r <= 5) rating = Math.round(r);
      }
      if (idxDate >= 0 && cols[idxDate]) date = cols[idxDate].slice(0, 10);
      if (idxAuthor >= 0 && cols[idxAuthor]) author = cols[idxAuthor];
    } else if (cols.length === 1) {
      text = cols[0];
    } else {
      // Heuristic column detection when no header is supplied
      for (const c of cols) {
        if (!rating && /^[1-5](\.0)?$/.test(c)) {
          rating = Number(c);
        } else if (!date && /^\d{4}-\d{2}-\d{2}/.test(c)) {
          date = c.slice(0, 10);
        } else if (c.length > text.length) {
          text = c;
        }
      }
    }

    text = text.trim();
    if (text.length >= 6) {
      out.push({ text, rating, date, author });
    }
  }

  return out;
}

/**
 * Parses manually pasted lines. Supports optional prefixes like:
 * "5 | 2026-10-01 | Great product, fits well."
 * or plain one-review-per-line text.
 */
export function parseManualReviews(rawText) {
  const lines = String(rawText || "")
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 6);

  return lines.map((line) => {
    if (line.includes("|")) {
      const parts = line.split("|").map((p) => p.trim());
      let rating = null;
      let date = null;
      const textParts = [];
      for (const p of parts) {
        if (!rating && /^[1-5](\/5|\s*stars?)?$/i.test(p)) {
          rating = Number(p[0]);
        } else if (!date && /^\d{4}-\d{2}-\d{2}/.test(p)) {
          date = p.slice(0, 10);
        } else {
          textParts.push(p);
        }
      }
      return { text: textParts.join(" — ").trim() || line, rating, date, author: null };
    }
    return { text: line, rating: null, date: null, author: null };
  });
}
