import { Shortcuts } from "./Shortcuts";
import type { ShortcutList } from "@heedwork/core";
import { usePhone } from "./phone-layout";
import { useApi } from "./api";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  reverseAreas,
  COMMAND_BODY_BYTES_LIMIT,
  COMMAND_TEXT_LIMIT,
  projectIdentity,
  sameReply,
  VOICE_SECONDS,
} from "@heedwork/core";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type {
  CommandChange,
  CommandResult,
  CommandSuggestion,
  Item,
  Project,
  WorkspaceMutation,
} from "@heedwork/core";
import {
  ProjectBadge,
  projectColorsOf,
  type BadgeProject,
} from "./ProjectBadge";
import { voiceAvailable, voiceTranscript } from "./command-voice";
import { ToastRegion } from "./toasts";
import type { Toast, Toasts } from "./toasts";
import { CloseButton, useAction } from "./workspace-controls";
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
const STOPPED =
  "Stopped. Anything the command had already changed stays; check the workspace.";
const clarificationTooLong = `This request and its answers exceed ${COMMAND_TEXT_LIMIT} characters. Shorten your answer or use Cancel to restate the complete request.`;

type CommandContext = { selected?: string };

type ChatCanvas = {
  items: ReadonlyMap<string, Item>;
  projects: ReadonlyMap<string, Project>;
};

/** A change's name and project, with the colour the radar shows for it. */
type ChangeLabel = {
  name: string;
  shortName?: string;
  project?: Project;
  color?: string;
};

function labelled(
  name: string,
  project: Project | undefined,
  canvas: ChatCanvas,
): ChangeLabel {
  return {
    name,
    project,
    color:
      project &&
      projectIdentity(project, projectColorsOf(canvas.projects))?.color,
  };
}

export function commandChangeLabel(
  change: CommandChange,
  canvas: ChatCanvas,
): ChangeLabel | undefined {
  if (change.type === "guidance") return { name: "Guidance" };
  if (change.type === "unwanted_rule") return { name: "Not wanted" };
  if (change.type === "add_policy") return { name: "Adding items" };
  if (!change.id) return;
  if (change.type === "project") {
    const project = canvas.projects.get(change.id);
    return project && labelled(project.name, project, canvas);
  }
  const item = canvas.items.get(change.id);
  return (
    item && {
      ...labelled(item.title, canvas.projects.get(item.project_id), canvas),
      shortName: item.short_title?.trim() || undefined,
    }
  );
}

