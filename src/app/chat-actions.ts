"use server";

// Server Actions for the site chatbot (the pirate "First Mate" in the floating chat bubble).
//
// Why Server Actions (and not an API route)? They are how the rest of this app talks to the
// server, and Next.js automatically checks that the request comes from our own pages (CSRF
// protection). The chat bubble (a Client Component) calls them like ordinary functions.
//
// THE RULES EVERY ACTION FOLLOWS (the same as screening-actions.ts)
//   1. Find out who is calling from the SESSION (supabase.auth.getUser()), never from anything the
//      browser sends. The only thing the browser sends is the text of a message.
//   2. Read with the user's OWN client, so Row Level Security (migration 0017) already limits chat
//      history to the caller's rows. Write messages with the admin (service-role) client: no user has
//      insert/update privileges on chat_messages, so nobody can plant fake "assistant" messages.
//   3. Ask for budget BEFORE paying for a Claude call, and log what happened WITHOUT chat text.
//
// WHAT THE AI CAN SEE: only what the tools in src/lib/chat-tools.ts return. Those run with the
// caller's own database client and only ever read companies, job listings, review averages and the
// caller's OWN skills. Never other users. See the top of that file for why.
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { callClaude } from "@/lib/claude-chat";
import { embedQuery } from "@/lib/embeddings";
import type { KnowledgeSearchDeps } from "@/lib/knowledge-search";
import { executeChatTool } from "@/lib/chat-tools";
import {
  CHAT_MAX_TOKENS,
  CHAT_MODEL,
  MAX_DISPLAYED_MESSAGES,
  MAX_HISTORY_MESSAGES,
  MAX_STORED_MESSAGE_LENGTH,
  MAX_STORED_MESSAGES,
  buildChatSystemPrompt,
  chatToolsFor,
  runChatTurn,
  toChatApiMessages,
  validateChatMessage,
  type ChatAccountType,
  type StoredMessage,
} from "@/lib/chatbot";

// What the chat bubble gets back. Plain objects (not redirects) because the chat updates in place.
export type ChatSendResult = { ok: true; reply: string } | { ok: false; error: string };
export type ChatHistoryResult = { ok: true; messages: StoredMessage[] } | { ok: false; error: string };

const UNAVAILABLE = "The chat is unavailable right now. Please try again later.";
const SIGN_IN_AGAIN = "Please sign in again to continue.";

// ---------- 1. Send a message ----------

