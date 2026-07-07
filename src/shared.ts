export type ChatMessage = {
  id: string;
  content: string;
  user: string;
  role: "user" | "assistant";
};

export type ClientMessage =
  | {
      type: "join";
      user: string;
    }
  | {
      type: "add";
      id: string;
      content: string;
      role: "user" | "assistant";
    }
  | {
      type: "update";
      id: string;
      content: string;
      role: "user" | "assistant";
    };

export type ServerMessage =
  | {
      type: "presence";
      users: string[];
    }
  | {
      type: "joinAccepted";
      user: string;
      users: string[];
      messages: ChatMessage[];
    }
  | {
      type: "joinRejected";
      reason: string;
    }
  | {
      type: "add";
      id: string;
      content: string;
      user: string;
      role: "user" | "assistant";
    }
  | {
      type: "update";
      id: string;
      content: string;
      user: string;
      role: "user" | "assistant";
    }
  | {
      type: "error";
      reason: string;
    };
