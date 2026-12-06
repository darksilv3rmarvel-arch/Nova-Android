import type { Express, NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import {
  normalizeGithubRepoSlug,
  resolveConfiguredGithubRepoFromEnv,
} from './github-repo-config.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type NovaRole = 'MANAGER' | 'USER';
export type NovaRoleSource = 'custom_claim' | 'owner_bootstrap' | 'default_user';

export interface VerifiedNovaUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  role: NovaRole;
  roleSource: NovaRoleSource;
  claims: Record<string, unknown>;
}

declare global {
  namespace Express {
    interface Request {
      novaAuth?: VerifiedNovaUser;
    }
  }
}

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

let cachedAdminApp: App | null = null;

export function readFirebaseProjectConfig(rootDir = __dirname): FirebaseAppletConfig {
  const configPath = path.resolve(rootDir, 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    throw new Error('File firebase-applet-config.json mancante sul server.');
  }
  const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseAppletConfig;
  const projectId = (parsed.projectId || '').trim();
  if (!projectId || projectId === 'remixed-project-id') {
    throw new Error('Firebase projectId non configurato in firebase-applet-config.json.');
  }
  return parsed;
}

export function getFirebaseAdminApp(rootDir = __dirname): App {
  if (cachedAdminApp) return cachedAdminApp;
  const { projectId } = readFirebaseProjectConfig(rootDir);
  cachedAdminApp = getApps().length ? getApp() : initializeApp({ projectId });
  return cachedAdminApp;
}

export function resolveRoleFromClaims(
  claims: Record<string, unknown> | undefined | null,
  email?: string | null,
  emailVerified?: boolean
): NovaRole {
  return resolveRoleAndSource(claims, email, emailVerified).role;
}

export function resolveRoleAndSource(
  claims: Record<string, unknown> | undefined | null,
  email?: string | null,
  emailVerified?: boolean
): { role: NovaRole; roleSource: NovaRoleSource } {
  if (claims) {
    if (
      claims.role === 'MANAGER' ||
      claims.novaRole === 'MANAGER' ||
      claims.manager === true
    ) {
      return { role: 'MANAGER', roleSource: 'custom_claim' };
    }
    if (claims.role === 'USER') {
      return { role: 'USER', roleSource: 'custom_claim' };
    }
  }

  const configuredOwnerEmail = (
    process.env.NOVA_OWNER_EMAIL || 'darksilv3r.marvel@gmail.com'
  )
    .trim()
    .toLowerCase();
  if (
    configuredOwnerEmail &&
    emailVerified === true &&
    typeof email === 'string' &&
    email.trim().toLowerCase() === configuredOwnerEmail
  ) {
    return { role: 'MANAGER', roleSource: 'owner_bootstrap' };
  }

  return { role: 'USER', roleSource: 'default_user' };
}

export type TokenVerifierFn = (idToken: string) => Promise<DecodedIdToken | {
  uid: string;
  email?: string;
  email_verified?: boolean;
  [key: string]: unknown;
}>;

export type RoleAssignerFn = (uid: string, role: NovaRole) => Promise<void>;

export type UserLookupByEmailFn = (email: string) => Promise<{ uid: string; email?: string | null }>;

export function extractBearerToken(authHeader?: string | string[]): string | null {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return null;
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

export async function verifyTokenWithAdminSdk(idToken: string): Promise<DecodedIdToken> {
  const app = getFirebaseAdminApp();
  return getAuth(app).verifyIdToken(idToken);
}

export async function assignRoleWithAdminSdk(uid: string, role: NovaRole): Promise<void> {
  const app = getFirebaseAdminApp();
  const auth = getAuth(app);
  const userRecord = await auth.getUser(uid);
  const currentClaims = (userRecord.customClaims || {}) as Record<string, unknown>;
  await auth.setCustomUserClaims(uid, {
    ...currentClaims,
    role,
  });
}

export async function lookupUserByEmailWithAdminSdk(
  email: string
): Promise<{ uid: string; email?: string | null }> {
  const app = getFirebaseAdminApp();
  const record = await getAuth(app).getUserByEmail(email);
  return { uid: record.uid, email: record.email };
}

function timingSafeSecretEqual(provided: string, expected: string): boolean {
  const providedHash = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

export interface AuthMiddlewareDeps {
  verifyIdToken?: TokenVerifierFn;
  assignRole?: RoleAssignerFn;
  lookupUserByEmail?: UserLookupByEmailFn;
}

export function createAuthGuards(deps: AuthMiddlewareDeps = {}) {
  const verifyFn: TokenVerifierFn = deps.verifyIdToken ?? verifyTokenWithAdminSdk;

  const verifyIdTokenToUser = async (token: string): Promise<VerifiedNovaUser> => {
    const decoded = await verifyFn(token);
    const uid = typeof decoded?.uid === 'string' ? decoded.uid.trim() : '';
    if (!uid) {
      throw new Error('Token privo di UID valido.');
    }
    const claims = decoded as Record<string, unknown>;
    const email = typeof decoded.email === 'string' ? decoded.email : null;
    const emailVerified = Boolean(decoded.email_verified);
    const resolvedRole = resolveRoleAndSource(claims, email, emailVerified);
    return {
      uid,
      email,
      emailVerified,
      role: resolvedRole.role,
      roleSource: resolvedRole.roleSource,
      claims,
    };
  };

  const requireAuth = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({
        error: 'Autenticazione richiesta: effettua l’accesso con Google per continuare.',
        code: 'UNAUTHENTICATED',
      });
      return;
    }

    try {
      req.novaAuth = await verifyIdTokenToUser(token);
      next();
    } catch {
      res.status(401).json({
        error: 'Sessione Firebase non valida o scaduta. Esegui nuovamente l’accesso.',
        code: 'INVALID_TOKEN',
      });
    }
  };

  const requireManager = (req: Request, res: Response, next: NextFunction): void => {
    if (!req.novaAuth) {
      res.status(401).json({
        error: 'Autenticazione richiesta.',
        code: 'UNAUTHENTICATED',
      });
      return;
    }
    if (req.novaAuth.role !== 'MANAGER') {
      res.status(403).json({
        error: 'Accesso negato: questa operazione richiede il ruolo MANAGER.',
        code: 'FORBIDDEN',
      });
      return;
    }
    next();
  };

  return {
    requireAuth,
    requireManager,
    verifyIdTokenToUser,
  };
}