export async function sendChatMessage(text: string): Promise<ChatSendResult> {
  // Server Action arguments come from the browser: check the TYPE, then the content.
  const message = validateChatMessage(text);
  if (!message.ok) return message;

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { ok: false, error: SIGN_IN_AGAIN };
  const user = auth.user;

  // Without the service key (can't save) or the Claude key (can't answer) the feature is off.
  // Checked BEFORE spending any budget.
  const admin = createAdminClient();
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!admin || !apiKey) return { ok: false, error: UNAVAILABLE };

  // Is the caller a person or a company? Decides which tools they get. (Read with their own
  // client: RLS lets everyone read accounts, but we only ask for the caller's own row.)
  const { data: me } = await supabase.from("accounts").select("account_type").eq("id", user.id).maybeSingle();
  if (!me || (me.account_type !== "person" && me.account_type !== "company")) return { ok: false, error: UNAVAILABLE };
  const accountType: ChatAccountType = me.account_type;

  // Per-person limit: counted once per MESSAGE. (The shared limit is counted per Claude call,
  // inside the loop below, because one message can make several calls.)
  if (!(await takeBudget(perAccountBudget.chat(user.id)))) {
    return { ok: false, error: "You have sent a lot of messages in a short time. Please wait a while and try again." };
  }

  // The conversation so far: the user's OWN rows (RLS), newest MAX_HISTORY_MESSAGES, oldest first.
  const { data: rows, error: historyError } = await supabase
    .from("chat_messages")
    .select("role, content")
    .eq("account_id", user.id)
    .order("id", { ascending: false })
    .limit(MAX_HISTORY_MESSAGES);
  if (historyError) return { ok: false, error: UNAVAILABLE };
  const history = (rows ?? []).reverse() as StoredMessage[];

  // The knowledge library needs the Voyage key (to embed the question). Without it the tool is not
  // offered and the prompt says the library is closed, so the AI never promises what it can't do.
  const voyageKey = process.env.VOYAGE_API_KEY;
  const knowledgeAvailable = Boolean(voyageKey);
  const tools = chatToolsFor(accountType, knowledgeAvailable);
  const system = buildChatSystemPrompt({ accountType, knowledgeAvailable });

  // How the knowledge search reaches the outside world. Built here, where the keys and the admin
  // client live, and handed to the tool as plain functions (chat-tools.ts never sees a key).
  const knowledge: KnowledgeSearchDeps = {
    // Taken BEFORE the Voyage call, like every outside call; a refusal is logged by takeBudget.
    allowEmbedding: () => takeBudget(SHARED_BUDGETS.embeddingRequests),
    embedQuery: (query) => embedQuery({ apiKey: voyageKey, query }),
    // `search_knowledge_chunks` is service-role only, hence the admin client.
    searchChunks: async ({ vector, limit, audience }) => {
      const { data, error } = await admin.rpc("search_knowledge_chunks", {
        p_embedding: vector,
        p_limit: limit,
        p_audience: audience,
        p_area: null,
      });
      // Pass on only the error CODE: its message could hold table or column names.
      return { data, error: error ? { code: error.code } : null };
    },
    // Reason only (a short fixed word): never the question, never an error body.
    reportFailure: (subject, reason) =>
      logSecurityEvent({ type: "external.failed", actorId: user.id, subject, details: { reason } }),
  };
  let budgetRefused = false;

  const result = await runChatTurn(
    {
      callModel: (messages, toolChoice) =>
        callClaude(apiKey, { model: CHAT_MODEL, system, messages, maxTokens: CHAT_MAX_TOKENS, tools, toolChoice: { type: toolChoice } }),
      allowModelCall: async () => {
        const allowed = await takeBudget(SHARED_BUDGETS.chatCalls);
        if (!allowed) budgetRefused = true;
        return allowed;
      },
      // The look-ups run with the caller's own client and the id from the session.
      runTool: (call) => executeChatTool(supabase, user.id, accountType, call, knowledge),
    },
    toChatApiMessages(history, message.text),
  );

  if (!result.ok) {
    if (result.reason === "model") {
      // Reason and HTTP status only: nothing from the conversation.
      await logSecurityEvent({
        type: "external.failed",
        actorId: user.id,
        subject: "anthropic",
        details: { reason: result.failure, status: result.status ?? null },
      });
    }
    // Nothing was stored, so the user can simply send the message again.
    if (budgetRefused) return { ok: false, error: "The assistant is very busy right now. Please try again in a little while." };
    return { ok: false, error: "Arr, I couldn't answer just now. Please send your message again." };
  }

  const reply = result.reply.slice(0, MAX_STORED_MESSAGE_LENGTH);

  // Store both messages together (one insert = all or nothing).
  const { error: saveError } = await admin.from("chat_messages").insert([
    { account_id: user.id, role: "user", content: message.text },
    { account_id: user.id, role: "assistant", content: reply },
  ]);
  if (saveError) {
    // The user still gets their answer; it just won't be there after a reload.
    await logSecurityEvent({ type: "external.failed", actorId: user.id, subject: "supabase.chat_save" });
  } else {
    await pruneOldMessages(admin, user.id);
  }

  // Counts and tool names only. NEVER the message, the reply or what a tool returned.
  await logSecurityEvent({
    type: "chat.message",
    actorId: user.id,
    details: { rounds: result.rounds, tools: [...new Set(result.toolsUsed)].join(","), history: history.length },
  });
  return { ok: true, reply };
}

// Keeps at most MAX_STORED_MESSAGES rows per user: finds the id of the newest message that is
// OUT of the window and deletes it and everything older. (Failures are ignored: the next reply
// tries again, and a few extra rows do no harm.)
async function pruneOldMessages(admin: NonNullable<ReturnType<typeof createAdminClient>>, accountId: string) {
  const { data: edge } = await admin
    .from("chat_messages")
    .select("id")
    .eq("account_id", accountId)
    .order("id", { ascending: false })
    .range(MAX_STORED_MESSAGES, MAX_STORED_MESSAGES) // index 200 = the 201st newest = the first to go
    .maybeSingle();
  if (edge) await admin.from("chat_messages").delete().eq("account_id", accountId).lte("id", edge.id);
}

// ---------- 2. Show the saved conversation when the bubble is opened ----------

export async function loadChatHistory(): Promise<ChatHistoryResult> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { ok: false, error: SIGN_IN_AGAIN };

  // RLS would already hide other people's rows; `.eq` makes our intent explicit.
  const { data, error } = await supabase
    .from("chat_messages")
    .select("role, content")
    .eq("account_id", auth.user.id)
    .order("id", { ascending: false })
    .limit(MAX_DISPLAYED_MESSAGES);
  if (error) return { ok: false, error: "Couldn't load the chat." };
  return { ok: true, messages: (data ?? []).reverse() as StoredMessage[] };
}

// ---------- 3. "Clear chat" ----------

export async function clearChat(): Promise<{ ok: boolean; error?: string }> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { ok: false, error: SIGN_IN_AGAIN };

  // Users may delete their own rows (RLS policy "delete own chat messages").
  const { error } = await supabase.from("chat_messages").delete().eq("account_id", auth.user.id);
  if (error) return { ok: false, error: "Couldn't clear the chat. Please try again." };
  await logSecurityEvent({ type: "chat.cleared", actorId: auth.user.id });
  return { ok: true };
}
