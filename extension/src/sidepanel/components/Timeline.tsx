import { useEffect, useRef, useState, type ReactNode } from 'react';
import brandIcon from '../../../icons/icon-48.png';
import { selectActiveSession, useInspector } from '../../app/store';
import { formatClock, formatDuration, formatPhase, truncate } from '../../core/format';
import { derivePhase, describeTool, toolIconKind } from '../../core/progress';
import { providerErrorHint } from '../../core/timeline';
import type {
  AssistantBlock,
  AssistantItem,
  PermissionRequest,
  ProcessPhase,
  SidebarSession,
  SystemItem,
  TimelineItem,
  ToolStatus,
  UserItem,
} from '../../core/types';
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CrosshairIcon,
  FilePenIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  InfoIcon,
  LayersIcon,
  RotateIcon,
  SearchIcon,
  ShieldIcon,
  SparkleIcon,
  StopIcon,
  TerminalIcon,
  WrenchIcon,
  XIcon,
} from './Icons';
import { Markdown } from './Markdown';

/* ------------------------------- Timeline ------------------------------ */

export function Timeline() {
  const session = useInspector(selectActiveSession);
  const timeline = useInspector((s) => s.timeline);
  const timelineLoading = useInspector((s) => s.timelineLoading);
  const timelineLoadedFor = useInspector((s) => s.timelineLoadedFor);
  const pendingForms = useInspector((s) => s.pendingForms);
  const settings = useInspector((s) => s.settings);
  const project = useInspector((s) => s.project);
  const setSettingsOpen = useInspector((s) => s.setSettingsOpen);
  const setComposerDraft = useInspector((s) => s.setComposerDraft);
  const acceptHandoff = useInspector((s) => s.acceptHandoff);
  const retryUserItem = useInspector((s) => s.retryUserItem);
  const newSession = useInspector((s) => s.newSession);
  const detectProject = useInspector((s) => s.detectProject);
  const projectLoading = useInspector((s) => s.projectLoading);

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  const scrollToBottom = (smooth: boolean) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  useEffect(() => {
    stickRef.current = true;
    setAtBottom(true);
    const raf = requestAnimationFrame(() => scrollToBottom(false));
    return () => cancelAnimationFrame(raf);
  }, [session?.id]);

  useEffect(() => {
    if (stickRef.current) {
      const raf = requestAnimationFrame(() => scrollToBottom(false));
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [timeline, session?.id]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stickRef.current = near;
    setAtBottom((prev) => (prev === near ? prev : near));
  };

  const loading = Boolean(session && timeline.length === 0 && (timelineLoading || timelineLoadedFor !== session.id));
  const configured = Boolean(settings.token.trim());

  let content: ReactNode;
  if (!session) {
    content = (
      <NoSessionState
        configured={configured}
        project={project}
        projectLoading={projectLoading}
        onOpenSettings={() => setSettingsOpen(true)}
        onNewSession={() => void newSession()}
        onDetectProject={() => void detectProject({ force: true })}
      />
    );
  } else if (loading) {
    content = <TimelineSkeleton />;
  } else {
    const lastItem = timeline[timeline.length - 1];
    const waitingForAssistant =
      session.status === 'running' &&
      pendingForms.length === 0 &&
      (!lastItem || (lastItem.kind === 'user' && lastItem.state !== 'failed'));
    content = (
      <>
        {session.opencodeMissing ? (
          <div className="notice-banner warning" role="status">
            <AlertIcon size={15} />
            <div className="notice-body">
              <strong>Sesi OpenCode tidak ditemukan</strong>
              <p>
                Sesi ini sudah tidak ada di OpenCode, mungkin karena dihapus atau layanannya di-reset. Kamu bisa lanjut
                di sesi baru dengan ringkasan konteks sebelumnya.
              </p>
              <button type="button" className="btn primary small" onClick={() => void acceptHandoff()}>
                Lanjutkan dengan ringkasan
              </button>
            </div>
          </div>
        ) : null}

        {timeline.length === 0 ? (
          <EmptyConversation onPickExample={(text) => setComposerDraft(text)} />
        ) : (
          timeline.map((item) => {
            if (item.kind === 'user') {
              return <UserMessageView key={item.id} item={item} onRetry={() => void retryUserItem(item.id)} />;
            }
            if (item.kind === 'assistant') {
              return <AssistantMessageView key={item.id} item={item} />;
            }
            return <SystemMessageView key={item.id} item={item} />;
          })
        )}

        {waitingForAssistant ? (
          <div className="assistant-pending" role="status" aria-live="polite">
            <span className="pending-orb">
              <SparkleIcon size={13} />
            </span>
            <span>Menyiapkan langkah pertama</span>
            <span className="phase-dots">
              <i />
              <i />
              <i />
            </span>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <div className="timeline-wrap">
      <div className="timeline-scroll" ref={scrollRef} onScroll={onScroll}>
        {content}
      </div>
      {!atBottom && session && timeline.length > 0 ? (
        <button
          type="button"
          className="jump-bottom"
          onClick={() => {
            stickRef.current = true;
            setAtBottom(true);
            scrollToBottom(true);
          }}
        >
          <ChevronDownIcon size={13} /> Pesan terbaru
        </button>
      ) : null}
    </div>
  );
}

/* ----------------------------- Empty states ---------------------------- */

function TimelineSkeleton() {
  return (
    <div className="timeline-skeleton" aria-label="Memuat percakapan">
      <div className="skeleton-line w40" />
      <div className="skeleton-card h64" />
      <div className="skeleton-line w25" />
      <div className="skeleton-line w90" />
      <div className="skeleton-line w75" />
      <div className="skeleton-line w55" />
    </div>
  );
}

function NoSessionState(props: {
  configured: boolean;
  project: unknown;
  projectLoading: boolean;
  onOpenSettings: () => void;
  onNewSession: () => void;
  onDetectProject: () => void;
}) {
  if (!props.configured) {
    return (
      <div className="empty-state onboarding">
        <img src={brandIcon} alt="" width={52} height={52} className="empty-logo" />
        <h1>Siapkan OpenCode di sidebar</h1>
        <p className="empty-lead">
          Cukup disiapkan sekali. Project dideteksi otomatis dari halaman yang sedang dibuka.
        </p>
        <ol className="setup-steps">
          <li>
            <span className="step-num">1</span>
            <div>
              <strong>Jalankan Local Bridge</strong>
              <p>
                Di terminal folder project, jalankan <code>npm run bridge</code> dan biarkan tetap terbuka.
              </p>
            </div>
          </li>
          <li>
            <span className="step-num">2</span>
            <div>
              <strong>Salin URL dan token</strong>
              <p>Tempel keduanya di Pengaturan, lalu simpan. Setelah tersambung, status di atas berubah hijau.</p>
            </div>
          </li>
        </ol>
        <button type="button" className="btn primary" onClick={props.onOpenSettings}>
          Buka Pengaturan
        </button>
      </div>
    );
  }

  if (!props.project && props.projectLoading) {
    return (
      <div className="empty-state">
        <span className="spinner" />
        <p className="empty-lead">Mendeteksi project…</p>
      </div>
    );
  }

  if (!props.project) {
    return (
      <div className="empty-state">
        <img src={brandIcon} alt="" width={44} height={44} className="empty-logo" />
        <h1>Project belum terdeteksi</h1>
        <p className="empty-lead">
          Buka halaman project lokal di tab aktif, lalu deteksi ulang. Kamu juga bisa langsung klik &quot;Pilih
          elemen&quot; di halaman.
        </p>
        <button type="button" className="btn primary" onClick={props.onDetectProject}>
          Deteksi ulang project
        </button>
      </div>
    );
  }

  return (
    <div className="empty-state">
      <img src={brandIcon} alt="" width={44} height={44} className="empty-logo" />
      <h1>Belum ada sesi</h1>
      <p className="empty-lead">Buat sesi untuk mulai mengirim instruksi ke OpenCode.</p>
      <button type="button" className="btn primary" onClick={props.onNewSession}>
        Buat sesi
      </button>
    </div>
  );
}

const EXAMPLE_PROMPTS = [
  'Rapikan spacing card ini tanpa mengubah ukuran font.',
  'Perbaiki kontras teks dan hierarki tombol di bagian ini.',
  'Sesuaikan tampilan elemen ini untuk layar mobile.',
];

function EmptyConversation({ onPickExample }: { onPickExample: (text: string) => void }) {
  const session = useInspector(selectActiveSession);
  const elements = session?.selectedElements ?? [];
  const hasElement = elements.length > 0;
  return (
    <div className="empty-state conversation-empty">
      <img src={brandIcon} alt="" width={44} height={44} className="empty-logo" />
      <h1>{hasElement ? 'Tulis perubahan untuk elemen ini' : 'Mulai dari elemen di halaman'}</h1>
      <p className="empty-lead">
        {hasElement
          ? 'Elemen sudah terpilih. Tulis instruksinya di bawah; selector dan komponen elemen dikirim sekali ke OpenCode.'
          : 'Klik "Pilih elemen" di bawah untuk menandai elemen, lalu jelaskan perubahan yang kamu inginkan.'}
      </p>
      <div className="example-list">
        {EXAMPLE_PROMPTS.map((example) => (
          <button key={example} type="button" className="example-chip" onClick={() => onPickExample(example)}>
            <SparkleIcon size={12} />
            <span>{example}</span>
          </button>
        ))}
      </div>
      <p className="empty-hint">Klik contoh untuk mengisi kolom instruksi.</p>
    </div>
  );
}

/* ---------------------------- Item renderers --------------------------- */

function UserMessageView({ item, onRetry }: { item: UserItem; onRetry: () => void }) {
  const meta = item.meta;
  const hasMeta =
    meta && (meta.elementSelector || meta.attachmentCount || meta.screenshotAttached || meta.extraContext || meta.handoff);
  const elementSelectors = meta?.elementSelectors?.length
    ? meta.elementSelectors
    : meta?.elementSelector
      ? [meta.elementSelector]
      : [];
  return (
    <article className="msg-user">
      <div className="msg-meta">
        <span className="msg-role">Anda</span>
        <span className="msg-time">{formatClock(item.createdAt)}</span>
      </div>
      <div className="msg-user-text">{item.text}</div>

      {hasMeta ? (
        <div className="ctx-chips">
          {elementSelectors.length > 0 ? (
            <span className="ctx-chip" title={elementSelectors.join('\n')}>
              <CrosshairIcon size={10} />{' '}
              {elementSelectors.length > 1
                ? `${elementSelectors.length} elemen · ${truncate(elementSelectors[0]!, 18)}`
                : `Elemen · ${truncate(elementSelectors[0]!, 26)}`}
            </span>
          ) : null}
          {meta?.handoff ? (
            <span className="ctx-chip">
              <LayersIcon size={10} /> Ringkasan sesi sebelumnya
            </span>
          ) : null}
          {meta?.extraContext ? (
            <span className="ctx-chip">
              <FileTextIcon size={10} /> Konteks tambahan
            </span>
          ) : null}
          {meta?.attachmentCount ? (
            <span className="ctx-chip">
              <ImageIcon size={10} /> {meta.attachmentCount} gambar
            </span>
          ) : null}
          {meta?.screenshotAttached ? (
            <span className="ctx-chip">
              <ImageIcon size={10} /> Screenshot
            </span>
          ) : null}
        </div>
      ) : null}

      {item.state === 'sending' ? (
        <div className="msg-foot">
          <span className="spinner tiny" /> Mengirim…
        </div>
      ) : null}

      {item.state === 'failed' ? (
        <div className="msg-fail" role="alert">
          <AlertIcon size={13} />
          <span className="msg-fail-text">{item.error ?? 'Instruksi belum terkirim.'}</span>
          <button type="button" className="btn ghost tiny" onClick={onRetry}>
            <RotateIcon size={12} /> Kirim ulang
          </button>
        </div>
      ) : null}
    </article>
  );
}

type TextBlock = Extract<AssistantBlock, { kind: 'text' }>;
type ToolBlock = Extract<AssistantBlock, { kind: 'tool' }>;

function AssistantMessageView({ item }: { item: AssistantItem }) {
  const setModelSelectorOpen = useInspector((s) => s.setModelSelectorOpen);
  const phase = derivePhase(item);
  const errorHint = providerErrorHint(item.error, item.model);
  const streaming = item.status === 'streaming';
  const duration = item.completedAt !== undefined ? item.completedAt - item.createdAt : undefined;
  const lastBlock = item.blocks[item.blocks.length - 1];
  // Reasoning stays internal: only the reply text and compact tool activity are rendered.
  const hasVisible = item.blocks.some(
    (b) => (b.kind === 'text' && b.text.trim().length > 0) || b.kind === 'tool',
  );
  const visibleBlocks = item.blocks.filter((b) => b.kind !== 'reasoning');

  return (
    <article className="msg-assistant">
      <div className="assistant-head">
        <span className="assistant-avatar">
          <SparkleIcon size={11} />
        </span>
        <span className="msg-role">OpenCode</span>
        {item.model ? (
          <span className="model-tag" title={`${item.model.providerID}/${item.model.id}`}>
            {item.model.providerID}/{item.model.id}
            {item.model.variant ? ` · ${item.model.variant}` : ''}
          </span>
        ) : null}
        <span className="msg-time">{formatClock(item.createdAt)}</span>
      </div>

      {visibleBlocks.length > 0 ? (
        <div className="assistant-blocks">
          {visibleBlocks.map((block) => {
            if (block.kind === 'tool') return <ToolView key={block.key} block={block} />;
            const isLast = lastBlock?.key === block.key;
            return <TextView key={block.key} block={block} caret={streaming && isLast && !block.done} />;
          })}
        </div>
      ) : null}

      {streaming && !hasVisible ? (
        <div className="assistant-thinking" role="status" aria-live="polite">
          <span className="spinner tiny" />
          <span>{formatPhase(phase)}</span>
          <span className="phase-dots">
            <i />
            <i />
            <i />
          </span>
        </div>
      ) : null}

      {item.files && item.files.length > 0 ? (
        <div className="file-chips">
          {item.files.map((file) => (
            <span key={file} className="file-chip" title={file}>
              <FilePenIcon size={11} />
              <span>{file}</span>
            </span>
          ))}
        </div>
      ) : null}

      {streaming && hasVisible ? (
        <div className="assistant-status streaming" role="status" aria-live="polite">
          <span className="spinner tiny" />
          <span>{formatPhase(phase)}</span>
          <span className="phase-dots">
            <i />
            <i />
            <i />
          </span>
        </div>
      ) : null}

      {item.status === 'completed' ? (
        <div className="assistant-status done">
          <CheckIcon size={12} />
          <span>
            Selesai{duration !== undefined && duration > 0 ? ` · ${formatDuration(duration)}` : ''}
          </span>
        </div>
      ) : null}

      {item.status === 'interrupted' ? (
        <div className="assistant-status interrupted">
          <StopIcon size={10} />
          <span>Dihentikan{duration !== undefined && duration > 0 ? ` · ${formatDuration(duration)}` : ''}</span>
        </div>
      ) : null}

      {item.status === 'failed' ? (
        <div className="msg-error" role="alert">
          <AlertIcon size={14} />
          <div className="msg-error-body">
            <strong>Eksekusi gagal</strong>
            <p>{item.error ?? 'Instruksi tidak selesai.'}</p>
            {errorHint ? (
              <>
                <p className="msg-error-hint">{errorHint}</p>
                <button
                  type="button"
                  className="btn ghost tiny msg-error-action"
                  onClick={() => setModelSelectorOpen(true)}
                >
                  Pilih model lain
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  );
}

function TextView({ block, caret }: { block: TextBlock; caret: boolean }) {
  if (!block.text) return null;
  return (
    <div className={`assistant-text ${caret ? 'streaming' : ''}`}>
      <Markdown text={block.text} />
    </div>
  );
}

function toolStatusIndicator(status: ToolStatus) {
  if (status === 'completed') return <CheckIcon size={12} className="tool-ok" />;
  if (status === 'error') return <XIcon size={12} className="tool-err" />;
  return <span className="spinner tiny" />;
}

function safePretty(value: unknown, max = 2400): string {
  let text: string;
  if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  return text.length > max ? `${text.slice(0, max)}\n… (dipotong)` : text;
}

function ToolView({ block }: { block: ToolBlock }) {
  const [expanded, setExpanded] = useState(false);
  const kind = toolIconKind(block.name);
  const Icon =
    kind === 'terminal'
      ? TerminalIcon
      : kind === 'edit'
        ? FilePenIcon
        : kind === 'search'
          ? SearchIcon
          : kind === 'file'
            ? FileTextIcon
            : kind === 'globe'
              ? GlobeIcon
              : WrenchIcon;
  const summary = describeTool(block);
  const inputDisplay = block.input !== undefined ? safePretty(block.input) : (block.inputText ?? '');

  return (
    <div className={`tool-card status-${block.status}`}>
      <button
        type="button"
        className="tool-head"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        title={`${block.name}${summary ? ` · ${summary}` : ''}`}
      >
        <span className={`tool-icon kind-${kind}`}>
          <Icon size={12} />
        </span>
        <span className="tool-name">{block.name}</span>
        <span className="tool-summary">{summary || (block.status === 'streaming' ? 'menyusun input…' : '')}</span>
        <span className="tool-status">{toolStatusIndicator(block.status)}</span>
        {expanded ? (
          <ChevronDownIcon size={12} className="tool-chevron" />
        ) : (
          <ChevronRightIcon size={12} className="tool-chevron" />
        )}
      </button>
      {expanded ? (
        <div className="tool-body">
          {inputDisplay ? (
            <div className="tool-section">
              <span className="tool-label">Input</span>
              <pre className="tool-pre">{inputDisplay}</pre>
            </div>
          ) : null}
          {block.output ? (
            <div className="tool-section">
              <span className="tool-label">Output</span>
              <pre className="tool-pre">{truncate(block.output, 3800)}</pre>
            </div>
          ) : null}
          {block.error ? (
            <div className="tool-section">
              <span className="tool-label error">Error</span>
              <pre className="tool-pre error">{block.error}</pre>
            </div>
          ) : null}
          {!inputDisplay && !block.output && !block.error ? (
            <div className="tool-empty">
              {block.status === 'running' || block.status === 'streaming' ? 'Sedang berjalan…' : 'Tidak ada detail.'}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SystemMessageView({ item }: { item: SystemItem }) {
  const Icon =
    item.tone === 'error' || item.tone === 'warning' ? AlertIcon : item.tone === 'success' ? CheckIcon : InfoIcon;
  return (
    <div className={`msg-system tone-${item.tone}`} role="note">
      <Icon size={13} className="system-icon" />
      <span className="system-text">{item.text}</span>
    </div>
  );
}

/* --------------------------- Diff summary bar -------------------------- */

export function DiffBar() {
  const session = useInspector(selectActiveSession);
  const [open, setOpen] = useState(false);
  const files = session?.diffFiles ?? [];
  if (!files.length) return null;
  const additions = files.reduce((sum, f) => sum + f.additions, 0);
  const deletions = files.reduce((sum, f) => sum + f.deletions, 0);
  return (
    <div className="diff-bar">
      <button type="button" className="diff-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
        <LayersIcon size={12} />
        <span className="diff-title">Perubahan file</span>
        <span className="diff-count">{files.length} file</span>
        <span className="diff-add">+{additions}</span>
        <span className="diff-del">−{deletions}</span>
      </button>
      {open ? (
        <div className="diff-list">
          {files.map((file) => (
            <div key={file.file} className="diff-row" title={file.file}>
              <span className={`diff-status st-${file.status}`}>{file.status}</span>
              <code className="diff-file">{file.file}</code>
              <span className="diff-add">+{file.additions}</span>
              <span className="diff-del">−{file.deletions}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* ---------------------------- Permission UI ---------------------------- */

export function PermissionStack() {
  const permissions = useInspector((s) => s.pendingPermissions);
  const replyPermission = useInspector((s) => s.replyPermission);
  const [busy, setBusy] = useState<string | null>(null);
  if (!permissions.length) return null;

  const reply = async (request: PermissionRequest, decision: 'once' | 'always' | 'reject') => {
    setBusy(request.id);
    try {
      await replyPermission(request.id, decision);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="permission-stack">
      {permissions.map((request) => (
        <div key={request.id} className="permission-card" role="alertdialog" aria-label="Permintaan izin OpenCode">
          <div className="permission-head">
            <span className="permission-icon">
              <ShieldIcon size={14} />
            </span>
            <div className="permission-info">
              <strong>OpenCode meminta izin: {request.action}</strong>
              {request.message ? <p>{request.message}</p> : null}
              {request.resources.length ? (
                <code className="permission-resource" title={request.resources.join('\n')}>
                  {truncate(request.resources.join(', '), 120)}
                </code>
              ) : null}
            </div>
          </div>
          <div className="permission-actions">
            <button
              type="button"
              className="btn primary small"
              disabled={busy === request.id}
              onClick={() => void reply(request, 'once')}
            >
              Izinkan sekali
            </button>
            <button
              type="button"
              className="btn ghost small"
              disabled={busy === request.id}
              onClick={() => void reply(request, 'always')}
            >
              Selalu izinkan
            </button>
            <button
              type="button"
              className="btn ghost small danger-text"
              disabled={busy === request.id}
              onClick={() => void reply(request, 'reject')}
            >
              Tolak
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export type { ProcessPhase, SidebarSession };
