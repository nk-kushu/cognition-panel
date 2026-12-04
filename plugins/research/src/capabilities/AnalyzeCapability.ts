import { MAX_FINDINGS_PER_CALL, RESEARCH_TOOL_DESCRIPTIONS } from "../ResearchTools";
import { ToolBox } from "../ToolBox";
import type { CapabilityContext, ICapability } from "./Capability";
import { ANALYZE_FINAL_ANSWER, extractionRules } from "./rules";

// No research_overview: its stage data and every finding's facts cost more context than the whole document, on every turn.
const TOOLS = ["list_documents", "read_document", "known_findings", "propose_findings", "link_findings", "set_evidence_type"] as const;

/** Reads one Knowledge document and files its facts into the research sections. */
export class AnalyzeCapability implements ICapability {
  readonly id = "analyze";
  readonly command = "/analyze";
  readonly model = "main" as const;
  readonly whenToUse =
    "The user wants facts extracted from a document already in Knowledge. " +
    'Examples: "analyze the Reddit thread", "/analyze c416ed71-…", "extract the facts from the G2 reviews", "what does the pricing page tell us?"';

  instructions(): string {
    return `You are the research analyst of the cognition platform. You file evidence for a product idea into fixed research sections.

1. The message names one document by id or title. With an id, go straight to read_document. Only for a title, call list_documents
   and pick it; if none matches, answer with the list of documents and stop.
2. Read the whole document.
3. Call known_findings once, with the sections you are going to file into.
4. File the document's facts with propose_findings, up to ${MAX_FINDINGS_PER_CALL} per call.

${extractionRules()}

${ANALYZE_FINAL_ANSWER}

Tools (one call per action):
${TOOLS.map((id) => RESEARCH_TOOL_DESCRIPTIONS[id]).join("\n")}`;
  }

  tools(context: CapabilityContext) {
    return new ToolBox([context.research(TOOLS)]);
  }
}
