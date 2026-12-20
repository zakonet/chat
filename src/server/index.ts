import {
  type Connection,
  Server,
  type WSMessage,
  routePartykitRequest,
} from "partyserver";

import type { ChatMessage, ClientMessage, ServerMessage } from "../shared";

type ChatConnectionState = {
  user?: string;
  messageTimestamps?: readonly number[];
};

const USERNAME_MIN_LENGTH = 2;
const USERNAME_MAX_LENGTH = 20;
const MESSAGE_MAX_LENGTH = 2000;
const MESSAGE_ID_MAX_LENGTH = 64;
const RAW_MESSAGE_MAX_LENGTH = 8192;
// Only the most recent messages are sent to a joining client, and each room
// retains a bounded history so storage and join payloads stay predictable.
const HISTORY_LIMIT = 200;
const RETENTION_LIMIT = 1000;
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_MESSAGES = 20;

function normalizeUsername(value: unknown) {
  if (typeof value !== "string") {
    return null;
  }

  const user = value.trim().replace(/\s+/g, " ");
  if (
    user.length < USERNAME_MIN_LENGTH ||
    user.length > USERNAME_MAX_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(user)
  ) {
    return null;
  }

  return user;
}

function normalizeUsernameKey(user: string) {
  return user.toLocaleLowerCase();
}

