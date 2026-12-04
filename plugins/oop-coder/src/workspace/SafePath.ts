import path from "node:path";
import { ProtocolError } from "../errors";

const FORBIDDEN_SEGMENTS = new Set([".git", "node_modules", ".oop-coder", ".venv", "venv", "__pycache__"]);

/** Project-relative paths a model may name. Anything that could leave the project or touch tooling directories is refused. */
export class SafePath {
  static normalize(raw: string): string {
    const value = raw.trim();
    if (!value || value.length > 200) throw new ProtocolError([`Invalid file path "${raw.slice(0, 60)}": use 1 to 200 characters.`]);
    if (value.includes("\0") || value.includes("\\") || path.isAbsolute(value) || /^[a-zA-Z]:/.test(value))
      throw new ProtocolError([`Invalid file path "${value}": use a relative path with forward slashes.`]);
    const normalized = path.posix.normalize(value);
    const segments = normalized.split("/");
    if (segments.includes("..") || normalized === ".")
      throw new ProtocolError([`Invalid file path "${value}": it must stay inside the project.`]);
    const forbidden = segments.find((segment) => FORBIDDEN_SEGMENTS.has(segment));
    if (forbidden) throw new ProtocolError([`Invalid file path "${value}": "${forbidden}" is not allowed.`]);
    return normalized;
  }

  /** The absolute path under `root`, refusing anything that resolves outside it. */
  static resolveInside(root: string, relative: string): string {
    const normalized = SafePath.normalize(relative);
    const absolute = path.resolve(root, normalized);
    if (absolute !== root && !absolute.startsWith(root + path.sep))
      throw new ProtocolError([`Invalid file path "${relative}": it resolves outside the project.`]);
    return absolute;
  }
}
