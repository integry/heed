/**
 * The first-run card: what a new workspace shows in the right column while it
 * has no items and no agent has connected. It is agent-first: connecting an
 * agent comes first, then a few things to say on the text line. It goes away
 * for good once there is any item or any connected agent.
 */

/** The headline while the workspace is new, in place of "Nothing needs you." */
export const FIRST_RUN_HEADLINE = "Tell Heed what you're working on.";
/** The text line's placeholder while the workspace is new. */
export const FIRST_RUN_PLACEHOLDER = "Tell Heed what you're working on…";
/** The radar's one quiet line inside Today while the workspace is new. */
export const FIRST_RUN_RADAR_HINT =
  "Items land here as you or your agents add them.";
/** Starter prompts: each fills the text line without sending. */
export const FIRST_RUN_PROMPTS = [
  "Today I'm shipping … and replying to …",
  "Here's my rough list, sort it into projects: …",
  "Never interrupt me before 10am",
] as const;

/** Whether the workspace is new: no items and no agent connected. */
export function isFirstRun(itemCount: number, connectedCount?: number) {
  return itemCount === 0 && connectedCount === 0;
}

/**
 * Where the caret goes in a starter prompt: the first "…" is selected, so
 * typing replaces it; without one the caret goes to the end.
 */
export function starterSelection(text: string): [number, number] {
  const at = text.indexOf("…");
  return at < 0 ? [text.length, text.length] : [at, at + 1];
}

export function FirstRun({
  connect,
  say,
  disabled = false,
}: {
  /** Opens the connect-agent flow, as the header's "Connect an agent" does. */
  connect: () => void;
  /** Puts a starter prompt in the text line and focuses it. */
  say: (text: string) => void;
  /** The text line can't take a prompt (offline or busy). */
  disabled?: boolean;
}) {
  return (
    <section className="attention-card first-run" aria-label="Get started">
      <div className="first-run-block">
        <h2 className="first-run-title">Connect your agents.</h2>
        <p className="first-run-text">
          Connected agents report progress, add work, and ask you here when
          they're stuck.
        </p>
        <button
          className="first-run-connect"
          type="button"
          aria-haspopup="dialog"
          onClick={connect}
        >
          Connect an agent
        </button>
        <p className="first-run-muted">
          Claude Code, Codex, ChatGPT or any MCP client
        </p>
      </div>
      <div className="first-run-block">
        <h2 className="first-run-title">Or just say it.</h2>
        <ul className="first-run-prompts">
          {FIRST_RUN_PROMPTS.map((text) => (
            <li key={text}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => say(text)}
              >
                {text}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
