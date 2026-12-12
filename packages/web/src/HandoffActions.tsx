export type PendingAnswer = { text: string; dispatched: boolean };

/** Keep even wrapped options in flow for sizing, but not in the tab order
 * or accessibility tree. The countdown toast owns the only Undo. */
export function HandoffActions({
  label,
  pending,
  options,
  disabled,
  replyDisabled,
  answer,
  reply,
  finish,
}: {
  label?: string;
  pending?: PendingAnswer;
  options: readonly string[];
  disabled: boolean;
  replyDisabled: boolean;
  answer: (text: string) => void;
  reply: () => void;
  finish?: () => void;
}) {
  return (
    <div className="attention-answers handoff-actions">
      <div
        className="handoff-buttons"
        inert={!!pending}
        aria-hidden={pending ? true : undefined}
        role={label ? "group" : undefined}
        aria-label={label}
      >
        {options.map((option, index) => (
          <button
            key={index}
            type="button"
            disabled={disabled}
            onClick={() => answer(option)}
          >
            {option}
          </button>
        ))}
        <button
          type="button"
          disabled={disabled || replyDisabled}
          onClick={reply}
        >
          Reply…
        </button>
        {finish && (
          <button type="button" onClick={finish}>
            Mark done
          </button>
        )}
      </div>
      {pending && (
        <div className="handoff-preview">
          <span>{pending.dispatched ? "Awaiting confirmation" : "Queued"}</span>
          <span title={pending.text}>“{pending.text}”</span>
        </div>
      )}
    </div>
  );
}
