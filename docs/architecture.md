# HEED (`heed.work`) — Product & Technical Specification

**Version:** 2.1 (MVP Blueprint, revised after architecture review)

**Model:** Open source (MIT, self-hostable). The hosted service (`heed.work`) is a separate private layer; see section 8.

**Stack:** Cloudflare Workers · SQLite Durable Objects · WebSockets · React + TypeScript + D3 · MCP

---

## 1. Product Thesis & Core Principles

Traditional task trackers (Jira, Linear, Asana) assume human-speed execution and manual board grooming. **Heed** is a human-first attention view for mixed human-and-agent work. It answers one question: **what do *I* have to work on, and what is the state of everything else?**

* **Human-first.** The primary reader is the person, not the agent. Every view is organised around what needs their attention now, today and next.
* **Display, not dispatch.** Heed shows work status. Agents report into it; they do not pull work from it or use it to direct themselves.
* **Human steers, agents report.** Agents add items, break them down, place them, report progress and raise handoffs over MCP. The human can drag, resize, reorder and hide anything, and whatever the human sets by hand wins over what agents set.
* **Guidance is a prompt, not a settings page.** The user keeps one free-form text ("this week billing comes first; park marketing; only notify me about production issues") and can change it at any time. Agents and the in-app command bar read it and follow it when they place items, set priority and decide whether something deserves a notification.
* **"Needs me" means a human decision or input is required.** It is not a list of the user's own tasks.
* **No external sync.** No GitHub/Linear/calendar state syncing. PRs, issues and docs are plain clickable links (`ref_url`).
* **Done work leaves the view, not the record.** Completed items leave the canvas by default; turning on "Show completed ghosts" (remembered per browser) keeps them as unobtrusive "ghost moons" for 24 hours. They stay in the Horizon Stream's Completed section and in history forever, so anything can be reopened ("boomeranged") when a follow-up or regression appears.
* **Voice and chat use the same tools.** The in-UI command bar calls the same operations as external agents.

Terminology: an **item** is anything shown in Heed (goal, task, sub-task, meeting). Items render as bubbles (or rectangles, or graph nodes, depending on the lens) in the left pane and as rows in the Horizon Stream. A **project** is a user-defined grouping (e.g. Dev, Marketing, Support, Clients, or one per product). Nesting is capped at four levels: project → goal → task → sub-task.

---

## 2. UI & Interaction Design (ASCII Wireframes)

### 2.0 Direction: the attention field

Heed is agent-first. Agents and the user's own words change things; the screen is for seeing. It must not look or behave like an admin dashboard. The approved visual reference is [design/attention-field.html](design/attention-field.html); where the wireframes and rules in 2.1 to 2.3 disagree with this section, this section wins.

