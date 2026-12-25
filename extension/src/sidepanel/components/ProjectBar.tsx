import { ext } from '../../core/browserApi';
import { useInspector } from '../../app/store';
import { ExternalLinkIcon, FolderIcon, RefreshIcon } from './Icons';

function devStatusLabel(status: 'online' | 'offline' | 'unknown'): string {
  if (status === 'online') return 'Online';
  if (status === 'offline') return 'Offline';
  return 'Belum dicek';
}

export function ProjectBar() {
  const project = useInspector((s) => s.project);
  const stale = useInspector((s) => s.projectStale);
  const loading = useInspector((s) => s.projectLoading);
  const error = useInspector((s) => s.projectError);
  const detectProject = useInspector((s) => s.detectProject);

  if (loading && !project) {
    return (
      <div className="project-bar">
        <span className="project-muted">
          <span className="spinner tiny" /> Mendeteksi project…
        </span>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="project-bar">
        <FolderIcon size={14} className="project-icon" />
        {error ? (
          <span className="project-error" title={error}>
            {error}
          </span>
        ) : (
          <span className="project-muted">Project belum terdeteksi</span>
        )}
        <span className="project-bar-spacer" />
        <button
          type="button"
          className="btn ghost tiny"
          disabled={loading}
          onClick={() => void detectProject({ force: true })}
        >
          Deteksi ulang
        </button>
      </div>
    );
  }

  const status = project.devServer;

  return (
    <div className="project-bar" title={`${project.directory}${stale ? ' (data tersimpan)' : ''}`}>
      <FolderIcon size={14} className="project-icon" />
      <span className="project-name">{project.name}</span>
      <span className="framework-badge" title={`Framework terdeteksi: ${project.frameworkLabel}`}>
        {project.frameworkLabel}
      </span>

      <span className="project-bar-spacer" />

      <span
        className={`dev-pill ${status}`}
        title={
          status === 'online'
            ? `Dev server merespons${project.devUrl ? ` di ${project.devUrl}` : ''}`
            : status === 'offline'
              ? `Tidak ada respons dari ${project.devUrl ?? 'dev server'}`
              : 'URL dev server tidak diketahui'
        }
      >
        <span className="dot" /> {devStatusLabel(status)}
      </span>

      {project.devUrl ? (
        <button
          type="button"
          className="dev-url"
          title={`Buka ${project.devUrl} di tab baru`}
          onClick={() => void ext.tabs.create({ url: project.devUrl! })}
        >
          <span className="dev-url-text">{project.devUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
          <ExternalLinkIcon size={11} />
        </button>
      ) : null}

      <button
        type="button"
        className={`icon-btn tiny ${loading ? 'spinning' : ''}`}
        title={error ?? 'Deteksi ulang project dari halaman aktif'}
        aria-label="Deteksi ulang project"
        disabled={loading}
        onClick={() => void detectProject({ force: true })}
      >
        <RefreshIcon size={13} />
      </button>
    </div>
  );
}
