import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BallRecord,
  ChatMessageRecord,
  InningsScorecard,
  InningsSummary,
  LeaderboardPayload,
  MatchMeta,
  PredictionRecord,
  WsMessage,
} from '../shared/types';
import { computeScorecard } from '../shared/scoring';
import { api } from './api';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

interface CachedSnapshot {
  match: MatchMeta;
  scorecards: InningsScorecard[];
  updatedAt: string;
}

const OFFLINE_CACHE_PREFIX = 'krikbuzz_scorecard_';

function saveOfflineSnapshot(matchId: string, snap: CachedSnapshot) {
  try {
    localStorage.setItem(`${OFFLINE_CACHE_PREFIX}${matchId}`, JSON.stringify(snap));
  } catch {
    // Ignore storage quota errors
  }
}

function loadOfflineSnapshot(matchId: string): CachedSnapshot | null {
  try {
    const raw = localStorage.getItem(`${OFFLINE_CACHE_PREFIX}${matchId}`);
    if (!raw) return null;
    return JSON.parse(raw) as CachedSnapshot;
  } catch {
    return null;
  }
}

export interface StreamAnnouncement {
  id: number;
  text: string;
  kind: 'wicket' | 'boundary' | 'over' | 'info';
}

export function useMatchStream(
  matchId: string,
  currentUserId?: string,
  announceMode: 'key' | 'all' | 'off' = 'key'
) {
  const [match, setMatch] = useState<MatchMeta | null>(null);
  const [balls, setBalls] = useState<BallRecord[]>([]); // newest first
  const [scorecards, setScorecards] = useState<InningsScorecard[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardPayload>({
    entries: [],
    yourRank: null,
  });
  const [chatMessages, setChatMessages] = useState<ChatMessageRecord[]>([]);
  const [summaries, setSummaries] = useState<InningsSummary[]>([]);
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [caughtUpCount, setCaughtUpCount] = useState(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [wicketFlashKey, setWicketFlashKey] = useState(0);
  const [announcement, setAnnouncement] = useState<StreamAnnouncement | null>(null);
  const [latestPredictionNotice, setLatestPredictionNotice] = useState<{
    over: number;
    actualRuns: number;
    points: number;
    bucket: string;
  } | null>(null);

  const lastSeqRef = useRef<number>(0);
  const loopBallsRef = useRef<BallRecord[]>([]); // chronological for scorecard recompute
  const seenSeqsRef = useRef<Set<number>>(new Set());
  const retryAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const fetchingGapRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const announceIdRef = useRef(0);

  const currentUserIdRef = useRef(currentUserId);
  currentUserIdRef.current = currentUserId;
  const announceModeRef = useRef(announceMode);
  announceModeRef.current = announceMode;

  const pushAnnouncement = useCallback(
    (text: string, kind: StreamAnnouncement['kind']) => {
      const mode = announceModeRef.current;
      if (mode === 'off') return;
      if (mode === 'key' && kind === 'info') return;
      announceIdRef.current += 1;
      setAnnouncement({ id: announceIdRef.current, text, kind });
    },
    []
  );

  const recomputeScorecardsFromRef = useCallback((meta: MatchMeta) => {
    const loopBalls = loopBallsRef.current.filter((b) => b.loop === meta.currentLoop);
    const cards: InningsScorecard[] = [
      computeScorecard(
        1,
        loopBalls,
        meta.teams[0],
        meta.teams[1],
        meta.currentInnings === 1 ? meta.striker : undefined,
        meta.currentInnings === 1 ? meta.nonStriker : undefined,
        meta.currentInnings === 1 ? meta.bowler : undefined
      ),
    ];
    if (meta.currentInnings === 2) {
      cards.push(
        computeScorecard(
          2,
          loopBalls,
          meta.teams[1],
          meta.teams[0],
          meta.striker,
          meta.nonStriker,
          meta.bowler
        )
      );
    }
    setScorecards(cards);
    const updatedAt = new Date().toISOString();
    setLastUpdatedAt(updatedAt);
    saveOfflineSnapshot(meta.id, { match: meta, scorecards: cards, updatedAt });
  }, []);

  const ingestBall = useCallback(
    (ball: BallRecord, meta: MatchMeta, fromCatchup = false, authoritativeScorecards?: InningsScorecard[]) => {
      if (seenSeqsRef.current.has(ball.seq)) return false;
      seenSeqsRef.current.add(ball.seq);

      // Reset chronological buffer cleanly if loop rolled forward
      if (
        loopBallsRef.current.length > 0 &&
        loopBallsRef.current[0].loop !== ball.loop
      ) {
        loopBallsRef.current = [];
      }

      loopBallsRef.current.push(ball);
      loopBallsRef.current.sort((a, b) => a.seq - b.seq);
      if (loopBallsRef.current.length > 300) {
        loopBallsRef.current = loopBallsRef.current.slice(-300);
      }

      lastSeqRef.current = Math.max(lastSeqRef.current, ball.seq);

      setMatch(meta);
      setBalls((prev) => {
        if (prev.some((p) => p.seq === ball.seq)) return prev;
        const next = [ball, ...prev];
        next.sort((a, b) => b.seq - a.seq);
        return next.slice(0, 80);
      });
      if (authoritativeScorecards) {
        setScorecards(authoritativeScorecards);
        const updatedAt = new Date().toISOString();
        setLastUpdatedAt(updatedAt);
        saveOfflineSnapshot(meta.id, { match: meta, scorecards: authoritativeScorecards, updatedAt });
      } else {
        recomputeScorecardsFromRef(meta);
      }

      if (!fromCatchup) {
        if (ball.wicketType !== 'none') {
          setWicketFlashKey((k) => k + 1);
          pushAnnouncement(
            `Wicket! ${ball.playerOut ?? ball.batter} out, ${ball.scoreAfter.runs} for ${ball.scoreAfter.wickets}`,
            'wicket'
          );
        } else if (ball.runsBat === 6) {
          pushAnnouncement(
            `Six runs to ${ball.batter}, score ${ball.scoreAfter.runs} for ${ball.scoreAfter.wickets}`,
            'boundary'
          );
        } else if (ball.runsBat === 4) {
          pushAnnouncement(
            `Four runs to ${ball.batter}, score ${ball.scoreAfter.runs} for ${ball.scoreAfter.wickets}`,
            'boundary'
          );
        } else if (
          ball.extraType !== 'wide' &&
          ball.extraType !== 'no_ball' &&
          ball.legalBallInOver === 6
        ) {
          pushAnnouncement(
            `End of over ${ball.over}. Score ${ball.scoreAfter.runs} for ${ball.scoreAfter.wickets}.`,
            'over'
          );
        } else {
          pushAnnouncement(ball.commentary ?? `${ball.runsBat} runs`, 'info');
        }
      }
      return true;
    },
    [pushAnnouncement, recomputeScorecardsFromRef]
  );

  const fillSequenceGap = useCallback(
    async (sinceSeq: number) => {
      if (fetchingGapRef.current) return;
      fetchingGapRef.current = true;
      try {
        const res = await api.getBallsSince(matchId, sinceSeq);
        let added = 0;
        for (const b of res.balls) {
          if (!seenSeqsRef.current.has(b.seq)) {
            seenSeqsRef.current.add(b.seq);
            loopBallsRef.current.push(b);
            added++;
          }
        }
        if (added > 0) {
          loopBallsRef.current.sort((a, b) => a.seq - b.seq);
          const newest = loopBallsRef.current[loopBallsRef.current.length - 1];
          lastSeqRef.current = Math.max(lastSeqRef.current, newest.seq);
          setBalls([...loopBallsRef.current].reverse().slice(0, 80));
          setCaughtUpCount(added);
          window.setTimeout(() => setCaughtUpCount(0), 3500);
          const fresh = await api.getMatchState(matchId);
          setMatch(fresh.match);
          setScorecards(fresh.scorecards);
        }
      } catch {
        // Silent; WS reconnect handles retry
      } finally {
        fetchingGapRef.current = false;
      }
    },
    [matchId]
  );

  // Refresh personal predictions & leaderboard rank when user signs in/out
  const refreshUserMatchData = useCallback(async () => {
    try {
      const lb = await api.getLeaderboard(matchId);
      setLeaderboard(lb);
      if (currentUserIdRef.current) {
        const preds = await api.getMyPredictions(matchId);
        setMyPredictions(preds.predictions);
      } else {
        setMyPredictions([]);
      }
    } catch {
      // ignore
    }
  }, [matchId]);

  useEffect(() => {
    void refreshUserMatchData();
  }, [currentUserId, matchId, refreshUserMatchData]);

  // Initial load + WebSocket lifecycle
  useEffect(() => {
    let cancelled = false;
    seenSeqsRef.current.clear();
    loopBallsRef.current = [];
    lastSeqRef.current = 0;
    retryAttemptRef.current = 0;

    setLoading(true);
    setError(null);
    setConnectionState('connecting');

    const cached = loadOfflineSnapshot(matchId);
    if (cached) {
      setMatch(cached.match);
      setScorecards(cached.scorecards);
      setLastUpdatedAt(cached.updatedAt);
    }

    const connectWs = () => {
      if (cancelled) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const since = lastSeqRef.current;
      const wsUrl = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        retryAttemptRef.current = 0;
        setConnectionState('connected');
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        let msg: WsMessage;
        try {
          msg = JSON.parse(event.data as string) as WsMessage;
        } catch {
          return;
        }

        if (msg.type === 'match_meta') {
          setMatch(msg.match);
          return;
        }

        if (msg.type === 'ball') {
          const prevSeq = lastSeqRef.current;
          // Gap detection: if a seq was skipped, trigger REST catch-up
          if (prevSeq > 0 && msg.ball.seq > prevSeq + 1) {
            void fillSequenceGap(prevSeq);
          }
          const wasCaughtUp = prevSeq > 0 && msg.ball.seq <= prevSeq + 1 && connectionState === 'reconnecting';
          ingestBall(msg.ball, msg.match, wasCaughtUp, msg.scorecards);
          return;
        }

        if (msg.type === 'commentary') {
          setBalls((prev) =>
            prev.map((b) =>
              b.seq === msg.seq
                ? { ...b, commentary: msg.text, commentarySource: msg.source }
                : b
            )
          );
          return;
        }

        if (msg.type === 'chat') {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message].slice(-80);
          });
          return;
        }

        if (msg.type === 'summary') {
          setSummaries((prev) => [
            ...prev.filter((item) => !(item.loop === msg.summary.loop && item.innings === msg.summary.innings)),
            msg.summary,
          ]);
          return;
        }

        if (msg.type === 'prediction_result') {
          const uid = currentUserIdRef.current;
          if (uid) {
            const mine = msg.results.find((r) => r.userId === uid);
            if (mine) {
              setMyPredictions((prev) =>
                prev.map((p) => (p.id === mine.id ? mine : p))
              );
              setLatestPredictionNotice({
                over: msg.over,
                actualRuns: msg.actualRuns,
                points: mine.points ?? 0,
                bucket: mine.bucket,
              });
              window.setTimeout(() => setLatestPredictionNotice(null), 6000);
            }
          }
          return;
        }

        if (msg.type === 'leaderboard') {
          setLeaderboard((prev) => {
            const uid = currentUserIdRef.current;
            const yourRank = uid
              ? msg.leaderboard.entries.find((e) => e.userId === uid) ?? prev.yourRank
              : null;
            return { entries: msg.leaderboard.entries, yourRank };
          });
          return;
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        setConnectionState('reconnecting');
        const attempt = retryAttemptRef.current++;
        const baseDelay = Math.min(10000, 600 * Math.pow(1.6, attempt));
        const jitter = Math.random() * 450;
        reconnectTimerRef.current = window.setTimeout(connectWs, baseDelay + jitter);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    const loadInitial = async () => {
      try {
        const state = await api.getMatchState(matchId);
        if (cancelled) return;
        const chronological = [...state.recentBalls].sort((a, b) => a.seq - b.seq);
        loopBallsRef.current = chronological;
        seenSeqsRef.current = new Set(chronological.map((b) => b.seq));
        lastSeqRef.current = state.match.latestSeq;

        setMatch(state.match);
        setBalls(state.recentBalls);
        setScorecards(state.scorecards);
        setLeaderboard(state.leaderboard);
        setChatMessages(state.chatMessages);
        setSummaries(state.summaries);
        setLastUpdatedAt(state.updatedAt);
        saveOfflineSnapshot(matchId, {
          match: state.match,
          scorecards: state.scorecards,
          updatedAt: state.updatedAt,
        });
        setLoading(false);
        connectWs();
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        setConnectionState('offline');
        setError(err instanceof Error ? err.message : 'Unable to reach match server.');
        reconnectTimerRef.current = window.setTimeout(loadInitial, 3000);
      }
    };

    void loadInitial();

    return () => {
      cancelled = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
    };
  }, [matchId, fillSequenceGap, ingestBall]);

  const currentOverBalls = match
    ? balls
        .filter(
          (b) =>
            b.loop === match.currentLoop &&
            b.innings === match.currentInnings &&
            b.over === match.currentOver
        )
        .sort((a, b) => a.seq - b.seq)
    : [];

  return {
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
    refreshUserMatchData,
  };
}
