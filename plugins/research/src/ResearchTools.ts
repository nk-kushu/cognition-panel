import type { JsonValue } from "kushibot";
import type { CognitionClient } from "./CognitionClient";
import { EVIDENCE_TYPES, sectionOf } from "./sections";
import type { IToolSet } from "./ToolBox";
import { ToolUseError } from "./ToolBox";

export const DOCUMENT_PART_CHARS = 20_000;
/** Findings one propose_findings call may file; keeps an action well under kushibot's 16 KB limit. */
export const MAX_FINDINGS_PER_CALL = 10;
/** Known findings listed for deduplication; the compact form keeps even this many small. */
export const MAX_KNOWN_FINDINGS = 500;

/** Per-run caps; a spent cap is reported to the model, which then has to finish. */
export type ResearchLimits = Readonly<{ documentParts: number; findings: number; links: number; resultSaves: number }>;
export const DEFAULT_RESEARCH_LIMITS: ResearchLimits = { documentParts: 30, findings: 40, links: 40, resultSaves: 3 };

/** What the run did, for the final summary. */
export class RunTally {
  proposed: string[] = [];
  rejected = 0;
  links = 0;
}

/** Told to the model in the instructions; the ids must match `call`. */
export const RESEARCH_TOOL_DESCRIPTIONS = {
  research_overview: "research_overview {} — stage percents, failed checks, blockers and every finding (id, section, status, evidence, statement).",
  list_documents: "list_documents {} — the app's Knowledge documents: id, title, evidenceType, size.",
  read_document: 'read_document {"id":"<document id>","offset"?:0} — up to 20000 characters of the text from offset, with nextOffset (null at the end).',
  propose_finding:
    'propose_finding {"documentId":"…","section":"<section key>","statement":"…","quote":"<exact excerpt, 12-400 chars>","fact"?:{…},"headingPath"?:"…"} — files one fact for review. The quote must be copied exactly from the document.',
  known_findings:
    'known_findings {"sections"?:["<section key>",…]} — the findings already filed, in short form (id, section, status, statement), to avoid repeats and to link. Pass the sections you will file into; leave it out for all.',
  propose_findings:
    `propose_findings {"documentId":"…","findings":[{"section":"<section key>","statement":"…","quote":"<exact excerpt, 12-400 chars>","fact"?:{…},"headingPath"?:"…","link"?:{"toId":"<known finding id>","kind":"supports"|"conflicts"}},…]} — files up to ${MAX_FINDINGS_PER_CALL} facts for review in one call. Each fact gets its own result: an id, or an error to fix and send again.`,
  link_findings: 'link_findings {"fromId":"<new finding id>","toId":"<known finding id>","kind":"supports"|"conflicts"} — relates two findings.',
  set_evidence_type:
    'set_evidence_type {"documentId":"…","evidenceType":"real_user_quote"|"official_source"|"competitor_data"|"ai_brainstorm"} — classifies a document whose evidenceType is still unknown.',
  read_idea: "read_idea {} — the app's idea: one free-text description in the person's own words (content.description), and whether it is clear enough to plan research from.",
  search_plan_brief:
    "search_plan_brief {} — the instructions, the idea with the research state, and the JSON outputSchema to write the search plan from. An unclear idea is refused with what is missing.",
  save_search_plan:
    'save_search_plan {"result":{…}} — checks and saves the search plan you wrote (one object matching search_plan_brief.outputSchema). An error says what to fix.',
  next_action_brief:
    'next_action_brief {} — either {"final":{…}} when no report is needed (an unclear idea, or nothing missing), or the instructions, the research state and the JSON outputSchema to write the next-action report from.',
  save_next_action:
    'save_next_action {"result":{…}} — checks and saves the next-action report you wrote (one object matching next_action_brief.outputSchema). An error says what to fix.',
} as const;

export type ResearchToolId = keyof typeof RESEARCH_TOOL_DESCRIPTIONS;

