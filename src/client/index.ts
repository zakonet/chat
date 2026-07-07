import {
  computed,
  createApp,
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  ref,
  watch,
  type Component,
  type PropType,
} from "vue";
import { PartySocket } from "partysocket";
import { nanoid } from "nanoid";
import {
  darkTheme,
  lightTheme,
  NAlert,
  NAvatar,
  NBadge,
  NButton,
  NCard,
  NConfigProvider,
  NDescriptions,
  NDescriptionsItem,
  NEmpty,
  NFlex,
  NForm,
  NFormItem,
  NGlobalStyle,
  NGrid,
  NGi,
  NIcon,
  NInput,
  NInputGroup,
  NLayout,
  NLayoutContent,
  NLayoutHeader,
  NLayoutSider,
  NList,
  NListItem,
  NMenu,
  NMessageProvider,
  NModal,
  NScrollbar,
  NSpace,
  NStatistic,
  NSwitch,
  NTag,
  NText,
  NThing,
  useMessage,
  type GlobalThemeOverrides,
} from "naive-ui";
import {
  ChatbubbleEllipsesOutline,
  CopyOutline,
  HomeOutline,
  InformationCircleOutline,
  LinkOutline,
  LogInOutline,
  MoonOutline,
  PeopleOutline,
  PersonCircleOutline,
  SendOutline,
  ServerOutline,
  SettingsOutline,
  StatsChartOutline,
  SunnyOutline,
} from "@vicons/ionicons5";

import type { ChatMessage, ClientMessage, ServerMessage } from "../shared";

const APP_NAME = "ZakoDevTeam ChatRoom";
const USERNAME_MIN_LENGTH = 2;
const USERNAME_MAX_LENGTH = 20;
const MESSAGE_MAX_LENGTH = 2000;
const THEME_STORAGE_KEY = "zakodevteam-chatroom-theme";

type ConnectionStatus = "idle" | "connecting" | "connected" | "disconnected";
type JoinStatus = "idle" | "pending" | "accepted";
type ThemeMode = "dark" | "light";

const themeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: "#3b82f6",
    primaryColorHover: "#60a5fa",
    primaryColorPressed: "#2563eb",
    primaryColorSuppl: "#3b82f6",
    borderRadius: "6px",
    borderRadiusSmall: "4px",
    fontFamily:
      'Inter, "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", Arial, sans-serif',
  },
};

function renderIcon(icon: Component) {
  return () => h(NIcon, null, { default: () => h(icon) });
}

function getInitial(name: string) {
  return [...name.trim()][0]?.toUpperCase() ?? "?";
}

function getRoomId() {
  const pathRoom = decodeURIComponent(window.location.pathname)
    .replace(/^\/+|\/+$/g, "")
    .split("/")[0];

  if (pathRoom) {
    return pathRoom;
  }

  const room = nanoid(12);
  window.history.replaceState(null, "", `/${room}`);
  return room;
}

function truncateRoom(room: string) {
  if (room.length <= 18) {
    return room;
  }

  return `${room.slice(0, 9)}...${room.slice(-5)}`;
}

