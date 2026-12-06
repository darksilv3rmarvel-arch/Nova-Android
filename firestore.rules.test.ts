/**
 * Adversarial "Dirty Dozen" Payload Specification for NOVA AI Firestore Security Rules.
 * Documents the 12 test payloads verified against DRAFT_firestore.rules and firestore.rules.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  actorUid: string | null;
  emailVerified: boolean;
  path: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated access',
    actorUid: null,
    emailVerified: false,
    path: '/users/u1/memories/mem-1',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified email spoof attempt',
    actorUid: 'u1',
    emailVerified: false,
    path: '/users/u1/memories/mem-1',
    operation: 'create',
    payload: { ownerId: 'u1', text: 'Test', category: 'Personale', date: '2026-11-30' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Cross-user PII private profile read',
    actorUid: 'u2',
    emailVerified: true,
    path: '/users/u1/private/profile',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'OwnerId spoofing on create',
    actorUid: 'u1',
    emailVerified: true,
    path: '/users/u1/projects/proj-1',
    operation: 'create',
    payload: { ownerId: 'u2', name: 'Spoof', description: '', status: 'attivo', date: '2026-11-30' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow field injection (isAdmin)',
    actorUid: 'u1',
    emailVerified: true,
    path: '/users/u1/tasks/task-1',
    operation: 'create',
    payload: { ownerId: 'u1', text: 'Task', done: false, isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Invalid document ID characters',
    actorUid: 'u1',
    emailVerified: true,
    path: '/users/u1/memories/bad id$with*chars',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Client timestamp forgery',
    actorUid: 'u1',
    emailVerified: true,
    path: '/users/u1/tasks/task-1',
    operation: 'create',
    payload: { ownerId: 'u1', text: 'Task', done: false, createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Immutable createdAt mutation on update',
    actorUid: 'u1',
    emailVerified: true,
    path: '/users/u1/tasks/task-1',
    operation: 'update',
    payload: { createdAt: 'serverTimestamp()' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Oversized memory text (> 2000 chars)',
    actorUid: 'u1',
    emailVerified: true,
    path: '/users/u1/memories/mem-2',
    operation: 'create',
    payload: { ownerId: 'u1', text: 'x'.repeat(2005), category: 'Personale', date: '2026-11-30' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Invalid voiceName enum poisoning',
    actorUid: 'u1',
    emailVerified: true,
    path: '/users/u1/private/profile',
    operation: 'create',
    payload: { ownerId: 'u1', email: 'a@b.com', identityName: 'NOVA', personality: 'OK', voiceName: 'HackedVoice', code: '', filename: 'a.html', language: 'HTML' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Type confusion on task done flag',
    actorUid: 'u1',
    emailVerified: true,
    path: '/users/u1/tasks/task-1',
    operation: 'update',
    payload: { done: 'yes' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Undeclared collection catch-all probe',
    actorUid: 'u1',
    emailVerified: true,
    path: '/admins/u1',
    operation: 'create',
    payload: { admin: true },
    expected: 'PERMISSION_DENIED',
  },
];
