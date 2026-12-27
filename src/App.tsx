import { useEffect, useState } from 'react';
import {
  Activity,
  HelpCircle,
  MessageSquare,
  Moon,
  Sun,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { PublicUser } from './shared/types';
import { setAuthToken } from './lib/api';
import { useMatchStream } from './lib/useMatchStream';
import { ScoreBand } from './components/ScoreBand';
import { ScorecardPanel } from './components/ScorecardPanel';
import { BallFeed } from './components/BallFeed';
import { PredictPanel } from './components/PredictPanel';
import { ChatPanel } from './components/ChatPanel';
import { AskPanel } from './components/AskPanel';
import { AuthModal } from './components/AuthModal';
import { MatchesView } from './components/MatchesView';
import { AdminView } from './components/AdminView';

type ViewMode = 'live' | 'matches' | 'admin';
type MobileTab = 'live' | 'predict' | 'chat' | 'ask';
type SideTab = 'predict' | 'chat' | 'ask';
type TabletTab = 'scorecard' | 'predict' | 'chat' | 'ask';
type AnnounceMode = 'key' | 'all' | 'off';

export default function App() {
  const [view, setView] = useState<ViewMode>('live');
  const [activeMatchId, setActiveMatchId] = useState<string>('demo');
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [mobileTab, setMobileTab] = useState<MobileTab>('live');
  const [sideTab, setSideTab] = useState<SideTab>('predict');
  const [tabletTab, setTabletTab] = useState<TabletTab>('scorecard');

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('krikbuzz_theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // ignore
    }
    return 'light';
  });

  const [announceMode, setAnnounceMode] = useState<AnnounceMode>(() => {
    try {
      const saved = localStorage.getItem('krikbuzz_announce');
      if (saved === 'key' || saved === 'all' || saved === 'off') return saved;
    } catch {
      // ignore
    }
    return 'key';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('krikbuzz_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem('krikbuzz_announce', announceMode);
    } catch {
      // ignore
    }
  }, [announceMode]);

  const {
    match,
    balls,
    currentOverBalls,
    scorecards,
    leaderboard,
    chatMessages,
    summaries,
    myPredictions,
    setMyPredictions,
    setChatMessages,
    connectionState,
    loading,
    error,
    caughtUpCount,
    lastUpdatedAt,
    wicketFlashKey,
    announcement,
    latestPredictionNotice,
  } = useMatchStream(activeMatchId, user?.id, announceMode);

  const handleAuthSuccess = (token: string, nextUser: PublicUser) => {
    setAuthToken(token);
    setUser(nextUser);
  };

  const handleLogout = () => {
    setAuthToken(null);
    setUser(null);
  };

  const cycleAnnounceMode = () => {
    setAnnounceMode((prev) =>
      prev === 'key' ? 'all' : prev === 'all' ? 'off' : 'key'
    );
  };

  const activeOverPrediction = match
    ? myPredictions.find(
        (p) =>
          p.loop === match.currentLoop &&
          p.innings === match.currentInnings &&
          p.over === match.currentOver
      ) ?? null
    : null;

  return (
    <div className="min-h-screen overflow-x-clip bg-[var(--kb-bg)] text-[var(--kb-text)] flex flex-col">
      {/* Polite screen-reader live region (announces wickets, boundaries, over ends by default) */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement?.text ?? ''}
      </div>

      {/* Strict 3-zone Top Bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-[var(--kb-border)] bg-[var(--kb-bg)]/95 backdrop-blur-sm">
        <div className="mx-auto max-w-[1440px] h-full px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-8">
          <button
            type="button"
            onClick={() => setView('live')}
            className="text-[15px] sm:text-[18px] font-bold tracking-tight text-[var(--kb-text)] whitespace-nowrap shrink-0"
          >
            Krikbuzz<span className="hidden sm:inline"> Live</span>
          </button>

          <nav className="flex items-center gap-3 sm:gap-6 text-[13px] sm:text-[14px] font-medium text-[var(--kb-muted)]" aria-label="Main navigation">
            <button
              type="button"
              onClick={() => setView('live')}
              className={`min-h-[40px] whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                view === 'live'
                  ? 'border-[var(--kb-primary)] text-[var(--kb-text)]'
                  : 'border-transparent hover:text-[var(--kb-text)]'
              }`}
            >
              Live
            </button>
            <button
              type="button"
              onClick={() => setView('matches')}
              className={`min-h-[40px] whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                view === 'matches'
                  ? 'border-[var(--kb-primary)] text-[var(--kb-text)]'
                  : 'border-transparent hover:text-[var(--kb-text)]'
              }`}
            >
              Matches
            </button>
            <button
              type="button"
              onClick={() => setView('admin')}
              className={`min-h-[40px] whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                view === 'admin'
                  ? 'border-[var(--kb-primary)] text-[var(--kb-text)]'
                  : 'border-transparent hover:text-[var(--kb-text)]'
              }`}
            >
              Admin
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            {user ? (
              <button
                type="button"
                onClick={handleLogout}
                className="min-h-[36px] sm:min-h-[38px] px-2.5 sm:px-3.5 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] text-[12px] sm:text-[13px] font-semibold text-[var(--kb-text)] hover:border-[var(--kb-primary)] whitespace-nowrap shrink-0 transition-colors max-w-[160px] truncate"
              >
                <span className="hidden sm:inline">{user.name} · </span>Sign out
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="min-h-[36px] sm:min-h-[38px] px-3 sm:px-4 rounded-lg bg-[var(--kb-primary)] text-[var(--kb-primary-ink)] text-[12px] sm:text-[13px] font-semibold hover:opacity-90 whitespace-nowrap shrink-0 transition-opacity"
              >
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      {view === 'matches' ? (
        <MatchesView
          activeMatchId={activeMatchId}
          onSelectMatch={(id) => {
            setActiveMatchId(id);
            setView('live');
          }}
        />
      ) : view === 'admin' ? (
        <AdminView
          match={match}
          user={user}
          onRequireAuth={() => setAuthModalOpen(true)}
        />
      ) : (
        <div className="flex-1 flex flex-col pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:pb-8">
          {/* Hero Score Band + Over Strip */}
          {match ? (
            <ScoreBand
              match={match}
              currentOverBalls={currentOverBalls}
              activePrediction={activeOverPrediction}
              connectionState={connectionState}
              caughtUpCount={caughtUpCount}
              wicketFlashKey={wicketFlashKey}
            />
          ) : (
            <div className="border-b border-[var(--kb-border)]">
              <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 space-y-3">
                <div className="h-4 w-48 rounded bg-[var(--kb-surface)] animate-pulse" />
                <div className="h-12 w-64 rounded bg-[var(--kb-surface)] animate-pulse" />
                <div className="h-10 w-80 rounded bg-[var(--kb-surface)] animate-pulse" />
              </div>
            </div>
          )}

          {/* Compact Utility Strip (Theme + Screen-reader verbosity) */}
          <div className="border-b border-[var(--kb-border)] bg-[var(--kb-surface)]/40">
            <div className="mx-auto max-w-[1440px] px-4 sm:px-6 py-1.5 flex items-center justify-between gap-4 text-[12px] text-[var(--kb-muted)]">
              <span className="truncate">
                {error
                  ? error
                  : connectionState === 'reconnecting'
                    ? 'Reconnecting — showing last known score'
                    : 'Live scorebook · updates automatically'}
              </span>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={cycleAnnounceMode}
                  className="inline-flex items-center gap-1.5 min-h-[32px] text-[var(--kb-text)] hover:text-[var(--kb-primary)] whitespace-nowrap"
                >
                  {announceMode === 'off' ? (
                    <VolumeX className="h-3.5 w-3.5" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">
                    Alerts: {announceMode === 'key' ? 'Key events' : announceMode === 'all' ? 'Every ball' : 'Off'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
                  aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
                  className="inline-flex items-center gap-1.5 min-h-[32px] text-[var(--kb-text)] hover:text-[var(--kb-primary)] whitespace-nowrap"
                >
                  {theme === 'light' ? (
                    <Moon className="h-3.5 w-3.5" />
                  ) : (
                    <Sun className="h-3.5 w-3.5" />
                  )}
                  <span>{theme === 'light' ? 'Dark' : 'Light'}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Responsive Match Centre Grid */}
          <main className="mx-auto w-full max-w-[1440px] px-4 sm:px-6 pt-5 flex-1">
            {/* Desktop (1024px+): 3 columns */}
            <div className="hidden lg:grid lg:grid-cols-12 lg:gap-8 items-start">
              <div className="lg:col-span-4 xl:col-span-3">
                <ScorecardPanel
                  scorecards={scorecards}
                  connectionState={connectionState}
                  lastUpdatedAt={lastUpdatedAt}
                />
              </div>

              <div className="lg:col-span-4 xl:col-span-5">
                <BallFeed balls={balls} loading={loading} summaries={summaries} />
              </div>

              <div className="lg:col-span-4 flex flex-col gap-4 sticky top-[72px]">
                <div
                  className="grid grid-cols-3 gap-1 p-1 bg-[var(--kb-surface)] rounded-lg"
                  role="tablist"
                  aria-label="Match interaction panel"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sideTab === 'predict'}
                    onClick={() => setSideTab('predict')}
                    className={`min-h-[40px] rounded-md text-[13px] font-semibold transition-colors whitespace-nowrap ${
                      sideTab === 'predict'
                        ? 'bg-[var(--kb-bg)] text-[var(--kb-text)] shadow-sm'
                        : 'text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                    }`}
                  >
                    Predict
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sideTab === 'chat'}
                    onClick={() => setSideTab('chat')}
                    className={`min-h-[40px] rounded-md text-[13px] font-semibold transition-colors whitespace-nowrap ${
                      sideTab === 'chat'
                        ? 'bg-[var(--kb-bg)] text-[var(--kb-text)] shadow-sm'
                        : 'text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                    }`}
                  >
                    Chat
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sideTab === 'ask'}
                    onClick={() => setSideTab('ask')}
                    className={`min-h-[40px] rounded-md text-[13px] font-semibold transition-colors whitespace-nowrap ${
                      sideTab === 'ask'
                        ? 'bg-[var(--kb-bg)] text-[var(--kb-text)] shadow-sm'
                        : 'text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                    }`}
                  >
                    Ask
                  </button>
                </div>

                {sideTab === 'predict' && match && (
                  <PredictPanel
                    match={match}
                    user={user}
                    myPredictions={myPredictions}
                    leaderboard={leaderboard}
                    latestNotice={latestPredictionNotice}
                    onPredictionSaved={(pred) =>
                      setMyPredictions((prev) => [pred, ...prev])
                    }
                    onRequireAuth={() => setAuthModalOpen(true)}
                  />
                )}
                {sideTab === 'chat' && (
                  <ChatPanel
                    matchId={activeMatchId}
                    user={user}
                    messages={chatMessages}
                    onMessageSent={(msg) =>
                      setChatMessages((prev) =>
                        prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]
                      )
                    }
                    onRequireAuth={() => setAuthModalOpen(true)}
                  />
                )}
                {sideTab === 'ask' && (
                  <AskPanel
                    matchId={activeMatchId}
                    user={user}
                    onRequireAuth={() => setAuthModalOpen(true)}
                  />
                )}
              </div>
            </div>

            {/* Tablet (768px - 1023px): 2 columns */}
            <div className="hidden md:grid md:grid-cols-12 md:gap-6 lg:hidden items-start">
              <div className="md:col-span-6">
                    <BallFeed balls={balls} loading={loading} summaries={summaries} />
              </div>
              <div className="md:col-span-6 flex flex-col gap-4 sticky top-[72px]">
                <div
                  className="grid grid-cols-4 gap-1 p-1 bg-[var(--kb-surface)] rounded-lg"
                  role="tablist"
                  aria-label="Match panel"
                >
                  {(['scorecard', 'predict', 'chat', 'ask'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={tabletTab === tab}
                      onClick={() => setTabletTab(tab)}
                      className={`min-h-[40px] rounded-md text-[12px] font-semibold capitalize transition-colors whitespace-nowrap ${
                        tabletTab === tab
                          ? 'bg-[var(--kb-bg)] text-[var(--kb-text)] shadow-sm'
                          : 'text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>

                {tabletTab === 'scorecard' && (
                  <ScorecardPanel
                    scorecards={scorecards}
                    connectionState={connectionState}
                    lastUpdatedAt={lastUpdatedAt}
                  />
                )}
                {tabletTab === 'predict' && match && (
                  <PredictPanel
                    match={match}
                    user={user}
                    myPredictions={myPredictions}
                    leaderboard={leaderboard}
                    latestNotice={latestPredictionNotice}
                    onPredictionSaved={(pred) =>
                      setMyPredictions((prev) => [pred, ...prev])
                    }
                    onRequireAuth={() => setAuthModalOpen(true)}
                  />
                )}
                {tabletTab === 'chat' && (
                  <ChatPanel
                    matchId={activeMatchId}
                    user={user}
                    messages={chatMessages}
                    onMessageSent={(msg) =>
                      setChatMessages((prev) =>
                        prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]
                      )
                    }
                    onRequireAuth={() => setAuthModalOpen(true)}
                  />
                )}
                {tabletTab === 'ask' && (
                  <AskPanel
                    matchId={activeMatchId}
                    user={user}
                    onRequireAuth={() => setAuthModalOpen(true)}
                  />
                )}
              </div>
            </div>

            {/* Mobile (<768px): Active tab */}
            <div className="md:hidden space-y-8">
              {mobileTab === 'live' && (
                <>
                  <BallFeed balls={balls} loading={loading} summaries={summaries} />
                  <div className="pt-4 border-t border-[var(--kb-border)]">
                    <ScorecardPanel
                      scorecards={scorecards}
                      connectionState={connectionState}
                      lastUpdatedAt={lastUpdatedAt}
                    />
                  </div>
                </>
              )}
              {mobileTab === 'predict' && match && (
                <PredictPanel
                  match={match}
                  user={user}
                  myPredictions={myPredictions}
                  leaderboard={leaderboard}
                  latestNotice={latestPredictionNotice}
                  onPredictionSaved={(pred) =>
                    setMyPredictions((prev) => [pred, ...prev])
                  }
                  onRequireAuth={() => setAuthModalOpen(true)}
                />
              )}
              {mobileTab === 'chat' && (
                <ChatPanel
                  matchId={activeMatchId}
                  user={user}
                  messages={chatMessages}
                  onMessageSent={(msg) =>
                    setChatMessages((prev) =>
                      prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]
                    )
                  }
                  onRequireAuth={() => setAuthModalOpen(true)}
                />
              )}
              {mobileTab === 'ask' && (
                <AskPanel
                  matchId={activeMatchId}
                  user={user}
                  onRequireAuth={() => setAuthModalOpen(true)}
                />
              )}
            </div>
          </main>

          {/* Fixed Bottom Tab Bar (Mobile only, compact height) */}
          <nav
            aria-label="Match views"
            className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-[var(--kb-border)] bg-[var(--kb-bg)]/95 backdrop-blur-md grid grid-cols-4 items-center pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]"
          >
            {(
              [
                { id: 'live', label: 'Live', Icon: Activity },
                { id: 'predict', label: 'Predict', Icon: Trophy },
                { id: 'chat', label: 'Chat', Icon: MessageSquare },
                { id: 'ask', label: 'Ask', Icon: HelpCircle },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = mobileTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMobileTab(id)}
                  aria-current={active ? 'page' : undefined}
                  className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors ${
                    active ? 'text-[var(--kb-primary)]' : 'text-[var(--kb-muted)]'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      )}

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={handleAuthSuccess}
      />
    </div>
  );
}
