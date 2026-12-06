import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Rocket,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError } from '../firebase';
import { authorizedFetch } from '../utils/authFetch';
import { apiUrl } from '../utils/platform';
import { formatCloudBytes } from '../utils/cloudWeight';
import type { ApprovedUpdateRelease } from '../hooks/useAppUpdates';

interface CandidateRelease {
  versionName: string;
  versionCode: number;
  changelog: string;
  apkUrl: string;
  releasePageUrl: string | null;
  assetName: string;
  sizeBytes: number;
  sha256: string;
  sourceRepo: string | null;
  publishedAt: string | null;
  buildStatus: 'idle' | 'building' | 'verified_candidate' | 'published' | 'error';
  workflowStatus: string | null;
  workflowConclusion: string | null;
  workflowRunUrl: string | null;
  preparedAt: string;
}

interface ManagerUpdatesStateResponse {
  ok: boolean;
  githubRepo: string | null;
  directApkUrl: string | null;
  candidate: CandidateRelease | null;
  approvedRelease: ApprovedUpdateRelease | null;
  latestWorkflowRun: {
    status: string | null;
    conclusion: string | null;
    htmlUrl: string | null;
    updatedAt: string | null;
  } | null;
  hasGoogleServicesJson: boolean;
  hasGithubReleaseToken: boolean;
  registeredDevicesCount: number;
  androidDevicesWithFcmCount: number;
}

interface ManagerUpdatePanelProps {
  managerEmail: string | null;
  managerUid: string;
  onApprovedReleasePublished?: () => Promise<void>;
}

