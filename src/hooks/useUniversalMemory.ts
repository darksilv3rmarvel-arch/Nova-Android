import { useCallback, useEffect, useRef, useState } from 'react';
import type { NovaChatSession, NovaMemory, NovaMessage, NovaProject } from '../types/nova';
import type {
  DerivedChatKnowledgeNote,
  ProjectCrossChatTimeline,
  UniversalChatHit,
  UniversalMemoryStore,
} from '../types/universalMemory';
import {
  buildCrossChatMemoriesForRequest,
  buildSyncedUniversalMemoryStore,
  createEmptyUniversalMemoryStore,
  loadUniversalMemoryStore,
  reconstructProjectTimeline,
  saveUniversalMemoryStore,
  searchUniversalChatMemory,
} from '../services/novaUniversalMemoryVault';

export function useUniversalMemory(params: {
  sessions: NovaChatSession[];
  conversations: NovaMessage[];
  projects: NovaProject[];
}) {
  const [store, setStore] = useState<UniversalMemoryStore>(createEmptyUniversalMemoryStore);
  const [loaded, setLoaded] = useState(false);

  const storeRef = useRef(store);
  storeRef.current = store;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const initial = await loadUniversalMemoryStore();
      if (cancelled) return;
      storeRef.current = initial;
      setStore(initial);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Incrementally sync local index when chats, messages, or projects change
  useEffect(() => {
    if (!loaded) return;
    const { store: synced, changed } = buildSyncedUniversalMemoryStore({
      currentStore: storeRef.current,
      sessions: params.sessions,
      conversations: params.conversations,
      projects: params.projects,
    });
    if (changed) {
      storeRef.current = synced;
      setStore(synced);
      void saveUniversalMemoryStore(synced);
    }
  }, [loaded, params.sessions, params.conversations, params.projects]);

  const persistStore = useCallback(async (next: UniversalMemoryStore) => {
    storeRef.current = next;
    setStore(next);
    await saveUniversalMemoryStore(next);
  }, []);

  const toggleChatExclusion = useCallback(
    async (chatId: string) => {
      const cur = storeRef.current;
      const isExcluded = cur.excludedChatIds.includes(chatId);
      const nextExcluded = isExcluded
        ? cur.excludedChatIds.filter((id) => id !== chatId)
        : [...cur.excludedChatIds, chatId];

      const { store: synced } = buildSyncedUniversalMemoryStore({
        currentStore: { ...cur, excludedChatIds: nextExcluded },
        sessions: params.sessions,
        conversations: params.conversations,
        projects: params.projects,
      });
      await persistStore(synced);
    },
    [params.conversations, params.projects, params.sessions, persistStore]
  );

  const linkChatToProject = useCallback(
    async (chatId: string, projectName: string) => {
      const cur = storeRef.current;
      const clean = projectName.trim();
      if (!clean) return;
      const existing = cur.manualProjectLinks[chatId] || [];
      if (existing.includes(clean)) return;
      const nextLinks = { ...cur.manualProjectLinks, [chatId]: [...existing, clean] };
      const { store: synced } = buildSyncedUniversalMemoryStore({
        currentStore: { ...cur, manualProjectLinks: nextLinks },
        sessions: params.sessions,
        conversations: params.conversations,
        projects: params.projects,
      });
      await persistStore(synced);
    },
    [params.conversations, params.projects, params.sessions, persistStore]
  );

  const updateDerivedNote = useCallback(
    async (noteId: string, text: string) => {
      const clean = text.trim();
      if (!clean) return;
      const cur = storeRef.current;
      const next: UniversalMemoryStore = {
        ...cur,
        derivedNotes: cur.derivedNotes.map((n) =>
          n.id === noteId ? { ...n, text: clean, updatedAt: new Date().toISOString() } : n
        ),
      };
      await persistStore(next);
    },
    [persistStore]
  );

  const markDerivedNotePromoted = useCallback(
    async (noteId: string, technicalId: string) => {
      const cur = storeRef.current;
      const next: UniversalMemoryStore = {
        ...cur,
        derivedNotes: cur.derivedNotes.map((n) =>
          n.id === noteId ? { ...n, promotedToTechnicalId: technicalId } : n
        ),
      };
      await persistStore(next);
    },
    [persistStore]
  );

  const deleteDerivedNote = useCallback(
    async (noteId: string) => {
      const cur = storeRef.current;
      const next: UniversalMemoryStore = {
        ...cur,
        derivedNotes: cur.derivedNotes.filter((n) => n.id !== noteId),
      };
      await persistStore(next);
    },
    [persistStore]
  );

  const searchChats = useCallback(
    (query: string, opts?: { excludeChatId?: string; limit?: number; projectFilter?: string }): UniversalChatHit[] => {
      return searchUniversalChatMemory(storeRef.current, query, opts);
    },
    []
  );

  const getCrossChatMemoriesForRequest = useCallback(
    (query: string, activeChatId?: string, maxItems = 5): NovaMemory[] => {
      return buildCrossChatMemoriesForRequest(storeRef.current, query, activeChatId, maxItems);
    },
    []
  );

  const getProjectTimeline = useCallback(
    (projectName: string, projectDescription?: string): ProjectCrossChatTimeline => {
      return reconstructProjectTimeline(storeRef.current, projectName, projectDescription);
    },
    []
  );

  return {
    loaded,
    store,
    entries: store.entries,
    excludedChatIds: store.excludedChatIds,
    derivedNotes: store.derivedNotes as DerivedChatKnowledgeNote[],
    toggleChatExclusion,
    linkChatToProject,
    updateDerivedNote,
    markDerivedNotePromoted,
    deleteDerivedNote,
    searchChats,
    getCrossChatMemoriesForRequest,
    getProjectTimeline,
  };
}
