import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildTrustReport } from "../src/js/engine/scoring.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const datasetPath = path.join(__dirname, "datasets", "cases.json");
const cases = JSON.parse(fs.readFileSync(datasetPath, "utf8"));

let tp = 0;
let tn = 0;
let fp = 0;
let fn = 0;
let totalMs = 0;

console.log("=== TrustLens Rule-Engine Evaluation ===");
for (const c of cases) {
  const report = buildTrustReport({
    siteData: c.siteData,
    productData: c.productData,
    reviews: c.reviews
  });

  // Positive class = Suspicious (score < 75 -> Moderate or High Caution)
  const predictedSuspicious = report.overallScore < 75;
  totalMs += report.durationMs;

  if (predictedSuspicious && c.expectedSuspicious) tp++;
  else if (!predictedSuspicious && !c.expectedSuspicious) tn++;
  else if (predictedSuspicious && !c.expectedSuspicious) fp++;
  else fn++;

  console.log(
    `- ${c.name.padEnd(40)} | Score: ${String(report.overallScore).padStart(3)}/100 | ${report.cautionBand.padEnd(16)} | Expected: ${c.expectedSuspicious ? "Suspicious" : "Legitimate"}`
  );
}

const total = cases.length;
const accuracy = (tp + tn) / total;
const precision = tp + fp ? tp / (tp + fp) : 0;
const recall = tp + fn ? tp / (tp + fn) : 0;
const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
const fpr = fp + tn ? fp / (fp + tn) : 0;
const avgMs = totalMs / total;

console.log("\n--- Metrics ---");
console.log(`Dataset size:        ${total} cases (TP=${tp}, TN=${tn}, FP=${fp}, FN=${fn})`);
console.log(`Accuracy:            ${(accuracy * 100).toFixed(1)}%`);
console.log(`Precision:           ${(precision * 100).toFixed(1)}%`);
console.log(`Recall:              ${(recall * 100).toFixed(1)}%`);
console.log(`F1 Score:            ${(f1 * 100).toFixed(1)}%`);
console.log(`False-Positive Rate: ${(fpr * 100).toFixed(1)}%`);
console.log(`Avg Report Time:     ${avgMs.toFixed(2)} ms`);