function parseClientMessage(message: WSMessage) {
  if (typeof message !== "string" || message.length > RAW_MESSAGE_MAX_LENGTH) {
    return null;
  }

  try {
    const parsed = JSON.parse(message) as ClientMessage;
    if (!parsed || typeof parsed !== "object" || !("type" in parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export class Chat extends Server<Env> {
  static options = { hibernate: true };

  messages = [] as ChatMessage[];

  sendMessage(connection: Connection, message: ServerMessage) {
    connection.send(JSON.stringify(message));
  }

  broadcastMessage(message: ServerMessage, exclude?: string[]) {
    this.broadcast(JSON.stringify(message), exclude);
  }

  onStart() {
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, user TEXT, role TEXT, content TEXT)`,
    );

    this.messages = this.ctx.storage.sql
      .exec<ChatMessage>(
        `SELECT id, user, role, content FROM messages
         ORDER BY rowid DESC LIMIT ?`,
        RETENTION_LIMIT,
      )
      .toArray()
      .reverse();
  }

  onClose(connection: Connection<ChatConnectionState>) {
    if (connection.state?.user) {
      this.broadcastPresence();
    }
  }

  getActiveUsers() {
    return [...this.getConnections<ChatConnectionState>()]
      .map((connection) => connection.state?.user)
      .filter((user): user is string => Boolean(user))
      .sort((a, b) => a.localeCompare(b, "zh-CN"));
  }

  hasUser(user: string, currentConnectionId: string) {
    const userKey = normalizeUsernameKey(user);

    for (const connection of this.getConnections<ChatConnectionState>()) {
      if (connection.id === currentConnectionId || !connection.state?.user) {
        continue;
      }

      if (normalizeUsernameKey(connection.state.user) === userKey) {
        return true;
      }
    }

    return false;
  }

  broadcastPresence(exclude?: string[]) {
    this.broadcastMessage({
      type: "presence",
      users: this.getActiveUsers(),
    }, exclude);
  }

  handleJoin(connection: Connection<ChatConnectionState>, userValue: unknown) {
    const user = normalizeUsername(userValue);

    if (!user) {
      this.sendMessage(connection, {
        type: "joinRejected",
        reason: `用户名需要 ${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} 个字符，且不能包含控制字符。`,
      });
      return;
    }

    if (this.hasUser(user, connection.id)) {
      this.sendMessage(connection, {
        type: "joinRejected",
        reason: "这个用户名已经在当前房间中使用，请换一个。",
      });
      return;
    }

    connection.setState({ ...connection.state, user });
    const users = this.getActiveUsers();

    this.sendMessage(connection, {
      type: "joinAccepted",
      user,
      users,
      messages: this.messages.slice(-HISTORY_LIMIT),
    });
    this.broadcastPresence([connection.id]);
  }

  saveMessage(message: ChatMessage) {
    const existingMessage = this.messages.find((m) => m.id === message.id);
    if (existingMessage) {
      this.messages = this.messages.map((m) =>
        m.id === message.id ? message : m,
      );
    } else {
      this.messages.push(message);
    }

    this.ctx.storage.sql.exec(
      `INSERT INTO messages (id, user, role, content)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         content = excluded.content`,
      message.id,
      message.user,
      message.role,
      message.content,
    );

    if (this.messages.length > RETENTION_LIMIT) {
      this.messages = this.messages.slice(-RETENTION_LIMIT);
      this.ctx.storage.sql.exec(
        `DELETE FROM messages WHERE rowid NOT IN (
           SELECT rowid FROM messages ORDER BY rowid DESC LIMIT ?
         )`,
        RETENTION_LIMIT,
      );
    }
  }

  isRateLimited(connection: Connection<ChatConnectionState>) {
    const now = Date.now();
    const recent = (connection.state?.messageTimestamps ?? []).filter(
      (timestamp) => now - timestamp < RATE_LIMIT_WINDOW_MS,
    );
    if (recent.length >= RATE_LIMIT_MAX_MESSAGES) {
      connection.setState({ ...connection.state, messageTimestamps: recent });
      return true;
    }
    recent.push(now);
    connection.setState({ ...connection.state, messageTimestamps: recent });
    return false;
  }

  handleChatMessage(
    connection: Connection<ChatConnectionState>,
    message: Extract<ClientMessage, { type: "add" | "update" }>,
  ) {
    const user = connection.state?.user;

    if (!user) {
      this.sendMessage(connection, {
        type: "error",
        reason: "请先设置用户名。",
      });
      return;
    }

    if (typeof message.content !== "string") {
      this.sendMessage(connection, {
        type: "error",
        reason: "无法识别的消息格式。",
      });
      return;
    }

    const content = message.content.trim();
    if (!content || content.length > MESSAGE_MAX_LENGTH) {
      this.sendMessage(connection, {
        type: "error",
        reason: `消息长度需要在 1-${MESSAGE_MAX_LENGTH} 个字符之间。`,
      });
      return;
    }

    if (
      message.id !== undefined &&
      (typeof message.id !== "string" ||
        message.id.length === 0 ||
        message.id.length > MESSAGE_ID_MAX_LENGTH ||
        /[\u0000-\u001f\u007f]/.test(message.id))
    ) {
      this.sendMessage(connection, {
        type: "error",
        reason: "无法识别的消息格式。",
      });
      return;
    }

    const existingMessage = message.id
      ? this.messages.find((m) => m.id === message.id)
      : undefined;

    if (message.type === "update" && !existingMessage) {
      this.sendMessage(connection, {
        type: "error",
        reason: "要修改的消息不存在。",
      });
      return;
    }

    // A message ID must never let one user overwrite another user's message,
    // whether the request is labelled "add" or "update".
    if (existingMessage && existingMessage.user !== user) {
      this.sendMessage(connection, {
        type: "error",
        reason: "只能修改自己发送的消息。",
      });
      return;
    }

    if (this.isRateLimited(connection)) {
      this.sendMessage(connection, {
        type: "error",
        reason: "发送太频繁了，请稍后再试。",
      });
      return;
    }

    const chatMessage: ChatMessage = {
      id: message.id || crypto.randomUUID(),
      content,
      user,
      // The role is assigned by the server; clients cannot claim to be the
      // assistant.
      role: "user",
    };

    this.saveMessage(chatMessage);
    this.broadcastMessage({
      type: message.type,
      ...chatMessage,
    });
  }

  onMessage(connection: Connection<ChatConnectionState>, message: WSMessage) {
    const parsed = parseClientMessage(message);

    if (!parsed) {
      this.sendMessage(connection, {
        type: "error",
        reason: "无法识别的消息格式。",
      });
      return;
    }

    if (parsed.type === "join") {
      this.handleJoin(connection, parsed.user);
      return;
    }

    if (parsed.type === "add" || parsed.type === "update") {
      this.handleChatMessage(connection, parsed);
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/parties/")) {
      return (
        (await routePartykitRequest(request, { ...env })) ||
        new Response("Not found", { status: 404 })
      );
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