type Overview = {
  stages: Array<{
    key: string;
    percent: number;
    checks: Array<{ id: string; label: string; passed: boolean; detail: string }>;
    blockers: Array<{ message: string }>;
    sections: Array<{ key: string; findings: Array<{ findingId: string; status: string; evidence: string; statement: string; fact?: Record<string, unknown> }> }>;
  }>;
};

type Document = { id: string; title: string; evidenceType: string; contentMd: string };

/** Research reads and writes for one app, all through the cognition API. */
export class ResearchTools implements IToolSet {
  readonly ids: readonly ResearchToolId[];
  private readonly used = { documentParts: 0, findings: 0, links: 0, resultSaves: 0 };
  private readonly limits: ResearchLimits;

  constructor(
    private readonly client: Pick<CognitionClient, "get" | "post" | "patch">,
    private readonly appId: string,
    private readonly progress: (message: string) => void,
    readonly tally: RunTally,
    /** Which tools this capability may use; read-only capabilities leave out the writers. */
    ids: readonly ResearchToolId[],
    limits: Partial<ResearchLimits> = {},
    /** The model that writes plans and reports, stored with them. */
    private readonly model = "research-agent",
  ) {
    this.ids = ids;
    this.limits = { ...DEFAULT_RESEARCH_LIMITS, ...limits };
  }

  async call(toolId: string, args: Record<string, unknown>): Promise<JsonValue> {
    switch (toolId as ResearchToolId) {
      case "research_overview":
        return this.overview();
      case "list_documents":
        return this.listDocuments();
      case "read_document":
        return this.readDocument(args);
      case "propose_finding":
        return this.proposeFinding(args);
      case "known_findings":
        return this.knownFindings(args);
      case "propose_findings":
        return this.proposeFindings(args);
      case "link_findings":
        return this.linkFindings(args);
      case "set_evidence_type":
        return this.setEvidenceType(args);
      case "read_idea":
        return this.readIdea();
      case "search_plan_brief":
        this.progress("Reading the idea and the research state");
        return this.client.get<JsonValue>(`${this.app}/research/search-plan/brief`);
      case "save_search_plan":
        return this.saveResult("search-plan", args);
      case "next_action_brief":
        this.progress("Reading the research state");
        return this.client.get<JsonValue>(`${this.app}/research/next-action/brief`);
      case "save_next_action":
        return this.saveResult("next-action", args);
      default:
        throw new ToolUseError(`Unknown tool ${toolId}.`);
    }
  }

  private get app(): string {
    return `/local-apps/${encodeURIComponent(this.appId)}`;
  }

  async overview(): Promise<JsonValue> {
    this.progress("Reading the research stages");
    const overview = await this.client.get<Overview>(`${this.app}/research`);
    return {
      stages: overview.stages.map((stage) => ({
        stage: stage.key,
        percent: stage.percent,
        failedChecks: stage.checks.filter((check) => !check.passed).map((check) => ({ id: check.id, label: check.label, now: check.detail })),
        blockers: stage.blockers.map((blocker) => blocker.message),
      })),
      findings: overview.stages
        .flatMap((stage) => stage.sections.flatMap((section) => section.findings.map((finding) => ({ ...finding, section: section.key }))))
        .slice(0, 200)
        .map((finding) => ({
          id: finding.findingId,
          section: finding.section,
          status: finding.status,
          evidence: finding.evidence,
          statement: finding.statement,
          // Structured numbers (prices, costs) the business plan reads; left out when empty.
          ...(finding.fact && Object.keys(finding.fact).length ? { fact: finding.fact as JsonValue } : {}),
        })),
    };
  }

  private async listDocuments(): Promise<JsonValue> {
    const documents = await this.client.get<Array<{ id: string; title: string; evidenceType: string; sourceKind: string; sizeBytes: number }>>(
      `${this.app}/knowledge/documents`,
    );
    return { documents: documents.map(({ id, title, evidenceType, sourceKind, sizeBytes }) => ({ id, title, evidenceType, sourceKind, sizeBytes })) };
  }

