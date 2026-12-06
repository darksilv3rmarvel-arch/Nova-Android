import { auth } from '../firebase';

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  try {
    if (typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
    const user = auth.currentUser;
    if (!user) return null;
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function authorizedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const token = await getFirebaseIdToken();
  const headers = new Headers(init.headers);
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(input, {
    ...init,
    headers,
  });
}

export function buildAuthenticatedWsUrl(baseWsUrl: string, token: string | null): string {
  if (!token) return baseWsUrl;
  const sep = baseWsUrl.includes('?') ? '&' : '?';
  return `${baseWsUrl}${sep}token=${encodeURIComponent(token)}`;
}
