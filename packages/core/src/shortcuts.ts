import { z } from "zod";

const line = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\r\n]+$/)
  .refine((value) => Array.from(value).length <= 80);
export const ShortcutListSchema = z
  .array(z.strictObject({ label: line, text: line }))
  .max(12)
  .refine(
    (entries) =>
      new Set(entries.map((entry) => key(entry.label))).size === entries.length,
  );
export type ShortcutList = z.infer<typeof ShortcutListSchema>;
export const ShortcutCommandSchema = z.strictObject({
  command: z.string().trim().min(1).max(700),
});
export const ShortcutChangeSchema = z.strictObject({
  before: ShortcutListSchema,
  after: ShortcutListSchema,
});
export const defaultShortcuts: ShortcutList = [
  "plan tomorrow",
  "edit guidance",
].map((text) => ({ label: text, text }));
const key = (label: string) => label.normalize().toLowerCase();
function unquote(value: string): string {
  if (!value.startsWith('"')) return value.trim();
  try {
    const decoded: unknown = JSON.parse(value);
    if (typeof decoded === "string") return decoded.trim();
  } catch {
    /* handled below */
  }
  throw new Error("Shortcut: check the quoted label.");
}

// Quoting also permits names containing delimiters such as " to " and " after ".
const quoted = String.raw`"(?:[^"\\]|\\.)*"`;
const save = new RegExp(
  `^(save|edit) shortcut(?: +(${quoted}))? *: *(.*)$`,
  "i",
);
const rename = new RegExp(
  `^rename shortcut +(${quoted}|[^"].*?) +to +(.+)$`,
  "i",
);
const move = new RegExp(`^move +(${quoted}|[^"].*?) +after +(.+)$`, "i");

export function shortcutEdit(command: string, before: ShortcutList) {
  const after = before.slice();
  const find = (raw: string) => {
    const label = unquote(raw);
    const index = after.findIndex((entry) => key(entry.label) === key(label));
    if (index < 0) throw new Error("Shortcut: no matching label.");
    return index;
  };
  const write = save.exec(command);
  const remove = /^remove shortcut +(.+)$/i.exec(command);
  const relabel = rename.exec(command);
  const first = /^put +(.+) +first$/i.exec(command);
  const afterMatch = move.exec(command);
  let summary: string;
  if (write) {
    const text = write[3].trim();
    const label = write[2] ? unquote(write[2]) : text;
    if (write[1].toLowerCase() === "edit") {
      if (!write[2])
        throw new Error('Shortcut: use edit shortcut "label": command.');
      const index = find(write[2]);
      after[index] = { ...after[index], text };
      summary = "Edited shortcut.";
    } else {
      after.push({ label, text });
      summary = "Saved shortcut.";
    }
  } else if (remove) {
    after.splice(find(remove[1]), 1);
    summary = "Removed shortcut.";
  } else if (relabel) {
    const index = find(relabel[1]);
    after[index] = { ...after[index], label: unquote(relabel[2]) };
    summary = "Renamed shortcut.";
  } else if (first || afterMatch) {
    const raw = (first ?? afterMatch)![1];
    // Unquoted placement also names projects. Don't shadow existing commands.
    if (
      !raw.startsWith('"') &&
      !before.some((entry) => key(entry.label) === key(raw.trim()))
    )
      return;
    const [entry] = after.splice(find(raw), 1);
    after.splice(afterMatch ? find(afterMatch[2]) + 1 : 0, 0, entry);
    summary = "Moved shortcut.";
  } else if (/^(?:save|edit|rename|remove) shortcut\b/i.test(command)) {
    throw new Error(
      'Shortcut: check the label and command, e.g. save shortcut "label": command.',
    );
  } else return;
  if (after.length > 12)
    throw new Error("Shortcut: keep at most 12 shortcuts.");
  if (!ShortcutListSchema.safeParse(after).success)
    throw new Error(
      "Shortcut: use unique labels and 1–80 characters per label and command.",
    );
  return { before, after, summary };
}
