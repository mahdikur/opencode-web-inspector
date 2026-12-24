import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { selectActiveSession, useInspector } from '../../app/store';
import { formatContextWindow, formatRelative } from '../../core/format';
import { searchSessions, sortSessions } from '../../core/sessionRepository';
import type { SidebarSession } from '../../core/types';
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  XIcon,
} from './Icons';

export function SessionBar() {
  const session = useInspector(selectActiveSession);
  const sessions = useInspector((s) => s.sessions);
  const pendingForms = useInspector((s) => s.pendingForms);
  const syncing = useInspector((s) => s.syncing);
  const activeSessionId = useInspector((s) => s.activeSessionId);
  const selectSession = useInspector((s) => s.selectSession);
  const duplicateSession = useInspector((s) => s.duplicateSession);
  const renameSession = useInspector((s) => s.renameSession);
  const deleteSession = useInspector((s) => s.deleteSession);
  const newSession = useInspector((s) => s.newSession);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [deleting, setDeleting] = useState<SidebarSession | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const timer = setTimeout(() => searchRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    setOpen(false);
  }, [activeSessionId]);

  const results = useMemo(() => {
    const list = query.trim() ? searchSessions(Object.values(sessions), query) : sortSessions(Object.values(sessions));
    return list;
  }, [sessions, query]);

  const sessionCount = Object.keys(sessions).length;

  const submitRename = async () => {
    if (!renaming) return;
    const value = renaming.value.trim();
    const target = renaming;
    setRenaming(null);
    if (value && value !== sessions[target.id]?.title) {
      await renameSession(target.id, value);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    const target = deleting;
    setDeleting(null);
    await deleteSession(target.id);
  };

  const usage = session?.contextUsage ?? null;
  const usagePct =
    usage && usage.limit && usage.limit > 0 ? Math.min(100, Math.max(0, Math.round((usage.used / usage.limit) * 100))) : null;
  const usageLevel = usagePct !== null && usagePct >= 95 ? 'danger' : usagePct !== null && usagePct >= 80 ? 'warn' : '';
  const usageUsed = usage ? formatContextWindow(usage.used) || String(usage.used) : '';
  const usageLimit = usage?.limit ? formatContextWindow(usage.limit) : '';
  const usageTitle = usage
    ? `Konteks sesi terpakai: ${usage.used.toLocaleString('id-ID')}${usage.limit ? ` dari ${usage.limit.toLocaleString('id-ID')}` : ''} token${usagePct !== null ? ` (${usagePct}%)` : ''}${usage.compacted ? ' · sudah di-compact' : ''}`
    : '';

  return (
    <>
      <div className="session-bar">
        <button
          type="button"
          className={`session-trigger ${open ? 'open' : ''}`}
          onClick={() => setOpen((v) => !v)}
          title="Ganti atau kelola sesi"
          aria-expanded={open}
        >
          <span className="session-title">{session ? session.title : 'Belum ada sesi'}</span>
          <ChevronDownIcon size={13} className="session-chevron" />
        </button>

        <div className="session-bar-right">
          {usage && usage.used > 0 ? (
            <span
              className={`ctx-usage ${usageLevel}`}
              title={usageTitle}
              aria-label={usageTitle}
              style={usagePct !== null ? ({ '--ctx-pct': `${usagePct}%` } as CSSProperties) : undefined}
            >
              {usagePct !== null ? <span className="ctx-gauge" aria-hidden="true" /> : null}
              <span className="ctx-numbers">
                {usageUsed}
                {usageLimit ? ` / ${usageLimit}` : ''}
              </span>
            </span>
          ) : null}
          {session?.status === 'running' ? (
            <span
              className="run-badge"
              title={pendingForms.length > 0 ? 'OpenCode menunggu jawabanmu' : undefined}
            >
              <span className="run-dot" /> {pendingForms.length > 0 ? 'Menunggu jawaban' : 'Berjalan'}
            </span>
          ) : null}
          {session?.opencodeMissing ? (
            <span className="run-badge warn" title="Sesi OpenCode tidak ditemukan">
              <AlertIcon size={11} /> Perlu lanjut
            </span>
          ) : null}
          {syncing ? (
            <span className="mini-sync" title="Menyinkronkan dengan OpenCode">
              <span className="spinner tiny" /> Sinkron
            </span>
          ) : null}
        </div>

        {open ? (
          <>
            <div className="popover-backdrop dim" onMouseDown={() => setOpen(false)} />
            <div className="session-popover" role="dialog" aria-label="Daftar sesi">
              <div className="session-popover-head">
                <div className="search-field">
                  <SearchIcon size={13} />
                  <input
                    ref={searchRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Cari sesi…"
                    aria-label="Cari sesi"
                  />
                </div>
                <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label="Tutup daftar session">
                  <XIcon size={14} />
                </button>
              </div>

              <div className="session-list" role="listbox" aria-label="Session">
                {results.length === 0 ? (
                  <div className="session-empty">
                    {sessionCount === 0 ? 'Belum ada sesi. Buat sesi baru untuk mulai.' : 'Tidak ada sesi yang cocok.'}
                  </div>
                ) : (
                  results.map((item) => {
                    const isActive = item.id === activeSessionId;
                    return (
                      <div
                        key={item.id}
                        role="option"
                        aria-selected={isActive}
                        className={`session-item ${isActive ? 'active' : ''}`}
                        onClick={() => {
                          setOpen(false);
                          void selectSession(item.id);
                        }}
                      >
                        <div className="session-item-main">
                          <div className="session-item-title-row">
                            <span className="session-item-title">{item.title}</span>
                            {isActive ? <CheckIcon size={12} className="active-check" /> : null}
                            {item.status === 'running' ? <span className="run-dot" title="Berjalan" /> : null}
                            {item.opencodeMissing ? (
                              <AlertIcon size={12} className="warn-icon" aria-label="Sesi OpenCode hilang" />
                            ) : null}
                          </div>
                          <div className="session-item-meta">
                            {item.projectName} · {formatRelative(item.updatedAt)}
                            {item.opencodeSessionId ? ' · OpenCode' : ' · lokal'}
                          </div>
                          {item.lastMessagePreview ? (
                            <div className="session-item-preview">{item.lastMessagePreview}</div>
                          ) : null}
                        </div>
                        <div className="session-item-actions">
                          <button
                            type="button"
                            className="icon-btn tiny"
                            title="Ganti nama"
                            aria-label={`Ganti nama ${item.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpen(false);
                              setRenaming({ id: item.id, value: item.title });
                            }}
                          >
                            <PencilIcon size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn tiny"
                            title="Duplikat sesi"
                            aria-label={`Duplikat ${item.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpen(false);
                              void duplicateSession(item.id);
                            }}
                          >
                            <CopyIcon size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn tiny danger"
                            title="Hapus salinan lokal"
                            aria-label={`Hapus ${item.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpen(false);
                              setDeleting(item);
                            }}
                          >
                            <TrashIcon size={13} />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="session-popover-foot">
                <button
                  type="button"
                  className="btn primary block"
                  onClick={() => {
                    setOpen(false);
                    void newSession();
                  }}
                >
                  <PlusIcon size={14} /> Sesi baru
                </button>
              </div>
            </div>
          </>
        ) : null}
      </div>

      {renaming ? (
        <div className="dialog-backdrop" onMouseDown={() => setRenaming(null)}>
          <form
            className="dialog small"
            onMouseDown={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              void submitRename();
            }}
          >
            <div className="dialog-head">
              <h2>Ganti nama sesi</h2>
              <button type="button" className="icon-btn" onClick={() => setRenaming(null)} aria-label="Tutup">
                <XIcon size={15} />
              </button>
            </div>
            <div className="dialog-body">
              <label className="field">
                <span>Judul</span>
                <input
                  autoFocus
                  value={renaming.value}
                  maxLength={120}
                  onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
                />
              </label>
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn ghost" onClick={() => setRenaming(null)}>
                Batal
              </button>
              <button type="submit" className="btn primary" disabled={!renaming.value.trim()}>
                Simpan
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {deleting ? (
        <div className="dialog-backdrop" onMouseDown={() => setDeleting(null)}>
          <div className="dialog small" onMouseDown={(e) => e.stopPropagation()}>
            <div className="dialog-head">
              <h2>Hapus sesi?</h2>
              <button type="button" className="icon-btn" onClick={() => setDeleting(null)} aria-label="Tutup">
                <XIcon size={15} />
              </button>
            </div>
            <div className="dialog-body">
              <p className="dialog-text">
                Salinan lokal <strong>{deleting.title}</strong> dan riwayat cache-nya akan dihapus dari sidebar.
              </p>
              <p className="dialog-text dim">
                Sesi OpenCode di komputer tidak ikut terhapus, jadi riwayat pekerjaan lama tetap ada di OpenCode.
              </p>
            </div>
            <div className="dialog-foot">
              <button type="button" className="btn ghost" onClick={() => setDeleting(null)}>
                Batal
              </button>
              <button type="button" className="btn danger" onClick={() => void confirmDelete()}>
                <TrashIcon size={14} /> Hapus salinan lokal
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
