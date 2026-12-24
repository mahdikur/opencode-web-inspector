import { useEffect, useState } from 'react';
import { selectActiveSession, useInspector } from '../../app/store';
import { truncate } from '../../core/format';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, CrosshairIcon, XIcon } from './Icons';

export function SelectedElementPanel() {
  const session = useInspector(selectActiveSession);
  const picking = useInspector((s) => s.picking);
  const startPicking = useInspector((s) => s.startPicking);
  const clearSelection = useInspector((s) => s.clearSelection);
  const selection = session?.selectedElement ?? null;
  const running = session?.status === 'running';
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!selection) setOpen(true);
  }, [selection]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);

  const copySelector = async () => {
    if (!selection) return;
    try {
      await navigator.clipboard.writeText(selection.selector);
      setCopied(true);
    } catch {
      /* clipboard may be unavailable */
    }
  };

  return (
    <section className={`element-panel ${open && selection && !picking ? 'expanded' : ''}`} aria-label="Elemen terpilih">
      <div className="element-summary">
        {picking ? (
          <>
            <CrosshairIcon size={15} className="picking-icon" />
            <span className="element-picking-text">Klik elemen di halaman</span>
            <span className="element-picking-hint">Esc untuk batal</span>
          </>
        ) : selection ? (
          <>
            <button
              type="button"
              className="element-toggle"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              aria-label={open ? 'Ciutkan detail elemen' : 'Buka detail elemen'}
            >
              {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
              <CrosshairIcon size={14} className="element-icon" />
              <span className="element-label">Elemen</span>
              <code className="element-selector-inline" title={selection.selector}>
                {selection.selector}
              </code>
              {running ? (
                <span className="element-live" title="Elemen sedang diproses dan disorot di halaman">
                  <span className="live-dot" /> Diproses
                </span>
              ) : null}
            </button>
            <div className="element-summary-actions">
              <button
                type="button"
                className="btn pick-btn"
                title="Pilih ulang elemen"
                aria-label="Pilih ulang elemen"
                onClick={() => void startPicking()}
              >
                <CrosshairIcon size={13} /> Pilih ulang
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Hapus pilihan elemen"
                aria-label="Hapus pilihan elemen"
                onClick={clearSelection}
              >
                <XIcon size={15} />
              </button>
            </div>
          </>
        ) : (
          <>
            <CrosshairIcon size={15} className="element-icon dim" />
            <span className="element-empty-text">Belum ada elemen dipilih</span>
            <div className="element-summary-actions">
              <button type="button" className="btn pick-btn" onClick={() => void startPicking()}>
                <CrosshairIcon size={14} /> Pilih elemen
              </button>
            </div>
          </>
        )}
      </div>

      {selection && open && !picking ? (
        <div className="element-body">
          <div className="element-details">
            <div className="element-component">
              {selection.component ? (
                <>
                  <strong>{selection.component.name}</strong>
                  {selection.component.sourceFile ? (
                    <code className="element-source">
                      {selection.component.sourceFile}
                      {selection.component.line ? `:${selection.component.line}` : ''}
                    </code>
                  ) : null}
                </>
              ) : (
                <span className="element-muted">Component belum terdeteksi</span>
              )}
            </div>

            {selection.textPreview ? (
              <div className="element-row">
                <span className="element-key">Teks</span>
                <span className="element-value element-text" title={selection.textPreview}>
                  “{truncate(selection.textPreview, 120)}”
                </span>
              </div>
            ) : null}

            <div className="element-row">
              <span className="element-key">Selector</span>
              <span className="element-value selector-value">
                <code title={selection.selector}>{selection.selector}</code>
                <button
                  type="button"
                  className="icon-btn tiny"
                  title={copied ? 'Tersalin' : 'Salin selector'}
                  aria-label="Salin selector"
                  onClick={() => void copySelector()}
                >
                  {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                </button>
              </span>
            </div>

            <div className="element-row">
              <span className="element-key">Tag</span>
              <span className="element-value tag-line">
                <code className="tag-chip">&lt;{selection.tag}&gt;</code>
                {selection.id ? <code className="tag-chip id">#{selection.id}</code> : null}
                {selection.classes.slice(0, 3).map((cls) => (
                  <code key={cls} className="tag-chip cls">
                    .{cls}
                  </code>
                ))}
                {selection.classes.length > 3 ? (
                  <span className="tag-more">+{selection.classes.length - 3}</span>
                ) : null}
              </span>
            </div>

            <div className="element-page" title={selection.pageUrl}>
              {selection.pageUrl}
            </div>
          </div>

          <div className="element-thumb-wrap">
            {selection.screenshot ? (
              <img className="element-thumb" src={selection.screenshot} alt={`Thumbnail ${selection.selector}`} />
            ) : (
              <div className="element-thumb placeholder" title="Screenshot tidak tersedia untuk halaman ini">
                <span className="thumb-tag">&lt;{selection.tag}&gt;</span>
                <span className="thumb-note">tanpa screenshot</span>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
