import type { AreaChanges } from "./areas.js";
import type { RadarBand } from "./workspace.js";

export const COMMAND_TEXT_LIMIT = 2_000;
export const COMMAND_BODY_BYTES_LIMIT = 16_384;
export const VOICE_SECONDS = 30;
export const VOICE_SAMPLE_RATE = 16_000;
export const WAV_HEADER_BYTES = 44;
export const VOICE_BYTES_LIMIT =
  WAV_HEADER_BYTES + VOICE_SECONDS * VOICE_SAMPLE_RATE * 2;

/** Follow-up replies a command may offer, shown as chips. */
export const COMMAND_SUGGESTION_LIMIT = 3;
export const SUGGESTION_LABEL_LIMIT = 48;
/** Whether two replies say the same, ignoring case, spacing, quotes and the final stop. */
export function sameReply(a: string, b: string) {
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(/["“”‘’']/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[.!]+$/, "");
  return plain(a) === plain(b);
}

/** Long enough to name every item a plan for tomorrow proposes. */
export const SUGGESTION_TEXT_LIMIT = 600;

export interface CommandCapabilities {
  command: boolean;
  transcription: boolean;
}

export interface CommandChange {
  type:
    | "item"
    | "project"
    | "dependency"
    | "guidance"
    | "unwanted_rule"
    | "add_policy";
  id?: string;
  blockedById?: string;
  /** Set when the command created this project. */
  created?: true;
}

/** A part of the radar for the client to show. */
export interface CommandZoom {
  band: RadarBand;
  project_id?: string;
}

export interface CommandSuggestion {
  /** What the chip shows. */
  label: string;
  /** The message sent when the chip is tapped. */
  text: string;
  /** Confirmed locally without asking the model for another decision. */
  areas?: AreaChanges;
}

export interface CommandResult {
  summary: string;
  needsClarification: boolean;
  options?: string[];
  /** Up to three follow-up replies, sent as a new message when chosen. */
  suggestions?: CommandSuggestion[];
  /**
   * The open items the summary names, in order. The radar emphasises them
   * while the reply shows.
   */
  mentions?: string[];
  changes: CommandChange[];
  /** The client zooms its radar here. */
  zoom?: CommandZoom;
  undoId?: string;
  refusal?: { code: string; message: string; limit: string };
}
