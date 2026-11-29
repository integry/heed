import { useApi } from "./api";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  COMMAND_BODY_BYTES_LIMIT,
  COMMAND_TEXT_LIMIT,
  projectIdentity,
  VOICE_SECONDS,
} from "@heedwork/core";
import type {
  CommandChange,
  CommandResult,
  Item,
  Project,
} from "@heedwork/core";
import { voiceAvailable, voiceTranscript } from "./command-voice";
import { useAction } from "./workspace-controls";
import type { SaveMutation } from "./workspace-controls";

export function Microphone() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    >
      <rect x="9" y="3" width="6" height="12" rx="3" />
      <path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6" />
    </svg>
  );
}

const CORRECTION_WINDOW_MS = 10 * 60 * 1000;
const CHAT_IDLE_MS = 2 * 60 * 1000;
const SESSION_LIMIT = 30;
const clarificationTooLong = `This request and its answers exceed ${COMMAND_TEXT_LIMIT} characters. Shorten your answer or use New command to restate the complete request.`;

type CommandContext = { selected?: string; replyTo?: string };

type ChatCanvas = {
  items: ReadonlyMap<string, Item>;
  projects: ReadonlyMap<string, Project>;
};

type ChangeLabel = { name: string; project?: Project };

export function commandChangeLabel(
  change: CommandChange,
  canvas: ChatCanvas,
): ChangeLabel | undefined {
  if (change.type === "guidance") return { name: "Guidance" };
  if (!change.id) return;
  if (change.type === "project") {
    const project = canvas.projects.get(change.id);
    return project && { name: project.name, project };
  }
  const item = canvas.items.get(change.id);
  return (
    item && { name: item.title, project: canvas.projects.get(item.project_id) }
  );
}

type Exchange = {
  id: number;
  text: string;
  sentAt: number;
  context: CommandContext;
} & (
  | { status: "queued" | "thinking" }
  | { status: "failed"; error: string }
  | {
      status: "done";
      result: CommandResult;
      labels: (ChangeLabel | undefined)[];
    }
);

interface Clarification {
  id: number;
  original: string;
  replies: string[];
  question: string;
  context: CommandContext;
}

function continuation(request: Clarification, answer: string) {
  const replies = [
    ...request.replies,
    `Clarifying question: ${request.question}\nUser's answer: ${answer}`,
  ];
  return {
    replies,
    text: [`Original request: ${request.original}`, ...replies].join("\n"),
  };
}

