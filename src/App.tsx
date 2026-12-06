import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDownCircle,
  Brain,
  CheckCircle2,
  Code2,
  FolderKanban,
  Image as ImageIcon,
  Layers,
  Loader2,
  LogOut,
  MailCheck,
  MessageSquare,
  Mic,
  PanelLeftOpen,
  PanelRightOpen,
  RefreshCw,
} from 'lucide-react';
import { useNovaBrain } from './hooks/useNovaBrain';
import { useFirebaseSync } from './hooks/useFirebaseSync';
import { usePrivateVault } from './hooks/usePrivateVault';
import { usePWAInstall } from './hooks/usePWAInstall';
import { useTechnicalKnowledge } from './hooks/useTechnicalKnowledge';
import { useAppBuilder } from './hooks/useAppBuilder';
import { useUniversalMemory } from './hooks/useUniversalMemory';
import { useAppUpdates } from './hooks/useAppUpdates';
import type { NovaPage } from './types/nova';
import { OfflineIndicator, PWAInstallButton } from './components/PWAControls';
import { HomeView } from './components/HomeView';
import { ChatView } from './components/ChatView';
import { AppBuilderView } from './components/AppBuilderView';
import { CodeLabView } from './components/CodeLabView';
import { PhotoLabView } from './components/PhotoLabView';
import { ProjectsView } from './components/ProjectsView';
import { MemoryView } from './components/MemoryView';
import { NovaSourceControl } from './components/NovaSourceModal';
import { GlobalSearchControl } from './components/GlobalSearchModal';
import { ChatHistoryDrawer, ProjectsDrawer } from './components/WorkspaceDrawers';
import { NovaLoginScreen } from './components/NovaLoginScreen';
import { UpdateCenterModal } from './components/UpdateCenterModal';

const NAV_ITEMS: Array<{ id: Exclude<NovaPage, 'home'>; label: string; icon: React.ReactNode }> = [
  { id: 'chat', label: 'Chat', icon: <MessageSquare className="h-5 w-5" /> },
  { id: 'app_builder', label: 'Crea App', icon: <Layers className="h-5 w-5" /> },
  { id: 'code', label: 'Codice', icon: <Code2 className="h-5 w-5" /> },
  { id: 'photo', label: 'Foto', icon: <ImageIcon className="h-5 w-5" /> },
  { id: 'projects', label: 'Progetti', icon: <FolderKanban className="h-5 w-5" /> },
  { id: 'memory', label: 'Memoria', icon: <Brain className="h-5 w-5" /> },
];

