import { z } from "zod";

export const sessionId = z.string().min(1).max(128);
// The coding agents afkterm can show as a chat.
export const agents = ["claude", "codex", "antigravity"] as const;
export type Agent = typeof agents[number];
export const sessionSchema = z.object({
  id: sessionId, name: z.string(), tabName: z.string().default(""), windowId: z.number(), windowName: z.string(),
  group: z.object({id:z.string(),name:z.string(),color:z.string().regex(/^(?:#[0-9a-f]{6}|color\(display-p3 [01]\.\d{5} [01]\.\d{5} [01]\.\d{5}\))$/i),collapsed:z.boolean()}).nullable().default(null),
  tabIndex: z.number(), paneIndex: z.number(), tty: z.string(), profile: z.string(),
  cwd: z.string(), processing: z.boolean(), atPrompt: z.boolean(), selected: z.boolean(),
  // An agent afkterm can chat with is running here (see `agent` for which).
  claude: z.boolean().default(false),
  agent: z.enum(agents).nullable().default(null),
  // An agent that needs you (a question or a permission prompt), or that finished
  // since anyone last looked at it, on any Herdr client. Null when neither, or unknown.
  attention: z.enum(["blocked","done"]).nullable().default(null),
  // What a blocked agent is asking, when it says.
  ask: z.string().max(300).default(""),
  // What a working agent says it's doing right now, when it says.
  doing: z.string().max(300).default(""),
  // Claude's automatic title for the conversation, kept after a rename.
  title: z.string().max(200).default(""),
  // Herdr's turn counter, for marking it seen; null on iTerm.
  turn: z.number().nullable().default(null),
  // A Herdr sub-agent: the session that started it (listed just above it, in its
  // tab, without a pane of its own), and how many starters up the tab's agent is.
  parent: sessionId.nullable().default(null),
  depth: z.number().int().min(0).default(0),
});
export type Session = z.infer<typeof sessionSchema>;
export const listSchema = z.object({ running: z.boolean(), sessions: z.array(sessionSchema), truncated: z.boolean(), metadataError: z.string().optional() });
export type SessionList = z.infer<typeof listSchema>;
export const keys = ["enter", "tab", "shift-tab", "escape", "ctrl-c", "ctrl-d", "up", "down", "left", "right", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
export type Key = typeof keys[number];
const notes = z.string().max(4000).refine(s => !/[\x00\x1b]/.test(s), "Terminal control sequences are not supported");
export const questionAnswerSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("select"), index: z.number().int().min(0).max(30), notes: notes.optional() }).strict(),
  z.object({ op: z.literal("focus"), index: z.number().int().min(0).max(30) }).strict(),
  z.object({ op: z.literal("toggle"), index: z.number().int().min(0).max(30) }).strict(),
  z.object({ op: z.literal("other"), text: notes }).strict(),
  z.object({ op: z.literal("next"), other: notes.optional() }).strict(),
  z.object({ op: z.literal("tab"), direction: z.union([z.literal(-1), z.literal(1)]) }).strict(),
  z.object({ op: z.literal("chat") }).strict(),
  z.object({ op: z.literal("submit") }).strict(),
  z.object({ op: z.literal("cancel") }).strict(),
]);
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;
export const actionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("focus"), sessionId }).strict(),
  z.object({ kind: z.literal("rename"), sessionId, name: z.string().trim().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("send"), sessionId, text: z.string().min(1).max(16000).refine(s => !s.includes("\0"), "NUL is not supported"), enter: z.boolean() }).strict(),
  z.object({ kind: z.literal("close"), sessionId, confirmed: z.literal(true) }).strict(),
  z.object({ kind: z.literal("close-tab"), sessionId, confirmed: z.literal(true) }).strict(),
  z.object({ kind: z.literal("key"), sessionId, key: z.enum(keys) }).strict(),
  z.object({ kind: z.literal("split"), sessionId, direction: z.enum(["horizontal", "vertical"]) }).strict(),
  z.object({ kind: z.literal("new-tab"), sessionId }).strict(),
  // Put the tab holding sessionId just before the tab holding `before`, or last when null.
  // You looked at it: stop showing it as done on every Herdr client.
  z.object({ kind: z.literal("seen"), sessionId }).strict(),
  z.object({ kind: z.literal("move-tab"), sessionId, before: sessionId.nullable() }).strict(),
  z.object({ kind: z.literal("new-window") }).strict(),
  // Answer Claude's AskUserQuestion dialog. `prompt` is the question the client saw.
  z.object({ kind: z.literal("question"), sessionId, prompt: z.string().max(8000), answer: questionAnswerSchema }).strict(),
]);
export type Action = z.infer<typeof actionSchema>;
// Claude Code's AskUserQuestion dialog as read from the screen (see server/question.ts).
export const questionSchema = z.object({
  tabs: z.array(z.object({ label: z.string(), answered: z.boolean() })),
  submitTab: z.boolean(),
  prompt: z.string(),
  multiSelect: z.boolean(),
  options: z.array(z.object({ key: z.string(), label: z.string(), detail: z.string().optional(), checked: z.boolean() })),
  other: z.object({ key: z.string(), text: z.string(), checked: z.boolean() }).optional(),
  submit: z.enum(["Submit", "Next"]).optional(),
  chat: z.object({ key: z.string().optional() }).optional(),
  // Which row has the cursor: "option:<i>", "other", "submit" or "chat".
  cursor: z.string().nullable(),
  preview: z.string().optional(),
  notes: z.object({ text: z.string(), editing: z.boolean() }).optional(),
  review: z.object({ answers: z.array(z.object({ question: z.string(), answer: z.string() })), message: z.string() }).optional(),
  // Drafts the agent opened beside the dialog with `ask-draft` (see server/ask-draft.ts).
  drafts: z.array(z.object({ path: z.string(), text: z.string() })).optional(),
});
export type Question = z.infer<typeof questionSchema>;
export const actionResult = z.object({ sessionId: sessionId.nullable() });
export const chatMessageSchema = z.object({
  id:z.string(), role:z.enum(["user","assistant","tool"]), text:z.string(),
  name:z.string().optional(), status:z.enum(["pending","completed","error"]).optional(), result:z.string().optional(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export const promptSchema = z.object({ question:z.string(), options:z.array(z.object({ key:z.string(), label:z.string(), detail:z.string().optional(), selected:z.boolean() })), text:z.string() });
export type Prompt = z.infer<typeof promptSchema>;
export const claudeViewSchema = z.object({
  agent:z.enum(agents).default("claude"),
  source:z.enum(["transcript","screen"]), identity:z.string(), messages:z.array(chatMessageSchema), notice:z.string().optional(),
  prompt:promptSchema.optional(), question:questionSchema.optional(), working:z.boolean().default(false),
  // Claude's permission mode from its status line ("plan mode", "accept edits"…); "default" when none is shown.
  mode:z.string().optional(),
  // A select menu is on screen that couldn't be turned into buttons (needs arrows + Enter).
  menu:z.boolean().default(false),
  // Short answers to offer as chips when Claude's last message asks you something.
  replies:z.array(z.string()).optional(),
});
export type ClaudeView = z.infer<typeof claudeViewSchema>;
export const previewSchema = z.object({text:z.string(),truncated:z.boolean(),claude:claudeViewSchema.nullable().default(null)});
export type Preview = z.infer<typeof previewSchema>;
export const inputSkillSchema=z.object({command:z.string(),label:z.string(),description:z.string(),hint:z.string(),source:z.string()});
export type InputSkill=z.infer<typeof inputSkillSchema>;
export const inputOptionsSchema=z.object({skills:z.array(inputSkillSchema),truncated:z.boolean()});
export type InputOptions=z.infer<typeof inputOptionsSchema>;
export const uploadSchema=z.object({uploadId:z.string().uuid(),name:z.string().min(1).max(255)}).strict();
export type Upload=z.infer<typeof uploadSchema>;
export const claudeSendSchema=z.object({
  text:z.string().max(16000).refine(s=>!/[\x00\x1b]/.test(s),"Terminal control sequences are not supported in chat"),
  files:z.array(uploadSchema).max(10),
  // Claude's "send now" (ctrl+enter): stop what it's doing and take this message,
  // in place of waiting in the queue until its turn ends.
  now:z.boolean().optional(),
}).strict();
export type ClaudeSend=z.infer<typeof claudeSendSchema>;

// Messages pushed over the live socket for the session a client is viewing.
export type LiveMessage =
  | { type: "preview"; preview: Preview; at: number }
  | { type: "error"; message: string; at: number }
  // Sent every few seconds whether or not anything changed, so a page can tell a quiet
  // session from a connection that has died without closing.
  | { type: "beat"; at: number };

// Files Claude mentions, as the phone may see them (see server/files.ts).
export type FileType = "image" | "text" | "markdown" | "pdf" | "video" | "audio" | "other";
export interface FileInfo { path:string; name:string; kind:"file"|"dir"; type:FileType; size:number; mtime:number; url?:string }
export interface Folder { path:string; name:string; parent:FileInfo|null; entries:FileInfo[]; truncated:boolean }
export const fileStatSchema = z.object({ paths: z.array(z.string().min(1).max(4096)).max(200) }).strict();
export const folderSchema = z.object({ path: z.string().min(1).max(4096) }).strict();