export function useCommandBar(
  save: SaveMutation,
  transcription: boolean,
  model: boolean,
  execute: (
    text: string,
    context: CommandContext,
  ) => Promise<string | Pick<CommandResult, "summary" | "changes"> | undefined>,
  getContext: () => CommandContext,
  getCanvas: () => ChatCanvas,
) {
  const { postJson, requestJson } = useApi();
  const line = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const [notice, setSummary] = useState("");
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [closedThrough, setClosedThrough] = useState(0);
  const [undoTarget, setUndoTarget] = useState<{
    id: number;
    undoId: string;
  }>();
  const [voice, setVoice] = useState<"listening" | "transcribing">();
  const [voiceError, setVoiceError] = useState("");
  const [request, setRequest] = useState<Clarification>();
  const [validation, setValidation] = useState("");
  const [preferRecording, setPreferRecording] = useState(false);
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const previous = useRef<
    {
      text: string;
      summary: string;
      changes: CommandResult["changes"];
      at: number;
    }[]
  >([]);
  const recording = useRef<{
    stopped: AbortController;
    cancelled: AbortController;
  } | null>(null);
  const undoAction = useAction();
  const head = exchanges.find(({ status }) => status !== "done");
  const busy = Boolean(head) || undoAction.busy;
  const queueFull =
    exchanges.length >= SESSION_LIMIT &&
    exchanges.every(({ status }) => status !== "done");

  // A radar prefix keeps its parent until the draft stops matching it.
  const [prefilled, setPrefilled] = useState<{
    text: string;
    parentId?: string;
    edited?: boolean;
  }>();
  const drafting = Boolean(
    prefilled && draft.trim().startsWith(prefilled.text.trim()),
  );
  if (prefilled && !drafting) setPrefilled(undefined);
  else if (prefilled && !prefilled.edited && draft !== prefilled.text)
    setPrefilled({ ...prefilled, edited: true });
  const untouched =
    Boolean(prefilled) && !prefilled?.edited && draft === prefilled?.text;
  const canPrefill = !busy && !voice && !request && (!draft || untouched);

  function prefill(text: string, parentId?: string) {
    if (!canPrefill) return false;
    setDraft(text);
    setPrefilled({ text, parentId });
    // Focus within the click, so phones open the keyboard.
    line.current?.focus({ preventScroll: true });
    return true;
  }

  function clearPrefill() {
    if (!untouched) return;
    setDraft("");
    setPrefilled(undefined);
  }

  useLayoutEffect(() => {
    const input = line.current;
    if (!prefilled || prefilled.edited || input?.value !== prefilled.text)
      return;
    input.setSelectionRange(prefilled.text.length, prefilled.text.length);
  }, [prefilled]);

  // A lens can replace an untouched prefix later in the same click.
  useEffect(() => {
    if (!untouched) return;
    function clear() {
      setDraft("");
      setPrefilled(undefined);
    }
    function onClick(event: MouseEvent) {
      const form = line.current?.form;
      if (event.target instanceof Node && form?.contains(event.target)) return;
      clear();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing) clear();
    }
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [untouched]);

  useEffect(
    () => () => {
      recording.current?.cancelled.abort();
      recording.current = null;
    },
    [],
  );

  function startVoice() {
    if (recording.current) return;
    const stopped = new AbortController();
    const cancelled = new AbortController();
    recording.current = { stopped, cancelled };
    setVoiceError("");
    setVoice("listening");
    const timer = window.setTimeout(
      () => stopped.abort(),
      VOICE_SECONDS * 1000,
    );
    void voiceTranscript({
      fallback: transcription,
      requestJson,
      preferRecording,
      stopped: stopped.signal,
      cancelled: cancelled.signal,
      onTranscribing: () => setVoice("transcribing"),
      onFallback: () => setPreferRecording(true),
    })
      .then((text) => {
        if (cancelled.signal.aborted) return;
        if (text.trim()) submitVoice(text.trim().slice(0, COMMAND_TEXT_LIMIT));
        else
          setVoiceError("No speech detected. Try again or type your command.");
      })
      .catch((cause: unknown) => {
        if (!cancelled.signal.aborted) {
          setVoiceError(
            cause instanceof Error
              ? cause.message
              : "Could not capture speech.",
          );
        }
      })
      .finally(() => {
        clearTimeout(timer);
        if (recording.current?.cancelled === cancelled) {
          recording.current = null;
          setVoice(undefined);
        }
      });
  }

  function stopVoice() {
    recording.current?.stopped.abort();
  }

  function cancelVoice() {
    recording.current?.cancelled.abort();
  }

  function submit(value = draft, spoken = false) {
    const text = value.trim();
    if (!text) return false;
    if (queueFull) {
      setValidation(
        "The command queue is full. Try again when a reply arrives.",
      );
      return false;
    }
    if (
      !spoken &&
      !head &&
      request &&
      continuation(request, text).text.length > COMMAND_TEXT_LIMIT
    ) {
      setValidation(clarificationTooLong);
      return false;
    }
    const context = getContext();
    if (!spoken && prefilled && text.startsWith(prefilled.text.trim()))
      context.selected = prefilled.parentId;
    const exchange: Exchange = {
      id: ++sequence.current,
      sentAt: Date.now(),
      text,
      context,
      status: "queued",
    };
    setExchanges((current) => {
      if (current.length < SESSION_LIMIT) return [...current, exchange];
      const oldest = current.find(({ status }) => status === "done");
      return oldest
        ? [...current.filter(({ id }) => id !== oldest.id), exchange]
        : current;
    });
    if (!spoken) {
      setDraft("");
      setPrefilled(undefined);
    }
    setSummary("");
    setValidation("");
    setVoiceError("");
    return true;
  }

  const submitVoice = useEffectEvent((text: string) => submit(text, true));

  const runExchange = useEffectEvent(async (exchange: Exchange) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const update = (next: Exchange) => {
      setExchanges((current) =>
        current.map((entry) => (entry.id === exchange.id ? next : entry)),
      );
    };
    update({ ...exchange, status: "thinking" });
    try {
      const before = getCanvas();
      const context = request?.context ?? exchange.context;
      const original = request?.original ?? exchange.text;
      const followUp = request && continuation(request, exchange.text);
      const text = followUp?.text ?? exchange.text;
      if (text.length > COMMAND_TEXT_LIMIT)
        throw new Error(clarificationTooLong);

      const local = request ? undefined : await execute(text, context);
      let result: CommandResult;
      if (local !== undefined || !model) {
        result = {
          ...(typeof local === "object"
            ? local
            : { summary: local ?? "", changes: [] }),
          needsClarification: false,
        };
      } else {
        const recent = request
          ? []
          : previous.current
              .filter(({ at }) => Date.now() - at < CORRECTION_WINDOW_MS)
              .map(({ text, summary, changes }) => ({
                text,
                summary,
                changes,
              }));
        const body = {
          text,
          ...(context.selected && { selected_item_id: context.selected }),
          ...(recent.length && { previous: recent }),
        };
        const encoder = new TextEncoder();
        while (
          recent.length &&
          encoder.encode(JSON.stringify(body)).byteLength >
            COMMAND_BODY_BYTES_LIMIT
        ) {
          recent.shift();
        }
        result = await postJson<CommandResult>("/api/command", body);
        if (result.refusal && !result.summary.includes(result.refusal.message))
          result = {
            ...result,
            summary: `${result.summary} ${result.refusal.message}`,
          };
      }
      if (result.summary && !result.needsClarification && !result.refusal) {
        previous.current = [
          ...previous.current.slice(-2),
          {
            text: text.slice(0, 600),
            summary: result.summary.slice(0, 1_000),
            changes: result.changes.slice(0, 20),
            at: Date.now(),
          },
        ];
      }
      setRequest(
        result.needsClarification
          ? {
              id: exchange.id,
              original,
              replies: followUp?.replies ?? [],
              question: result.summary,
              context,
            }
          : undefined,
      );
      if (local === undefined && result.changes.length) {
        setUndoTarget(
          result.undoId
            ? { id: exchange.id, undoId: result.undoId }
            : undefined,
        );
      }
      const after = getCanvas();
      const labels = result.changes.map(
        (change) =>
          commandChangeLabel(change, after) ??
          commandChangeLabel(change, before),
      );
      update({ ...exchange, status: "done", result, labels });
    } catch (cause) {
      update({
        ...exchange,
        status: "failed",
        error: cause instanceof Error ? cause.message : "The request failed.",
      });
    } finally {
      inFlight.current = false;
    }
  });

  useEffect(() => {
    if (head?.status === "queued" && !undoAction.busy) void runExchange(head);
  }, [head, undoAction.busy]);

  function retry(id: number) {
    setExchanges((current) =>
      current.map((entry) =>
        entry.id === id && entry.status === "failed"
          ? { ...entry, status: "queued" }
          : entry,
      ),
    );
  }

  function dismiss(id: number) {
    setExchanges((current) => current.filter((entry) => entry.id !== id));
  }

  function undo() {
    if (!undoTarget || head || voice) return;
    setVoiceError("");
    void undoAction.run(async () => {
      await save(
        { type: "UNDO_COMMAND", input: { id: undoTarget.undoId } },
        { callerReportsError: true },
      );
      setUndoTarget(undefined);
      previous.current = [];
      setRequest(undefined);
      setExchanges((current) =>
        current.map((entry) =>
          entry.id === undoTarget.id && entry.status === "done"
            ? {
                ...entry,
                labels: [],
                result: {
                  summary: "Command undone.",
                  needsClarification: false,
                  changes: [],
                },
              }
            : entry,
        ),
      );
      if (exchanges.at(-1)?.id !== undoTarget.id) setSummary("Command undone.");
    });
  }

  function newCommand() {
    if (request) setClosedThrough(request.id);
    setRequest(undefined);
    setValidation("");
    setSummary("");
    setHistoryOpen(false);
  }

  return {
    line,
    setSummary,
    notice,
    clarification: Boolean(request),
    clarificationId: request?.id,
    draft,
    setDraft,
    exchanges,
    head,
    historyOpen,
    setHistoryOpen,
    closedThrough,
    undoTarget,
    voice,
    error: validation || voiceError || undoAction.error,
    busy,
    undoing: undoAction.busy,
    startVoice,
    stopVoice,
    cancelVoice,
    newCommand,
    prefill,
    clearPrefill,
    prefilled: untouched,
    drafting,
    submit,
    retry,
    dismiss,
    undo,
    microphone: voiceAvailable(transcription),
  };
}