export default function App() {
  const {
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
  } = useNovaBrain();

  const cloudSync = useFirebaseSync(brain, replaceBrain);
  const appUpdates = useAppUpdates(cloudSync.user);
  const privateVault = usePrivateVault(brain, replaceBrain);
  const technicalKnowledge = useTechnicalKnowledge();
  const universalMemory = useUniversalMemory({
    sessions: brain.chatSessions || [],
    conversations: brain.conversations,
    projects: brain.projects,
  });
  const appBuilder = useAppBuilder({
    identity: brain.identity,
    knowledgeEntries: technicalKnowledge.entries,
    onFindUniversalChatContext: (query) => universalMemory.searchChats(query, { limit: 4 }),
    onRecordVerifiedProcedure: technicalKnowledge.recordVerifiedProcedure,
    onRecordVerifiedErrorFix: technicalKnowledge.recordVerifiedErrorFix,
  });

  const { isInstalled } = usePWAInstall();
  const [page, setPage] = useState<NovaPage>('home');
  const [chatMode, setChatMode] = useState<'text' | 'live'>('text');
  const [memoryFilterHint, setMemoryFilterHint] = useState<string>('');
  const [leftHistoryOpen, setLeftHistoryOpen] = useState(false);
  const [rightProjectsOpen, setRightProjectsOpen] = useState(false);
  const [focusMessageId, setFocusMessageId] = useState<string | null>(null);
  const [draftChatPrompt, setDraftChatPrompt] = useState<string | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);

  const isManager = cloudSync.userRole === 'MANAGER';

  const navigateTo = (target: NovaPage, mode: 'text' | 'live' = 'text') => {
    setChatMode(mode);
    if (target !== 'memory') setMemoryFilterHint('');
    if (target !== 'chat') setFocusMessageId(null);
    setPage(target);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  useEffect(() => {
    const handleNavigateToInstall = () => {
      setMemoryFilterHint('');
      setFocusMessageId(null);
      setPage('home');
      window.setTimeout(() => {
        const el = document.getElementById('installa-nova');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 90);
    };
    window.addEventListener('nova-navigate-install', handleNavigateToInstall);
    return () => window.removeEventListener('nova-navigate-install', handleNavigateToInstall);
  }, []);

  const handleNavigateFromSearch = (
    target: NovaPage,
    filterHint?: string,
    extra?: { chatId?: string; focusMessageId?: string }
  ) => {
    setMemoryFilterHint(filterHint || '');
    setChatMode('text');
    if (target === 'chat' && extra?.chatId) {
      selectChat(extra.chatId);
      setFocusMessageId(extra.focusMessageId || null);
    } else {
      setFocusMessageId(null);
    }
    setPage(target);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (!cloudSync.authReady) {
    return (
      <div className="min-h-screen bg-[#0B0F19] text-[#EDF1FA] flex flex-col items-center justify-center gap-3 p-6">
        <Loader2 className="h-7 w-7 animate-spin text-[#6382FF]" />
        <p className="text-sm text-[#9BAAC4]">Verifica sessione NOVA in corso...</p>
      </div>
    );
  }

  if (!cloudSync.user) {
    return (
      <NovaLoginScreen
        keepConnected={cloudSync.keepConnected}
        onChangeKeepConnected={cloudSync.setKeepConnected}
        isLoading={cloudSync.roleLoading}
        errorMessage={cloudSync.cloudError}
        infoMessage={cloudSync.authNotice}
        onSignInWithGoogle={cloudSync.signInWithGoogle}
        onSignInWithEmail={cloudSync.signInWithEmail}
        onRegisterWithEmail={cloudSync.registerWithEmail}
        onSendPasswordReset={cloudSync.sendPasswordReset}
      />
    );
  }

  if (!cloudSync.emailVerified) {
    return (
      <div className="min-h-screen bg-[#0B0F19] text-[#EDF1FA] flex flex-col justify-center px-4 py-8 sm:px-6">
        <div className="mx-auto w-full max-w-md rounded-2xl border border-white/10 bg-[#121826] p-6 sm:p-7 space-y-5">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300">
              <MailCheck className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-base font-semibold text-[#EDF1FA]">
                Verifica la tua email per attivare l’Account Prova
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-[#9BAAC4]">
                Abbiamo inviato un link di conferma a{' '}
                <strong className="text-[#EDF1FA]">{cloudSync.user.email}</strong>. Apri il link nella tua posta (controlla anche Spam) e poi premi il pulsante qui sotto per entrare in NOVA.
              </p>
            </div>
          </div>

          {cloudSync.authNotice && (
            <div className="flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-100">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <span>{cloudSync.authNotice}</span>
            </div>
          )}

          {cloudSync.cloudError && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-100">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{cloudSync.cloudError}</span>
            </div>
          )}

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => void cloudSync.reloadUserSession()}
              className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 transition-colors cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Ho verificato l’email · Entra in NOVA</span>
            </button>

            <button
              type="button"
              onClick={() => void cloudSync.resendVerificationEmail()}
              className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 rounded-xl border border-white/12 bg-[#161E31] px-4 py-2 text-xs font-medium text-[#CBD5E1] hover:bg-[#1E2942] transition-colors cursor-pointer"
            >
              <span>Invia di nuovo il link di verifica</span>
            </button>

            <button
              type="button"
              onClick={() => void cloudSync.signOutUser()}
              className="w-full min-h-[40px] inline-flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-transparent px-4 py-2 text-xs text-[#9BAAC4] hover:text-white transition-colors cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Esci e cambia account</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B0F19] text-[#EDF1FA] flex flex-col">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 h-14 md:h-16 border-b border-white/8 bg-[#0B0F19]/90 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-2 sm:gap-5 px-3 sm:px-6">
          {/* Zone 1: NOVA Wordmark + Manager-only Source Code Button */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigateTo('home')}
              className="font-display text-lg font-bold tracking-wider text-[#EDF1FA] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {brain.identity.name || 'NOVA'}
            </button>
            {isManager && (
              <NovaSourceControl
                brain={brain}
                cloudAccountEmail={cloudSync.user?.email || null}
                cloudAccountUid={cloudSync.user?.uid || null}
                cloudSyncStatus={cloudSync.syncStatus}
                lastCloudSyncedAt={cloudSync.lastSyncedAt}
              />
            )}
          </div>

          {/* Zone 2: concise single-line nav links (Desktop) */}
          <nav className="hidden md:flex items-center gap-4 lg:gap-6" aria-label="Navigazione principale">
            {NAV_ITEMS.map((item) => {
              const active = page === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.id)}
                  className={`relative py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'text-white' : 'text-[#9BAAC4] hover:text-[#EDF1FA]'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute inset-x-0 -bottom-[17px] h-0.5 bg-[#4F6DF5]" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: AGGIORNAMENTO + Search + Primary Action + Logout */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setUpdateModalOpen(true);
                void appUpdates.checkForUpdates();
              }}
              title={
                appUpdates.updateAvailable || appUpdates.webUpdateReady
                  ? 'È disponibile un nuovo aggiornamento di Nova'
                  : 'Controlla stato aggiornamenti NOVA'
              }
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 sm:px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                appUpdates.updateAvailable || appUpdates.webUpdateReady
                  ? 'border-emerald-400/70 bg-emerald-600 text-white hover:bg-emerald-500'
                  : 'border-white/12 bg-[#121826] text-[#CBD5E1] hover:border-white/25 hover:text-white'
              }`}
            >
              <ArrowDownCircle className="h-3.5 w-3.5 shrink-0" />
              <span>AGGIORNAMENTO</span>
            </button>

            <GlobalSearchControl
              brain={brain}
              onNavigateFromSearch={handleNavigateFromSearch}
            />

            {!isInstalled ? (
              <PWAInstallButton compact isManager={isManager} />
            ) : (
              <button
                type="button"
                onClick={() => navigateTo('chat', 'live')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#4F6DF5] px-3 text-xs sm:text-sm font-medium text-white hover:bg-[#5F7BFF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Mic className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Voce Live</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void cloudSync.signOutUser()}
              title={`Disconnetti (${cloudSync.user?.email || 'Account'}) · Ruolo: ${
                isManager ? 'MANAGER' : 'UTENTE'
              }`}
              aria-label="Disconnetti account"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/12 bg-[#121826] text-[#9BAAC4] hover:border-white/25 hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 sm:px-6 py-4 sm:py-6 pb-24 md:pb-12">
        {appUpdates.updateAvailable && appUpdates.approvedRelease && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/45 bg-emerald-950/35 px-4 py-3 text-xs text-emerald-100">
            <div className="flex items-center gap-2 font-medium">
              <ArrowDownCircle className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>
                È disponibile un nuovo aggiornamento di Nova (v{appUpdates.approvedRelease.versionName})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setUpdateModalOpen(true)}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors cursor-pointer whitespace-nowrap"
            >
              Apri aggiornamento
            </button>
          </div>
        )}

        {appUpdates.postUpdateMessage && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-950/25 px-4 py-2.5 text-xs text-emerald-100">
            <span>{appUpdates.postUpdateMessage}</span>
            <button
              type="button"
              onClick={appUpdates.dismissPostUpdateMessage}
              className="font-semibold text-emerald-300 hover:underline cursor-pointer shrink-0"
            >
              Chiudi
            </button>
          </div>
        )}

        {/* Quick Left (Chat History) & Right (Projects) Drawer Bar */}
        <div className="mb-5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setLeftHistoryOpen(true)}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/12 bg-[#121826] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#4F6DF5]/60 hover:bg-[#182135] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            <PanelLeftOpen className="h-4 w-4 text-[#8CA4FF]" />
            <span>Cronologia</span>
            <span className="text-[#7D8DA8] tabular-nums">({brain.chatSessions?.length || 1})</span>
          </button>

          <button
            type="button"
            onClick={() => setRightProjectsOpen(true)}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/12 bg-[#121826] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#4F6DF5]/60 hover:bg-[#182135] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>Progetti</span>
            <span className="text-[#7D8DA8] tabular-nums">({brain.projects.length})</span>
            <PanelRightOpen className="h-4 w-4 text-[#8CA4FF]" />
          </button>
        </div>

        {page === 'home' && (
          <HomeView
            brain={brain}
            cloudAccountEmail={cloudSync.user?.email || null}
            cloudAccountUid={cloudSync.user?.uid || null}
            isManager={isManager}
            onApprovedReleasePublished={appUpdates.checkForUpdates}
            appProjectsCount={appBuilder.projects.length}
            technicalEntriesCount={technicalKnowledge.entries.length}
            onNavigate={(p) => navigateTo(p)}
            onOpenVoice={() => navigateTo('chat', 'live')}
          />
        )}

        {page === 'chat' && (
          <ChatView
            brain={brain}
            initialMode={chatMode}
            focusMessageId={focusMessageId}
            draftPrompt={draftChatPrompt}
            onConsumeDraftPrompt={() => setDraftChatPrompt(null)}
            onNewChat={() => {
              setFocusMessageId(null);
              createNewChat();
            }}
            onTogglePinChat={togglePinChat}
            onAppendMessage={appendMessage}
            onUpdateMessage={updateMessageById}
            onClearConversations={clearActiveChatMessages}
            onSaveMemory={addMemory}
            onCacheEmbeddings={cacheMemoryEmbeddings}
            localPreferences={privateVault.localPreferences}
            onUpdateLocalPreferences={privateVault.updateLocalPreferences}
            onGetCrossChatMemories={(query, chatId) =>
              universalMemory.getCrossChatMemoriesForRequest(query, chatId, 5)
            }
            onFindUniversalChatHits={(query, chatId) =>
              universalMemory.searchChats(query, { excludeChatId: chatId, limit: 3 })
            }
            onLaunchAppBuilder={(handoff) => {
              void appBuilder.handleHandoffFromBrain(handoff);
              navigateTo('app_builder');
            }}
          />
        )}

        {page === 'app_builder' && (
          <AppBuilderView
            isManager={isManager}
            loaded={appBuilder.loaded}
            projects={appBuilder.projects}
            activeProject={appBuilder.activeProject}
            selectedFilePath={appBuilder.selectedFilePath}
            onSelectFile={appBuilder.setSelectedFilePath}
            pipelineSteps={appBuilder.pipelineSteps}
            isBuilding={appBuilder.isBuilding}
            builderError={appBuilder.builderError}
            sandboxHtml={appBuilder.sandboxHtml}
            previewActive={appBuilder.previewActive}
            previewNonce={appBuilder.previewNonce}
            consoleLogs={appBuilder.consoleLogs}
            runtimeErrors={appBuilder.runtimeErrors}
            previewReadyDomBytes={appBuilder.previewReadyDomBytes}
            lastHighlightedKnowledgeIds={appBuilder.lastHighlightedKnowledgeIds}
            knowledgeEntries={technicalKnowledge.entries}
            knowledgeLoaded={technicalKnowledge.loaded}
            onAddKnowledgeEntry={technicalKnowledge.addKnowledgeEntry}
            onUpdateKnowledgeEntry={technicalKnowledge.updateKnowledgeEntry}
            onDeleteKnowledgeEntry={technicalKnowledge.deleteKnowledgeEntry}
            onCreateProject={appBuilder.createProject}
            onSelectProject={appBuilder.selectProject}
            onDeleteProject={appBuilder.deleteProject}
            onUpdateFile={appBuilder.updateProjectFile}
            onCreateFile={appBuilder.createProjectFile}
            onRenameFile={appBuilder.renameProjectFile}
            onDeleteFile={appBuilder.deleteProjectFile}
            onSearchInProject={appBuilder.searchInActiveProject}
            onRunWorkspaceTool={appBuilder.runWorkspaceTool}
            onCompileAndRun={appBuilder.compileAndRunPreview}
            onStartPreview={appBuilder.startPreview}
            onStopPreview={appBuilder.stopPreview}
            onSaveVersion={appBuilder.saveManualVersion}
            onRestoreVersion={appBuilder.restoreVersion}
            onApplyOfflineTemplate={appBuilder.applyOfflineVerifiedTemplate}
            onSendPrompt={(prompt) => appBuilder.sendBuilderPrompt(prompt)}
            onExportZip={appBuilder.exportZip}
            onSetViewport={appBuilder.setPreviewViewport}
            onRerunPreview={appBuilder.rerunPreview}
            onAskCentralBrain={(prompt) => {
              createNewChat(`Consulenza app: ${appBuilder.activeProject.meta.name}`);
              setFocusMessageId(null);
              setDraftChatPrompt(prompt);
              setChatMode('text');
              setPage('chat');
            }}
          />
        )}

        {page === 'code' && (
          <CodeLabView
            brain={brain}
            isManager={isManager}
            onUpdateCodeState={setCodeState}
            onPushSnapshot={pushCodeSnapshot}
            onSavePrivateFile={privateVault.saveUserFile}
          />
        )}

        {page === 'photo' && (
          <PhotoLabView
            brain={brain}
            onSavePhotoRequest={setPhotoRequest}
            onSavePrivateFile={privateVault.saveUserFile}
          />
        )}

        {page === 'projects' && (
          <ProjectsView
            brain={brain}
            onAddProject={addProject}
            onDeleteProject={deleteProject}
            onAddTask={addTask}
            onToggleTask={toggleTask}
            onDeleteTask={deleteTask}
          />
        )}

        {page === 'memory' && (
          <MemoryView
            isManager={isManager}
            brain={brain}
            initialSearchQuery={memoryFilterHint}
            cloudSync={{
              user: cloudSync.user,
              authReady: cloudSync.authReady,
              syncStatus: cloudSync.syncStatus,
              lastSyncedAt: cloudSync.lastSyncedAt,
              cloudError: cloudSync.cloudError,
              onSignIn: cloudSync.signInWithGoogle,
              onSignOut: cloudSync.signOutUser,
              onSyncNow: cloudSync.syncNow,
              onPullFromCloud: cloudSync.pullFromCloud,
            }}
            privateVault={{
              vaultStatus: {
                ...privateVault.vaultStatus,
                storageWarning,
              },
              localPreferences: privateVault.localPreferences,
              workNotes: privateVault.workNotes,
              savedFiles: privateVault.savedFiles,
              syncSettings: privateVault.syncSettings,
              onAddWorkNote: privateVault.addWorkNote,
              onDeleteWorkNote: privateVault.deleteWorkNote,
              onSaveUserFile: privateVault.saveUserFile,
              onDeleteUserFile: privateVault.deleteUserFile,
              onExportUserFile: privateVault.exportUserFile,
              onExportPreMigrationBackup: privateVault.exportPreMigrationBackup,
              onRestorePreMigrationBackup: privateVault.validateAndRestorePreMigrationBackup,
            }}
            onUpdateIdentity={updateIdentity}
            onAddMemory={addMemory}
            onDeleteMemory={deleteMemory}
            onExportJson={exportJson}
            onImportJson={validateAndImportJson}
            technicalKnowledge={{
              entries: technicalKnowledge.entries,
              loaded: technicalKnowledge.loaded,
              onAddEntry: technicalKnowledge.addKnowledgeEntry,
              onUpdateEntry: technicalKnowledge.updateKnowledgeEntry,
              onDeleteEntry: technicalKnowledge.deleteKnowledgeEntry,
              onResetBaseline: technicalKnowledge.resetToVerifiedBaseline,
            }}
            universalMemory={{
              loaded: universalMemory.loaded,
              entries: universalMemory.entries,
              excludedChatIds: universalMemory.excludedChatIds,
              derivedNotes: universalMemory.derivedNotes,
              onSearchChats: universalMemory.searchChats,
              onGetProjectTimeline: universalMemory.getProjectTimeline,
              onToggleChatExclusion: universalMemory.toggleChatExclusion,
              onUpdateDerivedNote: universalMemory.updateDerivedNote,
              onMarkNotePromoted: universalMemory.markDerivedNotePromoted,
              onDeleteDerivedNote: universalMemory.deleteDerivedNote,
            }}
            onJumpToChat={(chatId) => {
              selectChat(chatId);
              setFocusMessageId(null);
              setChatMode('text');
              setPage('chat');
            }}
          />
        )}
      </main>

      {/* Mobile Bottom Tab Bar (Thumb Zone) */}
      <nav
        className="fixed bottom-0 left-0 right-0 z-40 grid grid-cols-6 border-t border-white/10 bg-[#0B0F19]/95 backdrop-blur-md pb-safe md:hidden"
        aria-label="Menu mobile"
      >
        {NAV_ITEMS.map((item) => {
          const active = page === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigateTo(item.id)}
              className={`flex min-h-[56px] flex-col items-center justify-center gap-1 px-1 py-1.5 transition-colors cursor-pointer ${
                active ? 'text-[#8CA4FF]' : 'text-[#9BAAC4]'
              }`}
            >
              {item.icon}
              <span className="text-[11px] font-medium leading-none">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <ChatHistoryDrawer
        isOpen={leftHistoryOpen}
        onClose={() => setLeftHistoryOpen(false)}
        brain={brain}
        excludedChatIds={universalMemory.excludedChatIds}
        onToggleExcludeChat={(chatId) => void universalMemory.toggleChatExclusion(chatId)}
        onNewChat={() => {
          createNewChat();
          setFocusMessageId(null);
          setChatMode('text');
          setPage('chat');
        }}
        onSelectChat={(chatId, msgId) => {
          selectChat(chatId);
          setFocusMessageId(msgId || null);
          setChatMode('text');
          setPage('chat');
        }}
        onTogglePinChat={togglePinChat}
        onDeleteChat={deleteChatSession}
        onClearUnpinnedChats={clearConversations}
      />

      <ProjectsDrawer
        isOpen={rightProjectsOpen}
        onClose={() => setRightProjectsOpen(false)}
        brain={brain}
        onAddProject={addProject}
        onDeleteProject={deleteProject}
        onToggleTask={toggleTask}
        onOpenProjectsPage={() => navigateTo('projects')}
        onAskNovaAboutProject={(projectName, description) => {
          createNewChat(`Progetto: ${projectName}`);
          setFocusMessageId(null);
          setDraftChatPrompt(
            description
              ? `Parliamo del mio progetto "${projectName}" (${description}). Quali sono i prossimi passi migliori?`
              : `Aiutami ad organizzare i prossimi passi per il progetto "${projectName}".`
          );
          setChatMode('text');
          setPage('chat');
        }}
      />

      <UpdateCenterModal
        isOpen={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        installedVersion={appUpdates.installedVersion}
        approvedRelease={appUpdates.approvedRelease}
        updateAvailable={appUpdates.updateAvailable}
        isChecking={appUpdates.isChecking}
        installStatus={appUpdates.installStatus}
        downloadProgress={appUpdates.downloadProgress}
        installError={appUpdates.installError}
        postUpdateMessage={appUpdates.postUpdateMessage}
        onDismissPostUpdate={appUpdates.dismissPostUpdateMessage}
        onCheckNow={appUpdates.checkForUpdates}
        onStartUpdate={appUpdates.startInAppUpdate}
        onApplyWebUpdate={appUpdates.applyWebUpdate}
        onOpenUnknownSourcesSettings={appUpdates.openUnknownSourcesSettings}
        onResetState={appUpdates.resetInstallState}
        lastCheckedAt={appUpdates.lastCheckedAt}
        webUpdateReady={appUpdates.webUpdateReady}
        isApplyingWebUpdate={appUpdates.isApplyingWebUpdate}
        isManager={isManager}
        onOpenManagerUpdates={() => {
          setUpdateModalOpen(false);
          navigateTo('home');
          window.setTimeout(() => {
            const installEl = document.getElementById('installa-nova');
            const targetEl = installEl?.previousElementSibling || installEl;
            if (targetEl) {
              targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          }, 90);
        }}
      />

      <OfflineIndicator />
    </div>
  );
}
