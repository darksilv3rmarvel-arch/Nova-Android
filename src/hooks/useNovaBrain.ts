import { useCallback, useEffect, useState } from 'react';
import type {
  CodeLanguage,
  CodeSnapshot,
  NovaBrain,
  NovaChatSession,
  NovaIdentity,
  NovaMemory,
  NovaMessage,
  NovaProject,
  RecalledMemory,
} from '../types/nova';
import { apiUrl, saveBlobFile } from '../utils/platform';
import { authorizedFetch } from '../utils/authFetch';

const STORAGE_KEY = 'NOVA_CORE_V1';

const DEFAULT_HTML = `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: system-ui, sans-serif;
      background: #0f172a;
      color: #f8fafc;
    }
    .card {
      padding: 2rem;
      border-radius: 1rem;
      background: #1e293b;
      border: 1px solid rgba(255,255,255,0.1);
      text-align: center;
      max-width: 380px;
    }
    h1 { margin: 0 0 0.5rem; font-size: 1.5rem; }
    p { margin: 0; color: #94a3b8; font-size: 0.95rem; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Laboratorio NOVA</h1>
    <p>Chiedi a NOVA in linguaggio naturale di creare o trasformare questa applicazione.</p>
  </div>
</body>
</html>`;

export function deriveChatTitle(text?: string): string {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Nuova chat';
  return cleaned.length > 52 ? `${cleaned.slice(0, 52).trim()}...` : cleaned;
}

export function normalizeBrainChatSessions(brain: NovaBrain): NovaBrain {
  const existingSessions: NovaChatSession[] = Array.isArray(brain.chatSessions)
    ? brain.chatSessions.filter((s) => s && typeof s.id === 'string' && s.id.length > 0)
    : [];
  const rawMessages = Array.isArray(brain.conversations) ? brain.conversations : [];
  const sessionsMap = new Map<string, NovaChatSession>();
  existingSessions.forEach((s) => sessionsMap.set(s.id, s));

  const legacyMessages = rawMessages.filter((m) => !m.chatId || !sessionsMap.has(m.chatId));
  let updatedMessages = rawMessages;

  if (legacyMessages.length > 0) {
    const sortedLegacy = [...legacyMessages].sort(
      (a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0)
    );
    const firstLegacy = sortedLegacy[0];
    const lastLegacy = sortedLegacy[sortedLegacy.length - 1];
    const firstUser = sortedLegacy.find((m) => m.role === 'user' && m.text.trim());
    const legacySessionId =
      existingSessions[0]?.id || `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    if (!sessionsMap.has(legacySessionId)) {
      sessionsMap.set(legacySessionId, {
        id: legacySessionId,
        title: deriveChatTitle(firstUser?.text || firstLegacy?.text),
        startedAt: firstLegacy?.date || new Date().toISOString(),
        lastActivityAt: lastLegacy?.date || firstLegacy?.date || new Date().toISOString(),
        pinned: false,
      });
    }

    updatedMessages = rawMessages.map((m) =>
      !m.chatId || !sessionsMap.has(m.chatId) ? { ...m, chatId: legacySessionId } : m
    );
  }

  let sessions = Array.from(sessionsMap.values()).sort(
    (a, b) => (Date.parse(b.lastActivityAt) || 0) - (Date.parse(a.lastActivityAt) || 0)
  );

  if (sessions.length === 0) {
    const now = new Date().toISOString();
    sessions = [
      {
        id: `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        title: 'Nuova chat',
        startedAt: now,
        lastActivityAt: now,
        pinned: false,
      },
    ];
  }

  const activeChatId =
    brain.activeChatId && sessions.some((s) => s.id === brain.activeChatId)
      ? brain.activeChatId
      : sessions[0].id;

  return {
    ...brain,
    chatSessions: sessions,
    activeChatId,
    conversations: updatedMessages,
  };
}

