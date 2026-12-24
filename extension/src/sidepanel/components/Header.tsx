import brandIcon from '../../../icons/icon-48.png';
import { useInspector } from '../../app/store';
import { PlusIcon, SettingsIcon } from './Icons';

export function Header() {
  const bridgeLink = useInspector((s) => s.bridgeLink);
  const bridgeError = useInspector((s) => s.bridgeError);
  const opencode = useInspector((s) => s.opencode);
  const setSettingsOpen = useInspector((s) => s.setSettingsOpen);
  const newSession = useInspector((s) => s.newSession);
  const reconnectBridge = useInspector((s) => s.reconnectBridge);

  const bridgeTitle =
    bridgeLink === 'connected'
      ? 'Local Bridge tersambung'
      : bridgeLink === 'connecting'
        ? 'Menyambung ke Local Bridge…'
        : `${bridgeError ?? 'Local Bridge terputus.'} Klik untuk menyambung ulang.`;

  const opencodeTitle =
    opencode.state === 'connected'
      ? `OpenCode${opencode.version ? ` v${opencode.version}` : ''} tersambung`
      : opencode.state === 'connecting'
        ? 'Menyiapkan layanan OpenCode…'
        : opencode.error ?? 'OpenCode belum tersambung.';

  return (
    <header className="header">
      <div className="brand" title="OpenCode Inspector">
        <img className="brand-icon" src={brandIcon} alt="" width={22} height={22} />
        <span className="brand-name">OpenCode Inspector</span>
      </div>

      <div className="header-spacer" />

      <div className="status-group">
        <button
          type="button"
          className={`status-pill link-${bridgeLink}`}
          title={bridgeTitle}
          aria-label={bridgeTitle}
          onClick={() => {
            if (bridgeLink !== 'connected') reconnectBridge();
          }}
        >
          <span className="dot" />
          <span>Bridge</span>
        </button>
        <span className={`status-pill link-${opencode.state}`} title={opencodeTitle} aria-label={opencodeTitle}>
          <span className="dot" />
          <span>OpenCode</span>
        </span>
      </div>

      <div className="header-actions">
        <button
          type="button"
          className="icon-btn primary"
          title="Sesi baru"
          aria-label="Sesi baru"
          onClick={() => void newSession()}
        >
          <PlusIcon size={16} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Pengaturan"
          aria-label="Pengaturan"
          onClick={() => setSettingsOpen(true)}
        >
          <SettingsIcon size={16} />
        </button>
      </div>
    </header>
  );
}
