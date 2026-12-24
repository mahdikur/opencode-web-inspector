import { useEffect, useMemo, useRef, useState } from 'react';
import type { ModelInfo, ModelRef } from '@inspector/protocol';
import { effectiveModelFrom, selectActiveSession, useInspector } from '../../app/store';
import { formatContextWindow, formatModelRefShort, providerName } from '../../core/format';
import { CheckIcon, RefreshIcon, SearchIcon, XIcon } from './Icons';

const MAX_ROWS = 140;

function modelToRef(model: ModelInfo, variant?: string): ModelRef {
  return variant
    ? { providerID: model.providerID, id: model.modelID, variant }
    : { providerID: model.providerID, id: model.modelID };
}

function isUnavailable(model: ModelInfo): boolean {
  return model.enabled === false || model.status === 'deprecated';
}

export function ModelSelector() {
  const session = useInspector(selectActiveSession);
  const providers = useInspector((s) => s.providers);
  const models = useInspector((s) => s.models);
  const defaultModel = useInspector((s) => s.defaultModel);
  const modelsLoading = useInspector((s) => s.modelsLoading);
  const modelsError = useInspector((s) => s.modelsError);
  const preferences = useInspector((s) => s.preferences);
  const project = useInspector((s) => s.project);
  const refreshModels = useInspector((s) => s.refreshModels);
  const selectModel = useInspector((s) => s.selectModel);
  const setProjectDefaultModel = useInspector((s) => s.setProjectDefaultModel);
  const setModelSelectorOpen = useInspector((s) => s.setModelSelectorOpen);
  const effective = useMemo(() => effectiveModelFrom(session, models, defaultModel), [session, models, defaultModel]);

  const effectiveProvider = effective.ref?.providerID ?? '';
  const [query, setQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState<string>(() => effectiveProvider || 'all');
  const [pendingRef, setPendingRef] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => searchRef.current?.focus(), 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelSelectorOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [setModelSelectorOpen]);

  const chatModels = useMemo(() => models.filter((m) => !m.type || m.type === 'chat'), [models]);

  const providerOptions = useMemo(() => {
    const fromState = providers.map((p) => ({ id: p.id, name: p.name }));
    if (fromState.length > 0) return fromState;
    const seen = new Map<string, string>();
    for (const m of chatModels) if (!seen.has(m.providerID)) seen.set(m.providerID, m.providerID);
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [providers, chatModels]);

  // If the selected provider filter vanishes (project change), fall back to all.
  useEffect(() => {
    if (providerFilter !== 'all' && !providerOptions.some((p) => p.id === providerFilter)) {
      setProviderFilter('all');
    }
  }, [providerFilter, providerOptions]);

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return chatModels.filter((m) => {
      if (providerFilter !== 'all' && m.providerID !== providerFilter) return false;
      if (!tokens.length) return true;
      const haystack = `${m.name} ${m.modelID} ${m.providerID} ${m.family ?? ''}`.toLowerCase();
      return tokens.every((t) => haystack.includes(t));
    });
  }, [chatModels, providerFilter, query]);

  const sorted = useMemo(() => {
    const currentId = effective.ref?.id;
    const currentProvider = effective.ref?.providerID;
    return [...filtered].sort((a, b) => {
      const aCurrent = a.modelID === currentId && a.providerID === currentProvider ? 0 : 1;
      const bCurrent = b.modelID === currentId && b.providerID === currentProvider ? 0 : 1;
      if (aCurrent !== bCurrent) return aCurrent - bCurrent;
      const aUnavailable = isUnavailable(a) ? 1 : 0;
      const bUnavailable = isUnavailable(b) ? 1 : 0;
      if (aUnavailable !== bUnavailable) return aUnavailable - bUnavailable;
      return a.name.localeCompare(b.name);
    });
  }, [filtered, effective.ref]);

  const visible = sorted.slice(0, MAX_ROWS);
  const groups = useMemo(() => {
    const map = new Map<string, ModelInfo[]>();
    for (const model of visible) {
      const list = map.get(model.providerID);
      if (list) list.push(model);
      else map.set(model.providerID, [model]);
    }
    const entries = [...map.entries()];
    entries.sort((a, b) => {
      if (a[0] === effectiveProvider) return -1;
      if (b[0] === effectiveProvider) return 1;
      return providerName(a[0], providerOptions).localeCompare(providerName(b[0], providerOptions));
    });
    return entries;
  }, [visible, effectiveProvider, providerOptions]);

  const projectDefault = project ? preferences.projectDefaults[project.id] : undefined;

  const handleSelect = async (model: ModelInfo, variant?: string) => {
    const ref = modelToRef(model, variant);
    if (isUnavailable(model)) return;
    const key = `${ref.providerID}/${ref.id}${ref.variant ? `#${ref.variant}` : ''}`;
    setPendingRef(key);
    try {
      await selectModel(ref);
    } finally {
      setPendingRef(null);
    }
  };

  const activeVariantFor = (model: ModelInfo): string => {
    if (
      session?.model &&
      session.model.providerID === model.providerID &&
      session.model.id === model.modelID
    ) {
      return session.model.variant ?? '';
    }
    if (effective.ref && effective.ref.providerID === model.providerID && effective.ref.id === model.modelID) {
      return effective.ref.variant ?? '';
    }
    return '';
  };

  return (
    <>
      <div className="popover-backdrop dim" onMouseDown={() => setModelSelectorOpen(false)} />
      <div className="model-popover" role="dialog" aria-label="Pilih model OpenCode">
        <div className="model-popover-head">
          <div className="model-popover-title">
            <strong>Pilih model</strong>
            <span className="model-count">
              {modelsLoading ? 'memuat…' : `${chatModels.length} model`}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Tutup pemilih model"
            onClick={() => setModelSelectorOpen(false)}
          >
            <XIcon size={15} />
          </button>
        </div>

        <div className="model-toolbar">
          <div className="search-field grow">
            <SearchIcon size={13} />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari nama atau ID model"
              aria-label="Cari model"
            />
            {query ? (
              <button type="button" className="clear-inline" aria-label="Bersihkan pencarian" onClick={() => setQuery('')}>
                <XIcon size={12} />
              </button>
            ) : null}
          </div>
          <select
            className="provider-select"
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
            aria-label="Filter provider"
          >
            <option value="all">Semua provider</option>
            {providerOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <div className="model-list" role="listbox" aria-label="Daftar model">
          {modelsLoading && models.length === 0 ? (
            <div className="model-empty">
              <span className="spinner tiny" /> Memuat model…
            </div>
          ) : modelsError && models.length === 0 ? (
            <div className="model-empty error">
              <span>{modelsError}</span>
              <button type="button" className="btn ghost tiny" onClick={() => void refreshModels(true, false)}>
                Coba lagi
              </button>
            </div>
          ) : visible.length === 0 ? (
            <div className="model-empty">Tidak ada model yang cocok.</div>
          ) : (
            groups.map(([providerID, list]) => (
              <div key={providerID} className="model-group">
                <div className="model-group-head">
                  <span>{providerName(providerID, providerOptions)}</span>
                  <code>{providerID}</code>
                </div>
                {list.map((model) => {
                  const isCurrent =
                    effective.ref?.providerID === model.providerID && effective.ref?.id === model.modelID;
                  const unavailable = isUnavailable(model);
                  const ctx = formatContextWindow(model.limit.context);
                  const vision = model.capabilities.input.includes('image');
                  const pendingKey = `${model.providerID}/${model.modelID}`;
                  const isPending = pendingRef === pendingKey || (pendingRef?.startsWith(`${pendingKey}#`) ?? false);
                  return (
                    <div key={`${model.providerID}/${model.modelID}`} className="model-row-wrap">
                      <button
                        type="button"
                        role="option"
                        aria-selected={isCurrent}
                        aria-disabled={unavailable}
                        className={`model-item ${isCurrent ? 'current' : ''} ${unavailable ? 'unavailable' : ''}`}
                        disabled={unavailable || isPending}
                        title={
                          unavailable
                            ? `${model.name} sedang tidak tersedia (${model.enabled === false ? 'nonaktif' : (model.status ?? 'deprecated')})`
                            : `${model.providerID}/${model.modelID}`
                        }
                        onClick={() => void handleSelect(model)}
                      >
                        <span className="model-item-main">
                          <span className="model-item-name">
                            {model.name}
                            {isCurrent ? <CheckIcon size={13} className="model-check" /> : null}
                          </span>
                          <span className="model-item-id">
                            {model.modelID}
                            {model.family && model.family !== model.modelID ? ` · ${model.family}` : ''}
                          </span>
                        </span>
                        <span className="model-item-badges">
                          {isPending ? <span className="spinner tiny" /> : null}
                          {ctx ? (
                            <span className="cap-badge" title={`Context window ${model.limit.context.toLocaleString('id-ID')} token`}>
                              ctx {ctx}
                            </span>
                          ) : null}
                          {vision ? (
                            <span className="cap-badge" title="Input gambar didukung">
                              vision
                            </span>
                          ) : null}
                          {model.reasoning ? (
                            <span className="cap-badge" title="Reasoning didukung">
                              reasoning
                            </span>
                          ) : null}
                          {!model.capabilities.tools ? (
                            <span className="cap-badge warn" title="Tidak mendukung tool calling">
                              no tools
                            </span>
                          ) : null}
                          {!model.enabled ? (
                            <span className="cap-badge danger">nonaktif</span>
                          ) : model.status === 'deprecated' ? (
                            <span className="cap-badge danger">deprecated</span>
                          ) : model.status === 'beta' || model.status === 'alpha' ? (
                            <span className="cap-badge warn">{model.status}</span>
                          ) : null}
                        </span>
                      </button>

                      {isCurrent && model.variants.length > 0 ? (
                        <div className="variant-row" role="group" aria-label="Varian model">
                          <span className="variant-label">Varian</span>
                          <button
                            type="button"
                            className={`variant-chip ${activeVariantFor(model) === '' ? 'active' : ''}`}
                            disabled={isPending}
                            onClick={() => void handleSelect(model)}
                          >
                            default
                          </button>
                          {model.variants.map((variant) => (
                            <button
                              key={variant}
                              type="button"
                              className={`variant-chip ${activeVariantFor(model) === variant ? 'active' : ''}`}
                              disabled={isPending}
                              onClick={() => void handleSelect(model, variant)}
                            >
                              {variant}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ))
          )}
          {sorted.length > MAX_ROWS ? (
            <div className="model-truncated">
              Menampilkan {MAX_ROWS} dari {sorted.length} model. Persempit pencarian atau pilih provider untuk melihat
              sisanya.
            </div>
          ) : null}
        </div>

        <div className="model-foot">
          <div className="model-foot-info">
            <div>
              <span className="foot-label">Default OpenCode</span>{' '}
              <span className="foot-value">
                {defaultModel ? `${providerName(defaultModel.providerID, providerOptions)} · ${defaultModel.name}` : '—'}
              </span>
            </div>
            <div>
              <span className="foot-label">Default project</span>{' '}
              <span className="foot-value">{projectDefault ? formatModelRefShort(projectDefault) : 'belum diset'}</span>
            </div>
          </div>
          <div className="model-foot-actions">
            <button
              type="button"
              className={`icon-btn ${modelsLoading ? 'spinning' : ''}`}
              title="Muat ulang daftar provider & model dari OpenCode"
              aria-label="Muat ulang daftar model"
              disabled={modelsLoading}
              onClick={() => void refreshModels(true, false)}
            >
              <RefreshIcon size={14} />
            </button>
            <button
              type="button"
              className="btn ghost small"
              disabled={!effective.ref || !project || modelsLoading}
              title="Jadikan model aktif saat ini sebagai default untuk project ini"
              onClick={() => effective.ref && setProjectDefaultModel(effective.ref)}
            >
              Jadikan default project
            </button>
            {projectDefault ? (
              <button
                type="button"
                className="btn ghost small"
                title="Hapus default model project"
                onClick={() => setProjectDefaultModel(null)}
              >
                Hapus default
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}
