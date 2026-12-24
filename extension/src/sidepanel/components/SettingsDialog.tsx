import { useEffect, useState } from 'react';
import { useInspector } from '../../app/store';
import { formatModelRefShort, providerName } from '../../core/format';
import { DEFAULT_BRIDGE_URL } from '../../core/settings';
import type { ThemeSetting } from '../../core/types';
import { XIcon } from './Icons';

const THEMES: { id: ThemeSetting; label: string }[] = [
  { id: 'dark', label: 'Gelap' },
  { id: 'light', label: 'Terang' },
  { id: 'system', label: 'Sistem' },
];

export function SettingsDialog() {
  const open = useInspector((s) => s.settingsOpen);
  if (!open) return null;
  return <SettingsDialogInner />;
}

function SettingsDialogInner() {
  const settings = useInspector((s) => s.settings);
  const preferences = useInspector((s) => s.preferences);
  const bridgeLink = useInspector((s) => s.bridgeLink);
  const bridgeError = useInspector((s) => s.bridgeError);
  const opencode = useInspector((s) => s.opencode);
  const project = useInspector((s) => s.project);
  const projectLoading = useInspector((s) => s.projectLoading);
  const projectError = useInspector((s) => s.projectError);
  const providers = useInspector((s) => s.providers);
  const defaultModel = useInspector((s) => s.defaultModel);
  const setSettingsOpen = useInspector((s) => s.setSettingsOpen);
  const saveConnectionSettings = useInspector((s) => s.saveConnectionSettings);
  const detectProject = useInspector((s) => s.detectProject);
  const setTheme = useInspector((s) => s.setTheme);
  const setProjectDefaultModel = useInspector((s) => s.setProjectDefaultModel);

  const [url, setUrl] = useState(settings.bridgeUrl || DEFAULT_BRIDGE_URL);
  const [token, setToken] = useState(settings.token);
  const [showToken, setShowToken] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setSettingsOpen]);

  const close = () => setSettingsOpen(false);
  const projectDefault = project ? preferences.projectDefaults[project.id] : undefined;

  const saveConnection = () => {
    saveConnectionSettings(url || DEFAULT_BRIDGE_URL, token);
  };

  return (
    <div className="dialog-backdrop" onMouseDown={close}>
      <div
        className="dialog settings"
        role="dialog"
        aria-modal="true"
        aria-label="Pengaturan OpenCode Inspector"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="dialog-head">
          <h2>Pengaturan</h2>
          <button type="button" className="icon-btn" onClick={close} aria-label="Tutup pengaturan">
            <XIcon size={16} />
          </button>
        </div>

        <div className="dialog-body settings-body">
          <section className="settings-section">
            <h3>Koneksi</h3>
            <div className="conn-summary">
              <span className={`status-pill link-${bridgeLink}`} title={bridgeError}>
                <span className="dot" /> Local Bridge:{' '}
                {bridgeLink === 'connected' ? 'tersambung' : bridgeLink === 'connecting' ? 'menyambung…' : 'terputus'}
              </span>
              <span className={`status-pill link-${opencode.state}`} title={opencode.error}>
                <span className="dot" /> OpenCode:{' '}
                {opencode.state === 'connected'
                  ? `tersambung${opencode.version ? ` v${opencode.version}` : ''}`
                  : opencode.state === 'connecting'
                    ? 'menyiapkan…'
                    : 'terputus'}
              </span>
            </div>
            {bridgeLink !== 'connected' && bridgeError ? <p className="field-error">{bridgeError}</p> : null}

            <label className="field">
              <span>Bridge WebSocket URL</span>
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={DEFAULT_BRIDGE_URL}
                spellCheck={false}
                autoComplete="off"
              />
            </label>

            <label className="field">
              <span>Token</span>
              <div className="input-with-action">
                <input
                  type={showToken ? 'text' : 'password'}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Tempel token dari terminal bridge"
                  spellCheck={false}
                  autoComplete="off"
                />
                <button type="button" className="btn ghost tiny" onClick={() => setShowToken((v) => !v)}>
                  {showToken ? 'Sembunyikan' : 'Tampilkan'}
                </button>
              </div>
            </label>

            <div className="settings-actions">
              <button type="button" className="btn primary small" onClick={saveConnection}>
                Simpan &amp; sambung ulang
              </button>
            </div>

            <p className="field-hint">
              Jalankan <code>npm run bridge</code> di folder project. URL dan token tercetak di terminal dan tersimpan
              di <code>~/.opencode-inspector/bridge.json</code>.
            </p>
          </section>

          <section className="settings-section">
            <h3>Project</h3>
            {project ? (
              <div className="project-result">
                <div className="project-result-line">
                  <strong>{project.name}</strong>
                  <span className="framework-badge">{project.frameworkLabel}</span>
                  <span className={`dev-pill ${project.devServer}`}>
                    <span className="dot" /> {project.devServer}
                  </span>
                </div>
                <div className="project-result-url">{project.devUrl ?? 'Dev URL tidak diketahui'}</div>
                <div className="project-result-url" title={project.directory}>
                  {project.directory}
                </div>
              </div>
            ) : (
              <p className="field-hint">Belum terdeteksi. Buka halaman project lokal di tab aktif, lalu deteksi ulang.</p>
            )}
            {projectError ? <p className="field-error">{projectError}</p> : null}
            <div className="settings-actions">
              <button
                type="button"
                className="btn ghost small"
                disabled={projectLoading}
                onClick={() => void detectProject({ force: true })}
              >
                {projectLoading ? 'Mendeteksi…' : 'Deteksi ulang'}
              </button>
            </div>
            <p className="field-hint">
              Project dideteksi otomatis dari URL atau port halaman yang sedang dibuka, jadi tidak perlu mengetik path
              folder. Mengganti halaman ke project lain akan menyesuaikan sesinya sendiri.
            </p>
          </section>

          <section className="settings-section">
            <h3>Model</h3>
            <div className="kv-list">
              <div className="kv">
                <span>Default OpenCode</span>
                <span>
                  {defaultModel
                    ? `${providerName(defaultModel.providerID, providers)} · ${defaultModel.name}`
                    : 'Belum termuat'}
                </span>
              </div>
              <div className="kv">
                <span>Default project</span>
                <span>
                  {projectDefault ? formatModelRefShort(projectDefault) : 'Belum diset'}
                  {projectDefault ? (
                    <>
                      {' '}
                      <button type="button" className="link-btn" onClick={() => setProjectDefaultModel(null)}>
                        Hapus
                      </button>
                    </>
                  ) : null}
                </span>
              </div>
              <div className="kv">
                <span>Terakhir dipakai</span>
                <span>{preferences.lastUsedModel ? formatModelRefShort(preferences.lastUsedModel) : '—'}</span>
              </div>
            </div>
            <p className="field-hint">
              Model dipilih per sesi lewat tombol model di bawah kolom instruksi. Tanpa default project, sesi
              baru memakai default OpenCode.
            </p>
          </section>

          <section className="settings-section">
            <h3>Tampilan</h3>
            <div className="theme-options" role="group" aria-label="Tema tampilan">
              {THEMES.map((theme) => (
                <button
                  key={theme.id}
                  type="button"
                  aria-pressed={settings.theme === theme.id}
                  className={`seg-btn ${settings.theme === theme.id ? 'active' : ''}`}
                  onClick={() => setTheme(theme.id)}
                >
                  {theme.label}
                </button>
              ))}
            </div>
          </section>
        </div>

        <div className="dialog-foot settings-foot">
          <span className="version-note">v0.1.0</span>
          <button type="button" className="btn ghost small" onClick={close}>
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
}
