import type {
  FileDiffInfo,
  ModelInfo,
  ModelRef,
  OpenCodeStatus,
  PermissionRequest,
  ProjectContext,
} from '@inspector/protocol';

export const DEFAULT_SESSION_TITLE = 'Sesi baru';

/* ---------------------------- Selection ---------------------------- */

export interface ElementComponent {
  name: string;
  sourceFile?: string;
  line?: number;
}

export interface SelectedElement {
  tag: string;
  id: string | null;
  classes: string[];
  selector: string;
  /** Selectors from the document through nested shadow roots to this element (shadow DOM only). */
  shadowPath?: string[];
  textPreview: string;
  attributes: Record<string, string>;
  rect: { x: number; y: number; width: number; height: number };
  viewport?: { width: number; height: number; dpr: number };
  pageUrl: string;
  pageTitle: string;
  screenshot: string | null;
  component: ElementComponent | null;
  capturedAt: number;
  /** Tab where the element was picked; used to keep the processing highlight on the right page. */
  tabId?: number | null;
}

export interface PendingSelection extends SelectedElement {
  tabId?: number | null;
  receivedAt?: number;
}

/* ----------------------------- Timeline ---------------------------- */

export type ProcessPhase =
  | 'analyzing'
  | 'searching'
  | 'reading'
  | 'generating'
  | 'applying'
  | 'testing'
  | 'done'
  | 'failed'
  | 'interrupted';

export type ToolStatus = 'streaming' | 'running' | 'completed' | 'error';

export type AssistantBlock =
  | {
      kind: 'text';
      key: string;
      text: string;
      done: boolean;
      ordinal?: number;
    }
  | {
      kind: 'reasoning';
      key: string;
      text: string;
      done: boolean;
      ordinal?: number;
    }
  | {
      kind: 'tool';
      key: string;
      toolId: string;
      name: string;
      status: ToolStatus;
      input?: unknown;
      inputText?: string;
      output?: string;
      error?: string;
    };

export interface UserItemMeta {
  elementSelector?: string;
  elementSelectors?: string[];
  screenshotAttached?: boolean;
  attachmentCount?: number;
  extraContext?: boolean;
  handoff?: boolean;
}

/** Image attached in the composer via paste, drag & drop, or the file picker. */
export interface ComposerAttachment {
  id: string;
  name: string;
  mime: string;
  dataUrl: string;
  size: number;
}

export interface UserItem {
  kind: 'user';
  id: string;
  opencodeMessageId?: string;
  text: string;
  createdAt: number;
  state: 'sending' | 'delivered' | 'failed';
  error?: string;
  meta?: UserItemMeta;
}

export interface AssistantItem {
  kind: 'assistant';
  id: string;
  opencodeMessageId: string;
  createdAt: number;
  completedAt?: number;
  status: 'streaming' | 'completed' | 'failed' | 'interrupted';
  model?: ModelRef;
  blocks: AssistantBlock[];
  error?: string;
  files?: string[];
  cost?: number;
}

export type SystemTone = 'info' | 'warning' | 'error' | 'success';

export interface SystemItem {
  kind: 'system';
  id: string;
  local: boolean;
  text: string;
  createdAt: number;
  tone: SystemTone;
}

export type TimelineItem = UserItem | AssistantItem | SystemItem;

/* ----------------------------- Sessions ---------------------------- */

export type SessionRunStatus = 'idle' | 'running' | 'error' | 'interrupted';

export interface DiffSummaryFile {
  file: string;
  additions: number;
  deletions: number;
  status: string;
}

export interface SessionContextSnapshot {
  used: number;
  limit: number | null;
  measured?: number;
  compacted?: boolean;
  fetchedAt: number;
}

export interface ExecutionRecord {
  id: string;
  at: number;
  outcome: 'succeeded' | 'failed' | 'interrupted';
  files?: string[];
  error?: string;
}

export interface SidebarSession {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  directory: string;
  opencodeSessionId: string | null;
  opencodeMissing: boolean;
  selectedElements: SelectedElement[];
  lastSentElementFingerprint: string | null;
  handoffSummary: string | null;
  /** OpenCode primary agent id ("build" or "plan"). */
  agent: string;
  model: ModelRef | null;
  modifiedFiles: string[];
  diffFiles: DiffSummaryFile[];
  executionHistory: ExecutionRecord[];
  lastMessagePreview: string;
  contextUsage?: SessionContextSnapshot;
  status: SessionRunStatus;
  needsResync: boolean;
  createdAt: number;
  updatedAt: number;
}

export type ThemeSetting = 'dark' | 'light' | 'system';

export interface AppSettings {
  bridgeUrl: string;
  token: string;
  theme: ThemeSetting;
}

export interface ModelPreferences {
  lastUsedModel: ModelRef | null;
  projectDefaults: Record<string, ModelRef>;
}

/* ------------------------------ Helpers ---------------------------- */

export interface StoredProjectCache {
  project: ProjectContext;
  cachedAt: number;
}

export interface ModelsState {
  providers: { id: string; name: string; activation?: string }[];
  models: ModelInfo[];
  defaultModel: ModelInfo | null;
  fetchedAt: number | null;
}

export function diffFileToSummary(diff: FileDiffInfo): DiffSummaryFile {
  return { file: diff.file, additions: diff.additions, deletions: diff.deletions, status: diff.status };
}

export type {
  AgentInfo,
  FileDiffInfo,
  ModelInfo,
  ModelRef,
  OpenCodeEventEnvelope,
  OpenCodeStatus,
  PermissionRequest,
  ProjectContext,
} from '@inspector/protocol';
