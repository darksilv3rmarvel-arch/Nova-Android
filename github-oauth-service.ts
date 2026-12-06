import type { Express, Request, RequestHandler, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeGithubRepoSlug,
  resolveConfiguredGithubRepoFromEnv,
} from './github-repo-config.ts';

interface PendingOAuthState {
  visibility: 'private' | 'public';
  scope: string;
  redirectUri: string;
  createdAt: number;
}

export interface GithubAuthenticatedUser {
  login: string;
  name: string | null;
  avatarUrl: string | null;
  htmlUrl: string;
  email: string | null;
}

interface GithubSessionRecord {
  sessionToken: string;
  githubAccessToken: string;
  scope: string;
  visibility: 'private' | 'public';
  user: GithubAuthenticatedUser;
  createdAt: number;
}

interface PendingExchangeRecord {
  sessionToken: string;
  user: GithubAuthenticatedUser;
  scope: string;
  visibility: 'private' | 'public';
  createdAt: number;
}

const STATE_TTL_MS = 10 * 60 * 1000;
const EXCHANGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

const pendingOAuthStates = new Map<string, PendingOAuthState>();
const pendingExchanges = new Map<string, PendingExchangeRecord>();
const githubSessions = new Map<string, GithubSessionRecord>();

function cleanupExpiredMaps(): void {
  const now = Date.now();
  for (const [k, v] of pendingOAuthStates.entries()) {
    if (now - v.createdAt > STATE_TTL_MS) pendingOAuthStates.delete(k);
  }
  for (const [k, v] of pendingExchanges.entries()) {
    if (now - v.createdAt > EXCHANGE_TTL_MS) pendingExchanges.delete(k);
  }
  for (const [k, v] of githubSessions.entries()) {
    if (now - v.createdAt > SESSION_TTL_MS) githubSessions.delete(k);
  }
}

export function getGithubOAuthCredentials(): { clientId: string; clientSecret: string } {
  const clientId = (process.env.GITHUB_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GITHUB_CLIENT_SECRET || '').trim();
  return { clientId, clientSecret };
}

export function resolveOAuthAppOrigin(): string {
  const envAppUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envAppUrl && /^https?:\/\//i.test(envAppUrl) && envAppUrl !== 'MY_APP_URL') {
    return envAppUrl;
  }
  const port = Number(process.env.PORT) || 3000;
  return `http://localhost:${port}`;
}

export function getGithubRedirectUri(): string {
  return `${resolveOAuthAppOrigin()}/api/github/auth/callback`;
}

export function resolveGithubAccessTokenFromSessionHeader(headerVal?: string | string[]): string | null {
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (typeof raw !== 'string') return null;
  const sessionToken = raw.trim();
  if (!sessionToken) return null;
  cleanupExpiredMaps();
  const session = githubSessions.get(sessionToken);
  return session ? session.githubAccessToken : null;
}

function getSessionFromRequest(req: Request): GithubSessionRecord | null {
  const ghHeader = typeof req.headers['x-github-session'] === 'string' ? req.headers['x-github-session'].trim() : '';
  if (!ghHeader) return null;
  cleanupExpiredMaps();
  return githubSessions.get(ghHeader) || null;
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeRepoName(rawName: unknown): string | null {
  if (typeof rawName !== 'string') return null;
  const cleaned = rawName.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(cleaned)) return null;
  if (cleaned.includes('..')) return null;
  return cleaned;
}

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.ico',
  '.jar',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
]);

interface RepoFilePayload {
  repoPath: string;
  content: string;
  encoding: 'utf-8' | 'base64';
  mode: '100644' | '100755';
}

const ALLOWED_ROOT_PROJECT_FILES = [
  '.env.example',
  '.gitignore',
  'BUILDER_ARCHITECTURE.md',
  'builder-service.ts',
  'capacitor.config.ts',
  'eslint.config.js',
  'firebase-applet-config.json',
  'firebase-auth-middleware.ts',
  'firebase-blueprint.json',
  'firestore.rules',
  'firestore.rules.test.ts',
  'github-oauth-service.ts',
  'github-repo-config.ts',
  'index.html',
  'metadata.json',
  'package.json',
  'package-lock.json',
  'security_spec.md',
  'server.ts',
  'tsconfig.json',
  'update-release-service.ts',
  'vite.config.ts',
];

const EXCLUDED_ANDROID_SEGMENTS = new Set([
  '.gradle',
  'build',
  'capacitor-cordova-android-plugins',
]);

function isExcludedRelativePath(relPosix: string): boolean {
  const base = path.posix.basename(relPosix);
  if (base.startsWith('.env') && base !== '.env.example') return true;
  if (
    base.endsWith('.apk') ||
    base.endsWith('.aab') ||
    base.endsWith('.keystore') ||
    base.endsWith('.jks') ||
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base === 'local.properties' ||
    base.includes('service-account') ||
    base.includes('firebase-adminsdk')
  ) {
    return true;
  }
  if (relPosix.startsWith('android/app/src/main/assets/public')) return true;
  if (relPosix.startsWith('public/assets/')) return true;
  return false;
}