type Exchange = {
  id: number;
  text: string;
  sentAt: number;
  context: CommandContext;
  answerTo?: Clarification;
  /** A tapped suggestion, written for the command model. */
  suggested?: CommandSuggestion;
} & (
  | { status: "queued" | "thinking" }
  | { status: "failed"; error: string }
  | {
      status: "done";
      result: CommandResult;
      undoneAt?: number;
      localAdd?: boolean;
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

interface ChatState {
  exchanges: Exchange[];
  request?: Clarification;
}

function nextExchange({ exchanges, request }: ChatState) {
  // A clarification can only be advanced by a submission for its question.
  return exchanges.find(
    (entry) =>
      entry.status !== "done" &&
      (!request || entry.answerTo?.id === request.id),
  );
}

function replaceExchange(exchanges: Exchange[], next: Exchange) {
  return exchanges.map((entry) => (entry.id === next.id ? next : entry));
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

/**
 * A command run in the browser: its reply, what changed, and the mutation
 * that undoes it when the existing operations can express one.
 */
export type LocalCommandResult = Pick<CommandResult, "summary" | "changes"> & {
  undo?: WorkspaceMutation;
  localAdd?: boolean;
};

function isAddPrefix(text: string) {
  return /^add$/i.test(text.trim());
}

export function useCommandBar(
  save: SaveMutation,
  transcription: boolean,
  model: boolean,
  execute: (
    text: string,
    context: CommandContext,
  ) => Promise<string | LocalCommandResult | undefined>,
  getContext: () => CommandContext,
  getCanvas: () => ChatCanvas,
  notify: (text: string) => void,
  /**
   * Handles view commands and handoff replies before creating an exchange.
   * True clears the line without starting a chat or calling the model.
   */
  runLocal?: (text: string, shortcut?: boolean) => boolean | "keep-draft",
) {
  const { postJson, requestJson } = useApi();
  const line = useRef<HTMLInputElement>(null);
  const [{ draft, retainedTranscript }, setEditor] = useState<{
    draft: string;
    retainedTranscript?: string;
  }>({ draft: "" });
  const setDraft = useCallback((draft: string) => {
    setEditor((current) => ({ ...current, draft }));
  }, []);
  const [notice, setSummary] = useState("");
  const [chat, setChat] = useState<ChatState>({ exchanges: [] });
  // Admissions and async completions share a snapshot before React renders.
  const currentChat = useRef(chat);
  const { exchanges, request } = chat;
  function updateChat(next: ChatState) {
    currentChat.current = next;
    setChat(next);
  }
  const [historyOpen, setHistoryOpen] = useState(false);
  const [closedClarificationId, setClosedClarificationId] = useState<number>();
  // The command a reply's Undo takes back: a server command by its undo ID,
  // or a browser command by its inverse mutation.
  const [undoTarget, setUndoTarget] = useState<
    { id: number } & (
      | { undoId: string; mutation?: never }
      | { undoId?: never; mutation: WorkspaceMutation }
    )
  >();
  const [voice, setVoice] = useState<"listening" | "transcribing">();
  const [voiceError, setVoiceError] = useState("");
  const [validation, setValidation] = useState("");
  const [preferRecording, setPreferRecording] = useState(false);
  const sequence = useRef(0);
  const [latestId, setLatestId] = useState(0);
  const inFlight = useRef(false);
  // Stop aborts the request in flight; its exchange then reads "Stopped."
  const inFlightRequest = useRef<AbortController | null>(null);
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
  const head = nextExchange(chat);
  const busy =
    exchanges.some(({ status }) => status !== "done") || undoAction.busy;
  const canAnswer = Boolean(request && !head && !undoAction.busy);
  const queueFull =
    exchanges.length >= SESSION_LIMIT &&
    exchanges.every(
      (entry) => entry.status !== "done" || entry.id === request?.id,
    );

  // An untouched radar prefix can be replaced or cleared. Once edited,
  // it belongs to the person and carries its parent while it still matches.
  const prefillCount = useRef(0);
  const [prefilled, setPrefilled] = useState<{
    text: string;
    revision: number;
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
    setPrefilled({
      text,
      parentId,
      revision: ++prefillCount.current,
    });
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
    setHistoryOpen(false);
    input.setSelectionRange(prefilled.text.length, prefilled.text.length);
    if (window.matchMedia?.("(max-width: 760px)").matches)
      input.scrollIntoView?.({ block: "nearest", inline: "nearest" });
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
  }, [setDraft, untouched]);

  useEffect(
    () => () => {
      recording.current?.cancelled.abort();
      recording.current = null;
    },
    [],
  );

  function startVoice() {
    if (recording.current || retainedTranscript || (queueFull && !canAnswer))
      return;
    const answerTo = canAnswer ? request : undefined;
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
        if (text.trim())
          submitVoice(text.trim().slice(0, COMMAND_TEXT_LIMIT), answerTo);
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

  function submit(value = draft) {
    return enqueue(value, canAnswer ? request : undefined, "typed");
  }

  function submitAnswer(value: string) {
    if (canAnswer) enqueue(value, request, "option");
  }

  // Only the newest message can have suggestions. Sending any message uses
  // them up, even if it is later dismissed.
  const last = exchanges.at(-1);
  const suggestions =
    last?.status === "done" && last.id === latestId && !request
      ? (last.result.suggestions ?? [])
      : [];

  function submitSuggestion(from: Exchange, suggestion: CommandSuggestion) {
    if (sequence.current === from.id)
      enqueue(suggestion.text, undefined, "suggestion", {
        context: { selected: from.context.selected },
        suggestion,
      });
  }

  function enqueue(
    value: string,
    answerTo: Clarification | undefined,
    source: "shortcut" | "typed" | "option" | "spoken" | "suggestion",
    // A suggestion keeps the selection it was made for, and is never a reply
    // to an open question.
    suggested?: { context: CommandContext; suggestion: CommandSuggestion },
  ) {
    const text = value.trim();
    if (!text) return false;
    const local =
      !answerTo &&
      !suggested &&
      source !== "option" &&
      runLocal?.(text, source === "shortcut");
    if (local === "keep-draft") return false;
    if (local) {
      if (source === "typed") {
        setDraft("");
        setPrefilled(undefined);
      }
      setSummary("");
      setValidation("");
      return "view" as const;
    }
    // A handoff reply was handled locally above. Clarification answers may
    // also literally be "add", but a command needs a title even on Enter.
    if (!answerTo && !suggested && isAddPrefix(text)) return false;
    const current = currentChat.current;
    if (
      answerTo &&
      (answerTo !== current.request ||
        inFlight.current ||
        nextExchange(current))
    ) {
      setValidation(
        "The question changed. Review your answer before sending it again.",
      );
      return false;
    }
    const oldest = current.exchanges.find(
      (entry) => entry.status === "done" && entry.id !== current.request?.id,
    );
    if (current.exchanges.length >= SESSION_LIMIT && !oldest && !answerTo) {
      setValidation(
        "The command queue is full. Try again when a reply arrives.",
      );
      return false;
    }
    if (
      source !== "spoken" &&
      answerTo &&
      continuation(answerTo, text).text.length > COMMAND_TEXT_LIMIT
    ) {
      setValidation(clarificationTooLong);
      return false;
    }
    const context = suggested?.context ?? answerTo?.context ?? getContext();
    if (
      !answerTo &&
      source === "typed" &&
      prefilled &&
      text.startsWith(prefilled.text.trim())
    )
      context.selected = prefilled.parentId;
    const exchange: Exchange = {
      id: ++sequence.current,
      sentAt: Date.now(),
      text,
      context,
      answerTo,
      suggested: suggested?.suggestion,
      status: "queued",
    };
    // Keep an answer beside its question, but don't let consecutive new
    // commands grow the history into the radar's space.
    if (!answerTo && !suggested && current.exchanges.length)
      setHistoryOpen(false);
    setLatestId(exchange.id);
    const entries =
      current.exchanges.length >= SESSION_LIMIT && oldest
        ? current.exchanges.filter(({ id }) => id !== oldest.id)
        : current.exchanges;
    // An explicit answer can use one extra slot when the active question and
    // the paused queue occupy every slot.
    const index = answerTo
      ? entries.findIndex(({ id }) => id === answerTo.id) + 1
      : entries.length;
    updateChat({
      ...current,
      exchanges: [
        ...entries.slice(0, index),
        exchange,
        ...entries.slice(index),
      ],
    });
    if (source === "typed") {
      setDraft("");
      setPrefilled(undefined);
    }
    setSummary("");
    setValidation("");
    setVoiceError("");
    return true;
  }

  const submitVoice = useEffectEvent(
    (text: string, answerTo?: Clarification) => {
      if (enqueue(text, answerTo, "spoken")) return;
      setEditor((current) =>
        current.draft
          ? { ...current, retainedTranscript: text }
          : { ...current, draft: text },
      );
    },
  );

  function useTranscript() {
    setEditor((current) =>
      !current.draft && current.retainedTranscript
        ? { draft: current.retainedTranscript }
        : current,
    );
    line.current?.focus({ preventScroll: true });
  }

  function discardTranscript() {
    setEditor((current) => ({ draft: current.draft }));
  }

  const runExchange = useEffectEvent(async (exchange: Exchange) => {
    if (inFlight.current || nextExchange(currentChat.current) !== exchange)
      return;
    inFlight.current = true;
    const update = (next: Exchange) => {
      const current = currentChat.current;
      updateChat({
        ...current,
        exchanges: replaceExchange(current.exchanges, next),
      });
    };
    update({ ...exchange, status: "thinking" });
    const controller = new AbortController();
    inFlightRequest.current = controller;
    try {
      const before = getCanvas();
      const { context, answerTo } = exchange;
      const original = answerTo?.original ?? exchange.text;
      const followUp = answerTo && continuation(answerTo, exchange.text);
      const text = followUp?.text ?? exchange.text;
      if (text.length > COMMAND_TEXT_LIMIT)
        throw new Error(clarificationTooLong);

      const areas = exchange.suggested?.areas;
      if (areas)
        await save(
          { type: "SET_AREAS", input: areas },
          { callerReportsError: true },
        );
      const local: LocalCommandResult | string | undefined = areas
        ? {
            summary: "Grouped projects into Areas.",
            changes: areas.rows.map(({ id }) => ({ type: "project", id })),
            undo: { type: "SET_AREAS", input: reverseAreas(areas) },
          }
        : answerTo || exchange.suggested
          ? undefined
          : await execute(text, context);
      let result: CommandResult;
      if (local !== undefined || !model) {
        result = {
          ...(typeof local === "object"
            ? local
            : { summary: local ?? "", changes: [] }),
          needsClarification: false,
        };
      } else {
        const recent = answerTo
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
        // Stop settles at once, even if the fetch ignores the signal.
        result = await new Promise<CommandResult>((resolve, reject) => {
          if (controller.signal.aborted) return reject(new Error(STOPPED));
          controller.signal.addEventListener(
            "abort",
            () => reject(new Error(STOPPED)),
            { once: true },
          );
          postJson<CommandResult>("/api/command", body, controller.signal).then(
            resolve,
            reject,
          );
        });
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
      const nextRequest = result.needsClarification
        ? {
            id: exchange.id,
            original,
            replies: followUp?.replies ?? [],
            question: result.summary,
            context,
          }
        : undefined;
      if (typeof local === "object" && local.undo)
        setUndoTarget({ id: exchange.id, mutation: local.undo });
      if (local === undefined && result.changes.length) {
        setUndoTarget(
          result.undoId
            ? { id: exchange.id, undoId: result.undoId }
            : undefined,
        );
      }
      const after = getCanvas();
      // A model may offer the tapped suggestion again in other words.
      if (exchange.suggested && result.suggestions)
        result = {
          ...result,
          suggestions: result.suggestions.filter(
            ({ label, text }) =>
              !sameReply(label, exchange.suggested!.label) &&
              !sameReply(text, exchange.suggested!.text),
          ),
        };
      const labels = result.changes.map(
        (change) =>
          commandChangeLabel(change, after) ??
          commandChangeLabel(change, before),
      );
      const current = currentChat.current;
      const entries = replaceExchange(current.exchanges, {
        ...exchange,
        status: "done",
        result,
        localAdd: typeof local === "object" && local.localAdd,
        labels,
      });
      updateChat({
        request: nextRequest,
        exchanges:
          entries.length > SESSION_LIMIT
            ? entries.filter(({ id }) => id !== answerTo?.id)
            : entries,
      });
    } catch (cause) {
      update({
        ...exchange,
        status: "failed",
        error: controller.signal.aborted
          ? STOPPED
          : cause instanceof Error
            ? cause.message
            : "The request failed.",
      });
    } finally {
      inFlight.current = false;
      inFlightRequest.current = null;
    }
  });

  useEffect(() => {
    if (head?.status === "queued" && !undoAction.busy) void runExchange(head);
  }, [head, undoAction.busy]);

  /** Aborts the command in flight. Queued ones still follow. */
  function stop() {
    inFlightRequest.current?.abort();
  }

  function retry(id: number) {
    const current = currentChat.current;
    updateChat({
      ...current,
      exchanges: current.exchanges.map((entry) =>
        entry.id === id && entry.status === "failed"
          ? { ...entry, status: "queued" }
          : entry,
      ),
    });
  }

  function dismiss(id: number) {
    const current = currentChat.current;
    updateChat({
      ...current,
      exchanges: current.exchanges.filter(
        (entry) => entry.id !== id || entry.status !== "failed",
      ),
    });
  }

  function undo() {
    if (
      !undoTarget ||
      undoAction.busy ||
      recording.current ||
      inFlight.current ||
      currentChat.current.exchanges.some(({ status }) => status !== "done")
    )
      return;
    setVoiceError("");
    void undoAction.run(async () => {
      inFlight.current = true;
      try {
        await save(
          undoTarget.mutation ?? {
            type: "UNDO_COMMAND",
            input: { id: undoTarget.undoId },
          },
          { callerReportsError: true },
        );
      } finally {
        inFlight.current = false;
      }
      setUndoTarget(undefined);
      previous.current = [];
      const current = currentChat.current;
      updateChat({
        exchanges: current.exchanges.map((entry) =>
          entry.id === undoTarget.id && entry.status === "done"
            ? {
                ...entry,
                labels: [],
                undoneAt: Date.now(),
                result: {
                  summary: "Command undone.",
                  needsClarification: false,
                  changes: [],
                },
              }
            : entry,
        ),
      });
      if (current.exchanges.at(-1)?.id !== undoTarget.id)
        notify("Command undone.");
    });
  }

  function newCommand() {
    const current = currentChat.current;
    if (
      request &&
      request === current.request &&
      !nextExchange(current) &&
      !inFlight.current
    ) {
      setClosedClarificationId(request.id);
      updateChat({ exchanges: current.exchanges });
    }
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
    closedClarificationId,
    undoTarget,
    voice,
    canAnswer,
    queueFull,
    retainedTranscript,
    useTranscript,
    discardTranscript,
    error: validation || voiceError || undoAction.error,
    busy,
    /** A command is waiting for its reply, shown in the bar, not the chat. */
    working: head !== undefined && head.status !== "failed",
    queuedCount: exchanges.filter(({ status }) => status === "queued").length,
    stop,
    undoing: undoAction.busy,
    startVoice,
    stopVoice,
    cancelVoice,
    newCommand,
    prefill,
    clearPrefill,
    prefilled: untouched,
    prefillRevision: drafting ? prefilled?.revision : undefined,
    prefillHint:
      drafting && draft === prefilled?.text ? prefilled.text : undefined,
    /** Whether the line still starts with the prefix, edited or not. */
    drafting,
    submit,
    submitShortcut: (text: string) => enqueue(text, undefined, "shortcut"),
    submitAnswer,
    suggestions,
    submitSuggestion,
    retry,
    dismiss,
    undo,
    microphone: voiceAvailable(transcription),
    /** Whether a command model answers what the parser does not. */
    model,
  };
}

/** These links, unlike shortcuts, disappear when their context goes away. */
export function commandPrompts({
  rolledOver = 0,
  replyTo,
}: {
  rolledOver?: number;
  replyTo?: string;
}): string[] {
  return [
    ...(rolledOver > 0 ? ["review rolled over"] : []),
    ...(replyTo ? ["reply to " + replyTo] : []),
  ];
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

/**
 * A reply in full, as plain text: never clamped and never a button. A long
 * one scrolls inside its own box past about eight lines.
 */
function ReplyText({ text }: { text: string }) {
  return (
    <span className="chat-message chat-reply-text" data-full="true">
      {text}
    </span>
  );
}

type ChangeTarget = Partial<ChangeLabel> & { select?: () => void };

type Command = ReturnType<typeof useCommandBar>;

function ChatExchange({
  exchange,
  command,
  faded,
  latest,
  live,
  changeTarget,
  echoed = false,
  onPhoneSelect,
}: {
  exchange: Exchange;
  command: Command;
  faded?: boolean;
  /** Whether this is the newest exchange, the only one with suggestions. */
  latest: boolean;
  live: boolean;
  changeTarget: (change: CommandChange) => ChangeTarget;
  /** The message already shows in the card's head, beside the ×. */
  echoed?: boolean;
  onPhoneSelect?: () => void;
}) {
  const { id, status } = exchange;
  // Item links on read-only answers must never become mutations in the
  // conversation context or take over Undo. A clarification has its own choices.
  const targets: CommandChange[] =
    status !== "done"
      ? []
      : exchange.result.changes.length || exchange.result.needsClarification
        ? exchange.result.changes
        : [...new Set(exchange.result.mentions)].map((id) => ({
            type: "item",
            id,
          }));
  const rows = targets.map((change, index) => {
    const target = changeTarget(change);
    const label = target.name
      ? target
      : status === "done"
        ? exchange.labels[index]
        : undefined;
    const name =
      (onPhoneSelect && label?.shortName) || label?.name || change.type;
    return {
      name,
      fullName: label?.name ?? name,
      project: label?.project?.name,
      color: label?.color,
      select: target.select,
    };
  });
  // Only shorten the engine's exact plan action. Arbitrary reply labels may
  // have different effects, and the original text is always what gets sent.
  const proposal =
    onPhoneSelect &&
    status === "done" &&
    !exchange.result.changes.length &&
    !exchange.result.refusal &&
    rows.length > 0 &&
    /^\s*plan\s+(for\s+)?tomorrow\b/i.test(exchange.text) &&
    exchange.result.suggestions?.[0]?.label === "Schedule these for tomorrow";
  return (
    <article
      className="chat-exchange"
      data-faded={faded || status === "queued"}
      data-clarification={id === command.clarificationId || undefined}
    >
      {!echoed && (
        <div className="chat-user">
          <ChatMessage text={exchange.text} />
          {status === "queued" && <small>queued</small>}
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
            {proposal ? (
              <strong className="phone-plan-title">Tomorrow</strong>
            ) : (
              exchange.result.summary && (
                <div role="status">
                  <ReplyText text={exchange.result.summary} />
                </div>
              )
            )}
            <div className="chat-actions">
              {rows.map(({ name, fullName, project, color, select }, index) => {
                let displayedName = name;
                if (onPhoneSelect) {
                  const matches = rows.filter((row) => row.name === name);
                  if (
                    matches.some(
                      (row) =>
                        row.project === project && row.fullName !== fullName,
                    )
                  )
                    displayedName = fullName;
                  if (project && matches.some((row) => row.project !== project))
                    displayedName += " (" + project + ")";
                }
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
                    onClick={() => {
                      onPhoneSelect?.();
                      select();
                    }}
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
                    disabled={!live || !command.canAnswer}
                    onClick={() => command.submitAnswer(option)}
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
                  className="text-control chat-cancel"
                  disabled={!command.canAnswer}
                  onClick={command.newCommand}
                >
                  Cancel
                </button>
              )}
              {id === command.undoTarget?.id && (
                <Undo command={command} live={live} />
              )}
            </div>
            {proposal && (
              <div role="status" className="phone-plan-reason">
                <ReplyText
                  text={exchange.result.summary.replace(/^.+? Why: (?=\S)/, "")}
                />
              </div>
            )}
            {latest && command.suggestions.length > 0 && (
              <div
                className="chat-suggestions"
                role="group"
                aria-label="Suggested replies"
              >
                {command.suggestions.map((suggestion, index) => (
                  <button
                    key={suggestion.text}
                    type="button"
                    // The first is what the reply proposes: a real primary
                    // button. Any others are secondary alternatives.
                    className="chat-suggestion"
                    // Keep the quick prompts in place until the click lands.
                    onMouseDown={(event) => event.preventDefault()}
                    data-primary={index === 0 || undefined}
                    disabled={!live}
                    onClick={(event) => {
                      // The chip is about to go. Keep focus in the chat,
                      // without opening the phone keyboard on a tap.
                      const next =
                        event.detail === 0
                          ? command.line.current
                          : event.currentTarget.closest<HTMLElement>(
                              ".chat-thread",
                            );
                      command.submitSuggestion(exchange, suggestion);
                      next?.focus({ preventScroll: true });
                    }}
                  >
                    {proposal &&
                    index === 0 &&
                    suggestion.label === "Schedule these for tomorrow"
                      ? `Schedule ${rows.length} ${rows.length === 1 ? "item" : "items"}`
                      : suggestion.label}
                  </button>
                ))}
              </div>
            )}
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

// Keep the destination outside the ellipsized title. The complete result
// remains available in the sheet, including after the strip times out.
function phoneSummary(summary: string) {
  const match = /^(Moved|Added) “(.+)” to (.+)\.$/u.exec(summary);
  if (!match) return shortOutcome(summary);
  const [, verb, title, where] = match;
  const destination =
    verb === "Added" ? where.replace(/^Inbox for /u, "") : where;
  return (
    <>
      <span>
        {verb} “{title}”
      </span>{" "}
      <span>→ {destination}</span>
    </>
  );
}

function PhoneOutcome({
  outcome,
  fullText,
  summary,
  expand,
  expanded = false,
  collapseStrip,
  busy = false,
  children,
}: {
  outcome?: React.Ref<HTMLButtonElement>;
  fullText: string;
  summary: React.ReactNode;
  expand: () => void;
  expanded?: boolean;
  collapseStrip: () => void;
  busy?: boolean;
  children: React.ReactNode;
}) {
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const [interacting, setInteracting] = useState(false);
  const hideStrip = useEffectEvent(collapseStrip);
  useEffect(() => {
    if (expanded || interacting || busy) return;
    const timer = window.setTimeout(() => hideStrip(), 8000);
    return () => clearTimeout(timer);
  }, [expanded, interacting, busy]);

  return (
    <div
      className="phone-outcome"
      role="status"
      // Blurring the input hides quick prompts and moves the strip between
      // pointer down and click, so a first tap on Undo would miss.
      onMouseDown={(event) => event.preventDefault()}
      onFocus={(event) =>
        setInteracting(event.target.matches(":focus-visible"))
      }
      onBlur={() => setInteracting(false)}
      onTouchStart={(event) => {
        const touch = event.touches[0];
        swipe.current = { x: touch.clientX, y: touch.clientY };
        setInteracting(true);
      }}
      onTouchCancel={() => {
        swipe.current = null;
        setInteracting(false);
      }}
      onTouchEnd={(event) => {
        const start = swipe.current;
        swipe.current = null;
        setInteracting(false);
        const touch = event.changedTouches[0];
        if (
          start &&
          Math.abs(touch.clientX - start.x) > 48 &&
          Math.abs(touch.clientX - start.x) > Math.abs(touch.clientY - start.y)
        )
          collapseStrip();
      }}
      onKeyDown={(event) => {
        if (expanded && event.key === "Escape") {
          event.stopPropagation();
          expand();
        }
      }}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={fullText}
        ref={outcome}
        onClick={expand}
      >
        {summary}
      </button>
      {children}
      <button
        type="button"
        className="phone-outcome-close"
        aria-label="Dismiss result"
        onClick={collapseStrip}
      >
        ×
      </button>
    </div>
  );
}

function PhoneAction({
  toast,
  dismiss,
  collapse,
}: {
  toast: Toast;
  dismiss: Toasts["dismiss"];
  collapse: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <PhoneOutcome
      fullText={toast.text}
      summary={
        expanded || !toast.text.startsWith("Moved “")
          ? toast.text
          : phoneSummary(toast.text)
      }
      expanded={expanded}
      expand={() => setExpanded(!expanded)}
      collapseStrip={collapse}
    >
      <button
        type="button"
        className="text-control"
        onClick={() => {
          toast.undo?.();
          dismiss(toast.id);
        }}
      >
        Undo
      </button>
    </PhoneOutcome>
  );
}

function Conversation({
  shortcuts,
  pin,
  command,
  live,
  changeTarget,
  collapsed,
  phone,
  reopen,
  close,
  collapseStrip,
}: {
  shortcuts?: ShortcutList;
  pin?: (text: string) => void;
  command: Command;
  live: boolean;
  changeTarget: (change: CommandChange) => ChangeTarget;
  collapsed: boolean;
  phone: boolean;
  reopen: () => void;
  collapseStrip: () => void;
  /** Hides the card, compact or open. */
  close: () => void;
}) {
  const {
    exchanges,
    head,
    historyOpen,
    setHistoryOpen,
    closedClarificationId,
    clarificationId,
  } = command;
  const completed = exchanges.filter((entry) => entry.status === "done");
  const last = completed.at(-1);
  // Keep the previous exchange only when the follow-up needs its context.
  const foldPrevious =
    head && head.status !== "failed" && !head.answerTo && !head.suggested;
  const latest =
    last?.id === closedClarificationId || foldPrevious ? undefined : last;
  const earlierCount = completed.length - (latest ? 1 : 0);
  const pending = exchanges.filter((entry) => entry.status !== "done");
  const scroll = useRef<HTMLDivElement>(null);
  const historyId = useId();
  const [expanded, setExpanded] = useState<number>();
  const outcome = useRef<HTMLButtonElement>(null);
  const expandedOutcome =
    phone && expanded !== undefined && expanded === latest?.id && !historyOpen;
  const wasExpanded = useRef(false);
  const strip =
    phone &&
    latest &&
    !historyOpen &&
    !head &&
    !latest.result.needsClarification &&
    (latest.result.changes.length ||
      latest.undoneAt ||
      latest.localAdd ||
      latest.id === command.undoTarget?.id ||
      collapsed) &&
    (expanded !== latest.id || collapsed)
      ? latest
      : undefined;
  // The tapped button unmounts on expansion. Transfer focus to the sheet,
  // not the input (which would raise the keyboard), and back on dismissal.
  useLayoutEffect(() => {
    if (expandedOutcome) scroll.current?.focus({ preventScroll: true });
    else if (wasExpanded.current && document.activeElement === document.body)
      outcome.current?.focus({ preventScroll: true });
    wasExpanded.current = expandedOutcome;
  }, [expandedOutcome]);

  function dismiss() {
    if (expandedOutcome) setExpanded(undefined);
    else close();
  }

  useLayoutEffect(() => {
    const panel = scroll.current;
    if (!panel) return;
    const question =
      !historyOpen && panel.querySelector("[data-clarification]");
    if (question) {
      panel.scrollTop +=
        question.getBoundingClientRect().top -
        panel.getBoundingClientRect().top;
      return;
    }
    function scrollToEnd() {
      if (panel) panel.scrollTop = panel.scrollHeight;
    }
    if (
      !historyOpen &&
      panel.children.length === 1 &&
      !panel.hasAttribute("data-pending")
    )
      panel.scrollTop = 0;
    else scrollToEnd();
    if (historyOpen && typeof ResizeObserver !== "undefined") {
      // The visible viewport can shrink after focus opens the phone keyboard.
      const observer = new ResizeObserver(scrollToEnd);
      observer.observe(panel);
      return () => observer.disconnect();
    }
  }, [historyOpen, exchanges, clarificationId]);

  // Nothing to read yet: the bar says "Working…" instead of an empty card.
  if (!exchanges.some(({ status }) => status === "done" || status === "failed"))
    return null;
  if (strip) {
    return (
      <PhoneOutcome
        key={strip.id}
        outcome={outcome}
        fullText={strip.result.summary || strip.text}
        summary={phoneSummary(strip.result.summary) || strip.text}
        expand={() => setExpanded(strip.id)}
        collapseStrip={collapseStrip}
        busy={command.undoing}
      >
        {strip.id === command.undoTarget?.id && (
          <Undo command={command} live={live} />
        )}
      </PhoneOutcome>
    );
  }
  if (!phone && !historyOpen && collapsed && latest && !head) {
    return (
      <div
        className="chat-idle"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
      >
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

  const visible = historyOpen
    ? exchanges
    : [...(latest ? [latest] : []), ...pending];
  // A lone exchange's own message moves up beside the ×, small and on the
  // right, so the reply takes one line less of the radar's height.
  const echo = visible.length === 1 ? visible[0] : undefined;
  return (
    <section
      className={
        phone
          ? "command-conversation phone-reply-sheet"
          : "command-conversation"
      }
      data-open={historyOpen}
      aria-label="Command conversation"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        // This Escape only closes the card, not the view behind it.
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }}
    >
      <div className="chat-head">
        {!phone && !historyOpen && earlierCount > 0 && (
          <button
            type="button"
            className="text-control chat-earlier"
            onClick={() => {
              setHistoryOpen(true);
              scroll.current?.focus({ preventScroll: true });
            }}
            aria-expanded={false}
            aria-controls={historyId}
          >
            {earlierCount} earlier ›
          </button>
        )}
        {echo && (
          <span className="chat-echo" title={echo.text}>
            {echo.text}
          </span>
        )}
        {pin &&
          echo?.status === "done" &&
          !echo.answerTo &&
          !shortcuts?.some((entry) => entry.text === echo.text) &&
          !/^(?:save|edit|remove|rename) shortcut\b/i.test(echo.text) &&
          Array.from(echo.text).length <= 80 &&
          !/[\r\n]/.test(echo.text) && (
            <button
              type="button"
              className="text-control"
              onClick={() => pin(echo.text)}
            >
              Pin
            </button>
          )}
        <CloseButton
          label="Dismiss"
          onClick={(event) => {
            // Dismissing must not count as chat activity.
            event.stopPropagation();
            dismiss();
          }}
        />
      </div>
      <div
        id={historyId}
        className="chat-thread"
        ref={scroll}
        data-open={historyOpen}
        data-pending={
          (!historyOpen && foldPrevious && pending.length === 1) || undefined
        }
        tabIndex={historyOpen ? 0 : -1}
      >
        {visible.map((exchange) => (
          <ChatExchange
            key={exchange.id}
            latest={exchange === exchanges.at(-1)}
            faded={!historyOpen && exchange === latest && Boolean(head)}
            echoed={exchange === echo}
            onPhoneSelect={phone ? close : undefined}
            {...{ exchange, command, live, changeTarget }}
          />
        ))}
      </div>
    </section>
  );
}

export function CommandBar({
  command,
  toasts,
  dismissToast,
  live,
  replyName,
  replyContext,
  exitReply,
  dismissConversation,
  changeTarget,
  compact = false,
  compactHistory = false,
  shortcuts,
  shortcutScope,
  hideShortcuts = false,
  loading = false,
  promptList = [],
  showMentions,
  placeholder = "Tell Heed what to change…",
}: {
  command: Command;
  toasts: readonly Toast[];
  dismissToast: Toasts["dismiss"];
  live: boolean;
  replyName?: string;
  /** Which question a reply answers: who asked it, and the item. */
  replyContext?: {
    agent?: string;
    title: string;
    project?: BadgeProject;
  };
  exitReply: () => void;
  /** Lets the outer Escape stack dismiss a visible reply after focus moves away. */
  dismissConversation?: React.Ref<() => boolean>;
  changeTarget: (change: CommandChange) => ChangeTarget;
  /**
   * A single compact row without the prompt pills, used on a phone while the
   * list scrolls or during review. Focusing the line brings the pills back.
   */
  compact?: boolean;
  /** On heavy days the thread opens only through an explicit history control. */
  compactHistory?: boolean;
  shortcuts?: ShortcutList;
  shortcutScope?: string;
  hideShortcuts?: boolean;
  loading?: boolean;
  promptList?: readonly string[];
  /**
   * Called with the items the visible reply names, and with none once it is
   * dismissed, collapsed or followed by another message.
   */
  showMentions?: (ids: readonly string[]) => void;
  /** The empty line's placeholder, when not replying or answering. */
  placeholder?: string;
}) {
  const phone = usePhone();
  const input = command.line;
  // Outside the phone strip, quiet notes take the prompt row; the rest
  // stack above the chat card.
  // An answer awaiting dispatch has its own five-second clock and must
  // never lose its Undo when a new result takes over the phone strip.
  const isAction = (toast: Toast) => phone && toast.undo && !toast.handoff;
  const actions = toasts.filter(isAction);
  const actionToast = actions[0];
  const viewToasts = toasts
    .filter((toast) => toast.quiet && !isAction(toast))
    .slice(0, 1);
  const stacked = toasts.filter((toast) => !toast.quiet && !isAction(toast));
  // Dismissing an unrelated command must never take away a pending
  // handoff's only Undo while its five-second send timer is still running.
  const chatToasts = stacked.filter(({ handoff }) => !handoff);
  const dock = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const [focused, setFocused] = useState(false);
  // Focus on a revealed quick prompt keeps a compact line expanded, so the
  // prompt is still there when its click lands.
  const prompts = useRef<HTMLDivElement>(null);
  const [promptFocused, setPromptFocused] = useState(false);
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

  const {
    voice,
    exchanges,
    head,
    clarification,
    historyOpen,
    setHistoryOpen,
    error,
  } = command;

  function openHistory() {
    reopen();
    setHistoryOpen(true);
  }

  useEffect(() => {
    if (!historyOpen) return;
    function onClick(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      if (!dock.current?.contains(event.target)) setHistoryOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing) setHistoryOpen(false);
    }
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [historyOpen, setHistoryOpen]);

  // Any message, reply or toast after the dismissal, or opening the thread,
  // ends it. Every change to the chat makes a new exchanges array.
  const [closed, setClosed] = useState<{
    exchanges: typeof exchanges;
    strip?: boolean;
    retained?: number[];
  }>();
  if (
    closed &&
    (closed.exchanges !== exchanges ||
      (!closed.strip &&
        chatToasts.some(({ id }) => !closed.retained?.includes(id))) ||
      historyOpen ||
      (closed.strip && !phone))
  )
    setClosed(undefined);
  // Keep the latest direct action restorable until another action or
  // command takes its place. Never insert synthetic exchanges into history.
  const [direct, setDirect] = useState<{
    id: number;
    exchanges: typeof exchanges;
    hidden: boolean;
  }>();
  if (actionToast?.id !== direct?.id) {
    setDirect(actionToast && { id: actionToast.id, exchanges, hidden: false });
    if (actionToast && !head && !clarification && !historyOpen)
      setClosed({ exchanges });
  }
  const currentAction =
    actionToast && direct?.exchanges === exchanges ? actionToast : undefined;
  useEffect(() => {
    for (const older of actions) {
      if (older !== currentAction) dismissToast(older.id);
    }
  }, [actions, currentAction, dismissToast]);

  // A clarification owns the next input, and a failure blocks the queue.
  // Never leave these actions hidden as the person starts typing, even when
  // Escape left focus in the line and no new focus event will fire.
  function restoreAction() {
    if (clarification || head?.status === "failed") setClosed(undefined);
  }
  function focusLine() {
    if (currentAction && direct?.hidden && !replyName && !command.draft) {
      setDirect({ ...direct, hidden: false });
    } else if (phone && !replyName && !command.draft && closed?.strip) {
      reopen();
      setClosed(undefined);
    } else if (compactHistory || phone) restoreAction();
    else {
      // Restore just the current exchange, not the entire thread.
      reopen();
      setClosed(undefined);
    }
  }

  // While a new command runs, the line already shows Working and the queue
  // count. Don't bring a previous reply back just to fill the card.
  const showConversation =
    !closed &&
    (!currentAction || historyOpen || Boolean(head || clarification)) &&
    (historyOpen || exchanges.at(-1)?.id !== command.closedClarificationId) &&
    !(
      (compactHistory || phone) &&
      command.working &&
      !clarification &&
      !historyOpen
    );
  const cardShown =
    showConversation &&
    exchanges.some(({ status }) => status === "done" || status === "failed");

  function close() {
    for (const { id } of chatToasts) dismissToast(id);
    setHistoryOpen(false);
    setClosed({ exchanges });
  }

  useLayoutEffect(() => {
    const node = overlay.current;
    if (!closed || !node) return;
    // Focus was in the card. Keep its place without opening the thread.
    if (document.activeElement === document.body)
      node.focus({ preventScroll: true });
  }, [closed]);

  const latest = exchanges.at(-1);
  const collapsed = latest !== undefined && latest.id === collapsedId;
  useImperativeHandle(dismissConversation, () => () => {
    if (!overlay.current?.querySelector(".command-conversation, .chat-idle"))
      return false;
    close();
    return true;
  });
  // Keep the persistent chip clear of the radar toolbar, even when the
  // toolbar wraps into several rows on a narrow desktop. Moving the overlay
  // rather than the dock keeps the radar geometry and toast stacking intact.
  useLayoutEffect(() => {
    const node = overlay.current;
    const toolbar = node
      ?.closest(".attention-app")
      ?.querySelector(".radar-footer");
    if (
      phone ||
      !collapsed ||
      historyOpen ||
      !node ||
      !toolbar ||
      !node.querySelector(".chat-idle") ||
      typeof ResizeObserver === "undefined"
    )
      return;
    let offset = 0;
    function fit() {
      if (!node || !toolbar) return;
      const bottom = node.getBoundingClientRect().bottom - offset;
      const { top, height } = toolbar.getBoundingClientRect();
      offset = height > 0 ? Math.min(0, top - bottom - 6) : 0;
      node.style.setProperty("--idle-reply-offset", `${offset}px`);
    }
    const resize = new ResizeObserver(fit);
    resize.observe(node);
    resize.observe(toolbar);
    // The radar card changes height when the viewport or header changes.
    const frame = toolbar.closest(".radar-frame");
    if (frame) resize.observe(frame);
    fit();
    return () => {
      resize.disconnect();
      node.style.removeProperty("--idle-reply-offset");
    };
  });

  const dismissOnRadar = useEffectEvent((event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest(".radar")) {
      // Selecting work dismisses the reply, not unrelated Undo controls.
      setHistoryOpen(false);
      setClosed({ exchanges, retained: chatToasts.map(({ id }) => id) });
    }
  });
  useEffect(() => {
    if (phone || !cardShown || collapsed) return;
    const app = dock.current?.closest(".attention-app");
    const onClick = (event: Event) => {
      if (event instanceof MouseEvent) dismissOnRadar(event);
    };
    app?.addEventListener("click", onClick, true);
    return () => app?.removeEventListener("click", onClick, true);
  }, [phone, cardShown, collapsed]);

  // A quick prompt whose reply is on screen is not offered again under it.
  const answeredPrompt =
    latest && showConversation && (historyOpen || !collapsed)
      ? latest.text.trim().toLowerCase()
      : undefined;
  // A clarification can have unrelated messages queued behind it.
  const activeReply = clarification
    ? exchanges.find(({ id }) => id === command.clarificationId)
    : latest;
  const mentions =
    showConversation &&
    !collapsed &&
    activeReply?.status === "done" &&
    !activeReply.localAdd &&
    activeReply.id !== command.closedClarificationId
      ? [
          ...new Set([
            ...(activeReply.result.mentions ?? []),
            ...activeReply.result.changes.flatMap((change) =>
              change.type === "item" && change.id ? [change.id] : [],
            ),
          ]),
        ]
      : [];
  const mentionKey = mentions.join(" ");
  const reportMentions = useEffectEvent((ids: readonly string[]) =>
    showMentions?.(ids),
  );
  useEffect(() => {
    reportMentions(mentionKey ? mentionKey.split(" ") : []);
  }, [mentionKey]);
  useEffect(() => () => reportMentions([]), []);
  // Measure only while the reply names work. The radar applies its
  // highlights after the reply renders, and can move them during zoom.
  useLayoutEffect(() => {
    const node = overlay.current;
    const chart = node
      ?.closest(".attention-app")
      ?.querySelector(".radar-chart");
    if (
      phone ||
      !mentionKey ||
      !node ||
      !chart ||
      typeof ResizeObserver === "undefined"
    )
      return;
    function fit() {
      if (!node || !chart) return;
      const card = node.querySelector(".command-conversation");
      if (!card) return;
      const { left, right, bottom } = card.getBoundingClientRect();
      const edge = chart.getBoundingClientRect().bottom;
      let room = 260;
      for (const target of chart.querySelectorAll("[data-highlighted]")) {
        const rect = target.getBoundingClientRect();
        if (rect.left < right && rect.right > left && rect.top < edge)
          room = Math.min(room, bottom - Math.min(edge, rect.bottom) - 6);
      }
      node.style.setProperty("--reply-room", Math.max(64, room) + "px");
    }
    const resize = new ResizeObserver(fit);
    resize.observe(chart);
    resize.observe(node);
    const changes = new MutationObserver(fit);
    changes.observe(chart, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-highlighted", "transform"],
    });
    chart.addEventListener("transitionend", fit);
    fit();
    return () => {
      resize.disconnect();
      changes.disconnect();
      chart.removeEventListener("transitionend", fit);
      node.style.removeProperty("--reply-room");
    };
  }, [phone, mentionKey]);

  // Sending normally leaves focus in the input. Only interacting with the
  // confirmation itself should keep it on screen. Start at arrival, not send.
  const confirmation =
    !phone &&
    latest?.status === "done" &&
    !latest.result.refusal &&
    !latest.result.suggestions?.length &&
    (latest.result.changes.length > 0 ||
      latest.localAdd ||
      latest.undoneAt !== undefined);
  useEffect(() => {
    const card = overlay.current?.querySelector(".command-conversation");
    if (
      !confirmation ||
      !latest ||
      !card ||
      historyOpen ||
      head ||
      clarification ||
      collapsed ||
      !cardShown
    )
      return;
    const id = latest.id;
    let timer: number | undefined;
    function schedule() {
      window.clearTimeout(timer);
      if (!card?.matches(":hover, :focus-within"))
        timer = window.setTimeout(() => setCollapsedId(id), 6000);
    }
    const events = ["mouseenter", "mouseleave", "focusin", "focusout"];
    for (const event of events) card.addEventListener(event, schedule);
    schedule();
    return () => {
      window.clearTimeout(timer);
      for (const event of events) card.removeEventListener(event, schedule);
    };
  }, [
    confirmation,
    latest,
    historyOpen,
    head,
    clarification,
    collapsed,
    cardShown,
    lastActivity,
  ]);

  useEffect(() => {
    if (!latest || head || clarification || focused || collapsed) return;
    if (
      !phone &&
      latest.status === "done" &&
      (confirmation ||
        latest.result.refusal ||
        latest.result.suggestions?.length)
    )
      return;
    const { id, sentAt } = latest;
    const undoneAt = latest.status === "done" ? latest.undoneAt : undefined;
    const idleMs = undoneAt !== undefined && !historyOpen ? 8000 : CHAT_IDLE_MS;
    const inactiveFor = () =>
      Date.now() - Math.max(undoneAt ?? sentAt, lastActivity);
    // One deadline while unfocused. The timestamp also handles delayed tabs.
    function checkIdle() {
      if (inactiveFor() >= idleMs) {
        setCollapsedId(id);
        setHistoryOpen(false);
      }
    }
    checkIdle();
    const timer = window.setTimeout(
      checkIdle,
      Math.max(0, idleMs - inactiveFor()),
    );
    document.addEventListener("visibilitychange", checkIdle);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkIdle);
    };
  }, [
    latest,
    phone,
    confirmation,
    head,
    clarification,
    focused,
    collapsed,
    lastActivity,
    historyOpen,
    setHistoryOpen,
  ]);

  function submit(text?: string) {
    if (command.submit(text) === true) reopen();
  }

  // Suggestions sit above the line, so Tab has to be led to them and back.
  function tabThroughSuggestions(event: ReactKeyboardEvent) {
    if (
      event.key !== "Tab" ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    )
      return;
    const chips = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        ".chat-suggestion:not(:disabled)",
      ),
    ];
    if (!chips.length) return;
    if (event.target === input.current && !event.shiftKey) {
      event.preventDefault();
      chips[0].focus();
    } else if (event.target === chips[0] && event.shiftKey) {
      event.preventDefault();
      input.current?.focus({ preventScroll: true });
    } else if (event.target === chips.at(-1) && !event.shiftKey) {
      // The browser then moves on from the line, to Send.
      input.current?.focus({ preventScroll: true });
    }
  }

  const message =
    voice === "listening"
      ? "Listening…"
      : voice === "transcribing"
        ? "Transcribing…"
        : command.notice;
  const promptsAllowed = !hideShortcuts;
  const entries = useMemo(
    () =>
      shortcuts?.filter(
        (entry) =>
          command.model || entry.text.toLowerCase() !== "plan tomorrow",
      ),
    [shortcuts, command.model],
  );
  const disabled =
    !live ||
    !!command.voice ||
    !!command.retainedTranscript ||
    command.queueFull ||
    !!command.clarification;
  function runShortcut(text: string) {
    if (disabled) return;
    if (replyName) exitReply();
    manageShortcut(text);
  }
  function manageShortcut(text: string) {
    if (!disabled && command.submitShortcut(text) === true) reopen();
  }
  function fillShortcut(text: string) {
    if (disabled) return;
    if (replyName) exitReply();
    command.setDraft(text);
    input.current?.focus({ preventScroll: true });
  }

  // A prompt that unmounts or turns disabled while focused fires no blur.
  if (promptFocused && (!promptsAllowed || !live)) setPromptFocused(false);
  const condensed = compact && !focused && !promptFocused && !command.draft;
  const showPrompts = promptsAllowed && (!phone || focused || promptFocused);
  // Keep the shortcuts row in flow; view Undo floats with other replies.
  const stackView =
    !phone && (showPrompts || (cardShown && (!collapsed || historyOpen)));
  const typed = Boolean(command.draft.trim());
  const incompleteAdd =
    !replyName && !command.canAnswer && isAddPrefix(command.draft);
  const stoppable = command.working && !typed;
  const action = typed
    ? "send"
    : stoppable
      ? "stop"
      : command.microphone
        ? "mic"
        : "send";
  return (
    <div className="command-bar" data-compact={condensed || undefined}>
      {!stackView && viewToasts.length > 0 && (
        <ToastRegion
          className="view-toast"
          label="View"
          list={viewToasts}
          dismiss={dismissToast}
        />
      )}
      {showPrompts && (
        <div
          ref={prompts}
          className="command-prompts"
          role="group"
          aria-label="Quick prompts"
          // Pressing a prompt keeps focus in the line, so a compact line
          // does not collapse before the click.
          onMouseDown={(event) => {
            if (phone) event.preventDefault();
          }}
          onFocus={() => setPromptFocused(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              setPromptFocused(false);
          }}
        >
          {promptList
            .filter((prompt) => prompt.toLowerCase() !== answeredPrompt)
            .map((prompt) => (
              <button
                type="button"
                key={prompt}
                className="prompt-pill contextual"
                disabled={disabled}
                onClick={() => runShortcut(prompt)}
              >
                {prompt}
              </button>
            ))}
          {!loading && entries && (
            <Shortcuts
              entries={entries}
              activationScope={JSON.stringify([
                shortcutScope,
                command.draft,
                command.working,
              ])}
              disabled={disabled}
              run={runShortcut}
              manage={manageShortcut}
              fill={fillShortcut}
            />
          )}
        </div>
      )}
      <div
        className="command-dock"
        ref={dock}
        onKeyDown={tabThroughSuggestions}
        onBlur={(event) => {
          if (
            !command.draft.trim() &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            setHistoryOpen(false);
        }}
      >
        <div
          className="command-overlay"
          ref={overlay}
          tabIndex={closed ? -1 : undefined}
          onClick={reopen}
        >
          {stackView && viewToasts.length > 0 && (
            <ToastRegion
              label="View"
              list={viewToasts}
              dismiss={dismissToast}
            />
          )}
          <ToastRegion list={stacked} dismiss={dismissToast} />
          {currentAction && direct && !direct.hidden && !historyOpen && (
            <PhoneAction
              key={currentAction.id}
              toast={currentAction}
              dismiss={dismissToast}
              collapse={() => setDirect({ ...direct, hidden: true })}
            />
          )}
          {showConversation && (
            <Conversation
              {...{ command, live, changeTarget, collapsed, close, phone }}
              shortcuts={shortcuts}
              pin={
                entries && !hideShortcuts && !disabled
                  ? (text) => manageShortcut("save shortcut: " + text)
                  : undefined
              }
              reopen={openHistory}
              collapseStrip={() => setClosed({ exchanges, strip: true })}
            />
          )}
          {command.retainedTranscript && (
            <div
              className="command-feedback"
              role="group"
              aria-label="Unsent transcript"
            >
              <p>
                <ChatMessage text={command.retainedTranscript} />
              </p>
              <button
                type="button"
                className="text-control"
                disabled={Boolean(command.draft)}
                onClick={command.useTranscript}
              >
                Use transcript
              </button>
              <button
                type="button"
                className="text-control"
                onClick={command.discardTranscript}
              >
                Discard transcript
              </button>
            </div>
          )}
          {(error || message || replyName) && (
            <div className="command-feedback">
              {error && <p role="alert">{error}</p>}
              {message && <p role="status">{message}</p>}
              {replyContext && (
                <p className="command-reply-context" role="status">
                  <span>
                    Replying to {replyContext.agent ?? "the agent"}
                    {" · "}
                  </span>
                  {replyContext.project && (
                    <>
                      <ProjectBadge
                        project={replyContext.project}
                        title={replyContext.project.name}
                      />
                      <span className="sr-only">
                        {replyContext.project.name}:{" "}
                      </span>
                    </>
                  )}
                  <span className="command-reply-title">
                    {replyContext.title}
                  </span>
                </p>
              )}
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
          // On a phone the bar shows one button: the microphone while the
          // line is empty, Send once there is text, Stop while working.
          data-action={action}
          onSubmit={(event) => {
            event.preventDefault();
            input.current?.focus({ preventScroll: true });
            submit();
          }}
        >
          {command.prefillRevision !== undefined && (
            <span
              key={command.prefillRevision}
              className="command-prefill-highlight"
              aria-hidden="true"
            />
          )}
          {command.microphone && (
            <button
              type="button"
              className="subtle command-mic"
              aria-label="Hold to speak"
              title="Hold to speak"
              aria-pressed={voice === "listening"}
              disabled={
                !live ||
                voice === "transcribing" ||
                (!voice &&
                  (Boolean(command.retainedTranscript) ||
                    (command.queueFull && !command.canAnswer)))
              }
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
          {!command.microphone && (
            <span className="command-prompt" aria-hidden="true">
              ›
            </span>
          )}
          <div className="command-field">
            {command.working && !command.draft && (
              <div
                className="command-working"
                role="status"
                aria-label="Working"
              >
                <span className="command-spinner" aria-hidden="true" />
                Working…
                {command.queuedCount > 0 && (
                  <small> · {command.queuedCount} queued</small>
                )}
              </div>
            )}
            {command.prefillHint && (
              <div className="command-prefill-hint">
                <span aria-hidden="true">{command.prefillHint}</span>
                <span id={hintId}>type a title…</span>
              </div>
            )}
            <input
              ref={input}
              aria-label="Workspace command"
              aria-describedby={command.prefillHint ? hintId : undefined}
              enterKeyHint="send"
              placeholder={
                command.working
                  ? ""
                  : replyName
                    ? `Reply to ${replyName}…`
                    : command.canAnswer
                      ? "Answer the question…"
                      : placeholder
              }
              value={command.draft}
              maxLength={COMMAND_TEXT_LIMIT}
              autoComplete="off"
              onFocus={() => {
                focusLine();
                setFocused(true);
              }}
              onClick={focusLine}
              onBlur={(event) => {
                setLastActivity(Date.now());
                setFocused(false);
                if (prompts.current?.contains(event.relatedTarget))
                  setPromptFocused(true);
              }}
              onChange={(event) => {
                reopen();
                restoreAction();
                if (compactHistory) setHistoryOpen(false);
                command.setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "ArrowUp" &&
                  !event.nativeEvent.isComposing &&
                  !event.altKey &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.shiftKey &&
                  !command.draft &&
                  !replyName &&
                  exchanges.length > 0
                ) {
                  event.preventDefault();
                  openHistory();
                }
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  if (replyName) {
                    event.preventDefault();
                    event.stopPropagation();
                    exitReply();
                  } else if (!command.draft.trim() && cardShown) {
                    // An empty line's Escape dismisses the card above it,
                    // and only that; focus stays in the line.
                    event.preventDefault();
                    event.stopPropagation();
                    close();
                  } else if (!(historyOpen && exchanges.length))
                    event.currentTarget.blur();
                }
                if (event.key === "Enter" && event.nativeEvent.isComposing)
                  event.preventDefault();
              }}
            />
          </div>
          {stoppable ? (
            <button
              type="button"
              className="command-send command-stop"
              onClick={() => {
                command.stop();
                input.current?.focus({ preventScroll: true });
              }}
            >
              Stop
            </button>
          ) : (
            <button className="command-send" disabled={!typed || incompleteAdd}>
              Send
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
