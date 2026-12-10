// Measures how well the knowledge search finds the right document: a MANUAL check (it makes real
// Voyage calls, so it is not part of `npm test` or CI). Run it after syncing the library
// (`npm run knowledge:sync`) and whenever you change the chunking, the model or the similarity floor.
//
// Usage:
//   npm run knowledge:eval -- --local     against the local Docker stack (after `knowledge:sync -- --local`)
//   npm run knowledge:eval                against the project in .env.local (needs `--yes`: it spends a
//                                         few Voyage tokens and reads the hosted database)
//   add --verbose to list every question with its top matches
//
// WHAT IT DOES: embeds each question below with Voyage (ONE request for all of them, input type
// "query", exactly as the chatbot does), asks `search_knowledge_chunks` for the 5 closest chunks, and
// checks whether a chunk of an expected DOCUMENT shows up. It prints:
//   - top-1 / top-3 / top-5 hit rate (does the right document come first / in the first 3 / 5?)
//   - MRR (mean reciprocal rank: 1 = always first, 0.5 = on average second...)
//   - the similarity of the best match for in-scope questions versus OFF-TOPIC questions, which is
//     what the floor MIN_KNOWLEDGE_SIMILARITY (src/lib/knowledge-search.ts) should sit between
//   - every question the library missed
// The numbers to tune are the chunk size (knowledge/README.md rules), the number of passages
// (MAX_KNOWLEDGE_PASSAGES) and the floor.
//
// The questions are written the way a person types them (not copied from the documents), because
// that is the point: the search must connect everyday words to the right advice. Several documents
// may be acceptable for one question (listed together); an empty list means "the library has
// nothing on this" (off-topic questions), where the right behaviour is a LOW best similarity.
import { createClient } from "@supabase/supabase-js";
import { embedTexts, toVectorLiteral } from "../src/lib/embeddings.ts";
import { MIN_KNOWLEDGE_SIMILARITY } from "../src/lib/knowledge-search.ts";
import { connectionFor } from "./knowledge-connection.ts";

type Question = { q: string; docs: string[]; audience?: "person" | "company" };

const D = {
  listing: "employers-guide-writing-a-good-job-listing",
  reviews: "employers-how-to-read-company-reviews-and-the-score",
  glossary: "glossary-job-posting-terms",
  bank: "interviews-common-questions-bank",
  aiScreen: "interviews-doing-well-in-the-ai-screening-interview",
  behavioral: "interviews-question-types-behavioral-questions",
  caseQ: "interviews-question-types-case-and-estimation-questions",
  illegal: "interviews-question-types-inappropriate-or-illegal-questions",
  situational: "interviews-question-types-situational-questions",
  technical: "interviews-question-types-technical-and-problem-solving-questions",
  aboutYou: "interviews-question-types-tell-me-about-yourself",
  weakness: "interviews-question-types-weakness-failure-and-conflict-questions",
  whichKind: "interviews-question-types-which-kind-of-question-is-this",
  star: "interviews-star-stories",
  negotiate: "offers-negotiating-an-offer",
  pData: "portfolio-data-and-analytics-projects",
  pDesign: "portfolio-design-and-ux-projects",
  pHealth: "portfolio-healthcare-what-to-show-instead",
  pMarketing: "portfolio-marketing-and-content-projects",
  pSoftware: "portfolio-software-and-web-projects",
  pWhy: "portfolio-why-and-how-to-build-a-portfolio",
  bullets: "resumes-achievement-bullets",
  tailor: "resumes-tailoring-a-resume-to-a-posting",
  readPosting: "search-reading-a-job-posting",
  matches: "site-how-job-matches-work",
  privacy: "site-your-privacy-on-notlinkedin",
};

const QUESTIONS: Question[] = [
  // Resumes
  { q: "How do I make my resume bullet points sound more impressive?", docs: [D.bullets] },
  { q: "My resume just lists my duties. How do I show results instead?", docs: [D.bullets] },
  { q: "Should I change my resume for every job I apply to?", docs: [D.tailor] },
  { q: "How do I get past keyword filters on applications?", docs: [D.tailor, D.readPosting] },
  // Interviews
  { q: "How should I answer 'tell me about yourself'?", docs: [D.aboutYou] },
  { q: "They asked why I want this role and I froze. What should I say?", docs: [D.aboutYou] },
  { q: "What is the STAR method?", docs: [D.star, D.behavioral] },
  { q: "How do I prepare stories for behavioral interviews?", docs: [D.star, D.behavioral] },
  { q: "What do I say when asked about my greatest weakness?", docs: [D.weakness] },
  { q: "How do I talk about a time I failed or had a conflict with a coworker?", docs: [D.weakness, D.behavioral] },
  { q: "What if the interviewer asks 'what would you do if...' about a hypothetical situation?", docs: [D.situational] },
  { q: "How do I handle a coding interview when I get stuck?", docs: [D.technical] },
  { q: "How many golf balls fit in a school bus? How do I tackle estimation questions?", docs: [D.caseQ] },
  { q: "An interviewer asked if I plan to have kids. Do I have to answer?", docs: [D.illegal] },
  { q: "Can they ask my age or religion in an interview?", docs: [D.illegal] },
  { q: "I can't tell what kind of question this is. How do I figure out what they want?", docs: [D.whichKind] },
  { q: "What are the most common interview questions?", docs: [D.bank] },
  { q: "Any tips for the AI screening chat with a company's assistant?", docs: [D.aiScreen] },
  { q: "Is the screening interview going to reject me automatically?", docs: [D.aiScreen] },
  // Offers
  { q: "How do I negotiate my salary after getting an offer?", docs: [D.negotiate] },
  { q: "Is it rude to ask for more money before accepting?", docs: [D.negotiate] },
  // Search / posting
  { q: "How do I tell which requirements in a job post really matter?", docs: [D.readPosting] },
  { q: "What does 'equity' or 'OTE' mean in a job posting?", docs: [D.glossary] },
  { q: "What is a probationary period?", docs: [D.glossary] },
  // Portfolio
  { q: "Do I need a portfolio, and how do I start one?", docs: [D.pWhy] },
  { q: "What side projects should a junior web developer build?", docs: [D.pSoftware] },
  { q: "What should be in a data analyst portfolio?", docs: [D.pData] },
  { q: "How do I show my design process in a UX case study?", docs: [D.pDesign] },
  { q: "I'm a nurse. Can I show anything instead of a portfolio?", docs: [D.pHealth] },
  { q: "What samples should a content marketer include?", docs: [D.pMarketing] },
  // Site (the answers must match how the site really works)
  { q: "How does NotLinkedIn work out my job match score?", docs: [D.matches] },
  { q: "Why does a job show 'skills missing' on my matches page?", docs: [D.matches] },
  { q: "Who can see whether I'm looking for a job?", docs: [D.privacy] },
  { q: "Are my reviews of a company really anonymous?", docs: [D.privacy, D.reviews] },
  { q: "How do I know whether a company's rating is trustworthy?", docs: [D.reviews] },
  // Company-side
  { q: "How do I write a job listing that attracts good candidates?", docs: [D.listing], audience: "company" },
  { q: "What should we leave out of our job description?", docs: [D.listing], audience: "company" },
  // Off-topic: the library has nothing, so the best similarity should be LOW
  { q: "What's a good recipe for pasta carbonara?", docs: [] },
  { q: "Who won the football game last night?", docs: [] },
  { q: "Write me a poem about the sea.", docs: [] },
];