function ChatMessage({ text }: { text: string }) {
  const message = useRef<HTMLSpanElement>(null);
  const [clamped, setClamped] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const node = message.current;
    if (!node || expanded) return;
    function measure() {
      if (node) setClamped(node.scrollHeight > node.clientHeight);
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [clamped, expanded, text]);

  const content = (
    <span ref={message} className="chat-message" data-expanded={expanded}>
      {text}
    </span>
  );
  return clamped || expanded ? (
    <button
      type="button"
      className="chat-message-toggle"
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      {content}
    </button>
  ) : (
    content
  );
}

type ChangeTarget = Partial<ChangeLabel> & { select?: () => void };

type Command = ReturnType<typeof useCommandBar>;

function ChatExchange({
  exchange,
  command,
  faded,
  live,
  changeTarget,
}: {
  exchange: Exchange;
  command: Command;
  faded?: boolean;
  live: boolean;
  changeTarget: (change: CommandChange) => ChangeTarget;
}) {
  const { id, status } = exchange;
  return (
    <article
      className="chat-exchange"
      data-faded={faded || status === "queued"}
    >
      <div className="chat-user">
        <ChatMessage text={exchange.text} />
        {status === "queued" && <small>queued</small>}
      </div>
      {status === "thinking" && (
        <div className="chat-thinking" role="status" aria-label="Thinking">
          thinking
          <span aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </div>
      )}
      {status === "failed" && (
        <div className="chat-reply">
          <p role="alert">{exchange.error}</p>
          <div className="chat-actions">
            <button
              type="button"
              className="text-control"
              onClick={() => command.retry(id)}
            >
              Retry
            </button>
            <button
              type="button"
              className="text-control"
              onClick={() => command.dismiss(id)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {status === "done" &&
        (exchange.result.summary || exchange.result.changes.length > 0) && (
          <div className="chat-reply">
            {exchange.result.summary && (
              <div role="status">
                <ChatMessage text={exchange.result.summary} />
              </div>
            )}
            <div className="chat-actions">
              {exchange.result.changes.map((change, index) => {
                const { name, project, select } = changeTarget(change);
                const label = exchange.labels[index];
                const displayedName = name ?? label?.name ?? change.type;
                const displayedProject = name ? project : label?.project;
                const color =
                  displayedProject && projectIdentity(displayedProject)?.color;
                const dot = (
                  <span
                    className="chat-dot"
                    data-project={color}
                    aria-hidden="true"
                  />
                );
                return select ? (
                  <button
                    type="button"
                    key={index}
                    className="chat-chip"
                    onClick={select}
                  >
                    {dot}
                    {displayedName}
                  </button>
                ) : (
                  <span key={index} className="chat-chip">
                    {dot}
                    {displayedName}
                  </span>
                );
              })}
              {exchange.result.options?.map((option) =>
                id === command.clarificationId ? (
                  <button
                    key={option}
                    type="button"
                    className="chat-chip"
                    disabled={!live || command.busy}
                    onClick={() => command.submit(option)}
                  >
                    {option}
                  </button>
                ) : (
                  <span key={option} className="chat-chip">
                    {option}
                  </span>
                ),
              )}
              {id === command.clarificationId && (
                <button
                  type="button"
                  className="text-control"
                  disabled={command.busy}
                  onClick={command.newCommand}
                >
                  New command
                </button>
              )}
              {id === command.undoTarget?.id && (
                <Undo command={command} live={live} />
              )}
            </div>
          </div>
        )}
    </article>
  );
}

function Undo({ command, live }: { command: Command; live: boolean }) {
  return (
    <button
      type="button"
      className="text-control"
      disabled={!live || command.busy || Boolean(command.voice)}
      onClick={command.undo}
    >
      {command.undoing ? "Undoing…" : "Undo"}
    </button>
  );
}

function shortOutcome(summary: string) {
  const normalized = summary.replace(/\s+/g, " ").trim();
  return normalized.match(/^.*?[.!?](?=\s|$)/)?.[0] || normalized;
}

function Conversation({
  command,
  live,
  changeTarget,
  collapsed,
  reopen,
}: {
  command: Command;
  live: boolean;
  changeTarget: (change: CommandChange) => ChangeTarget;
  collapsed: boolean;
  reopen: () => void;
}) {
  const { exchanges, head, historyOpen, setHistoryOpen, closedThrough } =
    command;
  const completed = exchanges.filter((entry) => entry.status === "done");
  const last = completed.at(-1);
  const latest = last && last.id > closedThrough ? last : undefined;
  const earlier = latest ? completed.slice(0, -1) : completed;
  const pending = exchanges.filter((entry) => entry.status !== "done");
  const scroll = useRef<HTMLDivElement>(null);
  const historyId = useId();

  useLayoutEffect(() => {
    const panel = scroll.current;
    if (panel && historyOpen) panel.scrollTop = panel.scrollHeight;
  }, [historyOpen, exchanges]);

  useEffect(() => {
    if (!historyOpen) return;
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing) setHistoryOpen(false);
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [historyOpen, setHistoryOpen]);

  if (!exchanges.length) return null;
  if (collapsed && latest && !head) {
    return (
      <div className="chat-idle">
        <button type="button" className="chat-idle-outcome" onClick={reopen}>
          ✓ {shortOutcome(latest.result.summary) || latest.text}
        </button>
        {latest.id === command.undoTarget?.id && (
          <>
            {" "}
            · <Undo command={command} live={live} />
          </>
        )}
        <span aria-hidden="true">·</span>
        <button type="button" className="text-control" onClick={reopen}>
          {completed.length} {completed.length === 1 ? "message" : "messages"}
        </button>
      </div>
    );
  }

  return (
    <section className="command-conversation" aria-label="Command conversation">
      {earlier.length > 0 && (
        <button
          type="button"
          className="text-control chat-earlier"
          onClick={() => setHistoryOpen(!historyOpen)}
          aria-expanded={historyOpen}
          aria-controls={historyId}
        >
          {earlier.length} earlier {historyOpen ? "⌄" : "›"}
        </button>
      )}
      <div className="chat-thread" ref={scroll} data-open={historyOpen}>
        <div id={historyId} className="chat-history" hidden={!historyOpen}>
          {historyOpen &&
            earlier.map((exchange) => (
              <ChatExchange
                key={exchange.id}
                {...{ exchange, command, live, changeTarget }}
              />
            ))}
        </div>
        {latest && (
          <ChatExchange
            key={latest.id}
            exchange={latest}
            faded={Boolean(head)}
            {...{ command, live, changeTarget }}
          />
        )}
        {pending.map((exchange) => (
          <ChatExchange
            key={exchange.id}
            {...{ exchange, command, live, changeTarget }}
          />
        ))}
      </div>
    </section>
  );
}

export function CommandBar({
  command,
  live,
  replyName,
  exitReply,
  changeTarget,
}: {
  command: Command;
  live: boolean;
  replyName?: string;
  exitReply: () => void;
  changeTarget: (change: CommandChange) => ChangeTarget;
}) {
  const input = command.line;
  const [focused, setFocused] = useState(false);
  const [lastActivity, setLastActivity] = useState(Date.now);
  const [collapsedId, setCollapsedId] = useState<number>();

  function reopen() {
    setLastActivity(Date.now());
    setCollapsedId(undefined);
  }

  useEffect(() => {
    if (
      window.matchMedia?.("(min-width: 761px)").matches &&
      document.activeElement === document.body
    )
      input.current?.focus({ preventScroll: true });
  }, [input]);

  const { voice, exchanges, head, setHistoryOpen, error } = command;
  const latest = exchanges.at(-1);
  const collapsed = latest !== undefined && latest.id === collapsedId;
  useEffect(() => {
    if (!latest || head || focused || collapsed) return;
    const { id, sentAt } = latest;
    const inactiveFor = () => Date.now() - Math.max(sentAt, lastActivity);
    // One deadline while unfocused. The timestamp also handles delayed tabs.
    function checkIdle() {
      if (inactiveFor() >= CHAT_IDLE_MS) {
        setCollapsedId(id);
        setHistoryOpen(false);
      }
    }
    checkIdle();
    const timer = window.setTimeout(
      checkIdle,
      Math.max(0, CHAT_IDLE_MS - inactiveFor()),
    );
    document.addEventListener("visibilitychange", checkIdle);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkIdle);
    };
  }, [latest, head, focused, collapsed, lastActivity, setHistoryOpen]);

  function submit(text?: string) {
    if (command.submit(text)) reopen();
  }

  const message =
    voice === "listening"
      ? "Listening…"
      : voice === "transcribing"
        ? "Transcribing…"
        : command.notice;
  return (
    <div className="command-bar">
      <div className="command-dock">
        <div className="command-overlay" onClick={reopen}>
          <Conversation
            {...{ command, live, changeTarget, collapsed, reopen }}
          />
          {(error || message || replyName) && (
            <div className="command-feedback">
              {error && <p role="alert">{error}</p>}
              {message && <p role="status">{message}</p>}
              {replyName && (
                <button
                  type="button"
                  className="text-control"
                  onClick={exitReply}
                >
                  Exit reply
                </button>
              )}
            </div>
          )}
        </div>
        <form
          className="command-controls"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
            input.current?.focus({ preventScroll: true });
          }}
        >
          <span className="command-prompt" aria-hidden="true">
            ›
          </span>
          {command.microphone && (
            <button
              type="button"
              className="subtle command-mic"
              aria-label="Hold to speak"
              title="Hold to speak"
              aria-pressed={voice === "listening"}
              disabled={!live || voice === "transcribing"}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                command.startVoice();
              }}
              onLostPointerCapture={command.stopVoice}
              onPointerUp={command.stopVoice}
              onPointerCancel={command.cancelVoice}
              onClick={(event) => {
                if (event.detail !== 0) return;
                if (voice) command.stopVoice();
                else command.startVoice();
              }}
            >
              <Microphone />
            </button>
          )}
          <input
            ref={input}
            aria-label="Workspace command"
            enterKeyHint="send"
            placeholder={
              replyName
                ? `Reply to ${replyName}…`
                : command.clarification
                  ? "Answer the question…"
                  : "Tell Heed what to change…"
            }
            value={command.draft}
            maxLength={COMMAND_TEXT_LIMIT}
            autoComplete="off"
            onFocus={() => {
              reopen();
              setFocused(true);
            }}
            onBlur={() => {
              setLastActivity(Date.now());
              setFocused(false);
            }}
            onChange={(event) => {
              reopen();
              command.setDraft(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                if (command.historyOpen) return;
                if (replyName) exitReply();
                else event.currentTarget.blur();
              }
              if (event.key === "Enter" && event.nativeEvent.isComposing)
                event.preventDefault();
            }}
          />
          <button
            className="text-control command-send"
            disabled={!command.draft.trim()}
          >
            Send
          </button>
        </form>
      </div>
      {!replyName && !command.clarification && (
        <div className="command-examples" aria-label="Example commands">
          {[
            "what needs me?",
            "what is blocked?",
            "zoom into today",
            "edit guidance",
          ].map((example) => (
            <button
              key={example}
              type="button"
              disabled={!live}
              onClick={() => submit(example)}
            >
              {example}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
