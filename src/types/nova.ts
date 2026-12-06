export type NovaPage = 'home' | 'chat' | 'app_builder' | 'code' | 'photo' | 'projects' | 'memory';

export type CodeLanguage = 'HTML' | 'JavaScript' | 'CSS' | 'Python' | 'JSON';

export type VoiceName = 'Kore' | 'Zephyr' | 'Puck' | 'Charon' | 'Fenrir';

export interface NovaIdentity {
  name: string;
  personality: string;
  voiceName?: VoiceName;
}

export interface NovaMemory {
  id: string;
  text: string;
  date: string;
  category?: string;
  embedding?: number[];
}

export interface RecalledMemory {
  id: string;
  text: string;
  score: number;
  category?: string;
}

export interface NovaProject {
  id?: string;
  name: string;
  description: string;
  status?: 'attivo' | 'in pausa' | 'completato';
  date: string;
}

export interface NovaTask {
  id?: string;
  text: string;
  done: boolean;
  projectId?: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg';
  size: number;
  dataBase64?: string;
  previewUrl?: string;
}

export type ChatModelChoice = 'auto' | 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';

export interface NovaChatSession {
  id: string;
  title: string;
  startedAt: string;
  lastActivityAt: string;
  pinned?: boolean;
}

export interface NovaMessage {
  id?: string;
  chatId?: string;
  role: 'user' | 'assistant';
  text: string;
  date: string;
  recalledMemories?: RecalledMemory[];
  attachments?: ChatAttachment[];
  modelUsed?: string;
  switchNotice?: string;
  isError?: boolean;
  publishedSlot?: {
    slot: string;
    url: string;
    updatedAt?: string;
  };
}

export interface CodeSnapshot {
  id: string;
  code: string;
  filename: string;
  language: CodeLanguage;
  summary: string;
  date: string;
}

export interface PhotoAdjustments {
  brightness: number; // -100..100
  contrast: number;   // -100..100
  saturation: number; // -100..100
  warmth: number;     // -100..100
  tint: number;       // -100..100
  sepia: number;      // 0..100
  grayscale: number;  // 0..100
  vignette: number;   // 0..100
  sharpen: number;    // 0..100
  blur: number;       // 0..20
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  cropRatio: 'original' | '1:1' | '4:3' | '16:9' | '3:4';
  presetName?: string;
  explanation?: string;
}

export interface NovaBrain {
  version: 1;
  identity: NovaIdentity;
  memories: NovaMemory[];
  projects: NovaProject[];
  tasks: NovaTask[];
  chatSessions?: NovaChatSession[];
  activeChatId?: string;
  conversations: NovaMessage[];
  code: string;
  filename: string;
  language: CodeLanguage;
  codeHistory?: CodeSnapshot[];
  photoRequest: string;
  updatedAt: string;
}

export type NovaVaultAccessMode = 'LIMITED';

export interface NovaLocalPreferences {
  preferredModel: ChatModelChoice;
  autoSpeak: boolean;
  autoSwitchOn503: boolean;
  dictationLanguage: string;
  updatedAt: string;
}

export interface NovaLocalWorkNote {
  id: string;
  title: string;
  content: string;
  category: string;
  createdAt: string;
  updatedAt: string;
  cloudSynced: false;
}

export interface NovaSavedFileEntry {
  id: string;
  name: string;
  relativePath: string; // Strictly inside NOVA/files/...
  mimeType: string;
  size: number;
  encoding: 'utf8' | 'base64';
  source: 'code_lab' | 'photo_lab' | 'chat' | 'manual';
  createdAt: string;
  updatedAt: string;
}

export interface NovaSyncSettings {
  accessMode: NovaVaultAccessMode;
  migrationStatus: 'pending_approval' | 'approved' | 'completed';
  syncCoreBrainToFirebase: boolean;
  syncProjectsTasksToFirebase: boolean;
  syncChatHistoryToFirebase: false;
  syncLocalPreferencesToFirebase: false;
  syncLocalWorkNotesToFirebase: false;
  syncPrivateFilesToFirebase: false;
  lastPreMigrationBackupAt?: string;
  updatedAt: string;
}

export interface NovaVaultStatus {
  initialized: boolean;
  driver: 'android_private_data' | 'web_indexeddb' | 'web_localstorage';
  rootFolderName: 'NOVA';
  accessMode: NovaVaultAccessMode;
  totalBytes: number;
  lastSyncedToVaultAt: string | null;
  lastError: string | null;
  storageWarning?: string | null;
  reconciliationSummary?: string | null;
}

export interface NovaBackupVerificationSummary {
  exportedAt: string;
  chatSessionsCount: number;
  messagesCount: number;
  attachmentRefsCount: number;
  workNotesCount: number;
  savedFilesCount: number;
  memoriesCount: number;
  projectsCount: number;
  tasksCount: number;
  codeLength: number;
  hasIdentity: boolean;
  hasLocalPreferences: boolean;
}

export interface NovaVaultExportPackage {
  packageType: 'NOVA_PRIVATE_VAULT_BACKUP';
  packageVersion: 2;
  exportedAt: string;
  accessMode: NovaVaultAccessMode;
  localUserData: {
    chatSessions: NovaChatSession[];
    conversations: NovaMessage[];
    activeChatId?: string;
    localPreferences: NovaLocalPreferences;
    workNotes: NovaLocalWorkNote[];
    savedFiles: Array<NovaSavedFileEntry & { data: string }>;
  };
  coreBrainKnowledge: {
    identity: NovaIdentity;
    memories: NovaMemory[];
    projects: NovaProject[];
    tasks: NovaTask[];
    code: string;
    filename: string;
    language: CodeLanguage;
    codeHistory?: CodeSnapshot[];
    photoRequest: string;
  };
  syncSettings: NovaSyncSettings;
}

