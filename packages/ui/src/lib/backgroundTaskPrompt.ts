import type { ManagedProcess } from "@pump/shared";

const MAX_OUTPUT_CHARS = 6000;

/** Message that tells the AI a background command it started has finished. */
export function buildBackgroundTaskPrompt(proc: ManagedProcess, output: string): string {
  const cleaned = output
    .replace(/^\[chat:[^\n]*\n/, "")
    .replace(/\n?\[exited with code -?\d+\]\s*$/, "")
    .trim();
  const tail =
    cleaned.length > MAX_OUTPUT_CHARS
      ? `...(truncated)\n${cleaned.slice(-MAX_OUTPUT_CHARS)}`
      : cleaned;
  const outcome =
    proc.status === "exited"
      ? "finished successfully (exit code 0)"
      : `failed (exit code ${proc.exitCode ?? "unknown"})`;
  return [
    `The background command you started has ${outcome}:`,
    "",
    "```",
    proc.commandLine,
    "```",
    "",
    tail ? `Output:\n\n\`\`\`\n${tail}\n\`\`\`` : "It printed no output.",
    "",
    "Please report the result and continue with whatever was waiting on it.",
  ].join("\n");
}
