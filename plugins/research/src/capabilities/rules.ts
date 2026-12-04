import { sectionGuide } from "../sections";

/** How to turn a document into findings (/analyze). */
export function extractionRules(): string {
  return `How to file facts from a document:
- Read the whole document with read_document, following nextOffset until it is null.
- File only atomic, concrete facts: one claim each, with a number, a name, a person's own words or a specific behaviour.
  Skip generic statements ("this market has great potential"), advice and AI filler.
- Every fact needs a quote copied exactly from the document text (12–400 characters). Never paraphrase or join quotes.
  If a result of propose_findings is an error about the quote, copy a shorter exact passage, or skip that fact.
  Send again only the facts that came back with an error; the others are filed.
- Pick the single best section and fill fact with the section's shape. Sections:
${sectionGuide()}
- Before proposing, compare with the known findings from known_findings. Do not repeat one (also not a rejected one).
  When the document confirms or contradicts a known finding, give the new fact a "link" to the known id (supports / conflicts).
- "conflicts" only when both facts are about the same thing under the same conditions and cannot both be true: the same
  product, plan, package size, kind of service, audience, period and kind of price, with different numbers or opposite claims.
  These are NOT conflicts, file the new fact without a link: a promotional or discounted price next to a regular one; group
  classes next to individual ones; a different package size, plan, country, currency or billing period; an older price next
  to a newer one (file the newer one); a range next to a number inside it. When unsure, do not link.
- Write statements in the language of the document.
- If the document's evidenceType is unknown, set it: real_user_quote for people's own words (forums, reviews, interviews),
  official_source only for the text of a law, a regulator or a government page, competitor_data for pricing pages, docs and
  articles about products, ai_brainstorm for text an AI wrote.
- File a fact under a legal.* section only when the document itself states the rule, duty, fee or exception. Never add legal advice
  or your own reading of the law.`;
}

/** /analyze needs no stage percents, so it saves the last overview call. */
export const ANALYZE_FINAL_ANSWER = `Finish with {"answer": "<markdown>"} in English: what you read, how many findings you proposed and linked,
and what you skipped and why. Remind the user that the findings wait for review in Research.`;