export function collectRepositoryFilesForNovaAndroid(rootDir: string): RepoFilePayload[] {
  const resolvedRoot = path.resolve(rootDir);
  const collected: RepoFilePayload[] = [];
  const seenPaths = new Set<string>();

  const pushFile = (relPosix: string) => {
    const normalized = relPosix.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || seenPaths.has(normalized) || isExcludedRelativePath(normalized)) return;

    const absPath = path.resolve(resolvedRoot, normalized);
    if (!absPath.startsWith(resolvedRoot + path.sep)) return;
    if (!fs.existsSync(absPath)) return;

    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) return;

    const ext = path.posix.extname(normalized).toLowerCase();
    const isBinary = BINARY_EXTENSIONS.has(ext);
    const content = isBinary
      ? fs.readFileSync(absPath).toString('base64')
      : fs.readFileSync(absPath, 'utf8');
    const mode: '100644' | '100755' = normalized === 'android/gradlew' ? '100755' : '100644';

    seenPaths.add(normalized);
    collected.push({
      repoPath: normalized,
      content,
      encoding: isBinary ? 'base64' : 'utf-8',
      mode,
    });
  };

  for (const rel of ALLOWED_ROOT_PROJECT_FILES) {
    pushFile(rel);
  }

  const walkDirectory = (dirRelPosix: string, allowDotGithub = false) => {
    const dirAbs = path.resolve(resolvedRoot, dirRelPosix);
    if (!dirAbs.startsWith(resolvedRoot + path.sep) || !fs.existsSync(dirAbs)) return;

    const entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );

    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dev-dist') {
        continue;
      }
      if (entry.name.startsWith('.') && !allowDotGithub && entry.name !== '.gitignore') {
        continue;
      }
      if (dirRelPosix.startsWith('android') && EXCLUDED_ANDROID_SEGMENTS.has(entry.name)) {
        continue;
      }

      const childRel = path.posix.join(dirRelPosix, entry.name);
      if (isExcludedRelativePath(childRel)) continue;

      if (entry.isDirectory()) {
        walkDirectory(childRel, allowDotGithub);
      } else if (entry.isFile()) {
        pushFile(childRel);
      }
    }
  };

  walkDirectory('src');
  walkDirectory('public');
  walkDirectory('scripts');
  walkDirectory('.github', true);
  walkDirectory('android');

  return collected;
}