  private async readDocument(args: Record<string, unknown>): Promise<JsonValue> {
    const id = requiredString(args.id, "id");
    const offset = args.offset === undefined ? 0 : Number(args.offset);
    if (!Number.isInteger(offset) || offset < 0) throw new ToolUseError("offset must be a whole number ≥ 0.");
    this.spend("documentParts");
    const document = await this.client.get<Document>(`${this.app}/knowledge/documents/${encodeURIComponent(id)}`);
    const end = Math.min(document.contentMd.length, offset + DOCUMENT_PART_CHARS);
    this.progress(`Reading "${document.title}" (${offset}–${end} of ${document.contentMd.length})`);
    return {
      id: document.id,
      title: document.title,
      evidenceType: document.evidenceType,
      totalChars: document.contentMd.length,
      offset,
      text: document.contentMd.slice(offset, end),
      nextOffset: end < document.contentMd.length ? end : null,
    };
  }

  private async proposeFinding(args: Record<string, unknown>): Promise<JsonValue> {
    const section = sectionOf(args.section);
    if (!section) throw new ToolUseError(`Unknown section ${String(args.section)}. Use one of the section keys from the instructions.`);
    const documentId = requiredString(args.documentId, "documentId");
    const statement = requiredString(args.statement, "statement");
    const quote = requiredString(args.quote, "quote");
    if (statement.length > 500) throw new ToolUseError("statement must be 500 characters or less.");
    if (quote.length < 12 || quote.length > 500) throw new ToolUseError("quote must be 12–500 characters, copied exactly from the document.");
    const fact = args.fact === undefined || args.fact === null ? {} : args.fact;
    if (typeof fact !== "object" || Array.isArray(fact)) throw new ToolUseError("fact must be an object.");
    const headingPath = typeof args.headingPath === "string" ? args.headingPath.trim().slice(0, 300) : "";
    this.spend("findings");
    try {
      const finding = await this.client.post<{ id: string; status: string }>("/harness/findings", {
        appId: this.appId,
        statement,
        category: section.category,
        origin: "agent",
        researchSection: section.key,
        fact,
        citations: [{ documentId, quote, ...(headingPath ? { headingPath } : {}) }],
      });
      this.tally.proposed.push(finding.id);
      this.progress(`Proposed (${section.key}): ${statement.slice(0, 80)}`);
      return { id: finding.id, status: finding.status };
    } catch (error) {
      if (error instanceof ToolUseError) this.tally.rejected += 1;
      throw error;
    }
  }

  /** The known findings without stage data, quotes or facts: all an analysis needs to avoid repeats and to link. */
  private async knownFindings(args: Record<string, unknown>): Promise<JsonValue> {
    let wanted: Set<string> | null = null;
    if (args.sections !== undefined) {
      if (!Array.isArray(args.sections) || args.sections.some((key) => !sectionOf(key)))
        throw new ToolUseError("sections must be a list of section keys from the instructions.");
      wanted = new Set(args.sections as string[]);
    }
    this.progress("Reading the known findings");
    const overview = await this.client.get<Overview>(`${this.app}/research`);
    const all = overview.stages
      .flatMap((stage) => stage.sections.flatMap((section) => section.findings.map((finding) => ({ ...finding, section: section.key }))))
      .filter((finding) => !wanted || wanted.has(finding.section));
    return {
      total: all.length,
      findings: all.slice(0, MAX_KNOWN_FINDINGS).map((finding) => ({
        id: finding.findingId,
        section: finding.section,
        status: finding.status,
        statement: finding.statement,
      })),
    };
  }

