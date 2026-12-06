import React, { useState } from 'react';
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  Smartphone,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { isNativeAndroid } from '../utils/platform';

export type LoginScreenMode = 'manager' | 'test_user';

interface NovaLoginScreenProps {
  initialMode?: LoginScreenMode;
  keepConnected: boolean;
  onChangeKeepConnected: (value: boolean) => void;
  isLoading?: boolean;
  errorMessage?: string | null;
  infoMessage?: string | null;
  onSignInWithGoogle: (keepConnectedOverride?: boolean) => Promise<void>;
  onSignInWithEmail?: (
    email: string,
    password: string,
    keepConnectedOverride?: boolean
  ) => Promise<void>;
  onRegisterWithEmail?: (
    email: string,
    password: string,
    keepConnectedOverride?: boolean
  ) => Promise<void>;
  onSendPasswordReset?: (email: string) => Promise<void>;
}

export const NovaLoginScreen: React.FC<NovaLoginScreenProps> = ({
  initialMode,
  keepConnected,
  onChangeKeepConnected,
  isLoading = false,
  errorMessage = null,
  infoMessage = null,
  onSignInWithGoogle,
  onSignInWithEmail,
  onRegisterWithEmail,
  onSendPasswordReset,
}) => {
  const nativeAndroid = isNativeAndroid();
  const [mode, setMode] = useState<LoginScreenMode>(
    initialMode || (nativeAndroid ? 'test_user' : 'manager')
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showEmailPanel, setShowEmailPanel] = useState(nativeAndroid);
  const [emailAction, setEmailAction] = useState<'signin' | 'register'>('signin');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const isManagerView = mode === 'manager' && !nativeAndroid;

  const handleGoogleLogin = async () => {
    setLocalError(null);
    setIsSubmitting(true);
    try {
      await onSignInWithGoogle(keepConnected);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const cleanedEmail = emailInput.trim();
    if (!cleanedEmail || !passwordInput) return;

    if (emailAction === 'register') {
      if (passwordInput.length < 6) {
        setLocalError('La password deve avere almeno 6 caratteri.');
        return;
      }
      if (passwordInput !== confirmPasswordInput) {
        setLocalError('Le due password non coincidono.');
        return;
      }
      if (!onRegisterWithEmail) return;
      setIsSubmitting(true);
      try {
        await onRegisterWithEmail(cleanedEmail, passwordInput, keepConnected);
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (!onSignInWithEmail) return;
    setIsSubmitting(true);
    try {
      await onSignInWithEmail(cleanedEmail, passwordInput, keepConnected);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePasswordReset = async () => {
    if (!onSendPasswordReset) return;
    setLocalError(null);
    setIsSubmitting(true);
    try {
      await onSendPasswordReset(emailInput.trim());
    } finally {
      setIsSubmitting(false);
    }
  };

  const busy = isLoading || isSubmitting;
  const displayedError = localError || errorMessage;

  return (
    <div className="min-h-screen bg-[#0B0F19] text-[#EDF1FA] flex flex-col justify-center px-4 py-8 sm:px-6">
      <div className="mx-auto w-full max-w-md space-y-6">
        {/* Brand Header */}
        <div className="text-center space-y-2">
          <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-[#4F6DF5]/35 bg-[#121826] text-[#8CA4FF]">
            <Brain className="h-6 w-6" />
          </div>
          <h1 className="font-display text-2xl font-bold tracking-wider text-[#EDF1FA]">
            NOVA AI
          </h1>
          <p className="text-xs text-[#9BAAC4]">
            {isManagerView
              ? 'Accesso sicuro Manager & Controllo Centrale'
              : 'Accesso Dispositivo Android · Modalità Utente Prova'}
          </p>
        </div>

        {/* Main Login Card */}
        <section className="rounded-2xl border border-white/10 bg-[#121826] p-6 sm:p-7 space-y-5">
          <div className="flex items-start gap-3">
            <span
              className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                isManagerView
                  ? 'bg-[#4F6DF5]/15 text-[#8CA4FF]'
                  : 'bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {isManagerView ? (
                <ShieldCheck className="h-5 w-5" />
              ) : (
                <Smartphone className="h-5 w-5" />
              )}
            </span>
            <div>
              <h2 className="text-base font-semibold text-[#EDF1FA]">
                {isManagerView
                  ? 'Login Account Manager'
                  : 'Login Utente Prova (Android)'}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#9BAAC4]">
                {isManagerView
                  ? 'Accedi con il tuo account Google Manager per sbloccare tutte le funzioni di NOVA, il collegamento GitHub APK, il codice e l’approvazione degli aggiornamenti.'
                  : 'Accedi o crea un account Utente Prova per utilizzare NOVA su Android con funzioni utente complete e modifiche di sistema bloccate.'}
              </p>
            </div>
          </div>

          {/* Role Guarantees Summary */}
          <div className="rounded-xl border border-white/8 bg-[#0E1420] px-3.5 py-3 space-y-2 text-xs text-[#CBD5E1]">
            {isManagerView ? (
              <>
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[#8CA4FF]" />
                  <span>Verifica automatica del ruolo Manager lato server</span>
                </div>
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 shrink-0 text-[#8CA4FF]" />
                  <span>Controllo completo codice, identità, release e aggiornamenti</span>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <UserCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>Account Utente Prova · nessuna modifica a codice o sistema</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>Chat, voce, memoria personale e pulsante AGGIORNAMENTO attivi</span>
                </div>
              </>
            )}
          </div>

          {/* Resta collegato toggle */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0E1420] px-4 py-3">
            <div>
              <p className="text-xs font-semibold text-[#EDF1FA]">Resta collegato</p>
              <p className="mt-0.5 text-[11px] text-[#9BAAC4]">
                {keepConnected
                  ? 'Sessione salvata: resti connesso al riavvio dell’app.'
                  : 'Sessione temporanea: disconnessione alla chiusura.'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={keepConnected}
              aria-label="Resta collegato"
              onClick={() => onChangeKeepConnected(!keepConnected)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                keepConnected
                  ? 'border-[#4F6DF5] bg-[#4F6DF5]'
                  : 'border-white/20 bg-[#182135]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  keepConnected ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {infoMessage && (
            <div className="flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-100">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <span>{infoMessage}</span>
            </div>
          )}

          {displayedError && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-100">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{displayedError}</span>
            </div>
          )}

          {/* Email/Password Test Account Section (Primary on Android APK, toggleable on Web) */}
          {onSignInWithEmail && (nativeAndroid || showEmailPanel) && (
            <div className="rounded-xl border border-emerald-500/30 bg-[#0E1420] p-4 space-y-3">
              <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-[#121826] p-1">
                <button
                  type="button"
                  onClick={() => {
                    setEmailAction('signin');
                    setLocalError(null);
                  }}
                  className={`min-h-[36px] inline-flex items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                    emailAction === 'signin'
                      ? 'bg-emerald-600 text-white'
                      : 'text-[#9BAAC4] hover:text-white'
                  }`}
                >
                  <Mail className="h-3.5 w-3.5" />
                  <span>Accedi Prova</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEmailAction('register');
                    setLocalError(null);
                  }}
                  className={`min-h-[36px] inline-flex items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                    emailAction === 'register'
                      ? 'bg-emerald-600 text-white'
                      : 'text-[#9BAAC4] hover:text-white'
                  }`}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>Crea Account Prova</span>
                </button>
              </div>

              <form onSubmit={(e) => void handleEmailSubmit(e)} className="space-y-2.5">
                <input
                  type="email"
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="Email secondaria di prova (non Manager)"
                  autoComplete="email"
                  className="min-h-[42px] w-full rounded-xl border border-white/12 bg-[#121826] px-3.5 py-2 text-xs text-[#EDF1FA] placeholder:text-[#64748B] focus:border-emerald-500 focus:outline-none"
                />
                <input
                  type="password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder={
                    emailAction === 'register'
                      ? 'Scegli una password (min. 6 caratteri)'
                      : 'Password account di prova'
                  }
                  autoComplete={emailAction === 'register' ? 'new-password' : 'current-password'}
                  className="min-h-[42px] w-full rounded-xl border border-white/12 bg-[#121826] px-3.5 py-2 text-xs text-[#EDF1FA] placeholder:text-[#64748B] focus:border-emerald-500 focus:outline-none"
                />
                {emailAction === 'register' && (
                  <input
                    type="password"
                    required
                    value={confirmPasswordInput}
                    onChange={(e) => setConfirmPasswordInput(e.target.value)}
                    placeholder="Conferma password"
                    autoComplete="new-password"
                    className="min-h-[42px] w-full rounded-xl border border-white/12 bg-[#121826] px-3.5 py-2 text-xs text-[#EDF1FA] placeholder:text-[#64748B] focus:border-emerald-500 focus:outline-none"
                  />
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-emerald-500 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Elaborazione...</span>
                    </>
                  ) : emailAction === 'register' ? (
                    <>
                      <UserPlus className="h-4 w-4" />
                      <span>Crea Account Utente Prova</span>
                    </>
                  ) : (
                    <>
                      <Mail className="h-4 w-4" />
                      <span>Accedi come Utente Prova</span>
                    </>
                  )}
                </button>
              </form>

              {emailAction === 'signin' && onSendPasswordReset && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handlePasswordReset()}
                    className="text-[11px] font-medium text-[#8CA4FF] hover:text-white cursor-pointer"
                  >
                    Password dimenticata?
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Google Sign-In CTA */}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGoogleLogin()}
            className={`w-full min-h-[46px] inline-flex items-center justify-center gap-2.5 rounded-xl px-4 py-3 text-sm font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
              nativeAndroid
                ? 'border border-white/12 bg-[#161E31] text-[#EDF1FA] hover:bg-[#1E2942]'
                : isManagerView
                  ? 'bg-[#4F6DF5] text-white hover:bg-[#5F7BFF]'
                  : 'bg-emerald-600 text-white hover:bg-emerald-500'
            }`}
          >
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Accesso in corso...</span>
              </>
            ) : (
              <>
                <KeyRound className="h-4 w-4" />
                <span>
                  {isManagerView
                    ? 'Accedi come Manager con Google'
                    : 'Accedi con Google (Utente Prova)'}
                </span>
              </>
            )}
          </button>

          {/* Toggle Email panel on Web */}
          {!nativeAndroid && onSignInWithEmail && (
            <div className="pt-1 border-t border-white/8 text-center">
              <button
                type="button"
                onClick={() => setShowEmailPanel((v) => !v)}
                className="text-xs font-medium text-[#8CA4FF] hover:text-white cursor-pointer"
              >
                {showEmailPanel
                  ? 'Nascondi accesso Email e Password'
                  : 'Accedi o crea Account Prova con Email e Password'}
              </button>
            </div>
          )}
        </section>

        {/* Mode Switcher on Web */}
        {!nativeAndroid && (
          <div className="text-center">
            <button
              type="button"
              onClick={() => setMode(mode === 'manager' ? 'test_user' : 'manager')}
              className="text-xs font-medium text-[#9BAAC4] hover:text-[#EDF1FA] underline underline-offset-4 cursor-pointer"
            >
              {mode === 'manager'
                ? 'Passa alla schermata Login Utente Prova (Android)'
                : 'Torna alla schermata Login Manager'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
