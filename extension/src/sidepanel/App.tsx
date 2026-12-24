import { useEffect } from 'react';
import { useInspector } from '../app/store';
import { Composer } from './components/Composer';
import { Header } from './components/Header';
import { ProjectBar } from './components/ProjectBar';
import { SelectedElementPanel } from './components/SelectedElementPanel';
import { SessionBar } from './components/SessionBar';
import { SettingsDialog } from './components/SettingsDialog';
import { QuestionStack } from './components/QuestionStack';
import { DiffBar, PermissionStack, Timeline } from './components/Timeline';
import { Toasts } from './components/Toasts';

export default function App() {
  const initialize = useInspector((s) => s.initialize);
  const initialized = useInspector((s) => s.initialized);
  const configured = useInspector((s) => Boolean(s.settings.token.trim()));
  const hasSession = useInspector((s) => Boolean(s.activeSessionId && s.sessions[s.activeSessionId]));

  useEffect(() => {
    void initialize();
  }, [initialize]);

  if (!initialized) {
    return (
      <div className="app-loading">
        <span className="spinner" />
        <span>Memuat…</span>
      </div>
    );
  }

  // Onboarding is a single focused screen: no project bar, element bar, or composer yet.
  const onboarding = !configured && !hasSession;

  return (
    <div className="app">
      <Header />
      {!onboarding ? <ProjectBar /> : null}
      <div className="workspace">
        {!onboarding ? <SessionBar /> : null}
        <Timeline />
        {!onboarding ? (
          <>
            <DiffBar />
            <QuestionStack />
            <PermissionStack />
            <SelectedElementPanel />
            <Composer />
          </>
        ) : null}
      </div>
      <SettingsDialog />
      <Toasts />
    </div>
  );
}