async function githubApiFetch<T>(
  endpointPath: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T | null; rawText: string }> {
  const cleanEndpoint = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const resp = await fetch(`https://api.github.com${cleanEndpoint}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': 'nova-ai-studio-connector',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(20000),
  });
  const rawText = await resp.text();
  let data: T | null = null;
  if (rawText) {
    try {
      data = JSON.parse(rawText) as T;
    } catch {
      data = null;
    }
  }
  return { ok: resp.ok, status: resp.status, data, rawText };
}

export function registerGithubProvisioningRoutes(
  app: Express,
  rootDir: string,
  guards?: { requireAuth: RequestHandler; requireManager: RequestHandler },
  onRepoProvisioned?: (fullName: string) => void
): void {
  const managerChain: RequestHandler[] = guards ? [guards.requireAuth, guards.requireManager] : [];

  // 1. Live verification of whether Studio or user session has any connected GitHub account/OAuth config
  app.get('/api/github/status', ...managerChain, (req: Request, res: Response) => {
    const { clientId, clientSecret } = getGithubOAuthCredentials();
    const oauthConfigured = Boolean(clientId && clientSecret);
    const session = getSessionFromRequest(req);
    const callbackUrl = getGithubRedirectUri();

    const resolvedEnvRepo = resolveConfiguredGithubRepoFromEnv(rootDir);

    res.json({
      oauthConfigured,
      callbackUrl,
      hasEnvReleaseToken: Boolean((process.env.GITHUB_RELEASE_TOKEN || '').trim()),
      hasEnvSyncToken: Boolean(
        (process.env.GITHUB_SYNC_TOKEN || process.env.GITHUB_RELEASE_TOKEN || '').trim()
      ),
      configuredEnvRepo: resolvedEnvRepo.repo,
      configuredEnvRepoSource: resolvedEnvRepo.source,
      workspaceGitConnected: false,
      connected: Boolean(session),
      user: session ? session.user : null,
      scope: session ? session.scope : null,
      visibility: session ? session.visibility : null,
    });
  });

  // 2. Construct official GitHub OAuth authorization URL (never opens container in popup)
  app.get('/api/github/auth/url', ...managerChain, (req: Request, res: Response) => {
    const { clientId, clientSecret } = getGithubOAuthCredentials();
    if (!clientId || !clientSecret) {
      res.status(503).json({
        error:
          'Autenticazione OAuth GitHub non ancora configurata sul server (mancano GITHUB_CLIENT_ID e GITHUB_CLIENT_SECRET nelle impostazioni Secrets).',
      });
      return;
    }

    cleanupExpiredMaps();
    const visibility: 'private' | 'public' =
      req.query.visibility === 'public' ? 'public' : 'private';
    const scope =
      visibility === 'public'
        ? 'public_repo workflow read:user'
        : 'repo workflow read:user';

    const state = crypto.randomBytes(24).toString('hex');
    const redirectUri = getGithubRedirectUri();

    pendingOAuthStates.set(state, {
      visibility,
      scope,
      redirectUri,
      createdAt: Date.now(),
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope,
      state,
      prompt: 'select_account',
      allow_signup: 'true',
    });

    const loginHint = typeof req.query.loginHint === 'string' ? req.query.loginHint.trim() : '';
    if (loginHint && /^[a-zA-Z0-9-]+$/.test(loginHint)) {
      params.set('login', loginHint);
    }

    res.json({
      url: `https://github.com/login/oauth/authorize?${params.toString()}`,
      redirectUri,
      scope,
      visibility,
    });
  });

  // 3. Official GitHub OAuth Callback (handles both /callback and /callback/)
  app.get(['/api/github/auth/callback', '/api/github/auth/callback/'], async (req: Request, res: Response) => {
    const renderPopupClosePage = (payload: Record<string, unknown>, message: string) => {
      const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
      const safeText = escapeHtmlText(message);
      res.status(payload.type === 'GITHUB_OAUTH_ERROR' ? 400 : 200).type('text/html; charset=utf-8').send(`<!doctype html>
<html lang="it">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Autenticazione GitHub NOVA</title></head>
<body style="font-family:system-ui,sans-serif;background:#0B0F19;color:#EDF1FA;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
  <div style="max-width:420px;padding:24px;border-radius:16px;background:#121826;border:1px solid rgba(255,255,255,0.1);">
    <h2 style="margin:0 0 8px;font-size:18px;">Collegamento GitHub</h2>
    <p style="margin:0;color:#9BAAC4;font-size:14px;line-height:1.5;">${safeText}</p>
  </div>
  <script>
    (function () {
      var payload = ${safeJson};
      if (window.opener) {
        window.opener.postMessage(payload, '*');
        window.close();
      } else {
        window.location.href = '/';
      }
    })();
  </script>
</body>
</html>`);
    };

    try {
      cleanupExpiredMaps();
      const oauthErr = typeof req.query.error === 'string' ? req.query.error : '';
      if (oauthErr) {
        const desc =
          typeof req.query.error_description === 'string'
            ? req.query.error_description
            : 'Autorizzazione GitHub annullata o negata.';
        renderPopupClosePage({ type: 'GITHUB_OAUTH_ERROR', error: desc }, desc);
        return;
      }

      const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
      const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
      if (!code || !state) {
        renderPopupClosePage(
          { type: 'GITHUB_OAUTH_ERROR', error: 'Parametri OAuth mancanti o non validi.' },
          'Parametri OAuth mancanti o non validi.'
        );
        return;
      }

      const pendingState = pendingOAuthStates.get(state);
      pendingOAuthStates.delete(state);
      if (!pendingState || Date.now() - pendingState.createdAt > STATE_TTL_MS) {
        renderPopupClosePage(
          { type: 'GITHUB_OAUTH_ERROR', error: 'Sessione OAuth scaduta. Riprova il collegamento.' },
          'Sessione OAuth scaduta. Chiudi questa finestra e riprova.'
        );
        return;
      }

      const { clientId, clientSecret } = getGithubOAuthCredentials();
      if (!clientId || !clientSecret) {
        renderPopupClosePage(
          { type: 'GITHUB_OAUTH_ERROR', error: 'Credenziali OAuth server mancanti.' },
          'Credenziali OAuth server non configurate.'
        );
        return;
      }

      const tokenResp = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'nova-ai-studio-connector',
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: pendingState.redirectUri,
        }),
        signal: AbortSignal.timeout(12000),
      });

      const tokenJson = (await tokenResp.json()) as {
        access_token?: string;
        scope?: string;
        error?: string;
        error_description?: string;
      };

      if (!tokenResp.ok || !tokenJson.access_token) {
        const errMsg =
          tokenJson.error_description || tokenJson.error || 'Scambio token GitHub non riuscito.';
        renderPopupClosePage({ type: 'GITHUB_OAUTH_ERROR', error: errMsg }, errMsg);
        return;
      }

      const userResp = await githubApiFetch<{
        login?: string;
        name?: string | null;
        avatar_url?: string | null;
        html_url?: string;
        email?: string | null;
      }>('/user', tokenJson.access_token);

      if (!userResp.ok || !userResp.data?.login) {
        renderPopupClosePage(
          { type: 'GITHUB_OAUTH_ERROR', error: 'Impossibile leggere il profilo GitHub autorizzato.' },
          'Impossibile leggere il profilo GitHub autorizzato.'
        );
        return;
      }

      const sessionToken = crypto.randomBytes(32).toString('hex');
      const exchangeCode = crypto.randomBytes(24).toString('hex');
      const user: GithubAuthenticatedUser = {
        login: userResp.data.login,
        name: userResp.data.name || null,
        avatarUrl: userResp.data.avatar_url || null,
        htmlUrl: userResp.data.html_url || `https://github.com/${userResp.data.login}`,
        email: userResp.data.email || null,
      };
      const grantedScope = tokenJson.scope || pendingState.scope;

      githubSessions.set(sessionToken, {
        sessionToken,
        githubAccessToken: tokenJson.access_token,
        scope: grantedScope,
        visibility: pendingState.visibility,
        user,
        createdAt: Date.now(),
      });

      pendingExchanges.set(exchangeCode, {
        sessionToken,
        user,
        scope: grantedScope,
        visibility: pendingState.visibility,
        createdAt: Date.now(),
      });

      renderPopupClosePage(
        {
          type: 'GITHUB_OAUTH_SUCCESS',
          exchangeCode,
        },
        `Account GitHub @${user.login} autenticato. Questa finestra si chiuderà automaticamente.`
      );
    } catch {
      renderPopupClosePage(
        { type: 'GITHUB_OAUTH_ERROR', error: 'Errore di rete durante il collegamento a GitHub.' },
        'Errore di rete durante il collegamento a GitHub.'
      );
    }
  });

  // 4. Exchange one-time popup code for in-memory Bearer session token (never exposes GitHub token)
  app.post('/api/github/auth/exchange', (req: Request, res: Response) => {
    cleanupExpiredMaps();
    const exchangeCode = typeof req.body?.exchangeCode === 'string' ? req.body.exchangeCode.trim() : '';
    if (!exchangeCode) {
      res.status(400).json({ error: 'Codice di sessione mancante.' });
      return;
    }

    const record = pendingExchanges.get(exchangeCode);
    pendingExchanges.delete(exchangeCode);
    if (!record || Date.now() - record.createdAt > EXCHANGE_TTL_MS) {
      res.status(401).json({ error: 'Codice di verifica scaduto. Ripeti il collegamento GitHub.' });
      return;
    }

    res.json({
      sessionToken: record.sessionToken,
      user: record.user,
      scope: record.scope,
      visibility: record.visibility,
    });
  });

  // 5. Inspect active session
  app.get('/api/github/session', ...managerChain, (req: Request, res: Response) => {
    const session = getSessionFromRequest(req);
    if (!session) {
      res.json({ connected: false, user: null, scope: null, visibility: null });
      return;
    }
    res.json({
      connected: true,
      user: session.user,
      scope: session.scope,
      visibility: session.visibility,
    });
  });

  // 6. Disconnect / switch account cleanly
  app.post('/api/github/logout', ...managerChain, (req: Request, res: Response) => {
    const ghHeader = typeof req.headers['x-github-session'] === 'string' ? req.headers['x-github-session'].trim() : '';
    if (ghHeader) {
      githubSessions.delete(ghHeader);
    }
    res.json({ ok: true });
  });

  // 7. Create Nova-Android repo ONLY after explicit user account confirmation + push Android/Actions pipeline
  app.post('/api/github/provision-repo', ...managerChain, async (req: Request, res: Response) => {
    const session = getSessionFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Collega prima il tuo account GitHub dedicato tramite OAuth.' });
      return;
    }

    const confirmedLogin = typeof req.body?.confirmedLogin === 'string' ? req.body.confirmedLogin.trim() : '';
    if (!confirmedLogin || confirmedLogin !== session.user.login) {
      res.status(400).json({
        error:
          'Conferma esplicitamente che l’account GitHub autenticato è quello dedicato a NOVA prima di creare il repository.',
      });
      return;
    }

    const repoName = sanitizeRepoName(req.body?.repoName || 'Nova-Android') || 'Nova-Android';
    const requestedVisibility: 'private' | 'public' =
      req.body?.visibility === 'public' ? 'public' : 'private';
    const triggerFirstBuild = Boolean(req.body?.triggerFirstBuild);
    const hasPrivateScope = session.scope.split(/[,\s]+/).includes('repo');

    if (requestedVisibility === 'private' && !hasPrivateScope) {
      res.status(403).json({
        error:
          'Hai autorizzato solo i permessi per repository pubblici (public_repo). Seleziona "Pubblico" oppure riautorizza scegliendo "Privato".',
      });
      return;
    }

    try {
      const owner = session.user.login;
      const token = session.githubAccessToken;
      let repoCreatedNow = false;

      // Step A: Check if repository already exists on THIS confirmed account
      const existingRepo = await githubApiFetch<{
        full_name?: string;
        html_url?: string;
        default_branch?: string;
        private?: boolean;
      }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`, token);

      let defaultBranch = existingRepo.data?.default_branch || 'main';
      let repoHtmlUrl = existingRepo.data?.html_url || `https://github.com/${owner}/${repoName}`;
      let isPrivate = Boolean(existingRepo.data?.private);

      if (!existingRepo.ok) {
        if (existingRepo.status !== 404) {
          res.status(existingRepo.status).json({
            error: `Errore verifica repository su GitHub (${existingRepo.status}).`,
          });
          return;
        }

        const createResp = await githubApiFetch<{
          full_name?: string;
          html_url?: string;
          default_branch?: string;
          private?: boolean;
          message?: string;
        }>('/user/repos', token, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: repoName,
            description:
              'NOVA AI — App Android autonoma (Capacitor) & distribuzione APK via GitHub Actions/Releases',
            private: requestedVisibility === 'private',
            auto_init: true,
          }),
        });

        if (!createResp.ok || !createResp.data?.html_url) {
          res.status(createResp.status || 500).json({
            error:
              createResp.data?.message ||
              'Impossibile creare il repository su GitHub. Verifica i permessi autorizzati.',
          });
          return;
        }

        repoCreatedNow = true;
        defaultBranch = createResp.data.default_branch || 'main';
        repoHtmlUrl = createResp.data.html_url;
        isPrivate = Boolean(createResp.data.private);
      }

      // Step B: Resolve head commit & base tree
      let headCommitSha = '';
      for (let attempt = 0; attempt < 4; attempt++) {
        const refResp = await githubApiFetch<{ object?: { sha?: string } }>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
          token
        );
        if (refResp.ok && refResp.data?.object?.sha) {
          headCommitSha = refResp.data.object.sha;
          break;
        }
        await new Promise((r) => setTimeout(r, 700));
      }

      if (!headCommitSha) {
        res.status(500).json({
          error: 'Repository creato ma il branch iniziale non è ancora pronto. Riprova tra qualche secondo.',
        });
        return;
      }

      const commitInfo = await githubApiFetch<{ tree?: { sha?: string } }>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/git/commits/${headCommitSha}`,
        token
      );
      const baseTreeSha = commitInfo.data?.tree?.sha;

      // Step C: Collect workspace, Android & GitHub Actions files safely and upload blobs
      const files = collectRepositoryFilesForNovaAndroid(rootDir);
      const treeEntries: Array<{
        path: string;
        mode: '100644' | '100755';
        type: 'blob';
        sha: string;
      }> = [];

      const batchSize = 8;
      for (let i = 0; i < files.length; i += batchSize) {
        const batch = files.slice(i, i + batchSize);
        const results = await Promise.all(
          batch.map(async (file) => {
            const blobResp = await githubApiFetch<{ sha?: string; message?: string }>(
              `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/git/blobs`,
              token,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  content: file.content,
                  encoding: file.encoding,
                }),
              }
            );
            if (!blobResp.ok || !blobResp.data?.sha) {
              throw new Error(
                `Upload file "${file.repoPath}" fallito (${blobResp.status}): ${blobResp.data?.message || ''}`
              );
            }
            return {
              path: file.repoPath,
              mode: file.mode,
              type: 'blob' as const,
              sha: blobResp.data.sha,
            };
          })
        );
        treeEntries.push(...results);
      }

      const treeResp = await githubApiFetch<{ sha?: string; message?: string }>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/git/trees`,
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(baseTreeSha ? { base_tree: baseTreeSha } : {}),
            tree: treeEntries,
          }),
        }
      );

      if (!treeResp.ok || !treeResp.data?.sha) {
        res.status(500).json({
          error: treeResp.data?.message || 'Errore creazione tree Git su GitHub.',
        });
        return;
      }

      const newCommitResp = await githubApiFetch<{ sha?: string; message?: string }>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/git/commits`,
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: 'Setup NOVA AI Android (Capacitor + GitHub Actions APK pipeline)',
            tree: treeResp.data.sha,
            parents: [headCommitSha],
          }),
        }
      );

      if (!newCommitResp.ok || !newCommitResp.data?.sha) {
        res.status(500).json({
          error: newCommitResp.data?.message || 'Errore creazione commit iniziale su GitHub.',
        });
        return;
      }

      const updateRefResp = await githubApiFetch<{ message?: string }>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/git/refs/heads/${encodeURIComponent(defaultBranch)}`,
        token,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sha: newCommitResp.data.sha,
            force: false,
          }),
        }
      );

      if (!updateRefResp.ok) {
        res.status(500).json({
          error:
            updateRefResp.data?.message ||
            'Impossibile aggiornare il branch principale con i file del workflow Android.',
        });
        return;
      }

      // Step D: Configure VITE_API_BASE_URL repository variable when public backend URL is present
      const appOrigin = resolveOAuthAppOrigin();
      let apiBaseVarConfigured = false;
      if (/^https:\/\//i.test(appOrigin)) {
        const createVar = await githubApiFetch<unknown>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/actions/variables`,
          token,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'VITE_API_BASE_URL',
              value: appOrigin,
            }),
          }
        );
        if (createVar.ok || createVar.status === 201) {
          apiBaseVarConfigured = true;
        } else if (createVar.status === 409) {
          const patchVar = await githubApiFetch<unknown>(
            `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/actions/variables/VITE_API_BASE_URL`,
            token,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: 'VITE_API_BASE_URL',
                value: appOrigin,
              }),
            }
          );
          apiBaseVarConfigured = patchVar.ok;
        }
      }

      // Step E: Optionally trigger initial GitHub Actions APK build + Release
      let buildTriggered = false;
      if (triggerFirstBuild) {
        await new Promise((r) => setTimeout(r, 800));
        const dispatchResp = await githubApiFetch<unknown>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/actions/workflows/android-apk.yml/dispatches`,
          token,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ref: defaultBranch,
              inputs: {
                build_variant: 'debug',
                create_release: true,
                version_name: '1.0.1',
                version_code_override: '1',
              },
            }),
          }
        );
        buildTriggered = dispatchResp.ok || dispatchResp.status === 204;
      }

      if (onRepoProvisioned) {
        onRepoProvisioned(`${owner}/${repoName}`);
      }

      res.json({
        ok: true,
        repoCreatedNow,
        fullName: `${owner}/${repoName}`,
        repoUrl: repoHtmlUrl,
        actionsUrl: `${repoHtmlUrl}/actions/workflows/android-apk.yml`,
        releasesUrl: `${repoHtmlUrl}/releases`,
        defaultBranch,
        isPrivate,
        uploadedFilesCount: treeEntries.length,
        apiBaseVarConfigured,
        buildTriggered,
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Errore imprevisto durante la configurazione del repository su GitHub.',
      });
    }
  });

  // 8. Automatic Project Commit Sync to GitHub repository configured in .env.example (MANAGER only)
  interface SyncCommitSummary {
    ok: boolean;
    synced: boolean;
    repo: string;
    repoSource: 'env' | 'env_example' | 'default';
    branch: string;
    commitSha: string | null;
    commitUrl: string | null;
    skippedNoChanges: boolean;
    uploadedFilesCount: number;
    totalFilesCount: number;
    savedLabFilePath: string | null;
    syncedAt: string;
    message: string;
  }

  let lastCommitSyncRecord: SyncCommitSummary | null = null;
  let commitSyncLock: Promise<void> = Promise.resolve();

  const runWithSyncLock = async <T>(task: () => Promise<T>): Promise<T> => {
    const previous = commitSyncLock;
    let releaseLock!: () => void;
    commitSyncLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      releaseLock();
    }
  };

  const computeGitBlobSha1 = (file: RepoFilePayload): string => {
    const rawBuf = Buffer.from(
      file.content,
      file.encoding === 'base64' ? 'base64' : 'utf8'
    );
    const header = Buffer.from(`blob ${rawBuf.length}\0`, 'utf8');
    return crypto.createHash('sha1').update(header).update(rawBuf).digest('hex');
  };

  const sanitizeLabFilename = (rawFilename: unknown): string | null => {
    if (typeof rawFilename !== 'string') return null;
    const base = path.posix.basename(rawFilename.replace(/\\/g, '/').trim());
    if (!base || base.length > 80) return null;
    if (base.startsWith('.') || base.includes('..')) return null;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(base)) return null;
    return base;
  };

  app.get('/api/github/sync-status', ...managerChain, (req: Request, res: Response) => {
    const { repo, source } = resolveConfiguredGithubRepoFromEnv(rootDir);
    const session = getSessionFromRequest(req);
    const serverToken = (
      process.env.GITHUB_SYNC_TOKEN ||
      process.env.GITHUB_RELEASE_TOKEN ||
      ''
    ).trim();

    res.json({
      ok: true,
      repo,
      repoSource: source,
      hasSyncToken: Boolean(serverToken || session?.githubAccessToken),
      tokenMode: serverToken
        ? 'server_secret'
        : session?.githubAccessToken
          ? 'oauth_session'
          : 'none',
      lastSync: lastCommitSyncRecord,
    });
  });

  app.post('/api/github/sync-commit', ...managerChain, async (req: Request, res: Response) => {
    const resolvedTarget = resolveConfiguredGithubRepoFromEnv(rootDir);
    const validatedSlug = normalizeGithubRepoSlug(resolvedTarget.repo);
    if (!validatedSlug) {
      res.status(400).json({
        ok: false,
        synced: false,
        reason: 'invalid_repo_config',
        message: 'Repository GitHub configurato in .env.example non valido.',
      });
      return;
    }

    const [owner, repo] = validatedSlug.split('/');
    const session = getSessionFromRequest(req);
    const serverToken = (
      process.env.GITHUB_SYNC_TOKEN ||
      process.env.GITHUB_RELEASE_TOKEN ||
      ''
    ).trim();
    const token = serverToken || session?.githubAccessToken || '';

    if (!token) {
      res.json({
        ok: true,
        synced: false,
        reason: 'missing_github_token',
        repo: validatedSlug,
        repoSource: resolvedTarget.source,
        message:
          'Repository configurato (' +
          validatedSlug +
          '). Per eseguire il commit automatico su GitHub aggiungi GITHUB_SYNC_TOKEN in AI Studio → Settings → Secrets (oppure collega GitHub tramite OAuth).',
      });
      return;
    }

    const safeLabFilename = sanitizeLabFilename(req.body?.filename);
    const rawLabCode = typeof req.body?.code === 'string' ? req.body.code : null;
    if (rawLabCode !== null && Buffer.byteLength(rawLabCode, 'utf8') > 512 * 1024) {
      res.status(400).json({
        ok: false,
        synced: false,
        reason: 'file_too_large',
        message: 'Il file del laboratorio supera il limite massimo consentito (512 KB).',
      });
      return;
    }

    const rawSummary =
      typeof req.body?.summary === 'string'
        ? req.body.summary.replace(/[\r\n\x00-\x1f]/g, ' ').trim().slice(0, 120)
        : '';

    try {
      const syncResult = await runWithSyncLock<SyncCommitSummary>(async () => {
        const repoMeta = await githubApiFetch<{
          default_branch?: string;
          html_url?: string;
          message?: string;
        }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, token);

        if (!repoMeta.ok) {
          throw new Error(
            repoMeta.status === 401 || repoMeta.status === 403
              ? 'Token GitHub non valido o privo del permesso Contents (Read & Write) su ' +
                  validatedSlug +
                  '.'
              : repoMeta.status === 404
                ? 'Repository GitHub ' + validatedSlug + ' non trovato o non accessibile.'
                : `Impossibile accedere a ${validatedSlug} (${repoMeta.status}).`
          );
        }

        const defaultBranch = repoMeta.data?.default_branch || 'main';
        const repoHtmlUrl = repoMeta.data?.html_url || `https://github.com/${validatedSlug}`;

        const refResp = await githubApiFetch<{ object?: { sha?: string } }>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
          token
        );

        let headCommitSha: string | null = null;
        let baseTreeSha: string | null = null;
        const remoteTreeMap = new Map<string, { sha: string; mode: string }>();

        if (refResp.ok && refResp.data?.object?.sha) {
          headCommitSha = refResp.data.object.sha;
          const commitInfo = await githubApiFetch<{ tree?: { sha?: string } }>(
            `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${headCommitSha}`,
            token
          );
          baseTreeSha = commitInfo.data?.tree?.sha || null;

          if (baseTreeSha) {
            const remoteTree = await githubApiFetch<{
              truncated?: boolean;
              tree?: Array<{ path?: string; mode?: string; type?: string; sha?: string }>;
            }>(
              `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${baseTreeSha}?recursive=1`,
              token
            );
            if (remoteTree.ok && Array.isArray(remoteTree.data?.tree) && !remoteTree.data?.truncated) {
              for (const entry of remoteTree.data.tree) {
                if (entry.type === 'blob' && entry.path && entry.sha && entry.mode) {
                  remoteTreeMap.set(entry.path, { sha: entry.sha, mode: entry.mode });
                }
              }
            }
          }
        } else if (refResp.status !== 404 && refResp.status !== 409) {
          throw new Error(`Errore lettura branch ${defaultBranch} su GitHub (${refResp.status}).`);
        }

        const projectFiles = collectRepositoryFilesForNovaAndroid(rootDir);
        const savedLabFilePath =
          safeLabFilename && rawLabCode !== null
            ? `laboratorio_utente/${safeLabFilename}`
            : null;

        if (savedLabFilePath && rawLabCode !== null) {
          projectFiles.push({
            repoPath: savedLabFilePath,
            content: rawLabCode,
            encoding: 'utf-8',
            mode: '100644',
          });
        }

        const filesToUpload: RepoFilePayload[] = [];
        const treeEntries: Array<{
          path: string;
          mode: '100644' | '100755';
          type: 'blob';
          sha: string;
        }> = [];

        for (const file of projectFiles) {
          const remoteExisting = remoteTreeMap.get(file.repoPath);
          if (remoteExisting && remoteExisting.mode === file.mode) {
            const localSha = computeGitBlobSha1(file);
            if (localSha === remoteExisting.sha) {
              treeEntries.push({
                path: file.repoPath,
                mode: file.mode,
                type: 'blob',
                sha: remoteExisting.sha,
              });
              continue;
            }
          }
          filesToUpload.push(file);
        }

        if (headCommitSha && filesToUpload.length === 0 && remoteTreeMap.size > 0) {
          const skippedSummary: SyncCommitSummary = {
            ok: true,
            synced: true,
            repo: validatedSlug,
            repoSource: resolvedTarget.source,
            branch: defaultBranch,
            commitSha: headCommitSha,
            commitUrl: `${repoHtmlUrl}/commit/${headCommitSha}`,
            skippedNoChanges: true,
            uploadedFilesCount: 0,
            totalFilesCount: projectFiles.length,
            savedLabFilePath,
            syncedAt: new Date().toISOString(),
            message: 'Repository GitHub già allineato all’ultima versione salvata.',
          };
          lastCommitSyncRecord = skippedSummary;
          return skippedSummary;
        }

        const batchSize = 8;
        for (let i = 0; i < filesToUpload.length; i += batchSize) {
          const batch = filesToUpload.slice(i, i + batchSize);
          const uploadedBatch = await Promise.all(
            batch.map(async (file) => {
              const blobResp = await githubApiFetch<{ sha?: string; message?: string }>(
                `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`,
                token,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    content: file.content,
                    encoding: file.encoding,
                  }),
                }
              );
              if (!blobResp.ok || !blobResp.data?.sha) {
                throw new Error(
                  `Upload file "${file.repoPath}" fallito (${blobResp.status}): ${blobResp.data?.message || ''}`
                );
              }
              return {
                path: file.repoPath,
                mode: file.mode,
                type: 'blob' as const,
                sha: blobResp.data.sha,
              };
            })
          );
          treeEntries.push(...uploadedBatch);
        }

        const treeResp = await githubApiFetch<{ sha?: string; message?: string }>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`,
          token,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...(baseTreeSha ? { base_tree: baseTreeSha } : {}),
              tree: treeEntries,
            }),
          }
        );

        if (!treeResp.ok || !treeResp.data?.sha) {
          throw new Error(treeResp.data?.message || 'Errore creazione Git tree su GitHub.');
        }

        if (headCommitSha && baseTreeSha && treeResp.data.sha === baseTreeSha) {
          const skippedSummary: SyncCommitSummary = {
            ok: true,
            synced: true,
            repo: validatedSlug,
            repoSource: resolvedTarget.source,
            branch: defaultBranch,
            commitSha: headCommitSha,
            commitUrl: `${repoHtmlUrl}/commit/${headCommitSha}`,
            skippedNoChanges: true,
            uploadedFilesCount: 0,
            totalFilesCount: projectFiles.length,
            savedLabFilePath,
            syncedAt: new Date().toISOString(),
            message: 'Repository GitHub già aggiornato (nessuna differenza rilevata).',
          };
          lastCommitSyncRecord = skippedSummary;
          return skippedSummary;
        }

        const commitMessage = savedLabFilePath
          ? `chore(nova): sync ${savedLabFilePath}${rawSummary ? ` — ${rawSummary}` : ''}`
          : rawSummary
            ? `chore(nova): ${rawSummary}`
            : 'chore(nova): auto-sync progetto NOVA dal laboratorio codice';

        const newCommitResp = await githubApiFetch<{ sha?: string; message?: string }>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
          token,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: commitMessage,
              tree: treeResp.data.sha,
              parents: headCommitSha ? [headCommitSha] : [],
            }),
          }
        );

        if (!newCommitResp.ok || !newCommitResp.data?.sha) {
          throw new Error(newCommitResp.data?.message || 'Errore creazione commit su GitHub.');
        }

        if (headCommitSha) {
          const patchRef = await githubApiFetch<{ message?: string }>(
            `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(defaultBranch)}`,
            token,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sha: newCommitResp.data.sha,
                force: false,
              }),
            }
          );
          if (!patchRef.ok) {
            throw new Error(
              patchRef.data?.message || `Errore aggiornamento branch ${defaultBranch} su GitHub.`
            );
          }
        } else {
          const createRef = await githubApiFetch<{ message?: string }>(
            `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
            token,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ref: `refs/heads/${defaultBranch}`,
                sha: newCommitResp.data.sha,
              }),
            }
          );
          if (!createRef.ok) {
            throw new Error(
              createRef.data?.message || `Errore creazione branch ${defaultBranch} su GitHub.`
            );
          }
        }

        if (onRepoProvisioned) {
          onRepoProvisioned(validatedSlug);
        }

        const doneSummary: SyncCommitSummary = {
          ok: true,
          synced: true,
          repo: validatedSlug,
          repoSource: resolvedTarget.source,
          branch: defaultBranch,
          commitSha: newCommitResp.data.sha,
          commitUrl: `${repoHtmlUrl}/commit/${newCommitResp.data.sha}`,
          skippedNoChanges: false,
          uploadedFilesCount: filesToUpload.length,
          totalFilesCount: projectFiles.length,
          savedLabFilePath,
          syncedAt: new Date().toISOString(),
          message: `Commit ${newCommitResp.data.sha.slice(0, 7)} eseguito su ${validatedSlug} (${filesToUpload.length} file aggiornati).`,
        };
        lastCommitSyncRecord = doneSummary;
        return doneSummary;
      });

      res.json(syncResult);
    } catch (err) {
      res.status(502).json({
        ok: false,
        synced: false,
        repo: validatedSlug,
        reason: 'github_sync_failed',
        message:
          err instanceof Error
            ? err.message
            : 'Errore durante la sincronizzazione automatica su GitHub.',
      });
    }
  });

  // 9. One-click full project push + GitHub Actions APK Release build using GITHUB_SYNC_TOKEN / GITHUB_RELEASE_TOKEN (MANAGER only)
  app.post('/api/github/sync-and-build', ...managerChain, async (req: Request, res: Response) => {
    const resolvedTarget = resolveConfiguredGithubRepoFromEnv(rootDir);
    const validatedSlug = normalizeGithubRepoSlug(resolvedTarget.repo);
    if (!validatedSlug) {
      res.status(400).json({
        ok: false,
        error: 'Repository GitHub configurato in .env.example non valido.',
      });
      return;
    }

    const [owner, repo] = validatedSlug.split('/');
    const session = getSessionFromRequest(req);
    const serverToken = (
      process.env.GITHUB_SYNC_TOKEN ||
      process.env.GITHUB_RELEASE_TOKEN ||
      ''
    ).trim();
    const token = serverToken || session?.githubAccessToken || '';

    if (!token) {
      res.status(400).json({
        ok: false,
        error:
          'Aggiungi GITHUB_SYNC_TOKEN in AI Studio → Settings → Secrets (permessi Contents + Actions: Read & Write) oppure collega GitHub tramite OAuth.',
      });
      return;
    }

    const triggerBuild = req.body?.triggerBuild !== false;

    try {
      const result = await runWithSyncLock(async () => {
        const repoMeta = await githubApiFetch<{
          default_branch?: string;
          html_url?: string;
          private?: boolean;
          message?: string;
        }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, token);

        if (!repoMeta.ok) {
          throw new Error(
            repoMeta.status === 401 || repoMeta.status === 403
              ? `Token GitHub rifiutato o privo dei permessi Contents + Actions (Read & Write) su ${validatedSlug}.`
              : `Repository GitHub ${validatedSlug} non raggiungibile (${repoMeta.status}).`
          );
        }

        const defaultBranch = repoMeta.data?.default_branch || 'main';
        const repoHtmlUrl = repoMeta.data?.html_url || `https://github.com/${validatedSlug}`;
        const isPrivate = Boolean(repoMeta.data?.private);

        const refResp = await githubApiFetch<{ object?: { sha?: string } }>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
          token
        );

        let headCommitSha: string | null = null;
        let baseTreeSha: string | null = null;
        const remoteTreeMap = new Map<string, { sha: string; mode: string }>();

        if (refResp.ok && refResp.data?.object?.sha) {
          headCommitSha = refResp.data.object.sha;
          const commitInfo = await githubApiFetch<{ tree?: { sha?: string } }>(
            `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${headCommitSha}`,
            token
          );
          baseTreeSha = commitInfo.data?.tree?.sha || null;

          if (baseTreeSha) {
            const remoteTree = await githubApiFetch<{
              truncated?: boolean;
              tree?: Array<{ path?: string; mode?: string; type?: string; sha?: string }>;
            }>(
              `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${baseTreeSha}?recursive=1`,
              token
            );
            if (remoteTree.ok && Array.isArray(remoteTree.data?.tree) && !remoteTree.data?.truncated) {
              for (const entry of remoteTree.data.tree) {
                if (entry.type === 'blob' && entry.path && entry.sha && entry.mode) {
                  remoteTreeMap.set(entry.path, { sha: entry.sha, mode: entry.mode });
                }
              }
            }
          }
        } else if (refResp.status !== 404 && refResp.status !== 409) {
          throw new Error(`Errore lettura branch ${defaultBranch} su GitHub (${refResp.status}).`);
        }

        const projectFiles = collectRepositoryFilesForNovaAndroid(rootDir);
        const filesToUpload: RepoFilePayload[] = [];
        const treeEntries: Array<{
          path: string;
          mode: '100644' | '100755';
          type: 'blob';
          sha: string;
        }> = [];

        for (const file of projectFiles) {
          const remoteExisting = remoteTreeMap.get(file.repoPath);
          if (remoteExisting && remoteExisting.mode === file.mode) {
            const localSha = computeGitBlobSha1(file);
            if (localSha === remoteExisting.sha) {
              treeEntries.push({
                path: file.repoPath,
                mode: file.mode,
                type: 'blob',
                sha: remoteExisting.sha,
              });
              continue;
            }
          }
          filesToUpload.push(file);
        }

        const batchSize = 8;
        for (let i = 0; i < filesToUpload.length; i += batchSize) {
          const batch = filesToUpload.slice(i, i + batchSize);
          const uploadedBatch = await Promise.all(
            batch.map(async (file) => {
              const blobResp = await githubApiFetch<{ sha?: string; message?: string }>(
                `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`,
                token,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    content: file.content,
                    encoding: file.encoding,
                  }),
                }
              );
              if (!blobResp.ok || !blobResp.data?.sha) {
                throw new Error(
                  `Upload file "${file.repoPath}" fallito (${blobResp.status}): ${blobResp.data?.message || ''}`
                );
              }
              return {
                path: file.repoPath,
                mode: file.mode,
                type: 'blob' as const,
                sha: blobResp.data.sha,
              };
            })
          );
          treeEntries.push(...uploadedBatch);
        }

        if (!headCommitSha || filesToUpload.length > 0 || remoteTreeMap.size === 0) {
          const treeResp = await githubApiFetch<{ sha?: string; message?: string }>(
            `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`,
            token,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...(baseTreeSha ? { base_tree: baseTreeSha } : {}),
                tree: treeEntries,
              }),
            }
          );
          if (!treeResp.ok || !treeResp.data?.sha) {
            throw new Error(treeResp.data?.message || 'Errore creazione Git tree su GitHub.');
          }

          if (!headCommitSha || !baseTreeSha || treeResp.data.sha !== baseTreeSha) {
            const newCommitResp = await githubApiFetch<{ sha?: string; message?: string }>(
              `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
              token,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  message: 'Setup NOVA AI Android (Capacitor + GitHub Actions APK pipeline)',
                  tree: treeResp.data.sha,
                  parents: headCommitSha ? [headCommitSha] : [],
                }),
              }
            );
            if (!newCommitResp.ok || !newCommitResp.data?.sha) {
              throw new Error(newCommitResp.data?.message || 'Errore creazione commit su GitHub.');
            }

            if (headCommitSha) {
              const patchRef = await githubApiFetch<{ message?: string }>(
                `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(defaultBranch)}`,
                token,
                {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    sha: newCommitResp.data.sha,
                    force: false,
                  }),
                }
              );
              if (!patchRef.ok) {
                throw new Error(patchRef.data?.message || 'Errore aggiornamento branch principale.');
              }
            } else {
              const createRef = await githubApiFetch<{ message?: string }>(
                `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
                token,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    ref: `refs/heads/${defaultBranch}`,
                    sha: newCommitResp.data.sha,
                  }),
                }
              );
              if (!createRef.ok) {
                throw new Error(createRef.data?.message || 'Errore creazione branch principale.');
              }
            }
          }
        }

        const appOrigin = resolveOAuthAppOrigin();
        let apiBaseVarConfigured = false;
        if (/^https:\/\//i.test(appOrigin)) {
          const createVar = await githubApiFetch<unknown>(
            `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/variables`,
            token,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'VITE_API_BASE_URL', value: appOrigin }),
            }
          );
          if (createVar.ok || createVar.status === 201) {
            apiBaseVarConfigured = true;
          } else if (createVar.status === 409) {
            const patchVar = await githubApiFetch<unknown>(
              `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/variables/VITE_API_BASE_URL`,
              token,
              {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'VITE_API_BASE_URL', value: appOrigin }),
              }
            );
            apiBaseVarConfigured = patchVar.ok;
          }
        }

        let buildTriggered = false;
        if (triggerBuild) {
          await new Promise((r) => setTimeout(r, 900));
          const dispatchResp = await githubApiFetch<unknown>(
            `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/android-apk.yml/dispatches`,
            token,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ref: defaultBranch,
                inputs: {
                  build_variant: 'debug',
                  create_release: true,
                  version_name: '1.0.1',
                  version_code_override: '1',
                },
              }),
            }
          );
          buildTriggered = dispatchResp.ok || dispatchResp.status === 204;
        }

        if (onRepoProvisioned) {
          onRepoProvisioned(validatedSlug);
        }

        return {
          ok: true,
          repoCreatedNow: false,
          fullName: validatedSlug,
          repoUrl: repoHtmlUrl,
          actionsUrl: `${repoHtmlUrl}/actions/workflows/android-apk.yml`,
          releasesUrl: `${repoHtmlUrl}/releases`,
          defaultBranch,
          isPrivate,
          uploadedFilesCount: filesToUpload.length || projectFiles.length,
          apiBaseVarConfigured,
          buildTriggered,
        };
      });

      res.json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Errore durante il caricamento su GitHub e l’avvio della build APK.',
      });
    }
  });
}
