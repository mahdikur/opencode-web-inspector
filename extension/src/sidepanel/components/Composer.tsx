import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
} from 'react';
import { effectiveModelFrom, selectActiveSession, useInspector } from '../../app/store';
import { imageFileToAttachment, isImageFile } from '../../core/attachments';
import { formatContextWindow, formatModelLabel, providerName, truncate } from '../../core/format';
import { newId } from '../../core/ids';
import type { ComposerAttachment } from '../../core/types';
import { ChevronDownIcon, CrosshairIcon, ImageIcon, LayersIcon, SendIcon, StopIcon, XIcon } from './Icons';
import { ModelSelector } from './ModelSelector';

export function Composer() {
  const session = useInspector(selectActiveSession);
  const activeSessionId = useInspector((s) => s.activeSessionId);
  const bridgeLink = useInspector((s) => s.bridgeLink);
  const bridgeError = useInspector((s) => s.bridgeError);
  const opencode = useInspector((s) => s.opencode);
  const settings = useInspector((s) => s.settings);
  const project = useInspector((s) => s.project);
  const providers = useInspector((s) => s.providers);
  const models = useInspector((s) => s.models);
  const defaultModel = useInspector((s) => s.defaultModel);
  const effective = useMemo(() => effectiveModelFrom(session, models, defaultModel), [session, models, defaultModel]);
  const modelsLoading = useInspector((s) => s.modelsLoading);
  const agents = useInspector((s) => s.agents);
  const agentsLoading = useInspector((s) => s.agentsLoading);
  const refreshAgents = useInspector((s) => s.refreshAgents);
  const switchAgent = useInspector((s) => s.switchAgent);
  const modelSelectorOpen = useInspector((s) => s.modelSelectorOpen);
  const draft = useInspector((s) => s.composerDraft);
  const setDraft = useInspector((s) => s.setComposerDraft);
  const sendPrompt = useInspector((s) => s.sendPrompt);
  const stopGeneration = useInspector((s) => s.stopGeneration);
  const setModelSelectorOpen = useInspector((s) => s.setModelSelectorOpen);
  const setSettingsOpen = useInspector((s) => s.setSettingsOpen);
  const reconnectBridge = useInspector((s) => s.reconnectBridge);
  const picking = useInspector((s) => s.picking);
  const composerAttachments = useInspector((s) => s.composerAttachments);
  const addComposerAttachments = useInspector((s) => s.addComposerAttachments);
  const removeComposerAttachment = useInspector((s) => s.removeComposerAttachment);
  const clearComposerAttachments = useInspector((s) => s.clearComposerAttachments);
  const pushToast = useInspector((s) => s.pushToast);

  const [extraOpen, setExtraOpen] = useState(false);
  const [extraText, setExtraText] = useState('');
  const [attachScreenshot, setAttachScreenshot] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [switchingMode, setSwitchingMode] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const elements = session?.selectedElements ?? [];
  const element = elements[0] ?? null;
  const running = session?.status === 'running';
  const hasToken = Boolean(settings.token.trim());
  const hasProject = Boolean(project);
  const bridgeReady = bridgeLink === 'connected';
  const opencodeReady = opencode.state === 'connected';
  const currentAgent = session?.agent ?? 'build';
  const planAgent = agents.find((agent) => agent.id === 'plan');
  const buildAgent = agents.find((agent) => agent.id === 'build');

  useEffect(() => {
    setAttachScreenshot(false);
    setExtraOpen(false);
    setExtraText('');
    setSwitchingMode(null);
  }, [activeSessionId]);

  useEffect(() => {
    if (session && agents.length === 0 && !agentsLoading) {
      void refreshAgents(undefined, false);
    }
  }, [session, agents.length, agentsLoading, refreshAgents]);

  const elementsStamp = elements.map((item) => item.capturedAt).join(',');
  const hasAnyScreenshot = elements.some((item) => Boolean(item.screenshot));
  useEffect(() => {
    if (!hasAnyScreenshot) setAttachScreenshot(false);
  }, [elementsStamp, hasAnyScreenshot]);

  useEffect(() => {
    if (!running) setStopping(false);
  }, [running]);

  const ingestFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const images = files.filter(isImageFile);
      if (!images.length) {
        pushToast('warning', 'Hanya file gambar yang bisa dilampirkan ke prompt.');
        return;
      }
      const items = (
        await Promise.all(images.map((file) => imageFileToAttachment(file, newId('img'))))
      ).filter((item): item is ComposerAttachment => item !== null);
      if (items.length) addComposerAttachments(items);
      if (items.length < files.length) {
        pushToast('info', `${files.length - items.length} file non-gambar diabaikan.`);
      }
    },
    [addComposerAttachments, pushToast],
  );

  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent): boolean => {
      const types = event.dataTransfer?.types;
      return Boolean(types && Array.from(types).includes('Files'));
    };
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setDragActive(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragActive(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length) void ingestFiles(files);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [ingestFiles]);

  const handlePaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (!files.length) return;
    event.preventDefault();
    void ingestFiles(files);
  };

  const handleFileInput = (files: FileList | null) => {
    if (!files?.length) return;
    void ingestFiles(Array.from(files));
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(150, Math.max(24, el.scrollHeight))}px`;
  }, [draft]);

  const canSend =
    !sending && draft.trim().length > 0 && bridgeReady && opencodeReady && !picking && (Boolean(session) || hasProject);

  const handleSend = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      const ok = await sendPrompt(draft, {
        attachScreenshot,
        attachments: composerAttachments,
        extraContext: extraOpen ? extraText : undefined,
      });
      if (ok) {
        setDraft('');
        setExtraText('');
        setExtraOpen(false);
        setAttachScreenshot(false);
        clearComposerAttachments();
        requestAnimationFrame(() => textareaRef.current?.focus());
      }
    } finally {
      setSending(false);
    }
  };

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await stopGeneration();
    } finally {
      // If the session stops meanwhile the effect above clears `stopping`; otherwise reset shortly.
      setTimeout(() => setStopping(false), 1500);
    }
  };

  const handleSwitchMode = async (agent: string) => {
    if (
      switchingMode ||
      !session ||
      running ||
      currentAgent === agent ||
      !bridgeReady ||
      !opencodeReady
    ) {
      return;
    }
    setSwitchingMode(agent);
    try {
      await switchAgent(agent);
    } finally {
      setSwitchingMode(null);
    }
  };

  const modelInfo = effective.info;
  const modelLabel = modelInfo
    ? `${modelInfo.name}${effective.ref?.variant ? ` · ${effective.ref.variant}` : ''}`
    : formatModelLabel(effective.ref, models);
  const contextWindow = modelInfo ? formatContextWindow(modelInfo.limit.context) : '';
  const hasVision = Boolean(modelInfo?.capabilities.input.includes('image'));
  const hasReasoning = Boolean(modelInfo?.reasoning);
  const modelTitle = !session
    ? 'Buat sesi dulu untuk memilih model'
    : [
        effective.ref ? providerName(effective.ref.providerID, providers) : 'Default OpenCode',
        modelLabel,
        contextWindow ? `konteks ${contextWindow}` : '',
        hasVision ? 'vision' : '',
        hasReasoning ? 'reasoning' : '',
      ]
        .filter(Boolean)
        .join(' · ');

  const bridgeProblem = !hasToken || !bridgeReady || !opencodeReady;

  return (
    <div className="composer-wrap">
      {modelSelectorOpen && session ? <ModelSelector /> : null}

      <div className={`composer ${dragActive ? 'drag-active' : ''}`}>
        {dragActive ? (
          <div className="composer-drop-hint" role="status">
            <ImageIcon size={14} /> Lepaskan gambar untuk melampirkan
          </div>
        ) : null}

        {session?.handoffSummary ? (
          <div className="composer-note">
            <LayersIcon size={12} />
            <span>Ringkasan konteks sesi sebelumnya akan dikirim pada instruksi berikutnya.</span>
          </div>
        ) : null}

        {elements.length > 0 ? (
          <div className="composer-chips">
            <span
              className="chip"
              title={elements
                .map((item) => `${item.selector}${item.component?.name ? ` · ${item.component.name}` : ''}`)
                .join('\n')}
            >
              <CrosshairIcon size={11} />
              <span className="chip-text">
                {elements.length > 1
                  ? `${truncate(elements[0]!.selector, 24)} +${elements.length - 1}`
                  : truncate(element!.selector, 34)}
              </span>
            </span>
            {running ? (
              <span className="chip chip-live" title="Elemen disorot di halaman sampai proses selesai">
                <span className="live-dot" /> Disorot
              </span>
            ) : null}
            <button
              type="button"
              className={`chip clickable ${attachScreenshot ? 'active' : ''}`}
              disabled={!hasAnyScreenshot}
              title={
                hasAnyScreenshot
                  ? attachScreenshot
                    ? `Screenshot ${elements.length > 1 ? `${elements.filter((item) => item.screenshot).length} elemen ` : ''}akan dilampirkan pada instruksi ini`
                    : `Lampirkan screenshot ${elements.length > 1 ? 'semua elemen terpilih' : 'elemen'} pada instruksi ini`
                  : 'Screenshot belum tersedia untuk elemen ini'
              }
              aria-pressed={attachScreenshot}
              onClick={() => setAttachScreenshot((v) => !v)}
            >
              <ImageIcon size={11} /> Screenshot
            </button>
          </div>
        ) : null}

        {composerAttachments.length > 0 ? (
          <div className="composer-attachments" aria-label="Gambar terlampir">
            {composerAttachments.map((item) => (
              <div
                className="attachment-chip"
                key={item.id}
                title={`${item.name} · ${Math.max(1, Math.round(item.size / 1024))} KB`}
              >
                <img className="attachment-thumb" src={item.dataUrl} alt={item.name} />
                <span className="attachment-name">{truncate(item.name, 18)}</span>
                <button
                  type="button"
                  className="attachment-remove"
                  title="Hapus gambar"
                  aria-label={`Hapus ${item.name}`}
                  onClick={() => removeComposerAttachment(item.id)}
                >
                  <XIcon size={11} />
                </button>
              </div>
            ))}
            {composerAttachments.length > 1 ? (
              <button
                type="button"
                className="chip clickable"
                title="Hapus semua gambar terlampir"
                onClick={clearComposerAttachments}
              >
                Hapus semua
              </button>
            ) : null}
          </div>
        ) : null}

        {extraOpen ? (
          <textarea
            className="extra-context"
            value={extraText}
            onChange={(e) => setExtraText(e.target.value)}
            placeholder="Konteks tambahan, misalnya nama branch atau batasan desain…"
            rows={2}
            aria-label="Konteks tambahan"
          />
        ) : null}

        {bridgeProblem ? (
          <div
            className={`composer-warning ${
              !hasToken || (!bridgeReady && bridgeLink !== 'connecting') || (bridgeReady && opencode.state === 'disconnected')
                ? 'strong'
                : ''
            }`}
          >
            {!hasToken ? (
              <>
                <span>Local Bridge belum diatur.</span>
                <button type="button" className="btn ghost tiny" onClick={() => setSettingsOpen(true)}>
                  Buka Pengaturan
                </button>
              </>
            ) : bridgeLink === 'connecting' ? (
              <>
                <span className="spinner tiny" />
                <span>Menyambung ke Local Bridge…</span>
              </>
            ) : !bridgeReady ? (
              <>
                <span title={bridgeError}>{bridgeError ?? 'Local Bridge terputus.'}</span>
                <button type="button" className="btn ghost tiny" onClick={reconnectBridge}>
                  Coba lagi
                </button>
                <button type="button" className="btn ghost tiny" onClick={() => setSettingsOpen(true)}>
                  Pengaturan
                </button>
              </>
            ) : opencode.state === 'connecting' ? (
              <>
                <span className="spinner tiny" />
                <span>Menyiapkan layanan OpenCode…</span>
              </>
            ) : (
              <>
                <span title={opencode.error}>{opencode.error ?? 'Layanan OpenCode belum tersambung.'}</span>
                <button type="button" className="btn ghost tiny" onClick={reconnectBridge}>
                  Coba lagi
                </button>
              </>
            )}
          </div>
        ) : null}

        <div className="input-wrap">
          <textarea
            ref={textareaRef}
            className="prompt-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              elements.length > 0
                ? currentAgent === 'plan'
                  ? `Rencanakan perubahan ${elements.length > 1 ? `${elements.length} elemen` : element!.selector}…`
                  : `Ubah ${elements.length > 1 ? `${elements.length} elemen` : element!.selector}…`
                : !session && !hasProject
                  ? 'Buka halaman project lokal, lalu pilih elemen…'
                  : currentAgent === 'plan'
                    ? 'Tulis permintaan rencana untuk OpenCode…'
                    : 'Tulis instruksi untuk OpenCode…'
            }
            rows={1}
            aria-label="Instruksi untuk OpenCode"
          />
          <div className="composer-bar">
            <div className="mode-toggle" role="group" aria-label="Mode OpenCode">
              {(['build', 'plan'] as const).map((mode) => {
                const name =
                  mode === 'plan' ? (planAgent?.name ?? 'Plan') : (buildAgent?.name ?? 'Build');
                const active = currentAgent === mode;
                const info = mode === 'plan' ? planAgent : buildAgent;
                return (
                  <button
                    key={mode}
                    type="button"
                    className={`mode-btn mode-${mode} ${active ? 'active' : ''}`}
                    title={
                      mode === 'plan'
                        ? info?.description || 'Plan: analisis dan susun rencana tanpa mengubah file'
                        : info?.description || 'Build: terapkan perubahan file'
                    }
                    aria-pressed={active}
                    aria-label={`Mode ${name}`}
                    disabled={!session || running || Boolean(switchingMode) || !bridgeReady || !opencodeReady}
                    onClick={() => void handleSwitchMode(mode)}
                  >
                    {switchingMode === mode ? <span className="spinner tiny" /> : null}
                    {name}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className={`model-button ${modelSelectorOpen ? 'open' : ''}`}
              title={modelTitle}
              disabled={!session}
              onClick={() => setModelSelectorOpen(!modelSelectorOpen)}
              aria-haspopup="listbox"
              aria-expanded={modelSelectorOpen}
            >
              {modelsLoading && !modelInfo ? (
                <>
                  <span className="spinner tiny" /> Memuat model…
                </>
              ) : (
                <>
                  <span className="model-name">{modelLabel}</span>
                  {effective.isDefault ? <span className="model-default-tag">default</span> : null}
                  <ChevronDownIcon size={13} className="model-chevron" />
                </>
              )}
            </button>

            <button
              type="button"
              className={`bar-toggle ${extraOpen ? 'active' : ''}`}
              title="Tambahkan konteks untuk instruksi ini"
              aria-pressed={extraOpen}
              onClick={() => setExtraOpen((v) => !v)}
            >
              <LayersIcon size={12} /> Konteks
            </button>

            <button
              type="button"
              className="bar-toggle"
              title="Lampirkan gambar — bisa juga paste dari clipboard atau drag & drop file"
              onClick={() => fileInputRef.current?.click()}
            >
              <ImageIcon size={12} /> Gambar
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              aria-label="Pilih file gambar"
              onChange={(e) => {
                handleFileInput(e.target.files);
                e.target.value = '';
              }}
            />

            <span className="composer-bar-spacer" />

            {draft.length > 0 || extraOpen ? (
              <button
                type="button"
                className="icon-btn tiny clear-input"
                title="Bersihkan input"
                aria-label="Bersihkan input"
                onClick={() => {
                  setDraft('');
                  setExtraText('');
                  setExtraOpen(false);
                  textareaRef.current?.focus();
                }}
              >
                <XIcon size={13} />
              </button>
            ) : null}
            {running ? (
              <button
                type="button"
                className="stop-btn"
                title="Hentikan proses"
                disabled={stopping}
                onClick={() => void handleStop()}
              >
                {stopping ? <span className="spinner tiny" /> : <StopIcon size={10} />}
                <span>Stop</span>
              </button>
            ) : null}
            <button
              type="button"
              className="send-btn"
              title={canSend ? 'Kirim instruksi (Enter)' : 'Tulis instruksi dan pastikan bridge serta OpenCode tersambung'}
              aria-label="Kirim instruksi"
              disabled={!canSend}
              onClick={() => void handleSend()}
            >
              {sending ? <span className="spinner tiny dark" /> : <SendIcon size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