export function createEmptyBrain(): NovaBrain {
  const now = new Date().toISOString();
  const initialChatId = `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  return {
    version: 1,
    identity: {
      name: 'NOVA',
      personality: 'Curiosa, intelligente, collaborativa.',
      voiceName: 'Kore',
    },
    memories: [],
    projects: [],
    tasks: [],
    chatSessions: [
      {
        id: initialChatId,
        title: 'Nuova chat',
        startedAt: now,
        lastActivityAt: now,
        pinned: false,
      },
    ],
    activeChatId: initialChatId,
    conversations: [],
    code: DEFAULT_HTML,
    filename: 'mio_progetto.html',
    language: 'HTML',
    codeHistory: [],
    photoRequest: '',
    updatedAt: now,
  };
}

function loadBrain(): NovaBrain {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyBrain();
    const parsed = JSON.parse(raw);
    const empty = createEmptyBrain();
    return normalizeBrainChatSessions({
      ...empty,
      ...parsed,
      identity: { ...empty.identity, ...(parsed.identity || {}) },
      memories: Array.isArray(parsed.memories) ? parsed.memories : [],
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      chatSessions: Array.isArray(parsed.chatSessions) ? parsed.chatSessions : [],
      activeChatId: typeof parsed.activeChatId === 'string' ? parsed.activeChatId : undefined,
      conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
      codeHistory: Array.isArray(parsed.codeHistory) ? parsed.codeHistory : [],
      code: typeof parsed.code === 'string' && parsed.code.length > 0 ? parsed.code : empty.code,
    });
  } catch {
    return createEmptyBrain();
  }
}

export function buildLightweightSecondarySnapshot(
  brain: NovaBrain,
  compactMode = false
): NovaBrain {
  const stripAttachmentPreviews = (msgs: NovaMessage[]) =>
    msgs.map((m) =>
      m.attachments && m.attachments.length > 0
        ? {
            ...m,
            attachments: m.attachments.map(({ previewUrl: _p, dataBase64: _d, ...meta }) => meta),
          }
        : m
    );

  if (!compactMode) {
    return {
      ...brain,
      conversations: stripAttachmentPreviews(brain.conversations),
    };
  }

  return {
    ...brain,
    // Keep only recent messages & sessions in secondary localStorage when quota is reached;
    // the full archive remains safely stored in Directory.Data/NOVA or IndexedDB.
    memories: brain.memories.map(({ embedding: _e, ...rest }) => rest),
    conversations: stripAttachmentPreviews(brain.conversations.slice(-40)),
    codeHistory: (brain.codeHistory || []).slice(0, 3),
  };
}

export function persistSecondaryLocalStorage(brain: NovaBrain): {
  ok: boolean;
  compacted: boolean;
  warning: string | null;
} {
  try {
    const light = buildLightweightSecondarySnapshot(brain, false);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(light));
    return { ok: true, compacted: false, warning: null };
  } catch (err) {
    try {
      const compact = buildLightweightSecondarySnapshot(brain, true);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
      return {
        ok: true,
        compacted: true,
        warning:
          'Copia secondaria browser alleggerita per limite spazio: tutti i dati completi restano protetti nella memoria primaria NOVA/.',
      };
    } catch {
      const msg = err instanceof Error ? err.message : 'Quota localStorage superata';
      return {
        ok: false,
        compacted: true,
        warning: `Copia secondaria localStorage non aggiornabile (${msg}). I dati completi restano salvati nella fonte primaria NOVA/.`,
      };
    }
  }
}

export function useNovaBrain() {
  const [brain, setBrain] = useState<NovaBrain>(() => loadBrain());
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  useEffect(() => {
    const res = persistSecondaryLocalStorage(brain);
    setStorageWarning(res.warning);
  }, [brain]);

  const updateBrain = useCallback((updater: (prev: NovaBrain) => NovaBrain) => {
    setBrain((prev) => ({
      ...updater(prev),
      updatedAt: new Date().toISOString(),
    }));
  }, []);

  const updateIdentity = useCallback(
    (identity: NovaIdentity) => {
      updateBrain((prev) => ({
        ...prev,
        identity: {
          name: identity.name.trim() || 'NOVA',
          personality: identity.personality.trim(),
          voiceName: identity.voiceName || prev.identity.voiceName || 'Kore',
        },
      }));
    },
    [updateBrain]
  );

  const addMemory = useCallback(
    async (text: string, category = 'Personale'): Promise<NovaMemory | null> => {
      const clean = text.trim();
      if (!clean) return null;

      const id = crypto.randomUUID();
      const newMem: NovaMemory = {
        id,
        text: clean,
        category,
        date: new Date().toISOString(),
      };

      updateBrain((prev) => ({
        ...prev,
        memories: [newMem, ...prev.memories],
      }));

      // Compute semantic embedding asynchronously on server
      try {
        const resp = await authorizedFetch(apiUrl('/api/memories/embed'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: clean }),
        });
        if (resp.ok) {
          const data = await resp.json();
          if (Array.isArray(data.embedding) && data.embedding.length > 0) {
            updateBrain((prev) => ({
              ...prev,
              memories: prev.memories.map((m) =>
                m.id === id ? { ...m, embedding: data.embedding } : m
              ),
            }));
          }
        }
      } catch {
        // Offline or unreachable: memory is still saved locally
      }

      return newMem;
    },
    [updateBrain]
  );

  const deleteMemory = useCallback(
    (id: string) => {
      updateBrain((prev) => ({
        ...prev,
        memories: prev.memories.filter((m) => m.id !== id),
      }));
    },
    [updateBrain]
  );

  const cacheMemoryEmbeddings = useCallback(
    (newEmbeddings: Record<string, number[]>) => {
      const keys = Object.keys(newEmbeddings);
      if (keys.length === 0) return;
      updateBrain((prev) => ({
        ...prev,
        memories: prev.memories.map((m) =>
          newEmbeddings[m.id] ? { ...m, embedding: newEmbeddings[m.id] } : m
        ),
      }));
    },
    [updateBrain]
  );

  const createNewChat = useCallback(
    (initialTitle?: string): string => {
      const now = new Date().toISOString();
      const newId = `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      updateBrain((prev) => {
        const sessions = prev.chatSessions || [];
        const currentId = prev.activeChatId;
        const currentHasMessages = currentId
          ? prev.conversations.some((m) => m.chatId === currentId)
          : false;

        // If the active chat has no messages yet, refresh its start time instead of stacking empty chats
        if (currentId && !currentHasMessages && sessions.some((s) => s.id === currentId)) {
          return {
            ...prev,
            chatSessions: sessions.map((s) =>
              s.id === currentId
                ? {
                    ...s,
                    title: initialTitle ? deriveChatTitle(initialTitle) : 'Nuova chat',
                    startedAt: now,
                    lastActivityAt: now,
                  }
                : s
            ),
          };
        }

        const newSession: NovaChatSession = {
          id: newId,
          title: initialTitle ? deriveChatTitle(initialTitle) : 'Nuova chat',
          startedAt: now,
          lastActivityAt: now,
          pinned: false,
        };
        return {
          ...prev,
          activeChatId: newId,
          chatSessions: [newSession, ...sessions],
        };
      });
      return newId;
    },
    [updateBrain]
  );

  const selectChat = useCallback(
    (chatId: string) => {
      updateBrain((prev) => ({
        ...prev,
        activeChatId: chatId,
      }));
    },
    [updateBrain]
  );

  const togglePinChat = useCallback(
    (chatId: string) => {
      updateBrain((prev) => ({
        ...prev,
        chatSessions: (prev.chatSessions || []).map((s) =>
          s.id === chatId ? { ...s, pinned: !s.pinned } : s
        ),
      }));
    },
    [updateBrain]
  );

  const deleteChatSession = useCallback(
    (chatId: string) => {
      updateBrain((prev) => {
        const remainingSessions = (prev.chatSessions || []).filter((s) => s.id !== chatId);
        const remainingMsgs = prev.conversations.filter((m) => m.chatId !== chatId);
        if (remainingSessions.length === 0) {
          const now = new Date().toISOString();
          const freshId = `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
          return {
            ...prev,
            chatSessions: [
              {
                id: freshId,
                title: 'Nuova chat',
                startedAt: now,
                lastActivityAt: now,
                pinned: false,
              },
            ],
            activeChatId: freshId,
            conversations: remainingMsgs,
          };
        }
        const nextActiveId =
          prev.activeChatId === chatId ? remainingSessions[0].id : prev.activeChatId;
        return {
          ...prev,
          chatSessions: remainingSessions,
          activeChatId: nextActiveId,
          conversations: remainingMsgs,
        };
      });
    },
    [updateBrain]
  );

  const appendMessage = useCallback(
    (msg: NovaMessage) => {
      const sanitizedAttachments = msg.attachments?.map((att) => ({
        id: att.id,
        name: att.name,
        mimeType: att.mimeType,
        size: att.size,
        ...(att.previewUrl && att.previewUrl.length <= 120_000
          ? { previewUrl: att.previewUrl }
          : {}),
      }));

      const msgId = msg.id || crypto.randomUUID();
      updateBrain((prev) => {
        const targetChatId =
          msg.chatId ||
          prev.activeChatId ||
          prev.chatSessions?.[0]?.id ||
          `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

        const withId: NovaMessage = {
          ...msg,
          id: msgId,
          chatId: targetChatId,
          ...(sanitizedAttachments && sanitizedAttachments.length > 0
            ? { attachments: sanitizedAttachments }
            : { attachments: undefined }),
        };

        const existingSessions = prev.chatSessions || [];
        const hasSession = existingSessions.some((s) => s.id === targetChatId);
        const nextSessions = hasSession
          ? existingSessions.map((s) => {
              if (s.id !== targetChatId) return s;
              const shouldAutoTitle =
                (!s.title || s.title === 'Nuova chat') &&
                msg.role === 'user' &&
                msg.text.trim().length > 0;
              return {
                ...s,
                title: shouldAutoTitle ? deriveChatTitle(msg.text) : s.title,
                lastActivityAt: msg.date || new Date().toISOString(),
              };
            })
          : [
              {
                id: targetChatId,
                title:
                  msg.role === 'user' && msg.text.trim()
                    ? deriveChatTitle(msg.text)
                    : 'Nuova chat',
                startedAt: msg.date || new Date().toISOString(),
                lastActivityAt: msg.date || new Date().toISOString(),
                pinned: false,
              },
              ...existingSessions,
            ];

        return {
          ...prev,
          activeChatId: targetChatId,
          chatSessions: nextSessions,
          conversations: [...prev.conversations, withId],
        };
      });
      return msgId;
    },
    [updateBrain]
  );

  const updateMessageById = useCallback(
    (
      id: string,
      patch: {
        text?: string;
        recalledMemories?: RecalledMemory[];
        modelUsed?: string;
        switchNotice?: string;
        isError?: boolean;
      }
    ) => {
      updateBrain((prev) => ({
        ...prev,
        conversations: prev.conversations.map((m) => (m.id === id ? { ...m, ...patch } : m)),
      }));
    },
    [updateBrain]
  );

  const clearConversations = useCallback(() => {
    updateBrain((prev) => {
      const pinnedSessions = (prev.chatSessions || []).filter((s) => s.pinned);
      const pinnedIds = new Set(pinnedSessions.map((s) => s.id));
      const keptMsgs = prev.conversations.filter((m) => m.chatId && pinnedIds.has(m.chatId));

      if (pinnedSessions.length > 0) {
        const now = new Date().toISOString();
        const freshId = `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        return {
          ...prev,
          chatSessions: [
            {
              id: freshId,
              title: 'Nuova chat',
              startedAt: now,
              lastActivityAt: now,
              pinned: false,
            },
            ...pinnedSessions,
          ],
          activeChatId: freshId,
          conversations: keptMsgs,
        };
      }

      const now = new Date().toISOString();
      const freshId = `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      return {
        ...prev,
        chatSessions: [
          {
            id: freshId,
            title: 'Nuova chat',
            startedAt: now,
            lastActivityAt: now,
            pinned: false,
          },
        ],
        activeChatId: freshId,
        conversations: [],
      };
    });
  }, [updateBrain]);

  const clearActiveChatMessages = useCallback(() => {
    updateBrain((prev) => {
      const activeId = prev.activeChatId;
      if (!activeId) return prev;
      const now = new Date().toISOString();
      return {
        ...prev,
        conversations: prev.conversations.filter((m) => m.chatId !== activeId),
        chatSessions: (prev.chatSessions || []).map((s) =>
          s.id === activeId
            ? { ...s, title: 'Nuova chat', startedAt: now, lastActivityAt: now }
            : s
        ),
      };
    });
  }, [updateBrain]);

  const setCodeState = useCallback(
    (patch: { code?: string; filename?: string; language?: CodeLanguage }) => {
      updateBrain((prev) => ({
        ...prev,
        ...patch,
      }));
    },
    [updateBrain]
  );

  const pushCodeSnapshot = useCallback(
    (snapshot: Omit<CodeSnapshot, 'id' | 'date'>) => {
      updateBrain((prev) => ({
        ...prev,
        code: snapshot.code,
        filename: snapshot.filename,
        language: snapshot.language,
        codeHistory: [
          {
            id: crypto.randomUUID(),
            ...snapshot,
            date: new Date().toISOString(),
          },
          ...(prev.codeHistory || []),
        ].slice(0, 15),
      }));
    },
    [updateBrain]
  );

  const addProject = useCallback(
    (name: string, description: string) => {
      const cleanName = name.trim();
      if (!cleanName) return;
      const project: NovaProject = {
        id: crypto.randomUUID(),
        name: cleanName,
        description: description.trim(),
        status: 'attivo',
        date: new Date().toISOString(),
      };
      updateBrain((prev) => ({
        ...prev,
        projects: [project, ...prev.projects],
      }));
    },
    [updateBrain]
  );

  const deleteProject = useCallback(
    (idx: number) => {
      updateBrain((prev) => ({
        ...prev,
        projects: prev.projects.filter((_, i) => i !== idx),
      }));
    },
    [updateBrain]
  );

  const addTask = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      updateBrain((prev) => ({
        ...prev,
        tasks: [{ id: crypto.randomUUID(), text: clean, done: false }, ...prev.tasks],
      }));
    },
    [updateBrain]
  );

  const toggleTask = useCallback(
    (idx: number) => {
      updateBrain((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t, i) => (i === idx ? { ...t, done: !t.done } : t)),
      }));
    },
    [updateBrain]
  );

  const deleteTask = useCallback(
    (idx: number) => {
      updateBrain((prev) => ({
        ...prev,
        tasks: prev.tasks.filter((_, i) => i !== idx),
      }));
    },
    [updateBrain]
  );

  const setPhotoRequest = useCallback(
    (photoRequest: string) => {
      updateBrain((prev) => ({ ...prev, photoRequest }));
    },
    [updateBrain]
  );

  const exportJson = useCallback(() => {
    const blob = new Blob([JSON.stringify(brain, null, 2)], {
      type: 'application/json',
    });
    void saveBlobFile(blob, 'NOVA_MEMORY.json');
  }, [brain]);

  const validateAndImportJson = useCallback(
    (rawText: string): { ok: boolean; error?: string } => {
      try {
        const incoming = JSON.parse(rawText);
        if (
          incoming.version !== 1 ||
          !incoming.identity ||
          !Array.isArray(incoming.memories) ||
          !Array.isArray(incoming.projects) ||
          !Array.isArray(incoming.tasks) ||
          !Array.isArray(incoming.conversations)
        ) {
          return { ok: false, error: 'Formato JSON non compatibile con NOVA_CORE_V1.' };
        }
        const empty = createEmptyBrain();
        setBrain(
          normalizeBrainChatSessions({
            ...empty,
            ...incoming,
            identity: { ...empty.identity, ...incoming.identity },
            updatedAt: new Date().toISOString(),
          })
        );
        return { ok: true };
      } catch {
        return { ok: false, error: 'File JSON non valido o danneggiato.' };
      }
    },
    []
  );

  const replaceBrain = useCallback((next: NovaBrain) => {
    setBrain(normalizeBrainChatSessions(next));
  }, []);

  return {
    brain,
    storageWarning,
    replaceBrain,
    updateIdentity,
    addMemory,
    deleteMemory,
    cacheMemoryEmbeddings,
    createNewChat,
    selectChat,
    togglePinChat,
    deleteChatSession,
    appendMessage,
    updateMessageById,
    clearConversations,
    clearActiveChatMessages,
    setCodeState,
    pushCodeSnapshot,
    addProject,
    deleteProject,
    addTask,
    toggleTask,
    deleteTask,
    setPhotoRequest,
    exportJson,
    validateAndImportJson,
  };
}