  /** Files several facts in one action, so a long document does not cost one model turn per fact. */
  private async proposeFindings(args: Record<string, unknown>): Promise<JsonValue> {
    const documentId = requiredString(args.documentId, "documentId");
    if (!Array.isArray(args.findings) || args.findings.length === 0)
      throw new ToolUseError("findings must be a non-empty list.");
    if (args.findings.length > MAX_FINDINGS_PER_CALL)
      throw new ToolUseError(`At most ${MAX_FINDINGS_PER_CALL} findings per call; send the rest in another call.`);
    const results: JsonValue[] = [];
    for (const [index, item] of (args.findings as unknown[]).entries()) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        results.push({ index, error: "Each finding must be an object." });
        continue;
      }
      const finding = item as Record<string, unknown>;
      try {
        const filed = (await this.proposeFinding({ ...finding, documentId })) as { id: string; status: string };
        const link = finding.link as Record<string, unknown> | undefined;
        if (link !== undefined && link !== null) {
          try {
            await this.linkFindings({ fromId: filed.id, toId: link.toId, kind: link.kind });
            results.push({ index, id: filed.id, status: filed.status, linked: true });
          } catch (error) {
            if (!(error instanceof ToolUseError)) throw error;
            // The finding is filed; only the link failed, so it must not be sent again.
            results.push({ index, id: filed.id, status: filed.status, linkError: error.message });
          }
        } else results.push({ index, id: filed.id, status: filed.status });
      } catch (error) {
        if (!(error instanceof ToolUseError)) throw error;
        results.push({ index, error: error.message });
      }
    }
    return { results };
  }

  private async linkFindings(args: Record<string, unknown>): Promise<JsonValue> {
    const fromId = requiredString(args.fromId, "fromId");
    const toId = requiredString(args.toId, "toId");
    if (args.kind !== "supports" && args.kind !== "conflicts") throw new ToolUseError("kind must be supports or conflicts.");
    this.spend("links");
    await this.client.post(`/harness/findings/${encodeURIComponent(fromId)}/links`, { findingId: toId, kind: args.kind });
    this.tally.links += 1;
    return { linked: true };
  }

  private async setEvidenceType(args: Record<string, unknown>): Promise<JsonValue> {
    const documentId = requiredString(args.documentId, "documentId");
    if (!(EVIDENCE_TYPES as readonly unknown[]).includes(args.evidenceType))
      throw new ToolUseError(`evidenceType must be one of: ${EVIDENCE_TYPES.join(", ")}.`);
    const document = await this.client.get<Document>(`${this.app}/knowledge/documents/${encodeURIComponent(documentId)}`);
    if (document.evidenceType !== "unknown")
      throw new ToolUseError(`"${document.title}" is already ${document.evidenceType}; a person set it, so leave it.`);
    await this.client.patch(`${this.app}/research/documents/${encodeURIComponent(documentId)}/evidence-type`, { evidenceType: args.evidenceType });
    this.progress(`"${document.title}" is ${String(args.evidenceType)}`);
    return { evidenceType: args.evidenceType as string };
  }

  private async readIdea(): Promise<JsonValue> {
    const idea = await this.client.get<{ clear: boolean; missing: string[]; version: number; content: Record<string, unknown> }>(`${this.app}/idea`);
    return { clear: idea.clear, missing: idea.missing, version: idea.version, content: idea.content as JsonValue };
  }

  /** Sends a plan or report the model wrote to cognition, which checks it; a 4xx goes back to the model to fix. */
  private async saveResult(kind: "search-plan" | "next-action", args: Record<string, unknown>): Promise<JsonValue> {
    if (typeof args.result !== "object" || args.result === null || Array.isArray(args.result))
      throw new ToolUseError('Pass the whole answer as {"result":{…}}, one object matching the outputSchema.');
    this.spend("resultSaves");
    const saved = await this.client.post<Record<string, unknown>>(`${this.app}/research/${kind}/result`, { result: args.result, model: this.model });
    if (kind === "search-plan") {
      const items = Array.isArray(saved.items) ? saved.items.length : 0;
      this.progress(`Saved the search plan: ${items} items`);
      return { saved: true, items };
    }
    const tasks = Array.isArray(saved.tasks) ? saved.tasks.length : 0;
    this.progress(`Saved the next-action report: ${tasks} tasks`);
    return { saved: true, blindSpot: (saved.blindSpot ?? null) as JsonValue, tasks };
  }

  private spend(kind: keyof ResearchLimits): void {
    if (this.used[kind] >= this.limits[kind])
      throw new ToolUseError(`The ${kind} limit for this run (${this.limits[kind]}) is used up. Finish with what you have.`);
    this.used[kind] += 1;
  }
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ToolUseError(`${name} is required.`);
  return value.trim();
}
