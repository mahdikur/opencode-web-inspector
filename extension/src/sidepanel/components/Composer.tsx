import { useEffect, useMemo, useRef, useState } from 'react';
import { effectiveModelFrom, selectActiveSession, useInspector } from '../../app/store';
import { formatContextWindow, formatModelLabel, providerName, truncate } from '../../core/format';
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
  const modelSelectorOpen = useInspector((s) => s.modelSelectorOpen);
  const draft = useInspector((s) => s.composerDraft);
  const setDraft = useInspector((s) => s.setComposerDraft);
  const sendPrompt = useInspector((s) => s.sendPrompt);
  const stopGeneration = useInspector((s) => s.stopGeneration);
  const setModelSelectorOpen = useInspector((s) => s.setModelSelectorOpen);
  const setSettingsOpen = useInspector((s) => s.setSettingsOpen);
  const reconnectBridge = useInspector((s) => s.reconnectBridge);
  const picking = useInspector((s) => s.picking);

  const [extraOpen, setExtraOpen] = useState(false);
  const [extraText, setExtraText] = useState('');
  const [attachScreenshot, setAttachScreenshot] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const element = session?.selectedElement ?? null;
  const running = session?.status === 'running';
  const hasToken = Boolean(settings.token.trim());
  const hasProject = Boolean(project);
  const bridgeReady = bridgeLink === 'connected';
  const opencodeReady = opencode.state === 'connected';

  useEffect(() => {
    setAttachScreenshot(false);
    setExtraOpen(false);
    setExtraText('');
  }, [activeSessionId]);

  const elementStamp = element?.capturedAt ?? 0;
  useEffect(() => {
    if (!element?.screenshot) setAttachScreenshot(false);
  }, [elementStamp, element?.screenshot]);

  useEffect(() => {
    if (!running) setStopping(false);
  }, [running]);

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
        extraContext: extraOpen ? extraText : undefined,
      });
      if (ok) {
        setDraft('');
        setExtraText('');
        setExtraOpen(false);
        setAttachScreenshot(false);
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

      <div className="composer">
        {session?.handoffSummary ? (
          <div className="composer-note">
            <LayersIcon size={12} />
            <span>Ringkasan konteks sesi sebelumnya akan dikirim pada instruksi berikutnya.</span>
          </div>
        ) : null}

        {element ? (
          <div className="composer-chips">
            <span className="chip" title={`${element.selector} · ${element.component?.name ?? 'elemen terpilih'}`}>
              <CrosshairIcon size={11} />
              <span className="chip-text">{truncate(element.selector, 34)}</span>
            </span>
            {running ? (
              <span className="chip chip-live" title="Elemen disorot di halaman sampai proses selesai">
                <span className="live-dot" /> Disorot
              </span>
            ) : null}
            <button
              type="button"
              className={`chip clickable ${attachScreenshot ? 'active' : ''}`}
              disabled={!element.screenshot}
              title={
                element.screenshot
                  ? attachScreenshot
                    ? 'Screenshot akan dilampirkan pada instruksi ini'
                    : 'Lampirkan screenshot elemen pada instruksi ini'
                  : 'Screenshot belum tersedia untuk elemen ini'
              }
              aria-pressed={attachScreenshot}
              onClick={() => setAttachScreenshot((v) => !v)}
            >
              <ImageIcon size={11} /> Screenshot
            </button>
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
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              element
                ? `Ubah ${element.selector}…`
                : !session && !hasProject
                  ? 'Buka halaman project lokal, lalu pilih elemen…'
                  : 'Tulis instruksi untuk OpenCode…'
            }
            rows={1}
            aria-label="Instruksi untuk OpenCode"
          />
          <div className="composer-bar">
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