export const ManagerUpdatePanel: React.FC<ManagerUpdatePanelProps> = ({
  managerEmail,
  managerUid,
  onApprovedReleasePublished,
}) => {
  const [state, setState] = useState<ManagerUpdatesStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [repoInput, setRepoInput] = useState('');
  const [changelogDraft, setChangelogDraft] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadAdminState = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await authorizedFetch(apiUrl('/api/admin/updates/state'), {
        cache: 'no-store',
      });
      if (!resp.ok) {
        const err = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Impossibile leggere lo stato Manager degli aggiornamenti.');
      }
      const data = (await resp.json()) as ManagerUpdatesStateResponse;
      setState(data);
      if (data.githubRepo) setRepoInput(data.githubRepo);
      if (data.candidate?.changelog) setChangelogDraft(data.candidate.changelog);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Errore caricamento pannello Manager.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdminState();
  }, [loadAdminState]);

  const syncWorkspaceToFirestore = async (
    githubRepo: string | null,
    candidate: CandidateRelease | null,
    buildStatus: 'idle' | 'building' | 'verified_candidate' | 'published' | 'error'
  ) => {
    if (!auth.currentUser) return;
    const ref = doc(db, 'adminMeta', 'releaseWorkspace');
    try {
      const existing = await getDoc(ref);
      const baseFields = {
        ...(githubRepo ? { githubRepo } : {}),
        ...(candidate
          ? {
              candidateVersionName: candidate.versionName,
              candidateVersionCode: candidate.versionCode,
              candidateApkUrl: candidate.apkUrl,
              candidateSha256: candidate.sha256,
              candidateAssetName: candidate.assetName,
              candidateSizeBytes: candidate.sizeBytes,
              candidateChangelog: candidate.changelog,
            }
          : {}),
        buildStatus,
        updatedByUid: auth.currentUser.uid,
        updatedAt: serverTimestamp(),
      };
      if (existing.exists()) {
        await updateDoc(ref, baseFields);
      } else {
        await setDoc(ref, {
          ...baseFields,
          createdAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'adminMeta/releaseWorkspace');
    }
  };

  const syncApprovedToFirestore = async (approved: ApprovedUpdateRelease) => {
    if (!auth.currentUser) return;
    const ref = doc(db, 'appMeta', 'approvedRelease');
    try {
      const existing = await getDoc(ref);
      const payload = {
        versionName: approved.versionName,
        versionCode: approved.versionCode,
        changelog: approved.changelog,
        apkUrl: approved.apkUrl,
        sha256: approved.sha256,
        sizeBytes: approved.sizeBytes || 0,
        assetName: approved.assetName,
        ...(approved.sourceRepo ? { sourceRepo: approved.sourceRepo } : {}),
        approvedByUid: auth.currentUser.uid,
        publishedAt: approved.publishedAt,
        updatedAt: serverTimestamp(),
      };
      if (existing.exists()) {
        await updateDoc(ref, payload);
      } else {
        await setDoc(ref, {
          ...payload,
          createdAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'appMeta/approvedRelease');
    }
  };

  const handleSaveCentralRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setFeedback(null);
    try {
      const resp = await authorizedFetch(apiUrl('/api/admin/updates/config'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ githubRepo: repoInput.trim() }),
      });
      const data = (await resp.json()) as { ok?: boolean; githubRepo?: string; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Impossibile salvare il repository centrale.');
      }
      await syncWorkspaceToFirestore(data.githubRepo || null, state?.candidate || null, state?.candidate?.buildStatus || 'idle').catch(() => {});
      setFeedback({
        type: 'ok',
        text: `Repository centrale collegato: ${data.githubRepo || 'rimosso'}. Ora visibile su tutti i dispositivi.`,
      });
      await loadAdminState();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Errore salvataggio configurazione.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handlePrepareCandidate = async () => {
    setPreparing(true);
    setFeedback(null);
    try {
      const resp = await authorizedFetch(apiUrl('/api/admin/updates/prepare'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          githubRepo: repoInput.trim() || undefined,
          changelog: changelogDraft.trim() || undefined,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        candidate?: CandidateRelease;
        message?: string;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.candidate) {
        throw new Error(data.error || 'Verifica della build candidata non riuscita.');
      }
      setChangelogDraft(data.candidate.changelog);
      await syncWorkspaceToFirestore(
        data.candidate.sourceRepo,
        data.candidate,
        'verified_candidate'
      ).catch(() => {});
      setFeedback({
        type: 'ok',
        text:
          data.message ||
          `Build v${data.candidate.versionName} verificata (SHA-256 pronto). Nessuna pubblicazione automatica eseguita.`,
      });
      await loadAdminState();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Errore durante la preparazione build.',
      });
    } finally {
      setPreparing(false);
    }
  };

  const handleConfirmPublishToUsers = async () => {
    if (!state?.candidate) return;
    setPublishing(true);
    setFeedback(null);
    try {
      const resp = await authorizedFetch(apiUrl('/api/admin/updates/publish'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedSha256: state.candidate.sha256,
          expectedVersionCode: state.candidate.versionCode,
          changelog: changelogDraft.trim() || state.candidate.changelog,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        approvedRelease?: ApprovedUpdateRelease;
        fcmReport?: { note?: string };
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.approvedRelease) {
        throw new Error(data.error || 'Pubblicazione dell’aggiornamento non riuscita.');
      }

      await syncApprovedToFirestore(data.approvedRelease);
      await syncWorkspaceToFirestore(
        data.approvedRelease.sourceRepo || null,
        { ...state.candidate, buildStatus: 'published' },
        'published'
      ).catch(() => {});

      setConfirmDialogOpen(false);
      setFeedback({
        type: 'ok',
        text: `Aggiornamento v${data.approvedRelease.versionName} (build ${data.approvedRelease.versionCode}) inviato agli utenti. ${data.fcmReport?.note || ''}`.trim(),
      });
      await loadAdminState();
      if (onApprovedReleasePublished) {
        await onApprovedReleasePublished();
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Errore durante la conferma invio aggiornamento.',
      });
    } finally {
      setPublishing(false);
    }
  };

  const candidate = state?.candidate || null;
  const approved = state?.approvedRelease || null;

  return (
    <section className="rounded-2xl border border-[#4F6DF5]/35 bg-[#121826] p-5 sm:p-7 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#4F6DF5]/15 text-[#8CA4FF] shrink-0">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#8CA4FF]">
              AREA RISERVATA MANAGER
            </p>
            <h2 className="mt-0.5 text-lg sm:text-xl font-semibold text-[#EDF1FA]">
              Controllo Centralizzato Aggiornamenti Android
            </h2>
            <p className="mt-0.5 text-xs text-[#9BAAC4]">
              Account Manager verificato:{' '}
              <span className="font-mono text-[#CBD5E1]">{managerEmail || managerUid}</span> ·
              Dispositivi registrati: <span className="tabular-nums">{state?.registeredDevicesCount || 0}</span>
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadAdminState()}
          className="self-start sm:self-auto inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/12 bg-[#161E31] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:bg-[#1E2942] cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Aggiorna stato</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-3.5 py-3 text-xs ${
            feedback.type === 'ok'
              ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-100'
              : 'border-rose-500/40 bg-rose-950/25 text-rose-100'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Diagnostics Warning for Push FCM & Keystore */}
      {state && !state.hasGoogleServicesJson && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-950/15 px-3.5 py-3 text-xs text-amber-100/90 leading-relaxed">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <span>
            <strong>Notifiche push FCM a app chiusa non ancora attive:</strong> manca{' '}
            <code className="font-mono">android/app/google-services.json</code>. Il rilevamento su
            apertura app, ritorno in primo piano, Firestore live e pulsante verde{' '}
            <strong>AGGIORNAMENTO</strong> è già attivo.
          </span>
        </div>
      )}

      {/* Central GitHub Repo Config */}
      <form
        onSubmit={(e) => void handleSaveCentralRepo(e)}
        className="rounded-xl border border-white/10 bg-[#0E1420] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="manager-central-repo" className="text-xs font-semibold text-[#EDF1FA]">
            Repository GitHub centrale per APK (`proprietario/Nova-Android`)
          </label>
          {state?.latestWorkflowRun?.htmlUrl && (
            <a
              href={state.latestWorkflowRun.htmlUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8CA4FF] hover:underline"
            >
              <span>
                Ultima GitHub Action: {state.latestWorkflowRun.conclusion || state.latestWorkflowRun.status || 'stato'}
              </span>
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            id="manager-central-repo"
            type="text"
            value={repoInput}
            onChange={(e) => setRepoInput(e.target.value)}
            placeholder="es. tuo-account-dedicato/Nova-Android"
            className="min-h-[42px] flex-1 rounded-xl border border-white/12 bg-[#121826] px-3.5 py-2 text-xs text-[#EDF1FA] placeholder:text-[#64748B] focus:border-[#4F6DF5] focus:outline-none"
          />
          <button
            type="submit"
            disabled={savingConfig}
            className="min-h-[42px] rounded-xl border border-white/12 bg-[#161E31] px-4 py-2 text-xs font-semibold text-[#EDF1FA] hover:bg-[#1E2942] transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            {savingConfig ? 'Salvataggio...' : 'Salva su server'}
          </button>
        </div>
      </form>

      {/* FASE A & FASE B Split */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* PHASE A: Prepare & Verify Candidate Build */}
        <div className="rounded-xl border border-white/10 bg-[#0E1420] p-4 space-y-3.5 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#8CA4FF]">
                FASE A · Preparazione Build
              </span>
              {candidate && (
                <span className="rounded-md border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                  {candidate.buildStatus === 'published'
                    ? 'Già inviata'
                    : 'Pronta (NON pubblicata)'}
                </span>
              )}
            </div>

            <p className="text-xs text-[#9BAAC4] leading-relaxed">
              Scarica l’APK dall’ultima GitHub Release compilata, verifica il formato binario e calcola l’impronta crittografica <span className="font-mono text-[#CBD5E1]">SHA-256</span>. Nessun utente riceve nulla finché non confermi nella Fase B.
            </p>

            <div>
              <label
                htmlFor="manager-changelog-input"
                className="block text-[11px] font-medium text-[#CBD5E1] mb-1"
              >
                Note di rilascio (Changelog visibile agli utenti)
              </label>
              <textarea
                id="manager-changelog-input"
                rows={3}
                value={changelogDraft}
                onChange={(e) => setChangelogDraft(e.target.value)}
                placeholder="Descrivi le novità di questa versione (es. migliorata dettatura e stabilità su Android)..."
                className="w-full rounded-xl border border-white/12 bg-[#121826] px-3 py-2 text-xs text-[#EDF1FA] placeholder:text-[#64748B] focus:border-[#4F6DF5] focus:outline-none"
              />
            </div>

            {candidate && (
              <div className="rounded-xl border border-white/8 bg-[#121826] p-3 space-y-1 text-[11px]">
                <p className="font-semibold text-[#EDF1FA]">
                  Candidata: v{candidate.versionName} (build {candidate.versionCode}) ·{' '}
                  {formatCloudBytes(candidate.sizeBytes)}
                </p>
                <p className="font-mono text-[#9BAAC4] truncate">{candidate.assetName}</p>
                <p className="font-mono text-[10px] text-emerald-300/90 break-all">
                  SHA-256: {candidate.sha256}
                </p>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={preparing}
            onClick={() => void handlePrepareCandidate()}
            className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#4F6DF5] px-4 py-2 text-xs font-semibold text-white hover:bg-[#5F7BFF] transition-colors cursor-pointer disabled:opacity-60"
          >
            {preparing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Verifica APK e calcolo SHA-256...</span>
              </>
            ) : (
              <>
                <Rocket className="h-4 w-4" />
                <span>Prepara e verifica build candidata</span>
              </>
            )}
          </button>
        </div>

        {/* PHASE B: Explicit Manager Approval */}
        <div className="rounded-xl border border-white/10 bg-[#0E1420] p-4 space-y-3.5 flex flex-col justify-between">
          <div className="space-y-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
              FASE B · Approvazione Manager
            </span>

            {approved ? (
              <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-3.5 space-y-1.5 text-xs">
                <p className="font-semibold text-emerald-200">
                  Ultima release approvata attiva per gli utenti:
                </p>
                <p className="font-mono text-emerald-100">
                  v{approved.versionName} (build {approved.versionCode})
                  {approved.sizeBytes ? ` · ${formatCloudBytes(approved.sizeBytes)}` : ''}
                </p>
                <p className="text-[11px] text-emerald-200/80">
                  Approvata il {new Date(approved.approvedAt || approved.publishedAt).toLocaleString('it-IT')}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-white/8 bg-[#121826] p-3.5 text-xs text-[#9BAAC4]">
                Nessuna release è ancora stata approvata per i dispositivi utente.
              </div>
            )}

            <p className="text-xs text-[#9BAAC4] leading-relaxed">
              Quando premi il pulsante qui sotto, apparirà una finestra di riepilogo con versione, modifiche e hash verificato. Solo dopo la tua conferma tutti i dispositivi vedranno il pulsante verde <strong>AGGIORNAMENTO</strong>.
            </p>
          </div>

          <button
            type="button"
            disabled={!candidate || preparing || publishing}
            onClick={() => setConfirmDialogOpen(true)}
            className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold tracking-wide text-white hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <Send className="h-4 w-4" />
            <span>INVIA AGGIORNAMENTO AGLI UTENTI</span>
          </button>
        </div>
      </div>

      {/* Explicit Confirmation Dialog */}
      {confirmDialogOpen && candidate &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-publish-title"
          >
            <div className="w-full max-w-md rounded-2xl border border-white/15 bg-[#121826] p-5 text-[#EDF1FA] shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 id="confirm-publish-title" className="text-base font-semibold">
                    Conferma invio aggiornamento agli utenti
                  </h3>
                  <p className="mt-0.5 text-xs text-[#9BAAC4]">
                    Verifica i dettagli prima di autorizzare la distribuzione.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmDialogOpen(false)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#161E31] text-[#CBD5E1] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#0E1420] p-4 space-y-2.5 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-[#9BAAC4]">Versione:</span>
                  <span className="font-mono font-semibold text-[#EDF1FA]">
                    v{candidate.versionName} (build {candidate.versionCode})
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#9BAAC4]">Stato compilazione:</span>
                  <span className="font-semibold text-emerald-300">
                    Verificata ({candidate.workflowConclusion || 'success'})
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#9BAAC4]">Dimensione APK:</span>
                  <span className="font-mono text-[#CBD5E1]">
                    {formatCloudBytes(candidate.sizeBytes)}
                  </span>
                </div>
                <div className="border-t border-white/8 pt-2">
                  <span className="block text-[#9BAAC4] mb-1">Modifiche comunicate agli utenti:</span>
                  <p className="whitespace-pre-wrap text-[#EDF1FA] leading-relaxed">
                    {changelogDraft.trim() || candidate.changelog}
                  </p>
                </div>
                <div className="border-t border-white/8 pt-2">
                  <span className="block text-[11px] text-[#9BAAC4] mb-1">SHA-256 verificato:</span>
                  <p className="break-all font-mono text-[10px] text-emerald-300">
                    {candidate.sha256}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={publishing}
                  onClick={() => setConfirmDialogOpen(false)}
                  className="min-h-[40px] rounded-xl border border-white/12 bg-[#161E31] px-4 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#1E2942] cursor-pointer"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  disabled={publishing}
                  onClick={() => void handleConfirmPublishToUsers()}
                  className="min-h-[40px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60 cursor-pointer"
                >
                  {publishing ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Invio in corso...</span>
                    </>
                  ) : (
                    <>
                      <Send className="h-3.5 w-3.5" />
                      <span>Conferma e invia ora</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </section>
  );
};