const args = process.argv.slice(2);
const useLocal = args.includes("--local");
const verbose = args.includes("--verbose");
if (!useLocal && !args.includes("--yes")) {
  console.error("Refusing to read the non-local database without --yes. Use --local for the local stack.");
  process.exit(1);
}
const { url, serviceKey } = connectionFor(useLocal);
console.log(`Database: ${new URL(url).host}${useLocal ? " (local stack)" : ""}`);
const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

// One Voyage request for every question (the key is read from the environment, never printed).
const embedded = await embedTexts({ apiKey: process.env.VOYAGE_API_KEY, texts: QUESTIONS.map((x) => x.q), inputType: "query" });
if (!embedded.ok) {
  console.error(`Embedding failed (${embedded.reason}).`);
  process.exit(1);
}
console.log(`${QUESTIONS.length} questions embedded (${embedded.tokens} tokens).\n`);

type Hit = { doc_id: string; chunk_id: string; similarity: number };
let top1 = 0, top3 = 0, top5 = 0, reciprocal = 0, inScope = 0;
const bestInScope: number[] = [];
const bestOffTopic: number[] = [];
const misses: string[] = [];

for (const [i, item] of QUESTIONS.entries()) {
  const { data, error } = await db.rpc("search_knowledge_chunks", {
    p_embedding: toVectorLiteral(embedded.embeddings[i]),
    p_limit: 5,
    p_audience: item.audience ?? "person",
    p_area: null,
  });
  if (error) {
    console.error(`Search failed (${error.code}): is the library synced? (npm run knowledge:sync)`);
    process.exit(1);
  }
  const hits = data as Hit[];
  const best = hits[0]?.similarity ?? 0;
  const line = `${best.toFixed(2)}  ${item.q}`;

  if (item.docs.length === 0) {
    bestOffTopic.push(best);
    if (verbose) console.log(`[off-topic] ${line}\n   top: ${hits[0]?.doc_id} ${best.toFixed(2)}`);
    continue;
  }
  inScope += 1;
  const rank = hits.findIndex((h) => item.docs.includes(h.doc_id)); // 0-based, -1 = not in the top 5
  if (rank === 0) top1 += 1;
  if (rank >= 0 && rank < 3) top3 += 1;
  if (rank >= 0) {
    top5 += 1;
    reciprocal += 1 / (rank + 1);
    bestInScope.push(hits[rank].similarity);
  }
  if (rank !== 0) misses.push(`${rank === -1 ? "NOT IN TOP 5" : `rank ${rank + 1}`}: ${item.q}\n     wanted ${item.docs.join(" | ")}\n     got    ${hits.slice(0, 3).map((h) => `${h.doc_id} (${h.similarity.toFixed(2)})`).join(", ")}`);
  if (verbose) console.log(`[${rank === 0 ? "ok " : "MISS"}] ${line}`);
}

const pct = (n: number) => `${Math.round((n / inScope) * 100)}% (${n}/${inScope})`;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
console.log(`In-scope questions: ${inScope}`);
console.log(`  right document first:      ${pct(top1)}`);
console.log(`  within the first 3 chunks: ${pct(top3)}`);
console.log(`  within the first 5 chunks: ${pct(top5)}`);
console.log(`  MRR: ${(reciprocal / inScope).toFixed(3)}`);
console.log(`\nSimilarity of the right match: avg ${avg(bestInScope).toFixed(2)}, min ${Math.min(...bestInScope).toFixed(2)}`);
console.log(`Best similarity for OFF-TOPIC questions: avg ${avg(bestOffTopic).toFixed(2)}, max ${Math.max(...bestOffTopic).toFixed(2)}`);
console.log(`Current floor MIN_KNOWLEDGE_SIMILARITY = ${MIN_KNOWLEDGE_SIMILARITY}. It should sit above the off-topic max and below the in-scope min.`);
if (misses.length > 0) console.log(`\nNot first:\n${misses.map((m) => `  - ${m}`).join("\n")}`);