* **The radar is the screen.** It fills the page with no surrounding panels and is the first thing shown after sign-in, including for an empty workspace: the empty rings, the day sentence ("Nothing needs you." over "0 today: 0 need you, 0 up next") and the text line. There is no onboarding screen, setup wizard or welcome dialog, and the app does not seed sample items or show first-run hints.
* **One sentence states the day**, above the radar panel so the panel keeps the field's whole width: only what needs the user is the headline. Under it one muted line counts the day so that it always adds up: "8 today: 2 need you, 6 up next · 1 hidden · 6 rolled over". "Today" is Needs you plus Up next today, each counting every row it shows, nested sub-items included (the same count heads each list and the compact Needs you bar); "N hidden" (hidden projects plus hidden open top-level items, left out at zero) is a button that opens a popover anchored to it, listing the hidden projects and items (an item inside a hidden project says so), each with **Show**, and the count and the popover come from the same list, so they always match; "N rolled over" is left out at zero. Every number comes from the same selectors the right column's lists use. Working agents are counted in the header. It is derived in the browser.
* **Handoffs are questions.** An item with a handoff is a row in the right column's **Needs you** list (and carries a "!" on its radar bubble): the project chip, the title, "<agent> asks: <question>", the age tag after three days in Today (amber when the item is rolled over), then the handoff's own suggested replies (up to four, generated per question, never a fixed Yes/No) as buttons, and **Reply…**, which puts the text line in reply mode for that question ("Reply to <agent>…") and focuses it. The item card shows the same question box with the same buttons. **Answer safety:** clicking a suggested reply shows a toast, "Sending "<option>" to <agent> · Undo", with a 5-second countdown bar, and the row reads "Sending "<option>" to <agent>…". The answer is only dispatched when the 5 seconds have passed; Undo cancels it and nothing is sent. The waiting answer and its toast belong to the app, not to the Needs you list: opening an item card, entering or leaving review mode, or the answered row leaving the list neither cancels the send nor drops the Undo. The answer belongs to the question it was picked for: if the question's text, replies or agent change, or the handoff closes, during the wait, it is dropped with "The question changed, so "<option>" wasn't sent." The browser checks this again just before sending. Answering stores the reply for the agent (section 6, "Answers to handoffs") and clears the handoff, which removes the row. There are no question cards over the field.
* **One text line drives everything.** It is always visible at the bottom and focused on load on desktop. Text typed there is interpreted against the selected item if there is one ("done", "Friday", "make it urgent"), otherwise against the workspace ("move the SDK upgrade to Friday", "what is blocked?", "zoom into today", "from now on only notify me about billing"). Sending clears the line immediately and shows the message above it. Voice transcriptions take the same path. The line stays ready for another command while the current one runs. Queued messages run in order, and a failure pauses the queue until the person retries or dismisses it.
* **The text line is a floating card.** It is at most about 700 px wide, centred at the bottom under the header and main grid (not the whole page), a white card in the light theme with a border, a shadow and a 14 px radius. When voice is available, the microphone is an icon button at the start of the bar, the same size as Send and on the same vertical centre, with the input after it; without it, a faint "›" prompt starts the bar. The input shows no caret until it has focus. **Send** is muted while the line is empty or only spaces, and takes the primary style (a dark fill with white text in the light theme, light on dark in the dark theme) once there is text. **Quick prompts** sit above the line as compact pill buttons: "plan tomorrow" (only when a command model is configured), "zoom into today" and "edit guidance". They are hidden while replying to a question or answering a clarification. "plan tomorrow" goes to the command model, which proposes which open Today and This week items to schedule for tomorrow without changing anything, and offers a suggested reply that schedules exactly those items.
* **solv.chat interprets free text.** Arbitrary input on the line is handled by a [solv.chat](https://github.com/integry/solv.chat) assistant. It reads and changes the workspace through Heed's own `/mcp` endpoint using the same tools as other agents. The app passes a 15-minute, workspace-bound `steer` access token to the widget as the visitor's credential. Writes are attributed to the signed-in user and lock fields like other human edits. The app registers four view-only page actions: select an item, zoom a band (optionally for one project), switch lens, and open the guidance editor. The line calls the widget's `send(text)` method and shows the reply. “Open chat” opens the widget's side panel and focuses it. Widgets without `send` open the panel for free text, and widgets without visitor credential support are unavailable. The assistant can run on a self-hosted solv.chat engine with the host's model credentials or on a hosted engine. Configure the widget with the `mountApp` option or with `SOLV_WIDGET_URL` and `SOLV_ASSISTANT_KEY` in the open build.
* **Version.** The bottom-right footer shows the web package version embedded at build time, below the text line and Send button. It is hidden on a phone.
* **The text line keeps the latest exchange in view.** User messages and replies start at two lines and expand on click when longer. Replies show changes as chips that select the item or project on the radar. Undo follows its exchange and uses the latest undoable command. Model clarification questions appear as replies with answer chips when the model supplies options. Typed and spoken answers continue the same request.
* **Suggested replies.** When the command model made a judgement call or sees a clear next step, it may offer up to three follow-up replies. They show as chips under the newest reply, in the compact and expanded views. Tapping one immediately sends its text to the command model as the user's message, with the selection of the command it follows and without touching a draft. Suggestions belong to the reply that carried them: a newer reply shows only its own, and one that repeats the request or the tapped chip is dropped. Sending any message, or tapping a chip, removes them. Tab from the line reaches the chips, then continues to Send. The quick interpreter suggests nothing.
* **Earlier exchanges fold away.** The browser keeps up to 30 exchanges in memory for the current visit. Focusing the line or clicking “N earlier” opens the [chat thread](design/text-line-chat.html) above the input if there are exchanges. An empty radar cell still prefills and focuses the line, opening the thread only if there is session history. The thread shows user messages on the right, replies on the left, and queued messages and thinking in order. It scrolls to the bottom on open and overlays the radar, with a height cap of about 40% of the visible viewport, including when a phone keyboard is open. Sending keeps the open thread visible. Escape, a click outside the line and thread, or leaving the line and thread with an empty draft returns to the compact view. The compact view uses the same card (background, border, user messages right, replies left), sized to its content and anchored above the line on the left; the toasts sit above it instead of under it. Its × button (“Close chat”), or Escape while focus is in the card, hides the compact card with its suggestions and the toasts stacked on it, without moving the radar. It stays hidden until the next message, reply or toast, or until the line is focused, which opens the thread as usual. The dismissal lives in memory only. After two minutes of inactivity with the line unfocused, the conversation shrinks to a chip with the reply’s first sentence, the message count and Undo when the exchange is undoable. Focus or a click on the chip reopens it. The conversation hides during radar drags.
* **Confirmations share one toast stack.** Radar drop, finish and link messages and command confirmations appear in a single stack above the chat card, or above the text line when there is none, on desktop and phone. The newest is on top. Toasts and the card share one column, so they never overlap each other or the input. Each toast clears after about eight seconds (brief ones sooner), when used, or when a new radar gesture starts. Repeats replace the earlier toast. Undo of a model command stays with its exchange in the chat.
* **The line still works with nothing configured.** A small deterministic interpreter in the browser handles the common commands without a model: zoom and lens changes, show or hide, done, reopen, cancel, relative and weekday dates, priority words, replying to a question, adding an item ("add …"). It runs first, so these are instant. With no solv.chat assistant configured, other text goes to the built-in command model when one is configured (section 7), and otherwise the reply lists what the line understands.
* **No forms.** There is no inspector form, no dropdown anywhere, and no settings screens made of fields. Selecting an item shows its item card in place of the right column (see "Read first"). Changes are said, dragged, or left to defaults. The few things that must be entered (guidance text, a new token's label) are a single text field reached by saying so ("edit guidance", "new token for claude code").
* **Sensible defaults.** Nothing asks the user to choose before they can act: timezone comes from the browser, new items go to Inbox and today, tokens default to `report` scope, lens defaults to radar.
* **The right column is the attention list** beside the field (below it on a phone), about 392 px wide on a desktop, growing to about 440 px on a wide monitor (1680 px and wider). The header, the main grid (the radar panel and the right column) and the text line share one width, centred at a maximum of about 1600 px, so on a 2560 px monitor the radar panel stops at about 1140 px instead of taking most of the page. Top to bottom: **Needs you · N**, with the strongest emphasis (an amber outline on a tinted card); **Up next today · N**, the Today items that don't need you, in Stream order; then quieter **This week** and **Done today** cards. Working agents are not a separate list: a working item stays in Up next with "Codex · working now", and agent status lives in the header's agent status pill. Rows are typographic inside each card. Other lenses (board, treemap, list) remain, reached by saying their name or by keyboard, not by a control that is always on screen.
* **Agent state wording.** Only an active agent is teal: a pulse and "Codex · working now". Otherwise the wording is neutral: "claude-code · last seen 2h ago" for the item's agent (just the name before any heartbeat), and "assigned to claude-code · idle 2h" for a sub-item on the card. Items the user created name no owner.
* **Rolled over.** A Today item, Needs you included, whose schedule (or, without an earlier schedule, the day of its time) is three or more calendar days before today in the workspace timezone, and that was not kept in the last three days: its `kept_on` is null or three or more calendar days before today. The age always counts from the day the item entered Today (its schedule), so Keep today never resets it: "7d" stays "7d". The age tag ("7d", on the right of the row and in the card header) shows that true age on any open Today item in Today for three days or more, in `--muted`, and turns `--attention` amber only while the item is rolled over. One predicate decides the tag's highlight, every count, the banner and review mode, for nested rows too: an old sub-item under a fresh parent is tagged, counted and reviewed, and review mode opens a collapsed parent to show it. It is computed in the browser from timestamps, with no alarm and no write. When N > 0, Up next shows "↻ N rolled over: in Today for 3+ days · Review". **Review** pins a compact dark bar to the top of the column, "↻ Reviewing rolled over · N left" with **Done reviewing**; Escape also leaves. Rolled-over rows in both lists get a solid `--attention-soft` background with a 3 px amber bar on the left and their own row of buttons: **Keep today** (one write, `kept_on` = today; the schedule and so the age stay as they were, and the item comes back for review only after another three days, also after a reload), **This week** (the first day This week can take, or tomorrow late in the week; a time before that day moves to the same time on it, since an overdue time would keep the item in Today; disabled for an active item, which stays in Today whatever its schedule, as a radar drop refuses) and **Drop** (Won't do). This week and Drop clear `kept_on`. The row's age tag is not repeated beside them, and the three fit on one row at 392 px. A rolled-over Needs you row hides its question and replies during the review and reads "Question from <agent> waiting · answer it after the review", so a triage button is never mistaken for an answer. Drag handles hide while reviewing. "N left" follows the data live, and review mode ends by itself at zero. The writes are the ordinary `UPDATE_ITEM` (`kept_on`, or the schedule and time) and `SET_STATUS` cancelled; the workspace clears `kept_on` whenever an item's schedule changes or it finishes. Review mode belongs to the app, not the column: clicking a bubble during the review opens its item card, and closing the card (× or Escape, which then closes the card rather than leaving the review) returns to the review with its progress. While reviewing, the radar draws the bubbles that are not rolled over at about 50% opacity, and hovering or focusing a review row outlines its bubble, while hovering a bubble outlines its row (linked highlighting, through the lens's `dimmedIds` and `highlightedId` props). The item card's Move to This week defers the same way and is not offered for an active item.
* **Visual language.** Follow the reference: a dark field by default with a light theme that follows the system, warm paper-white type, one signal colour reserved for "needs you", one for live agent work, a display face for the sentence, a monospace face for times and agent names. No card grids, pill-button toolbars or boxed panels. Surfaces separate clearly from the page: in the light theme the page is warm beige (`--page` #f3efe6), the radar panel a touch lighter (`--surface` #f8f5ee) with slightly darker bands and lines (`--ring-today`, `--ring-band`, `--line`), and the cards are crisp white (`--card` #fff) with a 1 px border and a soft shadow: the item card (with its footer pinned on the panel surface), the Needs you, Up next and other list cards, the radar toolbar, the text line and the agent pill. The dark theme uses its own `--card`, a shade above the surface. Primary buttons (Done, an enabled Send) use `--primary` and `--primary-ink`: a dark fill with white text in the light theme. Secondary text (ring labels, ages, agent sub-lines, the count line, the muted Send label) meets WCAG AA on the page, surface and soft ring colours in both themes.
* **Phone layout (760 px and narrower).** The header is one line: the wordmark and the agent status pill, which drops "working on <item>" (the date is hidden). Under it a **List | Radar** segmented switch chooses the view; List is the default and the choice is remembered per device (`heed.phoneTab` in local storage). **List** shows the day sentence, then Needs you, then Up next today with the rolled-over banner after its rows, then This week and Done today. **Radar** shows the radar at the full width and the remaining height, and its key hides behind an ⓘ button in the radar's toolbar; an open item card shows below it. Once the list scrolls, the header collapses to one line, "14 need you · 49 up next". While the list is scrolled or review mode is on, the text line shrinks to a single compact row without the prompt pills; focusing the line, or scrolling back to the top, shows them again. At 390×844, with the header, the switch, the review bar and the text line visible, the list keeps more than 55% of the height. Answer and review buttons wrap at 390 px.

### 2.1 Desktop Browser Layout (Split-Pane)

```text
+---------------------------------------------------------------------------------------------------+
|  (*) HEED   [x]Dev [x]Marketing [x]Support [ ]Clients     | Lens: [Radar v]    |  ● 3 Agents Live |
+-------------------------------------------------------------+-------------------------------------+
|                                                             |  HORIZON STREAM      [Needs me: 2]  |
|   BUBBLE FIELD (radar lens, schematic drawing)              |-------------------------------------|
|                                                             |  v Completed Earlier Today (3)      |
|        .---. (ghost)                                        |    [x] OAuth2 PKCE Flow      10:15  |
|       ( C1  )                                               |    [x] Morning Metrics       09:30  |
|         `-'      .-----------.                              |-------------------------------------|
|                 /  (( DEV ))  \   <-- Pulsing Agent Ring    |  === NOW (14:00) ================== |
|     .-------.  | Auth Session  |   ---.                     |                                     |
|    / CLIENTS \ |  Middleware   |      |                     |  TODAY                              |
|   |  14:00    ||  [====--] 2/3 |      |  +---------------+  |  +-------------------------------+  |
|   |  Sync [H] | \   Due 17:00 /       +->| INSPECTOR HUD |  |  | [14:00 FIXED] Client Sync [H] |  |
|    \_________/   `-----------'           | Auth Session  |  |  | Clients · Human Lead          |  |
|                         \ (blocks)       | Claude-Code-1 |  |  +-------------------------------+  |
|         .---------.      v               | PR #421 [->]  |  |  +-------------------------------+  |
|        /  SUPPORT  \  .-------.          | [Flag Handoff]|  |  | [DUE 17:00] Auth Middleware   |  |
|       | ! Boomerang ||  MKTG   |         | [Mark Done]   |  |  | Dev · ((●)) Claude-Code-1 2/3 |  |
|       |  Billing    || v2.4    |         +---------------+  |  +-------------------------------+  |
|        \___________/  `-------'                             |  +-------------------------------+  |
|                                                             |  | [FLEX] ! Billing Escalation   |  |
| - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - |  | Support · Reopened · from Thu |  |
|   BACKLOG (outer ring, by project)                          |  +-------------------------------+  |
|                                                             |                                     |
|   [Dev (2)]            [Marketing (2)]      [Support (2)]   |  TOMORROW & THIS WEEK               |
|    (B1)  (B2)           (B3)   (B4)          (B5)  (B6)     |  · [Tom 16:00] Stripe Rollout       |
|                                                             |                                     |
|                                                             |  LATER                              |
|   +-----------------------------------------------------+   |  · [Nov 30] SOC2 Audit Exporter     |
|   | [MIC]  "Pull B1 into Today & flag Billing handoff"  |   |                                     |
|   +-----------------------------------------------------+   |  BACKLOG (by project / tag)         |
|                                                             |  > Dev (2)           [#tech-debt]   |
|                                                             |  > Marketing (2)     [#quick-win]   |
+-------------------------------------------------------------+-------------------------------------+
```

**Interaction rules:**

* **Needs me.** The stream header counts items that need a human decision or input: handoff-flagged items, plus stale agent work (an agent went silent mid-task). Clicking it filters both lenses to those items.
* **Direct manipulation.** Bubbles can be dragged and resized; resizing sets priority. In the radar lens, dragging a bubble to another ring reschedules it and dragging a top-level bubble to another sector moves it to that project; within its ring and sector it stays where it is dropped. Stream rows can be dragged to reorder within a band, or into another band to reschedule. Anything set this way is locked against agent changes (see section 5).
* **Radar frame.** The radar sits in a framed panel (surface background, 1 px border, 16 px radius) that fills the height between the header and the text line. A toolbar is attached to its bottom edge: on the left the key ("! needs you", "▶ agent working", a padlock for "blocked", and three circles for "low · mid · high priority"), then, while a band other than Today is in focus, the caption "Focused: Backlog" and the Time bands controls for any ring tags not drawn, and on the right one bordered group of **−**, **Reset** and **+**. There is no floating zoom cluster and nothing above the panel, so no focus changes the drawing's size or place. The drawing is centred vertically and horizontally on its whole bounding box, project labels included, for every focus; only what is drawn counts (a hidden caption or control never does): the globe takes what the labels leave, shrinking to make room for whole project names, and keeps at least 55% of the shorter side. Only when names still do not fit at that size is a name cut with an ellipsis, each to the room its own angle leaves: a label near the top or bottom starts near the middle and keeps more of its name than one level with the centre. At 1280×760, names up to 12 characters are never cut. The header's count line shows "N hidden" when projects or items are hidden (see Visibility toggles). See the [radar focus mock-up](design/radar-focus.html).
* **Radar labels.** Labels are measured in screen pixels once the label font loads, and the radar uses `short_title` (up to 24 characters) when supplied, and otherwise the full title. In the overview below 2×, the band in focus (Today by default, or whichever band is focused, at every magnification below 2×) has the full labels: a label sits under its bubble in up to two lines of 12 px, wrapped on word boundaries; a title that still does not fit drops whole words from the end and ends with "…", and a word is never cut. Under it a mono sub-line carries what applies of "ready", child progress ("1/3") and a fixed time ("14:00", or "due 17:00"). Every other band, Today included when it is not focused, has compact labels: one smaller, muted 11 px line beside the bubble on its outer side (the right of the globe's centre line reads right, the left reads left). They stay inside the run of unfocused bands on their side of the focused band (at Today's focus the outer rings, between Today and the rim; at Backlog's, the bands inside it) and their slice, and may run across the other bands of that run, since a straight line rarely fits inside one thin curved band where it runs up and down; they never face the centre and never enter the focused band. A cut label never ends on a joining word or sign ("Client repo &…" becomes "Client repo…"), and a compact label that would keep fewer than 12 characters before its "…" is hidden and counted in the cell's "+N" rather than shown as a stub such as "Add…". All overview labels are drawn with a halo in the band's colour and no box. The selected item's label shows up to three lines under its bubble. The layout is packed for the settled focus, so the focused band's labels get the room and the clearance rules below whichever band it is. From 2× labels are placed as described under Zoom levels. The selected item card and Stream use the full title.
* **Label clearance.** The packer places every bubble with its state badge and its label. A label box clears every other bubble's circle and state badge by at least 6 px and every other label box by 4 px, the mono sub-line ("14:00", "1/3") included (label box against circle, not only circle against circle), and bubbles clear each other by 3 px, within a cell and across cells (the focused band is packed first, then the others from Today outward). Every bubble stays inside its band, its slice and the circle, and its whole label box inside its band (for a compact label, inside its run of unfocused bands), its slice and the circle, and labels, bubbles and badges keep 4 px from the ring label pills. The packer enforces each of these pairs, and tests check them pair by pair on a crowded slice, at twelve o'clock beside the ring labels and in a narrow Inbox slice beside BACKLOG. Items are placed in order of importance: items that need the user, then items an agent is working on, then the highest priorities (a bubble the user placed keeps its spot first). When there is no room a less important bubble moves within its cell. Hiding a label is the last resort, never the norm. A crowded cell first labels every item, wrapped to two lines where they fit; then cuts the less important labels to one line, keeping the three most important wrapped; then cuts them to a short line, with bubbles shrinking to three quarters of their size along the way. A cut drops whole words and ends in "…", and a word too wide for the line is dropped, never cut or left to overflow; a label is never cut down to a bare "…". Only when the cell still cannot hold every label does it hide some, always the least important first, with bubbles down to 0.6 of their size if that keeps more. Items that need the user or have an agent working, and the three highest priorities, keep their labels: before any of those goes, the cell's ring label gives way and then its bubbles shrink further. Once one label finds no room, the less important ones only try the narrow cut. Labels never overlap. A full label never runs across its band's edge and a compact label never turns to the inner side or leaves its run of bands: where they are too thin for a horizontal line on the bubble's outer side, the label goes. A cell too crowded for a ring label removes that label, and with it the label of every band no thicker, so a band never loses its tag while a thinner one keeps its own. Today's tag and the focused band's never give way to a crowded cell, whenever their band is thick enough for them, and so neither does the tag of any band at least as thick as the thinner of the two: before giving up on them a cell packs its bubbles and badges alone, as small as need be, anywhere clear of those tags. A tag is never drawn over a bubble or badge: a Today disc squeezed by another focus keeps room beside its tag (see Globe radar), and only a cell too crowded to fit beside the tags at any size is packed without them, removing the tags in its way like any other crowded cell. The Time bands controls stand in for the tags removed. A band squeezed by another focus may hide all its labels, and a cell with no gap left for its "+N" shows none. A cell that hides labels shows a small "+N" pill with their count, inside the cell and clear of every bubble and label (the packer keeps room for it, and later cells keep clear of it); clicking it, or Enter on it, zooms to that cell, where every item shows its title. The selected item is always labelled, and so is the `highlightedId` item: when the packer left either no room, its label is drawn on top of its neighbours. Tests check, on a crowded fixture of 20 and 14 Today items, that the three highest priorities and every needs-you item in each cell are labelled with no overlaps. Bubbles are packed for the resting rotation, since labels stay upright on screen, and again whenever the globe comes to rest. The selected item's label grows to up to three bold lines only where that bigger box keeps the same clearances where its bubble was packed; otherwise it keeps the largest packed variant that does, and failing that it is drawn on top anyway.
* **Project labels.** Every project's label sits horizontally, fully outside the circle, at the end of a short leader line in the project's colour that leaves the rim at the middle of its slice and turns level: [code badge] Name · count, the same on every side, with the number of the project's items on the radar. Labels on the right of the globe read outward from the leader and those on the left end at it. Inbox gets a neutral "IN" badge. A logo replaces the code badge, drawn 18 px tall and at most 48 px wide at its own aspect (contain), with the badge's gap before the name. Transparent margins are cut from a logo when it is uploaded, and from an already stored logo in the browser when it is shown (without a write), so padding inside the image never leaves a gap before the name. Nothing inside the circle touches a leader line or label. Hovering a project label or its slice tints the whole slice lightly in the project colour.
* **Project editing.** Project names longer than about 170 px, or than the rim leaves room for (see Radar frame), are truncated with an ellipsis. Tap or click a name to open a popover anchored to it within the viewport. Enter saves the name, and Escape, an empty name or clicking outside dismisses the edit. The palette swatches, including Auto, apply immediately to the sector tint and project badges. A user can upload or remove a logo. The browser scales the whole image to 48 pixels high and at most three times as wide, rejects images that come out empty, and encodes it as a WebP or PNG data URL of at most 16 KiB. The logo replaces the initials on the radar rim, on bubbles in mixed-project goal views, in the Stream, the item card header and list rows, always in the code badge's 18 px box (at most 48 px wide). The workspace stores the logo on the project and syncs it through the ordinary WebSocket project updates. Project edits use `UPDATE_PROJECT`. Inbox has a fixed name and cannot be hidden.
* **Project order.** Sectors follow the projects' saved order (`sort`, then name for older tied values), and a user can place a project anywhere in it. On the radar rim, press and hold a project's name, badge or logo with a finger (420 ms, the same hold as moving a bubble), or drag it more than 6 px with a mouse or pen, to lift it. A plain click or tap still opens the popover, a double-click behaves as before, and dragging empty space still rotates the globe. While lifted, the label follows the pointer's angle around the centre, its sector gets a lifted outline, and the projects between its old and new place shift one sector with a 200 ms ease-out to open the gap; bubbles move with their sectors. Over Inbox, the nearer neighbouring sector is the target: Inbox never moves and is not a drop target. First and last are the same gap on the ring, the wrap between the last sector and the first. A drop there (over either of those sectors) takes whichever end keeps Inbox's sector and every other project's neighbours, so only the dragged project changes neighbours; the order saved is the one the preview showed. Releasing sends one `MOVE_PROJECT` placing it directly before or after its new neighbour over the WebSocket, applied at once and replaced by the server's rows; dropping on its own sector sends nothing, and Escape, a second finger or a cancelled pointer restore the order. Touch only lifts after the hold, so a swipe or pinch starting on a label stays one. With a rim label focused, Alt+ArrowLeft and Alt+ArrowRight move the project one sector counter-clockwise or clockwise, as Alt+Arrow orders list rows. Each step is resolved as a drop on the next sector in that direction: it skips Inbox, continues around the wrap at the ends with the same wrap rule, and passes a sector that would leave the project where it is (the wrap gap it already sits in). Crossing Inbox shifts the project beside it across, as any move across Inbox does. and a polite live region announces the new position (“Moved Heed to position 2 of 5.”). Reduced motion moves the sectors without easing. Dragging labels is unavailable above 1×, inside an item view, while picking a dependency or when the workspace is not live. The text line understands “put Heed next to Propr” (directly after it), “move Clients before Goforex”, “move Clients after Goforex”, “put Zupaflow first” and “put Zupaflow last”, matching project names case-insensitively, with an optional “project” and “move project X up|down”; it replies “Moved Heed next to Propr.” The words reach the other commands when either name is not a project. The command model and MCP use `move_project`; Undo on a model command that moved projects restores the previous order.
* **Placing a project (`MOVE_PROJECT`).** The single Workspace operation takes `project_id` and exactly one of `direction: "up"｜"down"` (one place among the visible projects other than Inbox), `before` or `after` (a visible project ID other than Inbox and itself) or `index` (0-based among the visible projects other than Inbox; past the end places it last). Inbox keeps its sector: as many visible projects precede it afterwards as before. Hidden projects travel with the visible project they follow, and a hidden project can be placed too. When every `sort` is distinct the moved projects trade those values; older tied values are renumbered densely around Inbox's. One transaction writes only the rows whose `sort` changes and broadcasts `PROJECT_UPSERT` for those alone; moving a project to its current place writes and broadcasts nothing. Moving Inbox, an unknown project, a hidden or Inbox reference, or the project itself is rejected with a clear error. It needs a steer token or a signed-in human on the live workspace, as other project edits.
* **State badges.** Each bubble carries at most one 18 px badge at its upper right, with a white glyph so it reads without colour: an amber circle with "!" when the item needs the person (a handoff, or agent work that went silent), a teal circle with ▶ and a pulse ring when an agent is working on it right now, or a dark grey circle with a padlock when it is blocked. An idle item has none. There are no dashed, double or orbiting state rings. Pressing a badge presses its bubble.
* **Roll-up.** A parent bubble without a badge of its own shows the badge of its most urgent descendant (needs you, then blocked, then working), so problems are visible when zoomed out. A reopened descendant has no badge, so it never hides a blocked or working one; the bubble's description still names the roll-up ring. Waiting descendants do not roll up: waiting is ordinary sequencing, and the waiting bubbles show it themselves.
* **Visibility toggles.** Hide a project from its radar popover. The header's count line shows how much is hidden ("1 hidden": hidden projects plus hidden open top-level items); it opens a popover listing hidden projects and items, each with **Show**; Escape or a click outside closes it. The text line's "hidden items" and the wordmark menu still open the Hidden items panel with the same list. The radar zoom controls carry no hidden count. The text line also understands “hide project X” and “show project X”. Individual top-level items can be hidden from the inspector and restored from that popover or the Hidden items panel. Visibility applies to both lenses and is stored in the workspace so it follows the user across devices.
* **Globe radar.** Today, This week, Later and Backlog appear as latitude bands on a front-facing sphere, with Today at the centre and in focus by default. In the overview at 1×, Today takes about 60% of the radius and This week, Later and Backlog 15%, 12% and 13%; a band with no items shrinks to a strip of about 5% (shares are renormalised), too thin for a ring label. An outer band with fewer than three items scales between the strip and its full share, but keeps room on screen for its bubbles and a label beside them, and a band with items is never thinner than a band with items further out, so a full Backlog never sits wide outside a thin This week or Later; Today takes what the outer bands free. Focus and depth apply on top of these base radii: at depth 0.6 a band's share is multiplied by `d(band, focus) / d(band, Today)`, where `d(i, f) = 1 / (1 + 1.6 × depth × |i − f|^1.15)`. A Today disc with items never shrinks below 72 px in radius on screen (nor past its size at Today's focus), so its tag keeps room for the bubbles and badges of the slice under it; the outer bands give up that room in proportion. Visibility falls with distance from focus. Bubbles shrink with a band that narrows (never past their size at 1×), and titles keep their size. At 1×, every band stays visible and droppable. Bubbles keep their band and sector as the widths change, and their slot through a turn; when the turn settles the layout is packed again for the new focus (a bubble the user placed keeps its spot where its label fits), so the focused band gets its full labels. The sphere's top-left highlight and rim shade use the active theme and stay fixed when the globe rotates. Ring labels are small pill tags reading TODAY, THIS WEEK, LATER and BACKLOG on the 12 o'clock axis: Today's near its outer edge, the others centred in their band. A band carries its tag only where it is at least the tag's height plus 6 px thick on screen at that point, so tags never touch and keep at least 4 px apart; Today, a disc, follows the same rule: its tag sits above the centre, as near its outer edge as keeps the whole pill 3 px inside the disc, and a disc at least that thick but too small for the pill's corners still carries it, lowered to 3 px above the centre and 3 px clear of the edge on the axis. The focused band's tag is emphasised: bold, on a stronger pill. A band too thin for its tag shows none; hovering the band names it in a small label beside the pointer, and the Time bands controls in the radar toolbar stand in for it, with the "Focused: <band>" caption naming the band in focus. See the [globe radar mock](design/radar-depth.html).
* **Slices.** Each project's slice widens with its Today load: its share of the turn is `1 + 0.9 × Today items` (top-level items in Today). A project with no items in the overview (such as "Inbox · 0") keeps a thin slice of 0.25, a quarter of an empty-Today slice, and its rim label stays whole. The first slice in the order is centred on twelve o'clock, so the upward axis runs through the middle of a slice and never along a divider. Dividers are 1.4 px lines in a darker line colour.
* **Bubbles.** Bubble size has three rigid priority tiers instead of continuous scaling (low 1–3, mid 4–6, high 7–10). Their radii are shares of the radar's radius on screen: in Today about 4%, 6.2% and 9.5%, in the outer rings about 1.9%, 2.75% and 3.85%. That radius is clamped between 275 px, where Today's tiers are 11, 17 and 26 px, and 760 px. Each tier is at least 1.45× the one below it. The fill is the project colour mixed about 24% (Today) or 16% (outer rings) into the card colour, with a 2 px stroke in the project colour. The selected bubble gets one crisp dark ring with a 2–3 px gap in the card colour, and every other bubble and label dims to about 50% opacity while an item is selected. A host can also pass the radar lens `dimmedIds`, drawn at about 50% opacity, and `highlightedId`, which gets the selection ring without being selected and never dims (the right column's review mode uses them). Inside an item and from 2× child progress also shows as a pill under the bubble; in the overview it is in the label's sub-line.
* **Semantic zoom.** Wheel up or spread two fingers to zoom at the cursor or pinch midpoint. Over another band, focus jumps directly to that band. The band widens with a 320 ms ease-out. Over the focused band, zoom magnifies the globe continuously around that point, up to 16×. From 2×, a gesture over any band magnifies. Zooming out returns to 1× first, within the fitted globe’s bounds. A further gesture then moves focus one band toward Today. At Today and 1×, zooming out leaves the view in place. A gesture that steps focus takes one step, with a 350 ms idle gap between wheel bursts; one that reaches 1× stops there. A trackpad pinch (ctrl+wheel) magnifies like any wheel. Drag empty space to pan while magnified; a flicked touch pan glides to a stop. A fitted cell is fitted again when the radar’s size changes, until a pan or another zoom takes over. The **+** button and the + or = key magnify by 1.5× toward the visible part of the focused band. The **−** button and the minus key reverse that, then step focus. Reduced motion applies focus and magnification immediately. Click a band label to focus that band, or type “zoom into today”, “zoom into this week”, “zoom into later” or “zoom into backlog” to focus it at 1×. “zoom into <project> <band>” fits that cell instead. The command model’s `zoom_radar` tool and the solv.chat `zoom_band` action do the same; the command response carries the target in `zoom`, and nothing is written. Each request applies once; returning from another lens does not repeat it. Clicking a parent bubble opens its children. When title editing is available, a single mouse click waits one second so a native double-click can open the title editor. A single touch tap waits 350 ms. Zooming out of an item view goes up one level; leaving the outermost one returns to the globe at 1× with the previous band in focus. **Reset**, 0 and Home return focus to Today at 1×, clear the goal and selection, and return rotation to zero. The rotation reset animates unless reduced motion is enabled.
* **Zoom levels.** Positions scale with magnification; text, rings, badges and lines do not. A bubble grows to at most 1.4× its uncrowded 1× size. Between 1× and 2× labels are as at 1×. From 2× every label shows its full title, wrapped and placed beside its bubble where it overlaps least. When the view is about one project × band cell (three quarters of its fitted scale, at least 2×), the cell’s items are laid out again with room for their details: status, time, done/total and agent. That layout is fixed for the cell, so zooming further adds space without moving items against it. A cell too crowded for its details at that scale gains them further in, and neighbouring cells’ labels give way to the cell’s own. Past 1.5× the fitted scale, once there is room clear of its neighbours or at 16×, an item in view shows its children as small bubbles above it: the same items as its item view. Inside a zoomed cell a click only selects, and a double-click or Enter on a parent opens its item view. A caption at the top names the cell (“Zupaflow · Today”) with a × that zooms out fully. Once a gesture settles, that is the cell under the zoom’s anchor on the rotated globe: the cursor, the pinch midpoint or the point the buttons magnify about. After a pan, or with the anchor off the globe, it is the cell under the middle of the view. If that is off the globe too, it is the cell that covers the most of the view. A fitted cell keeps its name while it is in view. Magnified past 1×, the globe fades into the page at the edges of its canvas; at 1× nothing fades. Double-click or double-tap empty space to focus that band and fit that project’s cell; doing so again in the zoomed cell returns to 1×.
* **Zoom rendering.** A gesture changes only the layer’s transform and a counter-scale on each node, without rendering React bubbles. Labels off screen, and all labels when more than 80 are in view, are left out until the gesture settles (140 ms after the last wheel or pinch event, or on release). The visible cell is then laid out once. Children are rendered only past their threshold.
* **Leaving a view.** An item view and the dependency graph show the way back at the top left of the field. In an item view the control reads "← <parent>" ("All projects" at the outermost one), followed by the current title; in a nested view the levels above the parent are at the right end of the row, to jump to. Long titles end in an ellipsis. The graph reads "← Back to radar", or names the item view it was opened from, and has a "×" at the top right. The control, Escape, zooming out of an item view and the browser's back button all go up one level. Escape does so only when no text input, popover, dialog, drag, pick or other Escape handling claims it first. Each level is one browser history entry, with the hash `#item-<id>` or `#graph-<id>` (`#graph` for the goal list). A graph entry keeps the goal or chain it shows, whatever is selected later; returning to the goal list clears the selection. Leaving on screen goes back over the same entries instead of adding more. Loading a URL with such a hash opens the view with its levels behind it, and unknown IDs are ignored. **Reset** also leaves an item view, but is not the only way out.
* **Radar rotation.** Drag empty space with a mouse or one finger to rotate the globe around the centre at 1× or pan while magnified. Project labels move around the rim with their slices and stay horizontal; at rest the frame refits the drawing around them. Band labels stay on the upper vertical spoke as focus changes their radial positions. Crowded bands can use the Time bands controls in the radar toolbar. Bubbles move with their sectors while their outlines, titles, state badges and selection controls keep the same orientation. The new-item placeholder follows the same rule. Rotation steps refer to project boundaries: each resting angle centres one slice on twelve o'clock, so with slices of different widths the steps are not evenly spaced. A deliberate drag settles on the next resting angle in its turning direction, at least one slice from the starting angle. The last 100 ms of motion determine the release direction. If there is no measurable velocity, the release uses the last nonzero turning direction. A flick uses that recent velocity to coast with friction before easing into a boundary, with momentum capped at one revolution. Reduced motion applies the boundary immediately. A new press on empty space interrupts the animation and starts the next drag at its current angle. Escape restores the angle from before the drag. The browser saves the resting angle as a sector step count, so it remains on a boundary when the visible project count changes. When the saved order changes (a typed command, Alt+Arrow, another device or a rejected move), the steps change so the project at the top of the globe stays there and nothing else turns, turning the short way when that project crosses the wrap; a drop keeps the steps, since the drag already showed that order. Snapping to boundaries is unchanged. Previously saved degrees are rounded to the closest step. Inside a goal, dragging empty space pans. A short click or tap on empty space starts an item in the project and band under the pointer, using the rotated field. A long press on a bubble still moves it.
* **Waiting and ready (radar lens).** A waiting item (open prerequisites, section 5) is drawn faded, at about 45% opacity in its project's tint, with a muted label and a small ⧗: in the overview a small mark at the bubble's lower left (left out on a selected or highlighted bubble, so nothing sits on its ring, and on a blocked one, whose padlock already says it waits), elsewhere near the lower edge where the bubble is big enough to carry a mark (at least 14 screen pixels of bubble radius). It stays draggable and selectable. In the overview a ready item gets no extra ring: "ready" leads its Today label's sub-line, and the selected bubble carries only its selection ring. Elsewhere it gets a teal (`--live`) outer ring, dropped while it is selected, and a small READY chip under the bubble. An item that becomes ready while the page is open pulses once (in the overview, its own outline), unless reduced motion is set. The day sentence adds "One thing is ready." and "Three are waiting on other work." only when those counts are not zero.
* **Dependency arrows on selection (radar lens).** Nothing is drawn while nothing is selected, so the radar stays calm. Selecting an item draws curved arrows in `--muted` from each of its prerequisites to it and from it to each item that waits on it, in the overview and inside an item, across projects, rings and nesting levels. Arrows end on the bubble outlines as drawn (shapes included) and clear the selection ring. An arrow whose dependent sits in an earlier band than its prerequisite (an order conflict) is dashed and `--attention`. When an open endpoint is not on screen (filtered, hidden, folded into a parent, or outside the current item), the arrow points at its nearest shown ancestor; when none is shown, or a finished endpoint has no ghost, no arrow is drawn and the item card still lists it. See [the mock-up](design/dependencies.html).
* **Pick dependencies (radar lens).** Either card action opens the radar with the source selected and a banner explaining which direction is being linked. Tap an eligible bubble or search open item titles across projects and nesting levels, including items outside the current view. The source, finished items, existing links in that direction and targets that would create a cycle cannot be picked. Each pick shows a tappable “Linked · Undo” toast in the toast stack above the text line. Server errors appear there too and leave picking active. Bubble moves and finish targets pause until picking ends. Done, Escape or an empty radar click ends picking without prefilling the text line. Escape clears a search first.
* **Nesting by drag (radar lens).** Dropping a bubble onto the middle of another bubble makes it a child of that item; a glancing overlap still moves the item in time. Inside an item, dropping a bubble outside the item's circle moves it one level up, and dropping it on a breadcrumb moves it under that level ("All projects" is the top level). The drop target is outlined while dragging, and a drop that would create a cycle or a fourth level is refused with a short message.
* **Finish by drag or tap (radar lens).** While a bubble is being moved, two large targets appear across the bottom of the radar: **✓ Done** and **⊘ Won't do** (never "Cancel", which reads like cancelling the drag). They are drop zones only: they show only while a bubble is being dragged and are hidden whenever nothing is, so a selected item is finished from its item card's footer (✓ Done and Won't do), never from a second set of buttons under the radar. During a drag the chat, toasts and messages hide, and the targets overlay the radar. Over a target the bubble previews its finished look, and dropping there marks the item done or cancelled; a finish target wins over every other drop. A toast confirms it ("Marked … done.") with an **Undo** button, and says how many sub-items are still open (the item card's ✓ Done and Won't do say the same); finishing a parent finishes only that item. Undo sends the socket mutation `UNDO_FINISH`, which restores the previous status without counting as a reopen (the reopen count, reason and schedule stay as they were). It is allowed only for the person whose finish was the item's latest status change, within 10 minutes, and is not an MCP tool. Inside an item the time chips sit above the finish targets. The item card and the Needs you list sit in the right column, clear of the targets, so nothing over the field has to hide during a drag. Finishing the selected item by a drop or from its card closes the card and clears the selection.
* **Cancelling a drag.** Escape cancels any drag in progress (radar moves and resizes, Board cards, dependency connections, treemap moves) and writes nothing; a fine-pointer drag shows a small "Esc to cancel" hint. While a radar bubble is moved, a faint dashed outline marks where it came from, and releasing with the pointer inside that outline is also a cancel, which is how touch backs out.
* **Click to start (radar lens).** Clicking empty space inside the rings puts a prefix for that spot in the text line and focuses it, so the person only types the title: the sector's project and the ring in lower case (`dig.vin backlog: `), or inside an item `<item> › <band>: `, which also sends the item as the request's selected item so the new work becomes its child. The command model reads "<project> <band>: <title>" as an addition there. With an item selected the first click only deselects. Until the person edits it the prefix is temporary: another empty click replaces it, and any other click, Escape or switching lens removes it; once edited it is never touched. Nothing is prefilled while the line is busy (sending, a clarification, voice) or the workspace is not live. A softly filled dashed placeholder bubble with a “+” in the project's colour, at the default priority's size, marks the clicked spot (moved inside the cell, or inside the item's circle, so it fits); it is decorative, never moves other bubbles, fades in unless reduced motion is set, and follows the prefix: it moves with a new empty click, goes when an untouched prefix is removed, stays while the person types a title after the prefix, and goes on submit, when the line is emptied, or when the prefix is edited so it no longer matches.
* **Project identity (radar lens).** Every project other than Inbox has a colour from a categorical palette of seven clearly distinct hues: blue, violet, rose, green, clay, cyan and slate (amber and teal stay reserved for status). Each has a light-theme and a dark-theme value; badge text is white on the light-theme colours and dark ink on the dark-theme ones, at WCAG AA on each. Colour names stored by the earlier palette read as the nearest current one (sky and indigo as blue, lime as green; violet, rose and clay keep their names), so existing projects keep working without a migration; the project editor's swatches list the current palette and a badge code of one to four characters, two letters from the name by default. A new project takes the least-used colour. A colour in the current palette is kept as chosen. Auto, earlier-palette names and unknown values are resolved when shown, in project order: each keeps its mapped colour while that colour is among the least used, and otherwise takes the least-used colour, so projects use all seven colours before any repeats and near-duplicate tones (such as indigo beside violet) are spread to distinct ones. The seven are at least CIE ΔE 23 apart in the light theme. Nothing is rewritten in the database. Bubbles are tinted with their project's colour. The overview shows project badges on the rim. Inside a goal, a bubble can carry a badge on its top edge when the displayed children span multiple projects and the badge fits. Parent bubbles show their completed/total child count: in the overview in the mono sub-line under a Today label, and inside an item or from 2× in a pill just below the outline when there is room. Item tags can map to a shape (square, diamond, hexagon; circle by default), stored as `tag_shapes` in workspace settings; shapes keep the circle's area so size still reads as priority. All of this is set by typing ("make Goforex violet", "call Goforex GFX", "show calls as squares") or by MCP (`update_project`, `set_tag_shape`). See [the mock-up](design/project-identity.html).
* **Read first.** Heed is mostly looked at, so every surface shows information before controls. Selecting an item (a row, a bubble, a chip) replaces the right column with its **item card** until × ("Clear selection") closes it; see [the mock-up](design/radar-focus.html). The header reads the project chip (the neutral "IN" badge for Inbox items), "project · band" and the age tag after three days in Today (amber when the item is rolled over). The body follows in this order: the title; the agent state (teal only while the agent is active) and "waiting" or "ready"; for a blocked item a **Blocked** box at the top of the body (on the card's white surface, in muted amber) with "Waiting for '<title>'" (a link that selects that item) when the block is about another item, the agent's note (or "No reason given."), "Set by <who> · <age> ago" from the latest status event (<who> is the reported `agent_name` when there is one, otherwise the token or user name), and an **Unblock** button for a person who can edit (also in the ⋯ menu), with the note not repeated below it; the question box with the handoff's own replies and Reply… (with the same 5-second Undo as the list), or, when there is no question text, why the item needs the user (the same reason as its Needs you row); the latest note; the link; **Sub-items · 1 of 3 done** (or "All 3 done ✓" in green, with the hint "Ready to mark done?" while the item is open) with a progress bar and checkboxes (checking marks the child done, unchecking reopens it; a checked item is struck through; a child's agent shows as "assigned to claude-code · idle 2h"); **Latest from <agent>**, that agent's last three reports (an earlier agent's reports are left out, and the section is too when the agent has none); **Acceptance**, each criterion as a status mark rather than a checkbox: ✓ "Met" in green when the shadow judge found it likely met, ✕ "Not met" in red when it found it likely not met, otherwise ○ "No evidence yet"; **Dependencies**, with **Needs first** (prerequisites) and **Then unblocks** (dependents), each row with its project's colour dot, project, band or done state, and the order-conflict note ("scheduled after this" / "scheduled before this"), a row selecting that item and a small × removing the link (`set_dependency` remove), then **＋ Needs first** and **＋ Unblocks** for a signed-in human who can edit the live workspace, and **Open graph**; and a **History** disclosure, closed by default, with the activity timeline and the detailed shadow verdict. The body scrolls inside the card, with a soft top or bottom shadow (a scroll-shadow background) whenever there is more to scroll, so the cue works with auto-hiding scrollbars. While more of the body lies below, a shadow also falls across the top edge of the pinned footer (the card's `data-scroll-shadow`, measured from the body's scroll size). A footer is pinned at the bottom: **✓ Done** (primary), **Won't do** and **⋯**; a finished item shows **Reopen** instead. Done and Won't do finish the item like a radar drop, with the same Undo toast, and close the card. **⋯** opens a menu: Move to This week, Hide from radar, Flag for handoff (or Clear handoff), Unblock for a blocked item, a divider, then in `--danger` red Delete (with the usual confirmation) and "Delete · don't add things like this". The card sizes to its content, up to the column's height, and never stretches to fill empty space; at 1280×760 a rich card (a description, three sub-items, three reports and two acceptance criteria) keeps the header, scrolling body and footer, with ✓ Done, Won't do and ⋯, all visible. Below the card, a compact Needs you bar puts its label on its own line ("Needs you · 2", or "1 more needs you" when the open item is one of them) and the other questions on the next line as chips that open their cards, a sub-item's question counted and listed alongside its parent's. At most five chips show, in the Needs you list's order; any others become one "+N more" chip that closes the card and scrolls the column to Needs you. Below that, when the column has room, a compact **Up next · N** card lists up to five Up next today rows (project badge, title and age, in list order, without the open item), so the column is never a large empty space; a row opens its card. It drops rows that do not fit whole and is hidden when not even one fits. Links can also be added by text ("X needs Y first"). Editing happens by direct manipulation (drag to schedule, reorder and move; resize for priority), by clicking a title to edit it in place, or through the command bar. Clicking the card title selects its text in an input. Double-clicking or double-tapping a radar bubble or its label opens the item card with its title selected in the same input (in a zoomed radar cell, a parent opens its item view instead); a row in the attention list opens the card on the first click, so its title is one click from editing. Enter or leaving the input saves the rename and clears the short radar title. Escape or an empty title cancels the edit. No dropdown is used where a small set of tabs or chips fits; the lens switcher is a row of tabs.
* **Cross-highlighting.** Selecting a row selects its bubble on the radar, and selecting a bubble opens its item card in the right column.
* **Progress arcs.** A parent bubble shows `done children / all non-cancelled children`. The count includes children that have left the ghost layer, so progress never goes backwards.
* **Carried over.** Unfinished items scheduled for an earlier day stay in Today and show the day they came from ("from Thu") where a lens has room. After three days in Today they are rolled over (above).
* **Stable layout.** Bubbles the user has dragged stay where they were put. The rest are placed deterministically within their ring and sector (seeded per item, simulation only re-run for added/removed nodes) so the field does not jitter when agents report.
* **Stream order.** Within a band: fixed-time items in time order, then manually ordered items, then the rest by how many open items wait on them, then by priority. Holding up work never overrides the person's manual order. Up next today lists the Today rows that don't need you in this order. In the attention list, drag the handle ⠿ at the start of an Up next or This week row, or press Alt+ArrowUp or Alt+ArrowDown on the focused row, to order it among its siblings (not while reviewing rolled-over items). A drop writes the same manual sort keys the Stream uses. Children travel with their parent, Escape cancels the drag, and fixed-time rows stay chronological. The list combines Tomorrow and This week into one section and allows ordering across those days while keeping each item's schedule. Rows show the project's radar badge (or logo) and colour before the title in a fixed 48 px slot, so titles line up, including at phone width. Inbox rows show the neutral "IN" badge.
* **Attention row facts.** A row reads the project chip (the project's radar badge and colour, or its logo; Inbox rows show the neutral "IN" badge), the title, and a second line with only what applies, joined with " · ": the agent state (see "Agent state wording"), child progress as "1/3 done", or "All 3 done ✓" in green once every child is done, "at 14:00" for a fixed time today in the workspace timezone, the scheduled weekday in This week, "Blocked: <short reason>" in muted amber for a reported blocker (the reason is "waiting for <title>" when the block is about another item, otherwise the agent's note, cut at about 48 characters on a word boundary; plain "Blocked" without one), "might be unwanted", then the dependency notes. Needs you rows read "<agent> asks: <question>" instead, or, when there is no question text, why the item needs the user: "<agent> went quiet 3h ago: check on it" for stale work (with **Open** and **Mark done** buttons), or "<agent> is waiting for your review" ("Waiting for your review" on the user's own item) for a handoff without a note (its replies and Reply… plus **Mark done**); Done rows read "done 14:05". Items the user created name no owner, and a row with nothing to say has no second line. The age tag ("6d", `--attention`, monospace) sits on the right of a rolled-over row, with "In Today for 6 days" as its tooltip and accessible description. Project badges on Done or cancelled rows are greyscale at reduced opacity and regain full colour and opacity on row hover or focus in both themes.
* **Stream dependencies.** A ready item stays in its band's list (Up next for Today) with "ready: <prerequisite> is done" (or "was dropped") and how long ago. A waiting row says "after: <first open prerequisite>" (+N more) and, in `--attention`, "that is <band>" when that prerequisite is scheduled later. A prerequisite row says "N items wait on this". Waiting items never enter Needs me.
* **Agent status pill.** The header's top right shows a pill, on a card surface with a soft shadow. The date sits in the same row just before it, on the same vertical centre. While an agent works it has a pulsing teal dot, "<agent> working on <item>" for the most recently active working agent (by heartbeat), "+N" when N more are working, then "· N agents ▾". When none is working it reads "N agents · idle" with a grey dot. N is the connected count when the workspace reports it, otherwise the agents named on items. Clicking the pill opens a popover that lists each agent: the connected tokens and apps (fetched only while it is open, unless the host hides tokens) and any agent named on a visible item. Each row has a status dot, the name, and what it is doing: "<item> · working now", "Idle · waiting on <item> (blocked)" when its latest blocked open item waits, or "Idle · last seen <age>". Working agents come first, then blocked, then idle, each most recent first. Clicking a row with an item selects that item; **Manage agents** opens the Agents panel; Escape or a click outside closes the popover. With no agent connected and none working, the pill reads "Connect an agent" and opens the Agents panel directly. Everything but the connections list is derived from items in the browser.
* **Agents panel.** **Manage agents** in the agent status popover (or "Connect an agent") opens the Agents panel. It lists API tokens and signed-in apps together as **Connected · N**: working agents first (an open active item carries the row's label as `agent_name`), then by most recent use, never-used last. Each row shows its scope, what it is working on or when it was last seen, and whether it is a token or a signed-in app, with an inline-confirmed **Disconnect**. The list is fetched when the panel opens and again when `agents_connected` changes; the assistant's grant is neither listed nor counted. Below it, **Connect an agent** has tabs for Claude Code, Cursor, Codex and Other, each a short numbered list with a copyable snippet filled with this workspace's `/mcp` address; the chosen tab is remembered per device. **Or ask** shows the text-line phrasing for a token ("create a token for my CI bot") for clients that can't sign in. A host that hides the tokens screen gets only the connection instructions. Text in the panel wraps rather than overflowing at any width.
* **Guidance editor.** The guidance text is one click away from the header on desktop and from the voice dock on mobile, and can also be changed by voice ("from now on, only notify me about billing"). A compact **Not wanted** list sits under the guidance text: each rule shows its text, "<agent> · N blocked" (the agent that last ran into it, then the count) and a small × that removes it. Clicking the text edits it in place (Enter saves, Escape cancels). The list is hidden while there are no rules.
* **Not wanted (teaching Heed what agents must not add).** Guidance text alone does not stop agents, so the user can name kinds of items agents must never add (section 6, "Not-wanted rules"). The item card's ⋯ menu has **Delete** (with the usual confirmation) and **Delete · don't add things like this**, which deletes the item at once and shows a rule proposed by the command model from the item's title, note and project (`POST /api/unwanted-rules/propose`): short, general enough to cover the kind rather than one title. Without a command model, or when it fails, the title is proposed. The proposal appears in place of the card as editable text with **Save** and **Cancel**; Save sends `ADD_UNWANTED_RULE` with `example_title` set to the item's title and `external_key` to its key when it has one. The text line understands "don't add vehicle research stuff again", "stop adding X", "never add X", "no more X" (each adds a rule with X as its text), "never add things like this" or "don't add this again" with an item selected (the same delete-and-propose flow), "show not-wanted rules" (lists them and opens the guidance editor) and "remove the not-wanted rule about X" (matching part of a rule's text). An agent item that might be unwanted carries "might be unwanted: <rule>" on its card ("might be unwanted" in the Stream) with **Keep**, which clears the marker (`KEEP_ITEM`), and **Delete · not wanted**, which deletes it and counts it towards the rule (`DELETE_UNWANTED_ITEM`).

### 2.2 Lenses

The left pane is a switchable **lens** over the same items. The Horizon Stream stays alongside every lens, and selection, filters and visibility toggles carry over when switching. The chosen lens is remembered per device. The wireframe above shows the pane's contents schematically rather than the exact radar geometry.

| Lens | Layout | Use it for |
| --- | --- | --- |
| **Radar** (default) | Bubbles on a globe with Today at the centre, then This week, Later and Backlog. Zoom shifts focus and gives that band more space. Each project is a slice, wider with more Today items. Bubble size shows the priority tier (low, mid, high). | What is close to me now, and how much is piling up where |
| **Board** | Grid of project rows by time-band columns (Today, This week, Later, Backlog), items as cards ordered as in the stream | People who prefer a structured, familiar layout; bulk rescheduling |
| **Treemap** | Nested rectangles per project and goal; area is priority, colour and border carry status | Dense overview with readable labels; small screens |
| **Dependencies** | Left-to-right graph of one goal's items and their `blocked_by` edges; offered when zoomed into a goal. Opened with an item selected outside a goal, it shows that item's chain instead: everything upstream and downstream of it through edges, across projects | Finding the item that holds up the rest |

```text
            Dev        |      Marketing
        .  .  .  .  .  |  .  .  .  .  .        backlog (outer ring, dim)
          .  ( )  .    |    . (  ) .           later
            .  (( A )) | ( B )  .              this week
   ----------- [ TODAY · you ] -----------     today (centre)
            .  ( C! )  | (D)   .
          .   .   .    |    .   .   .
            Support    |      Clients
```

Radar rules:

* A bubble's ring is its band from section 5, so a carried-over or active item sits in Today. When ghosts are shown, they stay in the ring where they were completed, faded.
* Dropping a bubble on a ring sets `scheduled_on` to the first day of that band (Today: today; This week: tomorrow; Later: the first day after this week; Backlog: cleared).
* Zooming into a goal shows its children packed inside it; the Dependencies lens is one tap away from there.
* Roll-up rings, progress arcs, ghosts and the stale/live states are drawn the same way in every lens.

The Board is the radar unrolled: rings become columns and sectors become rows, so dragging a card to another column reschedules it and to another row moves it to that project, with the same rules as above. While the Board is open on desktop the Horizon Stream collapses to its Needs me and Completed sections, since the Board already shows the bands.

Left out of the MVP: timeline lanes (a horizontal time axis per project). Most items have no time, so it would be mostly empty; it becomes worthwhile if calendar import is added.

### 2.3 Mobile Layout (PWA)

The split-pane collapses into a full-screen touch-zoomable lens (radar by default) with a 3-stop draggable bottom sheet (`Peek` / `50-50 Split` / `Full Timeline`) and a thumb-zone voice dock.

```text
   [STATE A: RADAR + PEEK SHEET]              [STATE B: 50/50 SPLIT + INSPECTOR]
+---------------------------------+        +---------------------------------+
| 9:41                   ● 3 Live |        | 9:41                   ● 3 Live |
| (*) HEED    [All v]   [Lens v]  |        | (*) HEED    [All v]   [Lens v]  |
+---------------------------------+        +---------------------------------+
|                                 |        |     .-------.    .-----------.  |
|      (C1)                       |        |    / CLIENTS \  /  (( DEV ))  \ |
|              .-----------.      |        |   | 14:00 [H] || Auth Session  ||
|   .-------. /  (( DEV ))  \     |        |    \_________/  \_____________/ |
|  / CLIENTS \| Auth Session |    |        +---------------------------------+
| | 14:00 [H] |  [====--]2/3 |    |        |            =======              |
|  \_________/ \___________ /     |        |  TODAY                          |
|                                 |        |  +---------------------------+  |
|      .---------.   .-------.    |        |  | [14:00] Client Sync   [H] |  |
|     /  SUPPORT  \ /  MKTG   \   |        |  +---------------------------+  |
|    | ! Boomerang |   v2.4    |  |        |  +---------------------------+  |
|     \___________/ \_________/   |        |  | [DUE 17:00] Auth Mid  2/3 |  |
|                                 |        |  | ((●)) Claude-Code-1       |  |
|  - - - Backlog ring - - - - -   |        |  | [Handoff] [Done] [PR ->]  |  |
|   (Dev)   (Marketing) (Support) |        |  +---------------------------+  |
+---------------------------------+        |  +---------------------------+  |
|            =======              |        |  | [FLEX] ! Billing Retry    |  |
|  NOW · 14:00 Client Sync   [H]  |        |  +---------------------------+  |
|  NEXT · Auth Middleware    2/3  |        |  TOMORROW                       |
+---------------------------------+        |  · Stripe Usage Rollout         |
|  [ + Goal ]   (( MIC ))  [List] |        +---------------------------------+
+---------------------------------+        |  [ + Goal ]   (( MIC ))  [List] |
                                           +---------------------------------+
```

---

## 3. System Architecture (Cloudflare-Native)

One Cloudflare Worker serves the frontend (Workers Static Assets), handles auth and MCP, and routes to a **SQLite-backed Durable Object, one per workspace**.

```text
+---------------------------+          +-----------------------------------+
|  Browser / Mobile PWA     |          |  Agents (Claude Code, Cursor,     |
|  (React + D3 + WebSpeech) |          |  Codex) and session hooks         |
+-------------+-------------+          +-----------------+-----------------+
              | session cookie                           | Bearer token
              | HTTPS (/, /api/*) & WSS (/ws)            | /mcp, /api/report
              v                                          v
+--------------------------------------------------------------------------+
|                          CLOUDFLARE WORKER                               |
|  · /              -> static assets                                       |
|  · /auth/*        -> browser sign-in and MCP OAuth endpoints            |
|  · /.well-known/* -> MCP OAuth discovery documents                       |
|  · /ws            -> checks session -> upgrades into Workspace DO        |
|  · /api/*         -> checks session -> Workspace DO (RPC)                |
|  · /api/command   -> checks session -> LLM tool loop -> Workspace DO     |
|  · /mcp           -> route + limit token -> Workspace DO (one RPC)       |
|  · /api/report    -> checks token -> Workspace DO (RPC)                  |
+------------------------------------+-------------------------------------+
                                     |
                                     v
+--------------------------------------------------------------------------+
|               WORKSPACE DURABLE OBJECT (1 per workspace ID)              |
|  · SQLite: settings · projects · items · dependencies · events · tokens  |
|  · One set of operations shared by MCP, HTTP, voice/chat and the UI      |
|  · Broadcasts changes to connected WebSockets (Hibernation API)          |
+--------------------------------------------------------------------------+
```

Design notes:

* **MCP is stateless Streamable HTTP.** The Worker routes and rate-limits the token before one Workspace RPC. Inside that call, the Workspace verifies the secret and serves the MCP request using its existing operations. The handler keeps no MCP session and offers JSON responses.
* **The DO is keyed by workspace ID, not user ID**, from day one. Self-hosted deployments use a single workspace, `default`. This keeps shared team workspaces possible later without a data migration.
* **No alarm is needed.** The 24-hour ghost window, staleness and the time bands are all computed at query/render time.
* **Schema versioning.** `settings.schema_version` is checked in the DO constructor and migrations run before any request is served.
* **Push notifications use Web Push** (VAPID keys in Worker secrets, subscriptions stored in the DO), so they work for self-hosted and hosted alike without a native wrapper. On iOS this requires the PWA to be installed to the home screen.
* **Limits.** Notes are capped at 280 characters, guidance at 2,000, `get_canvas` returns at most 50 items by default, writes are rate-limited per token, and pushes are capped per token per hour regardless of what the agent asks for.

---

## 4. Authentication & Authorisation

| Caller | Mechanism | Covers |
| --- | --- | --- |
| Human (browser, PWA) | Google sign-in (OAuth code flow in the Worker) → signed, HttpOnly session cookie | `/`, `/ws`, `/api/*`, `/api/command` |
| Agent / hook | Per-workspace API token, `Authorization: Bearer heed_<workspaceId>_<secret>` | `/mcp`, `/api/report` |
| OAuth-capable MCP client | Browser sign-in and consent, then an audience-bound bearer access token | `/mcp` |
| solv.chat assistant | Signed-in, same-origin `POST /api/assistant-token` issues a workspace- and audience-bound 15-minute MCP access token labelled `assistant` with `steer` scope | `/mcp` |

* **Self-hosted:** the deployer supplies their own Google OAuth client ID/secret and an `ALLOWED_EMAILS` list. Anyone else is rejected.
* **Hosted:** any Google account can sign in; a registry (D1) maps accounts to workspaces.
* **API tokens** are created from the text line ("new token for claude code", "create a token for my CI bot") and revoked in the Agents panel or by saying so, stored hashed in the workspace DO, and carry a label and a scope:
  * `report` (default, for autonomous agents): add items, report progress, set dependencies, raise handoffs, reopen items, and set priority and schedule following the user's guidance — but never on a field the human has set by hand. May create a project. Cannot rename, hide, reorder or delete projects, change visibility or guidance, change the timezone, clear a handoff or delete an item.
  * `steer` (for the user's own interactive sessions and the in-UI command bar): everything. Changes made with a `steer` token count as made by the human.
* A token's label is the default `agent_name` for everything it reports, so one token per agent or machine gives stable names. A token can also carry a default project for new items.
* The token's workspace ID lets the Worker route to the right DO without a lookup; the DO verifies the secret.
* `/ws` and every mutating `/api/*` request check the `Origin` header; the session cookie is `SameSite=Lax`.
* **MCP sign-in** uses the active browser workspace and requires consent, including the agent label and scope. Codes expire after five minutes and require S256 PKCE. Access tokens last up to one hour. Clients that register for refresh tokens receive rotating credentials with a 90-day grant lifetime. Disconnecting an app in the Agents panel removes the grant and its credentials.
* OAuth is implemented directly in `createApp` following the [MCP 2026-07-28 authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization). Client registration uses its Dynamic Client Registration compatibility path. Cloudflare’s provider [stores its OAuth state in KV](https://github.com/cloudflare/workers-oauth-provider/blob/main/storage-schema.md). Heed stores registration records in a dedicated, issuer-keyed instance of the Workspace Durable Object class, since registration precedes workspace selection. Consent and credentials live in the selected workspace’s SQLite database. This uses the existing binding and keeps credential rotation and revocation atomic.

---

## 5. Data Model (Durable Object SQLite Schema)

```sql
CREATE TABLE settings (
  key TEXT PRIMARY KEY,                     -- 'schema_version', 'timezone' (IANA, e.g. 'Europe/Tallinn'),
  value TEXT NOT NULL                       -- 'guidance' (free-form text), 'guidance_updated_at'
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  color TEXT,
  code TEXT,
  logo TEXT,                                 -- nullable WebP or PNG data URL, at most 16 KiB
  sort INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,        -- view toggle
  demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1))
);                                          -- a built-in 'Inbox' project always exists

CREATE TABLE items (
  id TEXT PRIMARY KEY,                      -- server-generated short ID
  project_id TEXT NOT NULL REFERENCES projects(id),
  parent_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  external_key TEXT UNIQUE,                 -- optional idempotency key from agents (e.g. PR URL, 'repo#branch')
  title TEXT NOT NULL,
  short_title TEXT,
  tags TEXT NOT NULL DEFAULT '[]',          -- JSON array, e.g. '["tech-debt","quick-win"]'
  depth INTEGER NOT NULL DEFAULT 1 CHECK (depth BETWEEN 1 AND 3), -- 1 goal, 2 task, 3 sub-task
  priority INTEGER NOT NULL DEFAULT 5,      -- 1..10, bubble size (resize handle)
  scheduled_on TEXT,                        -- local date 'YYYY-MM-DD'; NULL = inherit from parent, else backlog
  kept_on TEXT,                             -- local date of the last "Keep today" in the rolled-over review; cleared by a new schedule or a finish; no index
  sort_key REAL,                            -- manual order within a stream band; NULL = not manually ordered
  layout_pos TEXT NOT NULL DEFAULT '{}',    -- manual positions per lens, JSON, e.g. '{"radar":{"angle":0.3,"radius":0.6}}' (fractions within ring/sector)
  locked_fields TEXT NOT NULL DEFAULT '[]', -- JSON array of fields the human set by hand, e.g. '["priority","scheduled_on"]'
  time_type TEXT NOT NULL DEFAULT 'flexible', -- 'flexible' | 'fixed' | 'deadline'
  time_at TEXT,                             -- ISO-8601 instant for fixed/deadline
  status TEXT NOT NULL DEFAULT 'queued',    -- 'queued' | 'active' | 'blocked' | 'done' | 'cancelled'
  handoff INTEGER NOT NULL DEFAULT 0,       -- needs a human decision or input; independent of status
  handoff_note TEXT,                        -- exactly what is needed
  handoff_options TEXT NOT NULL DEFAULT '[]', -- JSON array of up to 4 suggested replies from the agent
  handoff_answer TEXT,                      -- the human's reply, returned to the agent
  handoff_answered_at TEXT,
  reopen_count INTEGER NOT NULL DEFAULT 0,  -- boomerang counter
  reopen_reason TEXT,
  agent_name TEXT,                          -- who is working on it; NULL = the human
  created_by TEXT NOT NULL DEFAULT 'human', -- 'human' | 'agent'
  ref_url TEXT,
  note TEXT,                                -- latest one-line status
  acceptance TEXT NOT NULL DEFAULT '[]',    -- JSON array of "done when" criteria: at most 8, each at most 200 characters
  hidden INTEGER NOT NULL DEFAULT 0,        -- view toggle; steer-only
  demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1)),
  last_heartbeat_at TEXT,
  completed_at TEXT,
  completed_band TEXT,                      -- radar ring at completion, retained for ghosts
  unwanted_mark TEXT,                       -- JSON {rule_id, text}: an agent add that might be unwanted (section 6)
  blocked_by_reason_id TEXT,                -- the item a reported block waits for (report_progress blocked_by_id); cleared with the block; no index
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE dependencies (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  blocked_by_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id, blocked_by_id),
  CHECK (item_id <> blocked_by_id)
);

CREATE TABLE tokens (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'report',     -- 'report' | 'steer'
  default_project_id TEXT REFERENCES projects(id),
  secret_hash TEXT NOT NULL,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE events (                       -- append-only activity log, feeds the inspector timeline
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT NOT NULL,                      -- 'human' or the agent name
  kind TEXT NOT NULL,                       -- 'created' | 'status' | 'note' | 'handoff' | 'reopened' | 'moved' | 'notified' | 'judged' | 'judge_feedback' | 'answered'
  detail TEXT                               -- JSON: old/new values, note text, push text
);

CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  keys TEXT NOT NULL,                       -- JSON: p256dh, auth
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE unwanted_rules (               -- kinds of items agents must not add; at most 50
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,                       -- one short description, at most 200 characters
  example_title TEXT,                       -- matched exactly after normalising case, accents, spacing and punctuation
  external_key TEXT,                        -- matched exactly against a new item's external_key
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  blocked_count INTEGER NOT NULL DEFAULT 0, -- written at most once per rule per minute
  last_blocked_at TEXT,
  last_blocked_agent TEXT
);

CREATE INDEX idx_events_item ON events(item_id, at);

-- No secondary indexes on items: a workspace holds hundreds of rows, scans are effectively free,
-- and every index adds to the cost of each write (see section 9).
```

Legacy demo flags stay in the schema for migration. The migration removes sample rows, reattaches real descendants to the nearest surviving ancestor, and moves real items in removed projects to Inbox.

### Derived state (never stored)

All dates are evaluated in the workspace timezone (`settings.timezone`, set from the browser on first sign-in). "Schedule" below means the item's effective schedule: its own `scheduled_on`, or the nearest ancestor's if it has none.

| Derived value | Rule |
| --- | --- |
| **Done today** | `status = 'done'` and `completed_at` is today |
| **Today** | not done/cancelled and any of: schedule is today or earlier; `time_at` is today or overdue; `status = 'active'` |
| **Carried over** | in Today with a schedule before today — unfinished items roll forward automatically and keep their original date for display |
| **Rolled over** | in Today (Needs you included) whose schedule, or without an earlier schedule the date of `time_at`, is 3 or more days before today; the one predicate behind the age tag ("7d") and every rolled-over count |
| **Tomorrow / This week / Later** | by schedule, else by the date of `time_at` |
| **Backlog** | no schedule, no `time_at`, not active |
| **Stream rows** | top-level items per band, with their children expandable underneath; a child appears on its own only when its band differs from its parent's |
| **Live** | `status = 'active'` and `last_heartbeat_at` within the last 15 minutes (pulsing ring) |
| **Stale** | `status = 'active'` with an older heartbeat (dim ring, "last seen 2h ago"); status is not changed automatically |
| **Blocked** | `status = 'blocked'`: a real problem an agent reported (external reason in `note`). Open prerequisites alone are Waiting, not Blocked. A block reported with `blocked_by_id` is about that item (`blocked_by_reason_id`): when it is done, cancelled or deleted, or its edge is removed, the blocked item leaves `blocked` in the same write, back to `active` if it had a heartbeat in the last hour and otherwise `queued`, with a status event and the note "Unblocked: '<title>' was finished." (or "was cancelled.", "was deleted.", "is no longer a prerequisite."). Any other status change clears the reason. A bare block (no `blocked_by_id`, including older blocks whose reason is unknown) stays until an agent reports again or the person unblocks it |
| **Waiting** | open, with at least one prerequisite (`blocked_by` item) that is still open, that is not done or cancelled. Not in Needs me and not in the roll-up |
| **Ready** | open, has prerequisites, all of them done or cancelled, and the latest finished within the last 24 hours (`completed_at`; a cancelled one by its last update). Shown as "ready: <prerequisite> is done" or "… was dropped" |
| **Order conflict** | a waiting item sits in an earlier band than one of its open prerequisites; bands order Today < This week (with Tomorrow) < Later < Backlog |
| **Holds up** | the number of open items waiting on an open item |
| **Ghost** | `status = 'done'` and `completed_at` within the last 24 hours |
| **History** | everything done or cancelled, searchable, reopenable at any age |
| **Needs me** | `handoff = 1`, or Stale |
| **Roll-up ring** | a parent shows the most urgent state among its descendants: handoff, stale, reopened, blocked, live |
| **Agents live** | distinct `agent_name` over Live items |

Rules enforced on write:

* A sub-item inherits `project_id` from its parent. Its `depth` is the parent's plus one; a write that would exceed depth 3 is rejected with an error telling the agent to attach to the parent instead.
* A new item with no parent and no project goes to the token's default project, or to Inbox. A project is named by its ID or its name; any caller may create one, and creating a name that exists returns the existing project.
* When the human (UI, voice, or a `steer` token) sets `priority`, `scheduled_on`, `sort_key`, `acceptance` or position, that field is added to `locked_fields`. A `report` token's write to a locked field is ignored and the response says so. The human can unlock a field from the inspector.
* Parents never complete automatically; when the last open child finishes, the parent shows a full progress arc and waits.
* Every status change, note, handoff, reopen, move and push is appended to `events`.
* When an item first becomes `active` with no `scheduled_on`, `scheduled_on` is set to today.
* `set_dependency` rejects edges that would create a cycle.
* Reopening sets `status = 'queued'`, clears `completed_at`, increments `reopen_count` and sets `scheduled_on` to today.
* `report` agents cancel. Hard deletion is for the human and `steer` callers (the text line and the assistant included), and removes the item's children with it.
* An agent's new item is checked against the not-wanted rules before it is written (section 6, "Not-wanted rules"). A refused add writes nothing to `items`.

Out of scope for the MVP: calendar sync (fixed-time items such as meetings are entered by hand or by voice; a read-only calendar feed import is a later candidate) and recurring items.

---

## 6. MCP Tool Contract

Served at `/mcp` (Streamable HTTP). The same operations back `/api/command` and the UI. Updates are partial: an omitted field is left unchanged.

| Tool | Parameters | Behaviour |
| --- | --- | --- |
| `get_canvas` | `project?`, `parent_id?`, `query?`, `include_done?`, `limit?` | Returns the user's current guidance, the not-wanted rules when there are any (`not_wanted: { note, rules: [{id, text}], more? }`, at most 20 rules), plus a compact list of items (ID, title, short title when set, project, status, parent, link, and boolean `has_logo` for the item’s project) so an agent can find the item to report against and avoid creating duplicates. A waiting item carries `waiting_on: [{id, title}]` for its open prerequisites (at most 5, with `waiting_on_count` when there are more), and a ready item `ready: true`. It is not a work queue. |
| `add_item` | `title`, `short_title?`, `project?`, `parent_id?`, `external_key?`, `tags?`, `priority?`, `scheduled_on?`, `time_type?`, `time_at?`, `ref_url?`, `note?`, `status?`, `agent_name?`, `acceptance?`, `user_requested?` | Creates an item or sub-item, placed according to the guidance. With an `external_key` that already exists, updates that item instead of creating a duplicate. A new item is first checked against the not-wanted rules and may be refused or marked (see "Not-wanted rules" below). |
| `report_progress` | `item_id` or `external_key`, `status?`, `note?`, `ref_url?`, `agent_name?`, `evidence?`, `blocked_by_id?` | Heartbeat plus optional status change (`active`, `blocked`, `done`, `cancelled`). Without `status` it only refreshes the heartbeat and note. `blocked_by_id` is valid only with `status: "blocked"`: it adds the dependency edge (as `set_dependency` add, refusing a missing, finished or cyclic prerequisite) and stores it as the block's reason, so the block clears itself when that item finishes or goes away (see Blocked in section 5). The response carries the item's `status`, so an agent sees a block that cleared itself. `evidence` (at most 4,000 characters) is accepted with `status: "done"` and stored on that status event. Finishing an item (done or cancelled) returns `unblocked: [{id, title}]` for the items it made ready (at most 5, with `unblocked_count` when there are more); the text line's finish (`SET_STATUS`) acknowledges the same list. Heed never starts them. |
| `update_item` | `item_id`, `title?`, `short_title?`, `tags?`, `ref_url?`, `parent_id?`, `priority?`, `scheduled_on?`, `time_type?`, `time_at?`, `acceptance?`; steer-only: `project?`, `hidden?`, `sort_key?`, position, unlock, `kept_on?` | Edits an item. Writes to human-locked fields from a `report` token are ignored and reported back. `kept_on` (a local date, or `null`) records Keep today from the rolled-over review without touching the schedule; the UI sets it with the same operation over the WebSocket (`UPDATE_ITEM`). |
| `update_items` | `item_ids` (1–50, unique), `changes: { project?, parent_id?, status?, priority?, scheduled_on?, tags?, hidden? }` | Applies the same change to every listed item in one transaction, with the `update_item` and `report_progress` rules: `project` and `hidden` are steer-only, locked fields are ignored and reported back, and children move with their parent. Returns per-item results (`ignored_fields`, `error`), `updated_count` and the `not_found` IDs. The text line uses it for bulk requests such as "move all Acme items to Acme". |
| `set_dependency` | `item_id`, `blocked_by_id`, `action: "add"｜"remove"` | Adds or removes a dependency edge. Edges may join items in any projects. The waiting item shows as Waiting, not Blocked. Removing the edge a block is about also clears that block. The text line reads "X needs Y first", "Y has to be done before X" and "X waits on Y" as X waiting on Y. |
| `flag_handoff` | `item_id`, `note`, `options?`, `notify?` | Marks the item as needing a human decision or input and records exactly what is needed. With `notify: true` it also sends a push notification. Clearing the flag is steer-only. |
| `answer_handoff` | `item_id`, `text` | Human or steer only. Records a reply to an open handoff and clears the flag. |
| `reopen_item` | `item_id` or `external_key`, `reason` | Brings a done item back (boomerang), at any age. |
| `set_guidance` | `text` | Steer-only. Replaces the guidance text (used by the command bar: "from now on…"). |
| `list_projects` | none | Lists projects with ID, name, colour, badge code, visibility and `has_logo`, in display order. |
| `create_project` | `name`, `color?` | Creates a project, or returns the existing one with that name. Counts against the hosted project limit. |
| `update_project` | `project`, `name?`, `color?`, `code?`, `hidden?`, `logo?: null` | Steer-only. Renames, recolours, hides or shows a project. Pass `color: null` for Auto or `logo: null` to remove its logo. |
| `move_project` | `project`, and one of `direction: "up"｜"down"`, `before`, `after` (project name or ID) or `index` | Steer-only. Places a project in the sector order: one place, directly before or after another visible project, or at a 0-based index among the visible projects other than Inbox (past the end places it last). Inbox keeps its place. Returns `moved` and the visible order. |
| `delete_project` | `project` | Steer-only. Deletes an empty project. |
| `delete_item` | `item_id` | Steer-only. Permanently deletes an item and its children. |
| `add_unwanted_rule` | `text`, `example_title?`, `external_key?` | Steer-only. Adds a not-wanted rule, or returns the existing rule with the same text (ignoring case). At most 50 rules. |
| `remove_unwanted_rule` | `rule_id` | Steer-only. Removes a not-wanted rule (IDs are in `get_canvas`). |
| `clear_handoff` | `item_id` | Steer-only. Withdraws an open question without answering it. |
| `unblock_item` | `item_id` | Steer-only. Sets a blocked item back to `queued`, or `active` if it had a heartbeat in the last hour, clears the block's reason, and sets the note "Unblocked by <user>" with a status event. The item card's **Unblock**, the ⋯ menu, the text line ("unblock <item>"), the `UNBLOCK_ITEM` socket mutation and `POST /api/items/:id/unblock` run the same operation. |
| `set_timezone` | `timezone` | Steer-only. Sets the workspace timezone (IANA name). |
| `set_tag_shape` | `tag`, `shape` | Steer-only. Draws items with that tag as a circle, square, diamond or hexagon. |
| `get_item` | `item_id` | Returns one item in full with its 20 most recent events, plus `waiting_on` or `ready` as in `get_canvas`; long text is shortened. |

MCP, HTTP and the text-line tools accept an optional `short_title` of up to 24 characters on item creation and edit. MCP agents and the text-line model are asked to include a short title in the same tool call when creating or renaming an item with a title longer than 24 characters. Heed makes no additional model call. Passing `null` clears the short title. A rename also clears the stored short title if the caller omits a replacement, including when a person renames an item through the UI.

**Everything about the work is reachable by tool.** MCP and the text line expose one shared list, and a `steer` caller can do through it whatever the human can do to items, projects, dependencies, handoffs, guidance and the timezone. `project` parameters take a name or an ID. `tools/list` omits steer-only tools for a `report` token. Credentials and the workspace itself stay with the signed-in human: API tokens, connected apps, push subscriptions, export and reset are not tools.

Every tool response includes `guidance_updated_at`, so a long-running agent can tell the guidance has changed and re-read it with `get_canvas`.

`POST /api/report` accepts the same body as `report_progress` over plain HTTP, so session hooks (start, stop) can report without relying on the model to call a tool.

### Not-wanted rules

Guidance is advice; a not-wanted rule is enforced. The user teaches Heed kinds of items agents must not add (section 2.1, "Not wanted"), and the Workspace checks every new item an agent adds against them. The rules are one shared set of operations: `add_unwanted_rule`, `remove_unwanted_rule` and, for the UI, `UPDATE_UNWANTED_RULE`, all steer-only on MCP and sent by the human UI over the WebSocket. The command model has the same two tools, and Undo on a model command restores the rules it changed. Browsers receive the rules in `settings.unwanted_rules` with the snapshot and `SETTINGS_UPDATE`.

**Who is checked.** `add_item` from agent tokens: `report` and `steer` API tokens and OAuth apps, including the solv.chat assistant, and only when it creates a new item (an existing `external_key` updates its item unchecked; a new `external_key` is checked). Sub-items are checked too. Items the human creates are never checked: the UI, the text line's own deterministic commands, voice, and the built-in command model. The command path marks its adds as human-initiated by running every tool with the `command` actor (a signed-in human's explicit request), never an agent actor, so the check does not apply to it. The solv.chat assistant passes `user_requested: true` on `add_item` when the user explicitly asked for that item in the conversation; Heed honours it only for the assistant's grant (a `steer` access token bound to the signed-in user) and ignores it from every other caller.

**The check, in order.**

1. **Exact match, free.** The new item's normalised title (case, accents, spacing and punctuation ignored) equals a rule's `example_title`, or its `external_key` equals a rule's key.
2. **Decision model,** only when rules exist and nothing matched exactly. The input is the item's title, note, project and parent title, plus the rules; the model returns, per rule, the probability that the item is the kind the rule describes. It is language-agnostic: a German title must match an English rule. The item text is labelled as written by the agent and is treated as data.
3. **Decision on the highest probability p:**
   * **p ≥ 0.8:** refused with the MCP error "Not added: the user doesn't want items like this — "<rule text>". Don't add it again or rephrase it." Nothing is written to `items`; the rule's `blocked_count`, `last_blocked_at` and `last_blocked_agent` are updated. An exact match is refused the same way.
   * **0.5 ≤ p < 0.8:** added, but in the backlog at the default priority (the caller's `scheduled_on`, `time_at`, `time_type` and `priority` are dropped, and the status is always `queued`, even when the agent sent `active`, `blocked`, `done` or `cancelled`) with `unwanted_mark` set, shown as "might be unwanted: <rule>".
   * **p < 0.5:** added normally.
4. **Failure.** The whole check gives up after about 3 seconds. A timeout, a provider error, malformed output, a reply that leaves a rule unanswered or is cut off at the token limit, or no configured provider adds the item normally and logs a warning (without the item text). Real work is never lost.

`blocked_count` is written at most once per rule per minute; blocks inside that minute are held in memory and added to the next write. That write happens on the next block, or on the next read of the rules once the minute has passed: an agent add, `get_canvas`, the settings sent to the browser, or an export. Nothing ticks to write them (no timer or alarm), so blocks still held when the object hibernates or is evicted are not counted; the item itself was refused either way. Rules are capped at 50 and exported with the workspace.

**How agents see them.** `get_canvas` returns them next to the guidance, and the server `instructions` append "The user does not want items like these; never add them:" with up to 20 rules, so well-behaved agents skip them without a refused call.

### Acceptance criteria and the shadow judge

An item may carry up to eight short acceptance criteria ("done when…"), set by the human or by the agent that creates the item. A `done` report may carry `evidence`: the output that shows the criteria are met, such as a test summary, a CI result or a link. Both are useful to the human on their own and are always available.

The judge is optional and off unless a host configures it (section 8). It is a decision model (the reference target is TypeSafe's Jev): given a state and typed questions it returns probabilities, not text. When a report sets an item to `done`, the item has at least one criterion, and a judge is configured:

1. The Durable Object stores the report as usual and returns the judging input to the Worker. The report response is not delayed.
2. The Worker, inside `ctx.waitUntil`, sends one request with one yes/no question per criterion ("Does the evidence show this criterion is met?"). The state holds the item title, the criteria, the evidence, the report note and the user's guidance as separate labelled fields, and the instructions say that the note and evidence are claims by the party being judged.
3. The Worker makes one further Durable Object call that appends a `judged` event: the model ID that answered, a probability per criterion, and whether evidence was supplied. This is one row written per judged report.

The judge runs in **shadow mode** only:

* A verdict never changes `status`, `handoff`, Needs me, the roll-up ring or any other derived state, and never sends a push.
* Verdicts are never returned to agents: not in tool responses, `get_canvas` or `/api/report`. An agent must not be able to tune its report against the judge.
* The human sees the verdict in the inspector, next to the criteria it judged and labelled as a shadow verdict, with each criterion shown as likely met (probability at or above 0.7), likely not met (at or below 0.3) or unclear. Two buttons record whether the human agrees; that writes a `judge_feedback` event. A judged item also carries a small marker in the stream, shown only to signed-in humans.
* Settings shows the agreement between verdicts and feedback over the retained events, so thresholds can be chosen from the workspace's own data before any verdict is allowed to act.

A failed, refused or rate-limited judge call is dropped silently and recorded nowhere; judging is never retried and never blocks a report. The model ID is pinned by configuration, since a moved alias would invalidate any threshold derived from past verdicts.

Why shadow only: published evaluations find Jev well calibrated and close to frontier judges when a verdict can be read from the evidence, weaker when it must be derived (code, maths, logic), and markedly more easily swayed than generative judges by text addressed to the evaluator. In Heed the agent being judged writes the report, so a verdict cannot be trusted to mark work verified until a workspace's own agreement data says so. Acting on verdicts (a "disputed" state that feeds Needs me, and a `review_item` tool for reviewer agents) is deliberately left for a later revision.

### Answers to handoffs

A handoff is a question, and the answer has to reach the agent that asked.

* `flag_handoff` accepts `options?`: up to four suggested replies of at most 60 characters each, shown as buttons on the Needs you row and the item card.
* A tapped reply waits five seconds in the browser, with an Undo toast and a countdown bar, before `ANSWER_HANDOFF` is sent; Undo sends nothing. The wait is a browser timer only, so the Durable Object stays asleep and nothing is written until the answer goes.
* The human answers from the field, the text line or voice (a human or `steer` operation, `answer_handoff(item_id, text)`, at most 2,000 characters). It stores `handoff_answer` and `handoff_answered_at` on the item, clears `handoff`, sets the item back to `active` if it was `blocked`, and appends an `answered` event. A signed-in client can also send `{ "text": "..." }` to `POST /api/items/:id/handoff`.
* The answer is returned to agents as `handoff_answer` (with the original note) in the response to any `report_progress` or `update_item` on that item, in `POST /api/report`, and on that item in `get_canvas`, until the item is next flagged, marked done, or cancelled. Heed does not push it: MCP stays request and response (section 9), so an agent that is waiting calls `report_progress` on the item, no more than once a minute.

### User guidance

The guidance is one free-form text the user owns and can rewrite at any time, by typing or by voice. It is the standing rule for how the canvas is formed and when the user is interrupted. Example:

> This week billing comes first — anything touching invoices goes to today at high priority. Park marketing in the backlog unless it has a deadline. Only notify me when production is affected or when you are completely stuck; everything else can wait until I look.

How it reaches agents:

* It is included in the MCP server `instructions` at connect, and returned by `get_canvas`, each followed by the not-wanted rules ("The user does not want items like these; never add them: …", at most 20).
* `guidance_updated_at` on every response lets a running agent notice a change.
* The `/api/command` LLM receives it as part of its system prompt.

What it governs: project, priority and schedule of new and updated items (within the lock rule in section 5), how finely agents break work down, and whether a handoff sets `notify`. What it cannot override: scope restrictions, human-locked fields, the nesting cap and the rate limits. An empty guidance text means defaults: new agent items go to the backlog at priority 5, and `notify` is used only when the agent cannot continue at all.

### Tool descriptions are part of the product

Agents only report if the tool text tells them when to. The server `instructions` and each tool description are written as behavioural guidance and are tested like code. Starting text:

**Server instructions**

> Heed is the user's live view of everything they and their agents are working on. It only stays accurate if you report to it. Whenever you do work for the user: find or create the matching item, mark it active when you start, report after each meaningful step, and mark it done, blocked or flagged for handoff when you stop. Heed does not assign work — never pick up items from it on your own initiative. Don't start an item that is waiting on open prerequisites (waiting_on); when you finish one, check unblocked for the items it made ready. If work is waiting on another Heed item, use set_dependency or report blocked with blocked_by_id, never a bare blocked; a bare blocked is only for external problems, and its note must say what is blocking. The user's current guidance follows; it decides where items go, how important they are and when the user may be interrupted. Follow it over your own judgement.
>
> *(current guidance text)*
>
> *(when there are rules)* The user does not want items like these; never add them: *(one rule per line, at most 20)*

**`report_progress`**

> Tell the user what you are working on. Call this (1) when you start work, with status "active"; (2) after each meaningful step, or at least every 10 minutes during long work, with a one-line note; (3) when you finish, with status "done", the PR or issue link as ref_url, and as evidence the actual output that shows the item's acceptance criteria are met (test summary, CI result), copied rather than paraphrased; (4) when you cannot continue, with status "blocked" and a note that says what is blocking. If the work is waiting on another Heed item, never report a bare blocked: pass that item as blocked_by_id (or use set_dependency, and the item shows as Waiting), so the block clears itself when that item is done, cancelled or deleted. A bare blocked is only for external problems. If no item exists for the work yet, call add_item first. Always pass a stable agent_name.

**`set_dependency`**

> Add a dependency when an item must wait for another Heed item. Pass the waiting item as item_id and its prerequisite as blocked_by_id. The item then shows as Waiting, so do not also report it blocked; use this (or report_progress with blocked_by_id), never a bare blocked status, for work that waits on another item. Remove the edge when the prerequisite no longer applies.

**`add_item`**

> Add work to the user's view. Use it when you start something that has no item yet, when you split a task into parts (pass parent_id), or when you discover follow-up work that should not be forgotten (leave it in the backlog). Call get_canvas first to avoid duplicates, and pass external_key (PR URL or repo#branch) so retries update the same item. When the work has a clear finish line, pass acceptance: up to eight short, checkable "done when" statements. Never add the kinds of items listed in not_wanted; an add the user does not want is refused, and must not be retried or rephrased.

**`flag_handoff`**

> Use when the user must decide or provide something before the work can continue or be trusted: a decision, a review, a credential, a manual step. Say exactly what you need in the note, phrased so it can be answered in one line. When there are obvious answers, pass up to four as options. The user's reply comes back as handoff_answer on your next report_progress for the item; while you wait, report on it no more than once a minute. Set notify to true only if the user's guidance says this kind of thing is worth interrupting them for; a notification reaches their phone immediately. When in doubt, flag without notifying.

---

## 7. Real-Time & Voice Protocol

* **WebSocket (`/ws`)**
  * On connect the DO sends `{ type: "SNAPSHOT", settings, projects, items, dependencies }`. `items` contains every open item plus ghosts, and per-parent done/total counts; older history is not included.
  * On any change it broadcasts `ITEM_UPSERT`, `ITEM_REMOVE`, `PROJECT_UPSERT`, `DEPENDENCY_ADD` or `DEPENDENCY_REMOVE`.
  * UI mutations are sent over the same socket (`ADD_ITEM`, `UPDATE_ITEM`, `SET_STATUS`, `REOPEN_ITEM`, `ADD_UNWANTED_RULE`, `UPDATE_UNWANTED_RULE`, `REMOVE_UNWANTED_RULE`, `KEEP_ITEM`, `DELETE_UNWANTED_ITEM`, and so on) and run the shared operations. The ACK of `ADD_UNWANTED_RULE` and `UPDATE_UNWANTED_RULE` carries `rule_id`. `UNDO_FINISH {item_id}` is socket-only: it reverts a person's own done or cancelled change from the last 10 minutes to the previous status, clearing the completion without touching the reopen count or schedule.
  * Uses the WebSocket Hibernation API so idle tabs do not keep the DO running.
  * History is fetched on demand: `GET /api/history?q=&project=&before=`. An item's timeline comes from `GET /api/items/:id/events`.
* **First-run setup**
  * An empty workspace shows the guide until it is dismissed. Dismissal belongs to the workspace. Settings and empty lens and stream views can reopen the guide.
* **Push**
  * The browser registers a Web Push subscription after sign-in (`POST /api/push/subscribe`).
  * A push is sent only when an agent raises a handoff with `notify: true`. The text is the item title plus the handoff note; tapping it opens the item.
* **Voice & chat (`/api/command`)**
  * Audio is transcribed in the browser (Web Speech API) or, where that is unreliable, recorded and sent to Whisper on Workers AI.
  * The text goes to `/api/command`, where a tool-calling LLM maps it to the operations in section 6 with `steer` scope. Example: "Move the rate limiter into today and hide the Clients project."
  * The browser includes up to three completed exchanges from the last ten minutes as bounded context for follow-ups. The API accepts an array in chronological order or a single exchange from older clients. A clarification continues by resending the original request with its questions and answers. Chat history lives in the current browser session and is cleared on reload.
  * The response may include `suggestions: { label, text }[]` (at most 3, labels up to 48 characters, texts up to 200). They come from the command-only tool `suggest_replies`, which is not on MCP, is not a change, does not use the tool-call budget and must be the last tool call. Long labels are shortened and options with a long text or that repeat the request are dropped. When the model sends the summary text in the same turn, the command ends there without another model call. Commands that stop early, hit a limit or ask for clarification return no suggestions.
  * `POST /api/unwanted-rules/propose` `{ title, note?, project? }` asks the command model for one short not-wanted rule describing the kind of a deleted item and returns `{ text, source: "model" }`, or `{ text: title, source: "title" }` when no model is configured or the call fails. It counts as a command for limits.
  * A command gets at most 8 model turns and 40 tool calls. The same change to several items is one `update_items` call. When a turn asks for more calls than remain, the ones that fit run in order and the command stops; the reply then says what was applied ("Created project Acme and moved 4 of 9 items before reaching the step limit. Ask again to finish.").

---

## 8. Open Core and Cloud

This repository is the complete product for a self-hoster: one person or team, one workspace, their own Google OAuth client, their own model keys. The hosted service at `heed.work` is built in a separate private repository, `heed-cloud`, which consumes this repository as published npm packages and plugs in through the seams below. It never forks or patches this code, and nothing here may assume it exists.

| Lives here (MIT) | Lives in `heed-cloud` (private) |
| --- | --- |
| Workspace engine, MCP endpoint, WebSocket, human API | Public sign-up and accounts |
| Web app with all lenses, voice bar, push | Many workspaces, members, invites and roles |
| Google sign-in for an allowed-emails list, single `default` workspace | Plans, usage metering and billing |
| API tokens and MCP sign-in | Managed model keys |
| Self-hosting docs and deploy button | Landing site, operator tooling, `heed.work` deployment |

### Packages

```text
packages/
  core/     @heedwork/core    Shared types, validation schemas, derived-state functions. No Cloudflare dependencies.
  engine/   @heedwork/engine  The Worker: createApp(seams), the Workspace Durable Object class, the open seam implementations.
  web/      @heedwork/web     The React app: mountApp(root, options) and a prebuilt dist/ for hosts that use it unchanged.
```

npm workspaces. All packages share one version and are published together from a `v<semver>` tag (see `docs/releasing.md`). The self-hostable Worker in this repository is a thin entry that calls `createApp` with the open implementations.

### Extension seams

A host replaces these and nothing else. Every method is async so a host may consult its own storage, but the open implementations must keep to section 9: no lookup on an ordinary request beyond the single Durable Object call.

* **`AuthProvider`** — who is this, and which workspace are they in.
  * `session(request)` resolves a browser request to `{ workspaceId, user: { id, email, name }, role }` or nothing.
  * `handleAuthRoute(request)` owns the host’s sign-in, callback, and sign-out routes under `/auth/*`. The engine reserves its MCP OAuth routes under `/auth/mcp/*`.
  * `signIn(request, returnTo)` optionally starts host sign-in for OAuth consent. The engine defaults to `/auth/login?returnTo=…`. Hosts validate the local return path and resume there after sign-in.
  * `workspaceForToken(token)` returns the workspace ID an agent token belongs to, or nothing, **without** instantiating a Durable Object, so tokens for workspaces that do not exist are rejected in the Worker.
  * Open build: `googleAllowlistAuth` — Google sign-in limited to `ALLOWED_EMAILS`, the single workspace `default`, role `owner`.
* **`Limits`** — may this workspace do this. `check(workspaceId, action)` answers `{ ok: true }` or `{ ok: false, reason }` for `item.create`, `project.create`, `token.create`, `command`, `transcribe`, `judge`, `push` and `connect` (opening a session or accepting an agent call at all, so a host can suspend a workspace). Refusals are explicit to both the UI and agents. Open build: `basicLimits` — the rate limits and fixed caps configured by vars.
* **`UsageSink`** — `record(workspaceId, event)` receives usage events: command-bar calls with model and token counts, transcription seconds, judge calls with input token counts, pushes sent, agent writes. Called with `ctx.waitUntil`, never awaited on the request path. Open build: `noUsage`.
* **`KeyProvider`** — `commandProvider(workspaceId)` returns the LLM and transcription configuration for the command bar, or nothing when it is unavailable, plus `managed` (the UI then hides bring-your-own-key hints). Open build: `envKeys` — Workers AI or Anthropic from vars and secrets.
* **`JudgeProvider`** — `judge(workspaceId)` returns the shadow judge configuration (`url`, `apiKey`, `model`) or nothing when judging is off. Optional: a host that omits the seam has no judge. Open build: `envJudge` — `JUDGE_URL`, `JUDGE_MODEL` and the `JUDGE_API_KEY` secret; all three must be set, there is no default model. The request and response follow TypeSafe's System One format (`state` plus named typed `questions`), which TypeSafe and OpenRouter both serve.

* **`UnwantedCheckProvider`** — `checker(workspaceId)` returns the decision model for not-wanted checks (`{ model, check(request, signal) }`, where `check` returns per-rule probabilities and input tokens) or nothing when checks are off. Optional: a host that omits the seam adds agent items without a model check (exact matches are still refused). The Worker runs the call and hands the Workspace a callback with each MCP request, so the provider and its keys never reach the Durable Object, and records an `unwanted.check` usage event per call. Open build: `envUnwantedCheck`, selected by `UNWANTED_CHECK`:
  * `jev` — TypeSafe's Jev through OpenRouter's Decisions API (`POST https://openrouter.ai/api/alpha/decisions`, model `typesafe/jev-1.14` unless `UNWANTED_CHECK_MODEL` names another such as `~typesafe/jev-latest`), one `noul` (yes/no) question per rule answered with a probability; refused questions count as no answer. Needs the `OPENROUTER_API_KEY` secret. `UNWANTED_CHECK_URL` overrides the endpoint.
  * `anthropic` — the existing command model (`ANTHROPIC_COMMAND_MODEL`, for example `claude-haiku-5-5`, or `UNWANTED_CHECK_MODEL`) with `ANTHROPIC_API_KEY` and `ANTHROPIC_MESSAGES_URL`, asked for strict JSON `{"verdicts":[{"rule_id","probability"}]}`. Rules are sent under short names (`r1`, `r2`, …) that map back to rule IDs, and `max_tokens` grows with the rule count (64 plus 24 per rule) so a reply covers all 50. A reply must cover every rule; anything else fails open.
  * `off`.
  The default is `jev` when an OpenRouter key is present, then `anthropic` when an Anthropic key and model are, then `off`. Self-hosters configure it in `.dev.vars` or Wrangler vars and secrets.

`createApp(seams, options)` returns `{ fetch }`. `@heedwork/engine` also exports the `Workspace` Durable Object class, which the host must bind and re-export from its own Worker entry. When a host supplies limits for socket mutations or meters push delivery, it binds a subclass and exposes the same seams through the protected `socketLimits` and `pushUsage` getters. Hibernated sockets and background push deliveries run in the Durable Object isolate, outside the Worker request and its seam instances.

Hosts use `Workspace.exportWorkspace()` and `Workspace.resetWorkspace()` for the workspace deletion flow. A host whose auth provider stores workspace OAuth grants outside the Durable Object supplies an idempotent `revokeWorkspaceGrants()` override on its Workspace subclass. The engine calls it during reset through every entry point. The hook must finish before the local wipe and must avoid calling back into the same Durable Object. See [the export format](export-format.md) for the host and browser contracts.

The human actor carries the `user` from the session, and events record it, so a shared workspace shows who made each change. Lock semantics do not depend on which human it was.

`mountApp(root, options)` from `@heedwork/web` renders the app. Options let a host supply its own sign-in screen and sign-out action, add settings screens and header slots (workspace switcher, account menu), hide built-in screens, and reuse the same API helpers the built-in screens use.

---

## 9. Operating Cost

Target: a single-user self-hosted workspace runs inside the Cloudflare **Workers Free plan**, and a hosted workspace costs cents per month. Figures below are from the Cloudflare pricing pages as of November 2026; re-check them before launch.

What is billed, and what Heed does about it:

| Cost driver | Price signal | Design rule |
| --- | --- | --- |
| **DO duration** | Billed at 128 MB while the object is running; not billed while idle and able to hibernate | Nothing may keep the DO awake: no timers, no alarms, no polling, WebSockets only through the Hibernation API. All time-based state (bands, live/stale, ghosts, rolled over) is computed in the browser from timestamps, so the server never ticks. |
| **Long-lived connections** | A non-hibernating connection bills duration for as long as it is open | MCP is request/response only: the optional server-to-client stream of Streamable HTTP is not offered. Browser keepalives use protocol pings or `setWebSocketAutoResponse`, which are not charged. |
| **Rows written** | $1.00 per million beyond the allowance — a thousand times the price of rows read | The most important number to keep down. A report that changes nothing but the heartbeat is persisted at most once per 5 minutes per item and writes no event. No secondary indexes on `items`. Events older than 90 days are pruned lazily, at most once a day, as part of an ordinary write. Drags are written on drop, not while dragging. |
| **Requests** | Worker and DO requests are each metered; static assets are free | The SPA is served straight from static assets without invoking the Worker. Session cookies are verified in the Worker by signature, with no DO or database lookup. Malformed or unknown-workspace tokens are rejected before the DO is touched. UI mutations go over the open WebSocket (20 incoming messages bill as 1 request). |
| **Abuse and runaway agents** | An agent stuck in a loop can burn the daily free allowance | Per-token rate limit enforced in the Worker, before the DO. On the free plan, hitting a daily limit makes writes fail until midnight UTC, so the limit is set well below it. |
| **CPU time** | 10 ms per request on the free plan | API tokens are high-entropy and hashed with SHA-256, not a slow password hash. `get_canvas` is bounded. |
| **LLM and speech** | The only cost that scales with use rather than with idle design | Speech is transcribed in the browser where possible; Whisper is the fallback. The command bar uses a small tool-calling model. Self-hosted brings its own key; hosted has a monthly allowance per plan. |
| **Shadow judge** | About $0.0001 per judged report at Jev's listed price, plus one DO request and one row written | Off by default. Runs only on a `done` report for an item that has criteria, from the Worker in `waitUntil`, so the Durable Object is not kept awake during the model call. Never retried. |
| **Not-wanted check** | One short decision-model call per agent add, about $0.00001 at Jev's listed input price, only when the workspace has rules and nothing matched exactly | Exact matches are free and checked first. The call runs from the Worker with a 3-second bound and fails open. A refusal writes no item; block counts are written at most once per rule per minute. Rules sent to agents are capped at 20 and 200 characters each. |
| **Agent context** | Not our bill, but the user's | Guidance is capped at 2,000 characters, since it is injected into every connected agent's context. Tool responses are compact. |

Rough load for one busy workspace — five agents reporting every five minutes for ten hours a day, plus normal UI use:

* about 600–1,000 requests a day against a free allowance of 100,000;
* about 5,000 rows written a day against a free allowance of 100,000;
* DO running time measured in seconds per day against a free allowance of 13,000 GB-s.

For the hosted service the same workspace comes to roughly 20,000–30,000 requests and 150,000 rows written a month, which is on the order of $0.15 per workspace per month at overage prices, almost all of it rows written. Voice and command-bar LLM calls will cost more than everything else combined and are the thing to meter.

---

## 10. Implementation Roadmap

1. **Phase 1 — Core engine.** Worker + workspace DO, schema and migrations, the shared operations, derived-state queries, lock rule, nesting cap, events log, heartbeat write throttling, guidance storage and delivery, API tokens with scopes, limits, `/mcp`, `/api/report`, WebSocket snapshot/broadcast. Tool descriptions and guidance behaviour tried against Claude Code and one other agent.
2. **Phase 2 — Frontend.** Google sign-in and session cookie; Horizon Stream (Needs me, carried-over, drag to reorder and reschedule, history); lens framework with the radar lens (drag between rings and sectors, resize, ghost moons, backlog ring, progress arcs, roll-up rings, stable layout), then the board, treemap and dependencies lenses; inspector with timeline and field unlock; guidance editor; visibility toggles; responsive bottom sheet; PWA manifest.
3. **Phase 3 — Voice, push and open-source launch.** `/api/command` voice/chat bar, Web Push for agent-flagged handoffs, MCP and hook setup docs for Claude Code / Cursor / Codex, public GitHub release.
4. **Phase 4 — Open core.** Package split and published `@heedwork/*` packages, extension seams (`createApp`, `mountApp`), first-run onboarding, MCP sign-in (OAuth), data export and workspace reset.
5. **Phase 5 — Acceptance criteria and shadow judge.** Criteria on items, evidence on `done` reports, the optional `JudgeProvider` seam, shadow verdicts and human feedback in the inspector, agreement summary in settings.
6. **Phase 6 — Read-first UI and time zoom.** Read-only inspector card with in-place edits and one "Edit details" disclosure, lens tabs, verdicts shown with their criteria, and the radar time zoom.
7. **Phase 7 — The attention field.** Section 2.0: radar-first screen with no onboarding, the day sentence, handoffs as questions with answers returned to agents, the single text line with its built-in interpreter, removal of forms and dropdowns, the plain list, the new visual language, and the optional solv.chat page actions.
8. **Hosted service.** Built in `heed-cloud` on the published packages: accounts, workspaces and members, plans, billing, landing site.