export function formatAdminSdkIamError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (
    lower.includes('permission_denied') ||
    lower.includes('insufficient permission') ||
    lower.includes('auth/insufficient-permission') ||
    lower.includes('caller does not have permission') ||
    lower.includes('403')
  ) {
    return {
      status: 403,
      message:
        'Permessi IAM Firebase Auth non ancora attivi sul service account del server (richiesto roles/firebaseauth.admin per gestire i Custom Claims).',
    };
  }
  if (lower.includes('user-not-found') || lower.includes('no user record')) {
    return {
      status: 404,
      message: 'Utente Firebase non trovato.',
    };
  }
  return {
    status: 500,
    message: raw || 'Errore durante l’operazione amministrativa Firebase.',
  };
}

export function registerAuthAndAdminRoutes(
  app: Express,
  rootDir: string,
  guards: ReturnType<typeof createAuthGuards>,
  deps: AuthMiddlewareDeps = {}
): void {
  const assignRoleFn: RoleAssignerFn = deps.assignRole ?? assignRoleWithAdminSdk;
  const lookupByEmailFn: UserLookupByEmailFn =
    deps.lookupUserByEmail ?? lookupUserByEmailWithAdminSdk;

  // Authenticated user profile & server-verified role
  app.get('/api/auth/me', guards.requireAuth, (req: Request, res: Response) => {
    const user = req.novaAuth!;
    res.json({
      uid: user.uid,
      email: user.email,
      emailVerified: user.emailVerified,
      role: user.role,
      roleSource: user.roleSource,
    });
  });

  // Secure owner bootstrap: ONLY succeeds when server env NOVA_OWNER_BOOTSTRAP_SECRET matches
  // (and NOVA_OWNER_EMAIL matches if configured). Normal users can never self-promote.
  app.post('/api/auth/bootstrap-manager', guards.requireAuth, async (req: Request, res: Response) => {
    const user = req.novaAuth!;
    if (user.role === 'MANAGER') {
      res.json({
        ok: true,
        uid: user.uid,
        role: 'MANAGER',
        alreadyManager: true,
        message: 'Account già dotato del ruolo MANAGER.',
      });
      return;
    }

    const expectedSecret = (process.env.NOVA_OWNER_BOOTSTRAP_SECRET || '').trim();
    if (!expectedSecret) {
      res.status(403).json({
        error:
          'Bootstrap del proprietario disabilitato: configura NOVA_OWNER_BOOTSTRAP_SECRET nei Secrets del server oppure assegna il ruolo tramite lo script amministrativo.',
        code: 'BOOTSTRAP_DISABLED',
      });
      return;
    }

    const providedSecret =
      typeof req.body?.bootstrapSecret === 'string' ? req.body.bootstrapSecret.trim() : '';
    if (!providedSecret || !timingSafeSecretEqual(providedSecret, expectedSecret)) {
      res.status(403).json({
        error: 'Codice di bootstrap proprietario non valido.',
        code: 'FORBIDDEN',
      });
      return;
    }

    const expectedOwnerEmail = (process.env.NOVA_OWNER_EMAIL || '').trim().toLowerCase();
    if (expectedOwnerEmail) {
      if (!user.emailVerified || (user.email || '').toLowerCase() !== expectedOwnerEmail) {
        res.status(403).json({
          error: 'Questo account non corrisponde all’email proprietaria verificata configurata sul server.',
          code: 'OWNER_EMAIL_MISMATCH',
        });
        return;
      }
    }

    try {
      await assignRoleFn(user.uid, 'MANAGER');
      res.json({
        ok: true,
        uid: user.uid,
        role: 'MANAGER',
        alreadyManager: false,
        message:
          'Ruolo MANAGER assegnato nei Firebase Custom Claims. Aggiorna il token client (getIdToken(true)) per attivarlo.',
      });
    } catch (err) {
      const formatted = formatAdminSdkIamError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // MANAGER-ONLY: NOVA administration & version overview
  app.get(
    '/api/admin/overview',
    guards.requireAuth,
    guards.requireManager,
    (req: Request, res: Response) => {
      const pkgPath = path.resolve(rootDir, 'package.json');
      let appVersion = '0.0.0';
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
          if (pkg.version) appVersion = pkg.version;
        } catch {
          // ignore malformed package.json
        }
      }

      const firebaseCfg = readFirebaseProjectConfig(rootDir);
      res.json({
        ok: true,
        managerUid: req.novaAuth!.uid,
        managerEmail: req.novaAuth!.email,
        role: req.novaAuth!.role,
        firebaseProjectId: firebaseCfg.projectId,
        appVersion,
        configuredGithubRepo:
          (process.env.ANDROID_GITHUB_REPO || process.env.VITE_GITHUB_REPO || '').trim() || null,
        hasGithubOAuthConfigured: Boolean(
          (process.env.GITHUB_CLIENT_ID || '').trim() &&
            (process.env.GITHUB_CLIENT_SECRET || '').trim()
        ),
        hasBootstrapSecretConfigured: Boolean(
          (process.env.NOVA_OWNER_BOOTSTRAP_SECRET || '').trim()
        ),
      });
    }
  );

  // MANAGER-ONLY: Assign MANAGER or USER Custom Claim to a target user
  app.post(
    '/api/admin/roles/assign',
    guards.requireAuth,
    guards.requireManager,
    async (req: Request, res: Response) => {
      const rawRole = req.body?.role;
      if (rawRole !== 'MANAGER' && rawRole !== 'USER') {
        res.status(400).json({
          error: 'Ruolo non valido. Valori consentiti: MANAGER o USER.',
        });
        return;
      }

      const rawUid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
      const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : '';

      if (!rawUid && !rawEmail) {
        res.status(400).json({
          error: 'Specifica uid oppure email dell’utente destinatario.',
        });
        return;
      }

      try {
        let targetUid = rawUid;
        if (!targetUid && rawEmail) {
          const lookedUp = await lookupByEmailFn(rawEmail);
          targetUid = lookedUp.uid;
        }

        await assignRoleFn(targetUid, rawRole);
        res.json({
          ok: true,
          targetUid,
          assignedRole: rawRole,
          assignedBy: req.novaAuth!.uid,
        });
      } catch (err) {
        const formatted = formatAdminSdkIamError(err);
        res.status(formatted.status).json({ error: formatted.message });
      }
    }
  );

  // MANAGER-ONLY: Release / update management trigger (GitHub Actions dispatch or version check)
  app.post(
    '/api/admin/releases/trigger',
    guards.requireAuth,
    guards.requireManager,
    async (req: Request, res: Response) => {
      const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
      const repo =
        normalizeGithubRepoSlug(rawRepo) ||
        resolveConfiguredGithubRepoFromEnv(__dirname).repo;

      if (!repo || !/^[a-zA-Z0-9_.-]{1,100}\/[a-zA-Z0-9_.-]{1,100}$/.test(repo)) {
        res.status(400).json({
          error: 'Repository GitHub non valido o non configurato (formato richiesto: owner/repo).',
        });
        return;
      }

      const variant = req.body?.buildVariant === 'release' ? 'release' : 'debug';
      const createRelease = req.body?.createRelease !== false;
      const versionName =
        typeof req.body?.versionName === 'string' ? req.body.versionName.trim().slice(0, 40) : '';
      const ghToken = (
        process.env.GITHUB_RELEASE_TOKEN ||
        process.env.GITHUB_SYNC_TOKEN ||
        ''
      ).trim();

      if (!ghToken) {
        res.status(400).json({
          error:
            'GITHUB_RELEASE_TOKEN / GITHUB_SYNC_TOKEN non configurato sul server per avviare workflow remoti automaticamente.',
        });
        return;
      }

      try {
        const dispatchResp = await fetch(
          `https://api.github.com/repos/${repo}/actions/workflows/android-apk.yml/dispatches`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Bearer ${ghToken}`,
              'User-Agent': 'nova-ai-release-manager',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              ref: 'main',
              inputs: {
                build_variant: variant,
                create_release: createRelease,
                version_name: versionName,
              },
            }),
            signal: AbortSignal.timeout(12000),
          }
        );

        if (!dispatchResp.ok) {
          res.status(dispatchResp.status).json({
            error: `GitHub Actions ha risposto con stato HTTP ${dispatchResp.status}.`,
          });
          return;
        }

        res.json({
          ok: true,
          repo,
          buildVariant: variant,
          createRelease,
          triggeredBy: req.novaAuth!.uid,
        });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Impossibile contattare GitHub Actions.',
        });
      }
    }
  );
}
