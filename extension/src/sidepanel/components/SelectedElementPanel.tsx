import { useEffect, useState } from 'react';
import { selectActiveSession, useInspector } from '../../app/store';
import { elementIdentity } from '../../core/context';
import { truncate } from '../../core/format';
import type { SelectedElement } from '../../core/types';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, CrosshairIcon, XIcon } from './Icons';

function ElementThumb({ element }: { element: SelectedElement }) {
  return (
    <div className="element-thumb-wrap">
      {element.screenshot ? (
        <img className="element-thumb" src={element.screenshot} alt={`Thumbnail ${element.selector}`} />
      ) : (
        <div className="element-thumb placeholder" title="Screenshot tidak tersedia untuk halaman ini">
          <span className="thumb-tag">&lt;{element.tag}&gt;</span>
          <span className="thumb-note">tanpa screenshot</span>
        </div>
      )}
    </div>
  );
}

function ElementDetails({ element, copied, onCopy }: { element: SelectedElement; copied: boolean; onCopy: () => void }) {
  return (
    <div className="element-details">
      <div className="element-component">
        {element.component ? (
          <>
            <strong>{element.component.name}</strong>
            {element.component.sourceFile ? (
              <code className="element-source">
                {element.component.sourceFile}
                {element.component.line ? `:${element.component.line}` : ''}
              </code>
            ) : null}
          </>
        ) : (
          <span className="element-muted">Component belum terdeteksi</span>
        )}
      </div>

      {element.textPreview ? (
        <div className="element-row">
          <span className="element-key">Teks</span>
          <span className="element-value element-text" title={element.textPreview}>
            “{truncate(element.textPreview, 120)}”
          </span>
        </div>
      ) : null}

      <div className="element-row">
        <span className="element-key">Selector</span>
        <span className="element-value selector-value">
          <code title={element.selector}>{element.selector}</code>
          <button
            type="button"
            className="icon-btn tiny"
            title={copied ? 'Tersalin' : 'Salin selector'}
            aria-label="Salin selector"
            onClick={onCopy}
          >
            {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
          </button>
        </span>
      </div>

      {element.shadowPath && element.shadowPath.length > 1 ? (
        <div className="element-row">
          <span className="element-key">Shadow</span>
          <span className="element-value selector-value">
            <code title={element.shadowPath.join(' → ')}>{element.shadowPath.join(' → ')}</code>
          </span>
        </div>
      ) : null}

      <div className="element-row">
        <span className="element-key">Tag</span>
        <span className="element-value tag-line">
          <code className="tag-chip">&lt;{element.tag}&gt;</code>
          {element.id ? <code className="tag-chip id">#{element.id}</code> : null}
          {element.classes.slice(0, 3).map((cls) => (
            <code key={cls} className="tag-chip cls">
              .{cls}
            </code>
          ))}
          {element.classes.length > 3 ? <span className="tag-more">+{element.classes.length - 3}</span> : null}
        </span>
      </div>

      <div className="element-page" title={element.pageUrl}>
        {element.pageUrl}
      </div>
    </div>
  );
}

export function SelectedElementPanel() {
  const session = useInspector(selectActiveSession);
  const picking = useInspector((s) => s.picking);
  const pickMulti = useInspector((s) => s.pickMulti);
  const startPicking = useInspector((s) => s.startPicking);
  const finishPicking = useInspector((s) => s.finishPicking);
  const clearSelection = useInspector((s) => s.clearSelection);
  const removeSelectedElement = useInspector((s) => s.removeSelectedElement);
  const setPickMulti = useInspector((s) => s.setPickMulti);
  const elements = session?.selectedElements ?? [];
  const running = session?.status === 'running';
  const [open, setOpen] = useState(true);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (elements.length === 0) {
      setOpen(true);
      setExpandedItemId(null);
    }
  }, [elements.length]);

  useEffect(() => {
    if (!expandedItemId) return;
    if (!elements.some((element) => elementIdentity(element) === expandedItemId)) {
      setExpandedItemId(null);
    }
  }, [elements, expandedItemId]);

  useEffect(() => {
    if (!copiedId) return;
    const timer = setTimeout(() => setCopiedId(null), 1400);
    return () => clearTimeout(timer);
  }, [copiedId]);

  const copySelector = async (element: SelectedElement) => {
    try {
      await navigator.clipboard.writeText(element.selector);
      setCopiedId(elementIdentity(element));
    } catch {
      /* clipboard may be unavailable */
    }
  };

  const single = elements.length === 1 ? elements[0]! : null;
  const summarySelector =
    elements.length > 1 ? `${elements[0]!.selector} +${elements.length - 1}` : (single?.selector ?? '');

  return (
    <section className={`element-panel ${open && elements.length > 0 ? 'expanded' : ''}`} aria-label="Elemen terpilih">
      <div className="element-summary">
        {picking ? (
          <>
            <CrosshairIcon size={15} className="picking-icon" />
            <span className="element-picking-text">
              {pickMulti
                ? elements.length
                  ? `${elements.length} dipilih · klik untuk menambah`
                  : 'Klik elemen untuk menambah'
                : 'Klik elemen di halaman'}
            </span>
            <span className="element-picking-hint">
              {pickMulti ? 'Shift+klik menambah · Esc selesai' : 'Shift+klik untuk banyak · Esc batal'}
            </span>
            {pickMulti ? (
              <div className="element-summary-actions">
                <button type="button" className="btn pick-btn" onClick={finishPicking}>
                  Selesai
                </button>
              </div>
            ) : null}
          </>
        ) : elements.length > 0 ? (
          <>
            <button
              type="button"
              className="element-toggle"
              onClick={() => setOpen((v) => !v)}
              title={open ? 'Klik untuk menciutkan daftar elemen' : 'Klik untuk membuka daftar elemen'}
              aria-expanded={open}
              aria-label={open ? 'Ciutkan detail elemen' : 'Buka detail elemen'}
            >
              <CrosshairIcon size={14} className="element-icon" />
              <span className="element-label">{elements.length > 1 ? `${elements.length} Elemen` : 'Elemen'}</span>
              <code className="element-selector-inline" title={elements.map((item) => item.selector).join('\n')}>
                {summarySelector}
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
                className={`btn multi-pick-btn ${pickMulti ? 'active' : ''}`}
                title="Setiap klik menambah elemen ke daftar"
                aria-label="Pilih banyak elemen"
                aria-pressed={pickMulti}
                onClick={() => setPickMulti(!pickMulti)}
              >
                Banyak
              </button>
              <button
                type="button"
                className="btn pick-btn"
                title={pickMulti ? 'Tambah elemen ke daftar' : 'Pilih ulang elemen'}
                aria-label={pickMulti ? 'Tambah elemen' : 'Pilih ulang elemen'}
                onClick={() => void startPicking()}
              >
                <CrosshairIcon size={13} /> {pickMulti ? 'Tambah' : 'Pilih ulang'}
              </button>
              <button
                type="button"
                className="icon-btn element-minimize-btn"
                title={open ? 'Ciutkan daftar elemen' : 'Buka daftar elemen'}
                aria-label={open ? 'Ciutkan daftar elemen' : 'Buka daftar elemen'}
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
              >
                {open ? <ChevronDownIcon size={15} /> : <ChevronRightIcon size={15} />}
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Hapus semua elemen terpilih"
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
              <button
                type="button"
                className={`btn multi-pick-btn ${pickMulti ? 'active' : ''}`}
                title="Setiap klik menambah elemen ke daftar"
                aria-label="Pilih banyak elemen"
                aria-pressed={pickMulti}
                onClick={() => setPickMulti(!pickMulti)}
              >
                Banyak
              </button>
              <button type="button" className="btn pick-btn" onClick={() => void startPicking()}>
                <CrosshairIcon size={14} /> Pilih elemen
              </button>
            </div>
          </>
        )}
      </div>

      {elements.length > 0 && open ? (
        single ? (
          <div className="element-body">
            <ElementDetails
              element={single}
              copied={copiedId === elementIdentity(single)}
              onCopy={() => void copySelector(single)}
            />
            <ElementThumb element={single} />
          </div>
        ) : (
          <div className="element-list" role="list">
            {elements.map((element, index) => {
              const identity = elementIdentity(element);
              const expanded = expandedItemId === identity;
              return (
                <div className={`element-item ${expanded ? 'expanded' : ''}`} key={`${identity}-${index}`} role="listitem">
                  <div className="element-item-head">
                    <button
                      type="button"
                      className="element-item-toggle"
                      title={expanded ? 'Sembunyikan detail elemen' : 'Tampilkan detail elemen'}
                      aria-label={`Detail elemen ${element.selector}`}
                      aria-expanded={expanded}
                      onClick={() => setExpandedItemId(expanded ? null : identity)}
                    >
                      {expanded ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
                      <span className="element-item-index">{index + 1}</span>
                      <code className="element-item-selector" title={element.selector}>
                        {element.selector}
                      </code>
                      {element.component?.name ? (
                        <span className="element-item-component" title={element.component.name}>
                          {element.component.name}
                        </span>
                      ) : (
                        <span className="element-item-tag">&lt;{element.tag}&gt;</span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="Hapus elemen ini dari daftar"
                      aria-label={`Hapus elemen ${element.selector}`}
                      onClick={() => removeSelectedElement(identity)}
                    >
                      <XIcon size={13} />
                    </button>
                  </div>
                  {expanded ? (
                    <div className="element-body">
                      <ElementDetails
                        element={element}
                        copied={copiedId === identity}
                        onCopy={() => void copySelector(element)}
                      />
                      <ElementThumb element={element} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )
      ) : null}
    </section>
  );
}