function normalizeUsername(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

function validateUsername(value: string) {
  const user = normalizeUsername(value);

  if (
    user.length < USERNAME_MIN_LENGTH ||
    user.length > USERNAME_MAX_LENGTH
  ) {
    return `用户名需要 ${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} 个字符。`;
  }

  if (/[\u0000-\u001f\u007f]/.test(user)) {
    return "用户名不能包含控制字符。";
  }

  return "";
}

function parseServerMessage(data: unknown) {
  if (typeof data !== "string") {
    return null;
  }

  try {
    const message = JSON.parse(data) as ServerMessage;
    if (!message || typeof message !== "object" || !("type" in message)) {
      return null;
    }
    return message;
  } catch {
    return null;
  }
}

function upsertMessage(messages: ChatMessage[], message: ChatMessage) {
  const foundIndex = messages.findIndex((m) => m.id === message.id);
  if (foundIndex === -1) {
    return [...messages, message];
  }

  return messages
    .slice(0, foundIndex)
    .concat(message)
    .concat(messages.slice(foundIndex + 1));
}

function getStoredTheme(): ThemeMode {
  const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
  if (savedTheme === "dark" || savedTheme === "light") {
    return savedTheme;
  }

  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

const ChatRoom = defineComponent({
  name: "ChatRoom",
  props: {
    themeMode: {
      type: String as PropType<ThemeMode>,
      required: true,
    },
  },
  emits: ["toggle-theme"],
  setup(props, { emit }) {
    const messageApi = useMessage();
    const roomId = getRoomId();
    const roomLabel = computed(() => truncateRoom(roomId));
    const connectionStatus = ref<ConnectionStatus>("idle");
    const joinStatus = ref<JoinStatus>("idle");
    const usernameInput = ref("");
    const username = ref("");
    const usernameError = ref("");
    const messages = ref<ChatMessage[]>([]);
    const users = ref<string[]>([]);
    const draft = ref("");
    const messageListRef = ref<HTMLElement | null>(null);
    let socket: PartySocket | null = null;

    const joined = computed(() => joinStatus.value === "accepted");
    const showLoginModal = computed(() => !joined.value);
    const canSubmitName = computed(
      () =>
        joinStatus.value !== "pending" &&
        normalizeUsername(usernameInput.value).length > 0,
    );
    const canSend = computed(
      () =>
        joined.value &&
        connectionStatus.value === "connected" &&
        draft.value.trim().length > 0,
    );
    const onlineCount = computed(() => users.value.length);
    const connectionLabel = computed(() => {
      if (connectionStatus.value === "connected") return "已连接";
      if (connectionStatus.value === "connecting") return "连接中";
      if (connectionStatus.value === "disconnected") return "已断开";
      return "未连接";
    });
    const connectionTagType = computed(() => {
      if (connectionStatus.value === "connected") return "success";
      if (connectionStatus.value === "connecting") return "warning";
      if (connectionStatus.value === "disconnected") return "error";
      return "default";
    });
    const menuOptions = computed(() => [
      {
        label: "首页",
        key: "home",
        icon: renderIcon(HomeOutline),
      },
      {
        label: "当前房间",
        key: "room",
        icon: renderIcon(ChatbubbleEllipsesOutline),
      },
      {
        label: "在线用户",
        key: "users",
        icon: renderIcon(PeopleOutline),
      },
      {
        label: "消息统计",
        key: "stats",
        icon: renderIcon(StatsChartOutline),
      },
      {
        label: "房间设置",
        key: "settings",
        icon: renderIcon(SettingsOutline),
      },
    ]);

    function sendPayload(payload: ClientMessage) {
      socket?.send(JSON.stringify(payload));
    }

    function closeSocket(nextStatus: ConnectionStatus = "idle") {
      const currentSocket = socket;
      socket = null;
      currentSocket?.close();
      connectionStatus.value = nextStatus;
    }

    function connectAndJoin(user: string) {
      closeSocket("idle");
      connectionStatus.value = "connecting";

      const nextSocket = new PartySocket({
        host: window.location.host,
        party: "chat",
        protocol: window.location.protocol === "https:" ? "wss" : "ws",
        room: roomId,
      });

      socket = nextSocket;

      nextSocket.addEventListener("open", () => {
        if (socket !== nextSocket) return;

        connectionStatus.value = "connected";
        sendPayload({ type: "join", user: username.value || user });
      });

      nextSocket.addEventListener("close", () => {
        if (socket !== nextSocket) return;

        connectionStatus.value = "disconnected";
        if (joinStatus.value === "pending") {
          joinStatus.value = "idle";
        }
      });

      nextSocket.addEventListener("error", () => {
        if (socket !== nextSocket) return;
        connectionStatus.value = "disconnected";
      });

      nextSocket.addEventListener("message", (event) => {
        if (socket !== nextSocket) return;

        const message = parseServerMessage((event as MessageEvent).data);
        if (message) {
          handleServerMessage(message);
        }
      });
    }

    function submitUsername() {
      const error = validateUsername(usernameInput.value);
      const user = normalizeUsername(usernameInput.value);

      if (error) {
        usernameError.value = error;
        return;
      }

      usernameError.value = "";
      joinStatus.value = "pending";
      connectAndJoin(user);
    }

    function handleServerMessage(message: ServerMessage) {
      if (message.type === "presence") {
        users.value = message.users;
        return;
      }

      if (message.type === "joinAccepted") {
        username.value = message.user;
        usernameInput.value = message.user;
        users.value = message.users;
        messages.value = message.messages;
        usernameError.value = "";
        joinStatus.value = "accepted";
        return;
      }

      if (message.type === "joinRejected") {
        joinStatus.value = "idle";
        usernameError.value = message.reason;
        closeSocket("idle");
        return;
      }

      if (message.type === "add" || message.type === "update") {
        messages.value = upsertMessage(messages.value, {
          id: message.id,
          content: message.content,
          user: message.user,
          role: message.role,
        });
        return;
      }

      if (message.type === "error") {
        messageApi.error(message.reason);
      }
    }

    async function scrollToBottom() {
      await nextTick();
      const el = messageListRef.value;
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }

    async function copyRoomLink() {
      try {
        await navigator.clipboard.writeText(window.location.href);
        messageApi.success("房间链接已复制");
      } catch {
        messageApi.error("复制失败，请手动复制地址栏链接");
      }
    }

    function sendMessage() {
      const content = draft.value.trim();

      if (!content) return;

      if (!canSend.value) {
        messageApi.warning("请先设置用户名并等待连接成功");
        return;
      }

      if (content.length > MESSAGE_MAX_LENGTH) {
        messageApi.warning(`消息不能超过 ${MESSAGE_MAX_LENGTH} 个字符`);
        return;
      }

      sendPayload({
        type: "add",
        id: nanoid(8),
        content,
        role: "user",
      });
      draft.value = "";
    }

    function renderAvatar(name: string, own = false) {
      return h(
        NAvatar,
        {
          round: true,
          size: 36,
          color: own ? "#3b82f6" : undefined,
        },
        { default: () => (own ? "我" : getInitial(name)) },
      );
    }

    function renderHeader() {
      return h(NLayoutHeader, { bordered: true, class: "app-header" }, [
        h("div", { class: "app-brand" }, [
          h(NBadge, { dot: true, type: "success", processing: joined.value }, {
            default: () =>
              h(
                NAvatar,
                { size: 36, color: "#3b82f6", class: "brand-avatar" },
                { default: () => "ZD" },
              ),
          }),
          h("div", null, [
            h("div", { class: "brand-title" }, APP_NAME),
            h(
              NText,
              { depth: 3, class: "brand-subtitle" },
              { default: () => "实时房间控制台" },
            ),
          ]),
        ]),
        h(NSpace, { align: "center", size: 12 }, {
          default: () => [
            h(NTag, { round: true, bordered: false, type: connectionTagType.value }, {
              default: () => connectionLabel.value,
            }),
            h(NFlex, { align: "center", size: 8 }, {
              default: () => [
                h(NIcon, null, {
                  default: () =>
                    h(props.themeMode === "dark" ? MoonOutline : SunnyOutline),
                }),
                h(NSwitch, {
                  value: props.themeMode === "dark",
                  "onUpdate:value": () => emit("toggle-theme"),
                  round: false,
                }),
              ],
            }),
            joined.value
              ? h(NSpace, { align: "center", size: 8 }, {
                  default: () => [
                    renderAvatar(username.value, true),
                    h(NText, { strong: true }, { default: () => username.value }),
                  ],
                })
              : h(NButton, {
                  secondary: true,
                  renderIcon: renderIcon(LogInOutline),
                  onClick: () => {
                    usernameError.value = "";
                  },
                }, { default: () => "未登录" }),
          ],
        }),
      ]);
    }

    function renderSider() {
      return h(NLayoutSider, {
        bordered: true,
        width: 236,
        collapsedWidth: 64,
        showTrigger: "bar",
        collapseMode: "width",
        class: "app-sider",
      }, {
        default: () => [
          h(NMenu, {
            value: "room",
            options: menuOptions.value,
            indent: 20,
            class: "app-menu",
          }),
          h("div", { class: "sider-footer" }, [
            h(NAlert, {
              type: joined.value ? "success" : "info",
              showIcon: true,
              bordered: false,
            }, {
              default: () =>
                joined.value
                  ? `已加入 ${roomLabel.value}`
                  : "提交用户名后才会连接后端",
            }),
          ]),
        ],
      });
    }

    function renderHero() {
      return h(NCard, { bordered: false, class: "hero-card" }, {
        default: () => [
          h("div", { class: "hero-content" }, [
            h(NTag, { type: "info", bordered: false }, {
              default: () => "公告",
            }),
            h("h2", null, `你好，${joined.value ? username.value : "访客"}`),
            h("p", null, "设置用户名后即可进入当前房间。链接可分享给团队成员，重名会由服务端拒绝。"),
          ]),
        ],
      });
    }

    function renderStats() {
      return h(NGrid, {
        cols: "1 s:2 m:4",
        xGap: 16,
        yGap: 16,
        responsive: "screen",
      }, {
        default: () => [
          h(NGi, null, {
            default: () =>
              h(NCard, { size: "small" }, {
                default: () =>
                  h(NStatistic, { label: "当前房间", value: roomLabel.value }, {
                    prefix: () => h(NIcon, null, { default: () => h(LinkOutline) }),
                  }),
              }),
          }),
          h(NGi, null, {
            default: () =>
              h(NCard, { size: "small" }, {
                default: () =>
                  h(NStatistic, { label: "在线用户", value: onlineCount.value }, {
                    suffix: () => "人",
                    prefix: () => h(NIcon, null, { default: () => h(PeopleOutline) }),
                  }),
              }),
          }),
          h(NGi, null, {
            default: () =>
              h(NCard, { size: "small" }, {
                default: () =>
                  h(NStatistic, { label: "消息总数", value: messages.value.length }, {
                    suffix: () => "条",
                    prefix: () =>
                      h(NIcon, null, { default: () => h(ChatbubbleEllipsesOutline) }),
                  }),
              }),
          }),
          h(NGi, null, {
            default: () =>
              h(NCard, { size: "small" }, {
                default: () =>
                  h(NStatistic, {
                    label: "后端策略",
                    value: joined.value ? "已启用" : "按需连接",
                  }, {
                    prefix: () => h(NIcon, null, { default: () => h(ServerOutline) }),
                  }),
              }),
          }),
        ],
      });
    }

    function renderMessages() {
      if (messages.value.length === 0) {
        return h("div", { class: "empty-wrap" }, [
          h(NEmpty, {
            description: joined.value ? "暂无消息" : "请先设置用户名",
          }, {
            extra: () =>
              h(
                NText,
                { depth: 3 },
                {
                  default: () =>
                    joined.value
                      ? "发送第一条内容开始聊天。"
                      : "提交用户名后才会连接后端并拉取历史消息。",
                },
              ),
          }),
        ]);
      }

      return h(NList, { bordered: false, hoverable: false }, {
        default: () =>
          messages.value.map((message) => {
            const own = message.user === username.value;

            return h(NListItem, { key: message.id, class: own ? "message-item own" : "message-item" }, {
              default: () =>
                h(NThing, {
                  title: own ? "我" : message.user,
                  contentClass: "message-content",
                }, {
                  avatar: () => renderAvatar(message.user, own),
                  description: () =>
                    h(NText, { depth: 3 }, { default: () => own ? "本机用户" : "房间成员" }),
                  default: () => h("div", { class: "message-text" }, message.content),
                }),
            });
          }),
      });
    }

    function renderChatPanel() {
      return h(NCard, {
        title: "房间消息",
        class: "chat-card",
        segmented: { content: true, footer: true },
      }, {
        headerExtra: () =>
          h(NTag, { round: true, type: joined.value ? "success" : "warning" }, {
            default: () => (joined.value ? "可发送" : "待加入"),
          }),
        default: () =>
          h("div", { ref: messageListRef, class: "messages-viewport" }, [
            h(NScrollbar, { style: "max-height: 100%" }, {
              default: () => renderMessages(),
            }),
          ]),
        footer: () =>
          h("form", {
            onSubmit: (event: Event) => {
              event.preventDefault();
              sendMessage();
            },
          }, [
            h(NInputGroup, null, {
              default: () => [
                h(NInput, {
                  value: draft.value,
                  "onUpdate:value": (value: string) => {
                    draft.value = value;
                  },
                  disabled: !joined.value,
                  clearable: true,
                  maxlength: MESSAGE_MAX_LENGTH,
                  placeholder: joined.value
                    ? `以 ${username.value} 的身份发言...`
                    : "请先设置用户名",
                  onKeydown: (event: KeyboardEvent) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      sendMessage();
                    }
                  },
                }),
                h(NButton, {
                  type: "primary",
                  attrType: "submit",
                  disabled: !canSend.value,
                  renderIcon: renderIcon(SendOutline),
                }, { default: () => "发送" }),
              ],
            }),
          ]),
      });
    }

    function renderInfoPanel() {
      return h(NCard, {
        title: "房间信息",
        segmented: { content: true },
      }, {
        headerExtra: () =>
          h(NButton, {
            size: "small",
            secondary: true,
            renderIcon: renderIcon(CopyOutline),
            onClick: copyRoomLink,
          }, { default: () => "复制链接" }),
        default: () =>
          h(NDescriptions, { column: 1, labelPlacement: "left", bordered: false }, {
            default: () => [
              h(NDescriptionsItem, { label: "房间 ID" }, {
                default: () => h(NText, { code: true }, { default: () => roomLabel.value }),
              }),
              h(NDescriptionsItem, { label: "连接状态" }, {
                default: () => h(NTag, { type: connectionTagType.value, bordered: false }, {
                  default: () => connectionLabel.value,
                }),
              }),
              h(NDescriptionsItem, { label: "当前身份" }, {
                default: () => joined.value ? username.value : "未设置",
              }),
            ],
          }),
      });
    }

    function renderUsersPanel() {
      return h(NCard, {
        title: "在线用户",
        segmented: { content: true },
      }, {
        headerExtra: () =>
          h(NBadge, { value: onlineCount.value, type: "info" }),
        default: () =>
          users.value.length
            ? h(NSpace, { vertical: true, size: 10 }, {
                default: () =>
                  users.value.map((user) =>
                    h(NFlex, { key: user, align: "center", justify: "space-between" }, {
                      default: () => [
                        h(NSpace, { align: "center", size: 10 }, {
                          default: () => [
                            renderAvatar(user, user === username.value),
                            h(NText, { strong: user === username.value }, {
                              default: () => user,
                            }),
                          ],
                        }),
                        user === username.value
                          ? h(NTag, { size: "small", type: "success" }, { default: () => "我" })
                          : h(NTag, { size: "small" }, { default: () => "在线" }),
                      ],
                    }),
                  ),
              })
            : h(NEmpty, { description: "暂无在线用户" }),
      });
    }

    function renderHelpPanel() {
      return h(NCard, {
        title: "帮助提醒",
        segmented: { content: true },
      }, {
        headerExtra: () => h(NIcon, { size: 18 }, { default: () => h(InformationCircleOutline) }),
        default: () =>
          h(NSpace, { vertical: true, size: 12 }, {
            default: () => [
              h(NAlert, { type: "info", title: "降低 Worker 用量", bordered: false }, {
                default: () => "页面加载不会连接后端；只有提交用户名时才创建 WebSocket。",
              }),
              h(NAlert, { type: "warning", title: "用户名唯一", bordered: false }, {
                default: () => "同一房间内用户名不能重复，重名会被服务端拒绝。",
              }),
            ],
          }),
      });
    }

    function renderLoginModal() {
      return h(NModal, {
        show: showLoginModal.value,
        maskClosable: false,
        closeOnEsc: false,
        autoFocus: false,
      }, {
        default: () =>
          h(NCard, {
            title: "进入聊天室",
            bordered: false,
            class: "login-card",
          }, {
            default: () =>
              h("form", {
                onSubmit: (event: Event) => {
                  event.preventDefault();
                  submitUsername();
                },
              }, [
                h(NText, { depth: 3 }, {
                  default: () =>
                    "请输入本房间内唯一的用户名。提交前不会连接后端。",
                }),
                usernameError.value
                  ? h(NAlert, {
                      type: "error",
                      title: "用户名不可用",
                      bordered: false,
                      class: "login-alert",
                    }, { default: () => usernameError.value })
                  : null,
                joinStatus.value === "pending"
                  ? h(NAlert, {
                      type: "warning",
                      title: "正在连接",
                      bordered: false,
                      class: "login-alert",
                    }, { default: () => "正在创建连接并检查用户名。" })
                  : null,
                h(NForm, { showFeedback: false, class: "login-form" }, {
                  default: () => [
                    h(NFormItem, { label: "用户名" }, {
                      default: () =>
                        h(NInput, {
                          value: usernameInput.value,
                          "onUpdate:value": (value: string) => {
                            usernameInput.value = value;
                            usernameError.value = "";
                          },
                          autofocus: true,
                          clearable: true,
                          maxlength: USERNAME_MAX_LENGTH,
                          placeholder: "请输入 2-20 个字符",
                          onKeydown: (event: KeyboardEvent) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              submitUsername();
                            }
                          },
                        }),
                    }),
                  ],
                }),
                h(NFlex, { justify: "space-between", align: "center", class: "login-actions" }, {
                  default: () => [
                    h(NText, { depth: 3 }, { default: () => `房间：${roomLabel.value}` }),
                    h(NButton, {
                      type: "primary",
                      attrType: "submit",
                      loading: joinStatus.value === "pending",
                      disabled: !canSubmitName.value,
                      renderIcon: renderIcon(LogInOutline),
                    }, { default: () => "进入房间" }),
                  ],
                }),
              ]),
          }),
      });
    }

    onBeforeUnmount(() => {
      closeSocket("idle");
    });

    watch(
      () => messages.value.length,
      () => {
        void scrollToBottom();
      },
    );

    return () =>
      h(NLayout, {
        hasSider: true,
        class: ["app-root", props.themeMode === "dark" ? "theme-dark" : "theme-light"],
      }, {
        default: () => [
          renderSider(),
          h(NLayout, { class: "app-main" }, {
            default: () => [
              renderHeader(),
              h(NLayoutContent, { class: "app-content" }, {
                default: () => [
                  renderHero(),
                  renderStats(),
                  h(NGrid, {
                    cols: "1 l:12",
                    xGap: 16,
                    yGap: 16,
                    responsive: "screen",
                    class: "dashboard-grid",
                  }, {
                    default: () => [
                      h(NGi, { span: "1 l:8" }, { default: () => renderChatPanel() }),
                      h(NGi, { span: "1 l:4" }, {
                        default: () =>
                          h(NSpace, { vertical: true, size: 16 }, {
                            default: () => [
                              renderInfoPanel(),
                              renderUsersPanel(),
                              renderHelpPanel(),
                            ],
                          }),
                      }),
                    ],
                  }),
                ],
              }),
            ],
          }),
          renderLoginModal(),
        ],
      });
  },
});

const App = defineComponent({
  name: "App",
  setup() {
    const themeMode = ref<ThemeMode>(getStoredTheme());
    const naiveTheme = computed(() =>
      themeMode.value === "dark" ? darkTheme : lightTheme,
    );

    function toggleTheme() {
      themeMode.value = themeMode.value === "dark" ? "light" : "dark";
      window.localStorage.setItem(THEME_STORAGE_KEY, themeMode.value);
    }

    return () =>
      h(NConfigProvider, {
        theme: naiveTheme.value,
        themeOverrides,
      }, {
        default: () => [
          h(NGlobalStyle),
          h(NMessageProvider, null, {
            default: () =>
              h(ChatRoom, {
                themeMode: themeMode.value,
                onToggleTheme: toggleTheme,
              }),
          }),
        ],
      });
  },
});

createApp(App).mount("#root");
