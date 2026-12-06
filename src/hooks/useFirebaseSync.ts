import { useCallback, useEffect, useRef, useState } from 'react';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  getRedirectResult,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  where,
  writeBatch,
  type WriteBatch,
} from 'firebase/firestore';
import {
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
} from '../firebase';
import type {
  CodeLanguage,
  NovaBrain,
  NovaMemory,
  NovaProject,
  NovaTask,
  VoiceName,
} from '../types/nova';
import { normalizeBrainChatSessions } from './useNovaBrain';
import { apiUrl, isNativePlatform } from '../utils/platform';

export type CloudSyncStatus = 'idle' | 'syncing' | 'synced' | 'error';
export type NovaUserRole = 'MANAGER' | 'USER';
export type NovaRoleSource = 'custom_claim' | 'owner_bootstrap' | 'default_user';

const KEEP_CONNECTED_STORAGE_KEY = 'NOVA_KEEP_CONNECTED';

export function readKeepConnectedPreference(): boolean {
  try {
    const raw = localStorage.getItem(KEEP_CONNECTED_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveKeepConnectedPreference(value: boolean): void {
  try {
    localStorage.setItem(KEEP_CONNECTED_STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // ignore storage failures
  }
}

const VALID_VOICES: VoiceName[] = ['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir'];
const VALID_LANGUAGES: CodeLanguage[] = ['HTML', 'JavaScript', 'CSS', 'Python', 'JSON'];
const VALID_STATUSES: Array<'attivo' | 'in pausa' | 'completato'> = [
  'attivo',
  'in pausa',
  'completato',
];

function sanitizeDocId(raw: string | undefined, fallbackPrefix: string, index: number): string {
  const cleaned = (raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
  if (cleaned.length >= 1) return cleaned;
  return `${fallbackPrefix}_${index}`;
}

function clampStr(val: unknown, max: number, fallback = ''): string {
  const str = typeof val === 'string' ? val : fallback;
  return str.slice(0, max);
}

function buildProfilePayload(user: User, brain: NovaBrain, includeCreatedAt: boolean) {
  const voice: VoiceName = VALID_VOICES.includes(brain.identity.voiceName || 'Kore')
    ? (brain.identity.voiceName || 'Kore')
    : 'Kore';
  const language: CodeLanguage = VALID_LANGUAGES.includes(brain.language)
    ? brain.language
    : 'HTML';

  const base: Record<string, unknown> = {
    ownerId: user.uid,
    email: clampStr(user.email || 'utente@nova.local', 320, 'utente@nova.local'),
    displayName: clampStr(user.displayName || '', 120),
    identityName: clampStr(brain.identity.name.trim() || 'NOVA', 80, 'NOVA') || 'NOVA',
    personality: clampStr(brain.identity.personality || '', 1000),
    voiceName: voice,
    code: clampStr(brain.code || '', 200000),
    filename: clampStr(brain.filename.trim() || 'mio_progetto.html', 120, 'mio_progetto.html') || 'mio_progetto.html',
    language,
    photoRequest: clampStr(brain.photoRequest || '', 1000),
    updatedAt: serverTimestamp(),
  };

  if (includeCreatedAt) {
    base.createdAt = serverTimestamp();
  }
  return base;
}

export function computeCoreCloudSignature(b: NovaBrain): string {
  return JSON.stringify({
    identity: b.identity,
    memories: b.memories.map((m) => ({ id: m.id, text: m.text, category: m.category, date: m.date })),
    projects: b.projects,
    tasks: b.tasks,
    code: b.code,
    filename: b.filename,
    language: b.language,
    photoRequest: b.photoRequest,
  });
}

export function useFirebaseSync(
  brain: NovaBrain,
  onApplyCloudBrain: (next: NovaBrain) => void
) {
  const [user, setUser] = useState<User | null>(null);
  const [emailVerified, setEmailVerified] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [userRole, setUserRole] = useState<NovaUserRole | null>(null);
  const [roleSource, setRoleSource] = useState<NovaRoleSource | null>(null);
  const [roleLoading, setRoleLoading] = useState(false);
  const [keepConnected, setKeepConnectedState] = useState<boolean>(() =>
    readKeepConnectedPreference()
  );
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const setKeepConnected = useCallback((nextValue: boolean) => {
    setKeepConnectedState(nextValue);
    saveKeepConnectedPreference(nextValue);
  }, []);

  const refreshVerifiedRole = useCallback(async (targetUser: User | null) => {
    if (!targetUser) {
      setUserRole(null);
      setRoleSource(null);
      setRoleLoading(false);
      return;
    }

    setRoleLoading(true);
    try {
      const token = await targetUser.getIdToken();
      const resp = await fetch(apiUrl('/api/auth/me'), {
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          role?: NovaUserRole;
          roleSource?: NovaRoleSource;
        };
        setUserRole(data.role === 'MANAGER' ? 'MANAGER' : 'USER');
        setRoleSource(data.roleSource || 'default_user');
      } else {
        setUserRole('USER');
        setRoleSource('default_user');
      }
    } catch {
      setUserRole('USER');
      setRoleSource('default_user');
    } finally {
      setRoleLoading(false);
    }
  }, []);

  const brainRef = useRef(brain);
  brainRef.current = brain;

  const isPullingRef = useRef(false);
  const skipNextAutoPushRef = useRef(false);
  const lastPushedSignatureRef = useRef<string>('');

  const computeSignature = computeCoreCloudSignature;

  const pushToCloud = useCallback(async (targetUser: User, sourceBrain: NovaBrain) => {
    if (!targetUser.emailVerified) {
      return;
    }
    const uid = targetUser.uid;
    setSyncStatus('syncing');
    setCloudError(null);

    try {
      const profileRef = doc(db, 'users', uid, 'private', 'profile');
      let profileExists = false;
      try {
        const snap = await getDoc(profileRef);
        profileExists = snap.exists();
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `users/${uid}/private/profile`);
      }

      const [existingMemIds, existingProjIds, existingTaskIds] =
        await Promise.all([
          (async () => {
            const path = `users/${uid}/memories`;
            try {
              const s = await getDocs(query(collection(db, 'users', uid, 'memories'), where('ownerId', '==', uid)));
              return new Set(s.docs.map((d) => d.id));
            } catch (err) {
              handleFirestoreError(err, OperationType.LIST, path);
            }
          })(),
          (async () => {
            const path = `users/${uid}/projects`;
            try {
              const s = await getDocs(query(collection(db, 'users', uid, 'projects'), where('ownerId', '==', uid)));
              return new Set(s.docs.map((d) => d.id));
            } catch (err) {
              handleFirestoreError(err, OperationType.LIST, path);
            }
          })(),
          (async () => {
            const path = `users/${uid}/tasks`;
            try {
              const s = await getDocs(query(collection(db, 'users', uid, 'tasks'), where('ownerId', '==', uid)));
              return new Set(s.docs.map((d) => d.id));
            } catch (err) {
              handleFirestoreError(err, OperationType.LIST, path);
            }
          })(),
        ]);

      const batches: WriteBatch[] = [writeBatch(db)];
      let opCount = 0;

      const enqueue = (fn: (b: WriteBatch) => void) => {
        if (opCount >= 380) {
          batches.push(writeBatch(db));
          opCount = 0;
        }
        fn(batches[batches.length - 1]);
        opCount += 1;
      };

      const profilePayload = buildProfilePayload(targetUser, sourceBrain, !profileExists);
      enqueue((b) => {
        if (profileExists) {
          const { ownerId: _o, createdAt: _c, ...updateFields } = profilePayload;
          b.update(profileRef, updateFields);
        } else {
          b.set(profileRef, profilePayload);
        }
      });

      const activeMemIds = new Set<string>();
      sourceBrain.memories.slice(0, 200).forEach((mem, idx) => {
        const cleanText = clampStr(mem.text.trim(), 2000);
        if (!cleanText) return;
        const id = sanitizeDocId(mem.id, 'mem', idx);
        activeMemIds.add(id);
        const ref = doc(db, 'users', uid, 'memories', id);
        if (existingMemIds.has(id)) {
          enqueue((b) =>
            b.update(ref, {
              text: cleanText,
              category: clampStr(mem.category || 'Personale', 60),
              date: clampStr(mem.date || new Date().toISOString(), 64),
              updatedAt: serverTimestamp(),
            })
          );
        } else {
          enqueue((b) =>
            b.set(ref, {
              ownerId: uid,
              text: cleanText,
              category: clampStr(mem.category || 'Personale', 60),
              date: clampStr(mem.date || new Date().toISOString(), 64),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        }
      });
      existingMemIds.forEach((id) => {
        if (!activeMemIds.has(id)) {
          enqueue((b) => b.delete(doc(db, 'users', uid, 'memories', id)));
        }
      });

      const activeProjIds = new Set<string>();
      sourceBrain.projects.slice(0, 100).forEach((proj, idx) => {
        const cleanName = clampStr(proj.name.trim(), 160);
        if (!cleanName) return;
        const id = sanitizeDocId(proj.id, 'proj', idx);
        activeProjIds.add(id);
        const status = VALID_STATUSES.includes(proj.status || 'attivo')
          ? (proj.status || 'attivo')
          : 'attivo';
        const ref = doc(db, 'users', uid, 'projects', id);
        if (existingProjIds.has(id)) {
          enqueue((b) =>
            b.update(ref, {
              name: cleanName,
              description: clampStr(proj.description || '', 3000),
              status,
              date: clampStr(proj.date || new Date().toISOString(), 64),
              updatedAt: serverTimestamp(),
            })
          );
        } else {
          enqueue((b) =>
            b.set(ref, {
              ownerId: uid,
              name: cleanName,
              description: clampStr(proj.description || '', 3000),
              status,
              date: clampStr(proj.date || new Date().toISOString(), 64),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        }
      });
      existingProjIds.forEach((id) => {
        if (!activeProjIds.has(id)) {
          enqueue((b) => b.delete(doc(db, 'users', uid, 'projects', id)));
        }
      });

      const activeTaskIds = new Set<string>();
      sourceBrain.tasks.slice(0, 150).forEach((task, idx) => {
        const cleanText = clampStr(task.text.trim(), 500);
        if (!cleanText) return;
        const id = sanitizeDocId(task.id, 'task', idx);
        activeTaskIds.add(id);
        const ref = doc(db, 'users', uid, 'tasks', id);
        if (existingTaskIds.has(id)) {
          enqueue((b) =>
            b.update(ref, {
              text: cleanText,
              done: Boolean(task.done),
              updatedAt: serverTimestamp(),
            })
          );
        } else {
          enqueue((b) =>
            b.set(ref, {
              ownerId: uid,
              text: cleanText,
              done: Boolean(task.done),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        }
      });
      existingTaskIds.forEach((id) => {
        if (!activeTaskIds.has(id)) {
          enqueue((b) => b.delete(doc(db, 'users', uid, 'tasks', id)));
        }
      });

      // Local-only privacy: chatSessions and conversations are never uploaded,
      // modified, or deleted on Firestore. Existing legacy cloud chats remain untouched.

      for (const batch of batches) {
        try {
          await batch.commit();
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
        }
      }

      lastPushedSignatureRef.current = computeSignature(sourceBrain);
      setLastSyncedAt(new Date().toISOString());
      setSyncStatus('synced');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Errore durante la sincronizzazione cloud.';
      setCloudError(
        msg.includes('permission') || msg.includes('Missing or insufficient')
          ? 'Permessi Firestore insufficienti. Verifica di aver effettuato l’accesso con un account verificato.'
          : msg
      );
      setSyncStatus('error');
    }
  }, []);

  const pullAndMergeFromCloud = useCallback(
    async (targetUser: User, replaceLocalWithCloud = false) => {
      if (!targetUser.emailVerified) {
        return;
      }
      const uid = targetUser.uid;
      isPullingRef.current = true;
      setSyncStatus('syncing');
      setCloudError(null);

      try {
        const profileRef = doc(db, 'users', uid, 'private', 'profile');
        let profileData: Record<string, unknown> | null = null;
        try {
          const snap = await getDoc(profileRef);
          if (snap.exists()) profileData = snap.data() as Record<string, unknown>;
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, `users/${uid}/private/profile`);
        }

        const [memSnap, projSnap, taskSnap] = await Promise.all([
          (async () => {
            try {
              return await getDocs(
                query(collection(db, 'users', uid, 'memories'), where('ownerId', '==', uid))
              );
            } catch (err) {
              handleFirestoreError(err, OperationType.LIST, `users/${uid}/memories`);
            }
          })(),
          (async () => {
            try {
              return await getDocs(
                query(collection(db, 'users', uid, 'projects'), where('ownerId', '==', uid))
              );
            } catch (err) {
              handleFirestoreError(err, OperationType.LIST, `users/${uid}/projects`);
            }
          })(),
          (async () => {
            try {
              return await getDocs(
                query(collection(db, 'users', uid, 'tasks'), where('ownerId', '==', uid))
              );
            } catch (err) {
              handleFirestoreError(err, OperationType.LIST, `users/${uid}/tasks`);
            }
          })(),
        ]);

        const current = brainRef.current;
        const localMemMap = new Map(current.memories.map((m) => [m.id, m]));

        const cloudMemories: NovaMemory[] = memSnap.docs.map((d) => {
          const data = d.data();
          const localMatch = localMemMap.get(d.id);
          return {
            id: d.id,
            text: String(data.text || ''),
            category: String(data.category || 'Personale'),
            date: String(data.date || new Date().toISOString()),
            ...(localMatch?.embedding ? { embedding: localMatch.embedding } : {}),
          };
        });

        const cloudProjects: NovaProject[] = projSnap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            name: String(data.name || ''),
            description: String(data.description || ''),
            status: VALID_STATUSES.includes(data.status) ? data.status : 'attivo',
            date: String(data.date || new Date().toISOString()),
          };
        });

        const cloudTasks: NovaTask[] = taskSnap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            text: String(data.text || ''),
            done: Boolean(data.done),
          };
        });

        const cloudHasData =
          Boolean(profileData) ||
          cloudMemories.length > 0 ||
          cloudProjects.length > 0 ||
          cloudTasks.length > 0;

        if (!cloudHasData) {
          await pushToCloud(targetUser, current);
          return;
        }

        const mergeById = <T extends { id?: string }>(
          cloudList: T[],
          localList: T[],
          prefix: string
        ): T[] => {
          if (replaceLocalWithCloud) return cloudList;
          const seen = new Set(cloudList.map((item, i) => item.id || `${prefix}_${i}`));
          const extraLocal = localList.filter(
            (item, i) => !seen.has(item.id || `${prefix}_${i}`)
          );
          return [...cloudList, ...extraLocal];
        };

        const mergedMemories = mergeById(cloudMemories, current.memories, 'mem').sort(
          (a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0)
        );
        const mergedProjects = mergeById(cloudProjects, current.projects, 'proj');
        const mergedTasks = mergeById(cloudTasks, current.tasks, 'task');

        // Keep local chatSessions, activeChatId, and conversations strictly private on-device
        const nextBrain = normalizeBrainChatSessions({
          ...current,
          identity: profileData
            ? {
                name: String(profileData.identityName || current.identity.name || 'NOVA'),
                personality: String(profileData.personality ?? current.identity.personality),
                voiceName: VALID_VOICES.includes(profileData.voiceName as VoiceName)
                  ? (profileData.voiceName as VoiceName)
                  : current.identity.voiceName,
              }
            : current.identity,
          code: profileData && typeof profileData.code === 'string' && profileData.code.length > 0
            ? profileData.code
            : current.code,
          filename: profileData && typeof profileData.filename === 'string'
            ? profileData.filename
            : current.filename,
          language:
            profileData && VALID_LANGUAGES.includes(profileData.language as CodeLanguage)
              ? (profileData.language as CodeLanguage)
              : current.language,
          photoRequest:
            profileData && typeof profileData.photoRequest === 'string'
              ? profileData.photoRequest
              : current.photoRequest,
          memories: mergedMemories,
          projects: mergedProjects,
          tasks: mergedTasks,
          updatedAt: new Date().toISOString(),
        });

        skipNextAutoPushRef.current = true;
        onApplyCloudBrain(nextBrain);

        if (!replaceLocalWithCloud) {
          await pushToCloud(targetUser, nextBrain);
        } else {
          lastPushedSignatureRef.current = computeSignature(nextBrain);
          setLastSyncedAt(new Date().toISOString());
          setSyncStatus('synced');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Errore caricamento dal cloud.';
        setCloudError(msg);
        setSyncStatus('error');
      } finally {
        isPullingRef.current = false;
      }
    },
    [onApplyCloudBrain, pushToCloud]
  );

  useEffect(() => {
    if (isNativePlatform()) {
      void getRedirectResult(auth).catch(() => {});
    }
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setEmailVerified(Boolean(firebaseUser?.emailVerified));
      setAuthReady(true);
      if (firebaseUser) {
        void refreshVerifiedRole(firebaseUser);
        if (firebaseUser.emailVerified) {
          void pullAndMergeFromCloud(firebaseUser, false);
        }
      } else {
        setUserRole(null);
        setRoleSource(null);
        setRoleLoading(false);
        setSyncStatus('idle');
        setCloudError(null);
      }
    });
    return () => unsub();
  }, [pullAndMergeFromCloud, refreshVerifiedRole]);

  // Auto-sync local edits to Firestore with a calm 1.5s debounce
  useEffect(() => {
    if (!authReady || !user || !emailVerified || isPullingRef.current) return;
    if (skipNextAutoPushRef.current) {
      skipNextAutoPushRef.current = false;
      return;
    }
    const sig = computeSignature(brain);
    if (sig === lastPushedSignatureRef.current) return;

    const timer = window.setTimeout(() => {
      void pushToCloud(user, brainRef.current);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [authReady, user, emailVerified, brain, pushToCloud]);

  const applyAuthPersistence = async (persist: boolean) => {
    try {
      await setPersistence(
        auth,
        persist ? browserLocalPersistence : browserSessionPersistence
      );
    } catch {
      // Ignore persistence error if unsupported in strict private browsing
    }
  };

  const signInWithGoogle = async (keepConnectedOverride?: boolean) => {
    setCloudError(null);
    setAuthNotice(null);
    const shouldPersist =
      typeof keepConnectedOverride === 'boolean' ? keepConnectedOverride : keepConnected;
    if (typeof keepConnectedOverride === 'boolean') {
      setKeepConnected(keepConnectedOverride);
    }
    await applyAuthPersistence(shouldPersist);

    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        isNativePlatform() &&
        (msg.includes('popup-blocked') ||
          msg.includes('operation-not-supported-in-this-environment'))
      ) {
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirectErr) {
          const rMsg = redirectErr instanceof Error ? redirectErr.message : String(redirectErr);
          setCloudError(
            rMsg.includes('unauthorized-domain')
              ? 'Dominio locale APK (localhost) non ancora autorizzato in Firebase Auth. Usa "Email e Password" qui sopra per l’account di prova oppure aggiungi "localhost" in Firebase Console → Authentication → Settings → Authorized domains.'
              : 'Accesso Google su Android WebView bloccato da Google OAuth. Usa "Email e Password" qui sopra oppure la versione Web/PWA.'
          );
          return;
        }
      }
      if (msg.includes('popup-closed-by-user')) {
        setCloudError('Accesso annullato prima del completamento.');
      } else if (msg.includes('popup-blocked')) {
        setCloudError('Popup bloccato dal browser: consenti i popup per accedere con Google.');
      } else if (msg.includes('unauthorized-domain')) {
        setCloudError(
          isNativePlatform()
            ? 'Dominio locale dell’app (localhost) non ancora autorizzato in Firebase Auth. Usa "Email e Password" qui sopra per accedere o creare il tuo Utente Prova, oppure aggiungi "localhost" in Firebase Console.'
            : 'Dominio non autorizzato in Firebase Auth.'
        );
      } else {
        setCloudError('Accesso Google non riuscito. Riprova tra qualche istante.');
      }
    }
  };

  const signInWithEmail = async (
    email: string,
    password: string,
    keepConnectedOverride?: boolean
  ) => {
    setCloudError(null);
    setAuthNotice(null);
    const shouldPersist =
      typeof keepConnectedOverride === 'boolean' ? keepConnectedOverride : keepConnected;
    if (typeof keepConnectedOverride === 'boolean') {
      setKeepConnected(keepConnectedOverride);
    }
    await applyAuthPersistence(shouldPersist);

    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('operation-not-allowed')) {
        setCloudError(
          'Accesso Email/Password non abilitato su Firebase Console: attiva il provider "Email/Password" in Authentication → Sign-in method.'
        );
      } else if (
        msg.includes('invalid-credential') ||
        msg.includes('wrong-password') ||
        msg.includes('user-not-found')
      ) {
        setCloudError('Credenziali email o password non valide. Se è la prima volta, usa "Crea Account Prova".');
      } else if (msg.includes('too-many-requests')) {
        setCloudError('Troppi tentativi: attendi qualche minuto prima di riprovare.');
      } else if (msg.includes('network-request-failed')) {
        setCloudError('Connessione di rete assente o server Firebase non raggiungibile.');
      } else {
        setCloudError('Accesso con email non riuscito. Verifica i dati e riprova.');
      }
    }
  };

  const registerWithEmail = async (
    email: string,
    password: string,
    keepConnectedOverride?: boolean
  ) => {
    setCloudError(null);
    setAuthNotice(null);
    const shouldPersist =
      typeof keepConnectedOverride === 'boolean' ? keepConnectedOverride : keepConnected;
    if (typeof keepConnectedOverride === 'boolean') {
      setKeepConnected(keepConnectedOverride);
    }
    await applyAuthPersistence(shouldPersist);

    try {
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      try {
        await sendEmailVerification(cred.user);
        setAuthNotice(
          `Account Utente Prova creato! Abbiamo inviato un link di verifica a ${cred.user.email}: aprilo prima di entrare in NOVA.`
        );
      } catch {
        setAuthNotice(
          'Account Utente Prova creato. Premi "Invia email di verifica" se non ricevi il link entro un minuto.'
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('operation-not-allowed')) {
        setCloudError(
          'Registrazione Email/Password non ancora attiva: abilita "Email/Password" in Firebase Console → Authentication → Sign-in method.'
        );
      } else if (msg.includes('email-already-in-use')) {
        setCloudError('Questa email è già registrata: passa alla scheda "Accedi" e inserisci la password.');
      } else if (msg.includes('weak-password')) {
        setCloudError('Password troppo debole: usa almeno 6 caratteri.');
      } else if (msg.includes('invalid-email')) {
        setCloudError('Indirizzo email non valido.');
      } else {
        setCloudError('Creazione account di prova non riuscita. Verifica i dati e riprova.');
      }
    }
  };

  const resendVerificationEmail = async () => {
    setCloudError(null);
    setAuthNotice(null);
    const current = auth.currentUser;
    if (!current) return;
    try {
      await sendEmailVerification(current);
      setAuthNotice(
        `Email di verifica inviata di nuovo a ${current.email || 'la tua casella'}. Controlla anche Spam/Promozioni.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('too-many-requests')) {
        setCloudError('Email già inviata di recente: attendi un minuto prima di richiederne un’altra.');
      } else {
        setCloudError('Impossibile inviare l’email di verifica in questo momento.');
      }
    }
  };

  const reloadUserSession = async (): Promise<boolean> => {
    setCloudError(null);
    setAuthNotice(null);
    const current = auth.currentUser;
    if (!current) return false;
    try {
      await current.reload();
      await current.getIdToken(true);
      const verified = Boolean(current.emailVerified);
      setEmailVerified(verified);
      if (verified) {
        await refreshVerifiedRole(current);
        void pullAndMergeFromCloud(current, false);
        return true;
      }
      setCloudError(
        'Email non ancora verificata: apri il link ricevuto nella tua casella di posta e poi riprova.'
      );
      return false;
    } catch {
      setCloudError('Impossibile aggiornare lo stato della verifica. Riprova tra poco.');
      return false;
    }
  };

  const sendPasswordReset = async (email: string) => {
    setCloudError(null);
    setAuthNotice(null);
    const cleaned = email.trim();
    if (!cleaned) {
      setCloudError('Inserisci prima la tua email per ricevere il link di recupero password.');
      return;
    }
    try {
      await sendPasswordResetEmail(auth, cleaned);
      setAuthNotice(`Email di reimpostazione password inviata a ${cleaned}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('user-not-found')) {
        setCloudError('Nessun account trovato con questa email.');
      } else if (msg.includes('invalid-email')) {
        setCloudError('Inserisci un indirizzo email valido.');
      } else {
        setCloudError('Impossibile inviare il recupero password in questo momento.');
      }
    }
  };

  const signOutUser = async () => {
    setCloudError(null);
    setAuthNotice(null);
    await signOut(auth);
  };

  const syncNow = async () => {
    if (!user || !emailVerified) return;
    await pushToCloud(user, brainRef.current);
  };

  const pullFromCloud = async () => {
    if (!user || !emailVerified) return;
    await pullAndMergeFromCloud(user, true);
  };

  return {
    user,
    emailVerified,
    authReady,
    userRole,
    roleSource,
    roleLoading,
    keepConnected,
    setKeepConnected,
    refreshVerifiedRole: () => refreshVerifiedRole(user),
    syncStatus,
    lastSyncedAt,
    cloudError,
    authNotice,
    signInWithGoogle,
    signInWithEmail,
    registerWithEmail,
    resendVerificationEmail,
    reloadUserSession,
    sendPasswordReset,
    signOutUser,
    syncNow,
    pullFromCloud,
  };
}
