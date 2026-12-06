import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useParams, useLocation, Link } from 'react-router-dom';
import { Navbar } from '../components/Navbar';
import { Scoreboard } from '../components/Scoreboard';
import { RecentEvents } from '../components/RecentEvents';
import { ScoringControls } from '../components/ScoringControls';
import { ScorerActions } from '../components/ScorerActions';
import { InningsBreakCard } from '../components/InningsBreakCard';
import { MatchResultCard } from '../components/MatchResultCard';
import { ShareModal } from '../components/ShareModal';
import { NetworkBanner } from '../components/NetworkBanner';
import { SyncBar } from '../components/SyncBar';
import {
  getMatch,
  joinAsScorer,
  leaveScorer,
  scoreEvent,
  endInnings,
  startInnings,
  undoLastEvent,
} from '../api/matches';
import type { Match, EventType, ScoringEventRequest, SyncStatus } from '../types/match';
import { projectMatchState } from '../utils/optimisticScoring';

function generateClientEventId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;
}

export const MatchPage: React.FC = () => {
  const { matchId: paramMatchId } = useParams<{ matchId: string }>();
  const matchId = Number(paramMatchId);

  const location = useLocation();
  const isNewMatch = Boolean(location.state?.isNewMatch);

  // Authoritative server state
  const [confirmedMatch, setConfirmedMatch] = useState<Match | null>(null);

  // Pending optimistic scoring events queue
  const [pendingQueue, setPendingQueue] = useState<ScoringEventRequest[]>([]);
  const pendingQueueRef = useRef<ScoringEventRequest[]>([]);

  // Sync state
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('SYNCED');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);

  // Initial & error states
  const [initialLoading, setInitialLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [networkError, setNetworkError] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Modals & Action States
  const [shareModalOpen, setShareModalOpen] = useState(isNewMatch);
  const [isJoiningScorer, setIsJoiningScorer] = useState(false);
  const [scorerConflictMessage, setScorerConflictMessage] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const isProcessingQueueRef = useRef(false);

  // Derived optimistic match projection
  const displayedMatch = useMemo(() => {
    return projectMatchState(confirmedMatch, pendingQueue);
  }, [confirmedMatch, pendingQueue]);

  // Fetch authoritative match state from server
  const fetchMatchState = useCallback(async (isSilent = false) => {
    if (!matchId || isNaN(matchId)) {
      setNotFound(true);
      setInitialLoading(false);
      return;
    }

    try {
      const data = await getMatch(matchId);
      if (!isMountedRef.current) return;
      setConfirmedMatch(data);
      setLastSyncedAt(new Date());
      setNetworkError(false);
      setNotFound(false);
    } catch (err: any) {
      if (!isMountedRef.current) return;
      if (err.response?.status === 404) {
        setNotFound(true);
      } else {
        setNetworkError(true);
      }
    } finally {
      if (!isSilent && isMountedRef.current) {
        setInitialLoading(false);
      }
    }
  }, [matchId]);

  // Initial load on mount
  useEffect(() => {
    isMountedRef.current = true;
    fetchMatchState(false);

    return () => {
      isMountedRef.current = false;
    };
  }, [fetchMatchState]);

  // Sequential queue processor: sends pending scoring requests one by one
  const processQueue = useCallback(async () => {
    if (isProcessingQueueRef.current) return;
    if (!matchId || isNaN(matchId)) return;

    isProcessingQueueRef.current = true;

    try {
      while (pendingQueueRef.current.length > 0) {
        const nextEvent = pendingQueueRef.current[0];
        setSyncStatus('SYNCING');
        setSyncError(null);

        try {
          const updatedMatch = await scoreEvent(matchId, nextEvent);
          if (!isMountedRef.current) return;

          // Event confirmed by server: update base state and remove from queue
          setConfirmedMatch(updatedMatch);
          setLastSyncedAt(new Date());

          const nextQueue = pendingQueueRef.current.filter(
            (item) => item.client_event_id !== nextEvent.client_event_id
          );
          pendingQueueRef.current = nextQueue;
          setPendingQueue(nextQueue);
        } catch (err: unknown) {
          if (!isMountedRef.current) return;

          const axiosErr = err as {
            response?: { status?: number; data?: { detail?: string } };
          };
          const status = axiosErr.response?.status;
          if (status === 403) {
            // Scorer role revoked or session expired
            setActionError('Your scorer session is no longer active.');
            setSyncStatus('ERROR');
            setSyncError('Scorer session expired');
            pendingQueueRef.current = [];
            setPendingQueue([]);
            await fetchMatchState(true);
            return;
          } else if (status === 400) {
            // Definite rejection (e.g. innings already completed)
            setActionError(
              axiosErr.response?.data?.detail || 'Scoring action rejected by server.'
            );
            setSyncStatus('ERROR');
            setSyncError('Action rejected');
            pendingQueueRef.current = [];
            setPendingQueue([]);
            await fetchMatchState(true);
            return;
          } else {
            // Network failure or timeout: keep event in queue for idempotent retry
            setSyncStatus('ERROR');
            setSyncError('Connection issue. Delivery waiting to sync.');
            return;
          }
        }
      }

      if (isMountedRef.current && pendingQueueRef.current.length === 0) {
        setSyncStatus('SYNCED');
        setSyncError(null);
      }
    } finally {
      isProcessingQueueRef.current = false;
    }
  }, [matchId, fetchMatchState]);

  // Trigger queue processing whenever items exist
  const triggerQueue = useCallback(() => {
    setTimeout(() => {
      processQueue();
    }, 0);
  }, [processQueue]);

  // Retry unconfirmed events
  const handleRetry = () => {
    setSyncError(null);
    setSyncStatus('SYNCING');
    processQueue();
  };

  // Manual score sync (polling button)
  const handleManualSync = async () => {
    if (isSyncing) return;
    try {
      setIsSyncing(true);
      await fetchMatchState(true);
      if (isMountedRef.current && pendingQueueRef.current.length === 0) {
        setSyncStatus('SYNCED');
        setSyncError(null);
      }
    } finally {
      if (isMountedRef.current) {
        setIsSyncing(false);
      }
    }
  };

  // Join as Scorer
  const handleJoinScorer = async (force: boolean = false) => {
    setActionError(null);
    setScorerConflictMessage(null);
    try {
      setIsJoiningScorer(true);
      await joinAsScorer(matchId, force);
      await fetchMatchState(true);
    } catch (err: any) {
      if (err.response?.status === 409) {
        setScorerConflictMessage('Someone else is currently scoring this match.');
      } else if (err.response?.status === 400) {
        setActionError(err.response?.data?.detail || 'Cannot join as scorer.');
      } else {
        setActionError('Failed to join as scorer. Please try again.');
      }
    } finally {
      setIsJoiningScorer(false);
    }
  };

  // Leave Scorer
  const handleLeaveScorer = async () => {
    setActionError(null);
    try {
      await leaveScorer(matchId);
      await fetchMatchState(true);
    } catch (err: any) {
      setActionError(
        err.response?.data?.detail || 'Failed to leave scorer role.'
      );
      await fetchMatchState(true);
    }
  };

  // Score delivery event - optimistic 0ms update + sequential queue
  const handleScoreEvent = async (type: EventType, runs?: number) => {
    if (
      !displayedMatch ||
      (displayedMatch.status !== 'INNINGS_1' &&
        displayedMatch.status !== 'INNINGS_2')
    ) {
      return;
    }

    setActionError(null);

    const clientEventId = generateClientEventId();
    const newEvent: ScoringEventRequest = {
      type,
      runs,
      client_event_id: clientEventId,
    };

    // 0ms immediate update: push to pendingQueue (which triggers displayedMatch useMemo)
    const nextQueue = [...pendingQueueRef.current, newEvent];
    pendingQueueRef.current = nextQueue;
    setPendingQueue(nextQueue);
    setSyncStatus('SYNCING');

    // Process asynchronously in sequence
    triggerQueue();
  };

  // Undo last ball (only allowed when pending queue is clear)
  const handleUndo = async () => {
    if (pendingQueue.length > 0) {
      setActionError('Please wait for pending deliveries to sync before undoing.');
      return;
    }

    setActionError(null);
    try {
      setIsSyncing(true);
      const updatedMatch = await undoLastEvent(matchId);
      if (!isMountedRef.current) return;
      setConfirmedMatch(updatedMatch);
      setLastSyncedAt(new Date());
    } catch (err: any) {
      if (!isMountedRef.current) return;
      setActionError(err.response?.data?.detail || 'Cannot undo delivery.');
      await fetchMatchState(true);
    } finally {
      if (isMountedRef.current) {
        setIsSyncing(false);
      }
    }
  };

  // End innings manually
  const handleEndInnings = async () => {
    if (pendingQueue.length > 0) {
      setActionError('Please wait for pending deliveries to sync before ending the innings.');
      return;
    }

    setActionError(null);
    try {
      setIsSyncing(true);
      const updatedMatch = await endInnings(matchId);
      if (!isMountedRef.current) return;
      setConfirmedMatch(updatedMatch);
      setLastSyncedAt(new Date());
    } catch (err: any) {
      if (!isMountedRef.current) return;
      setActionError(err.response?.data?.detail || 'Failed to end innings.');
      await fetchMatchState(true);
    } finally {
      if (isMountedRef.current) {
        setIsSyncing(false);
      }
    }
  };

  // Start second innings
  const handleStartSecondInnings = async () => {
    setActionError(null);
    try {
      setIsSyncing(true);
      const updatedMatch = await startInnings(matchId);
      if (!isMountedRef.current) return;
      setConfirmedMatch(updatedMatch);
      setLastSyncedAt(new Date());
    } catch (err: any) {
      if (!isMountedRef.current) return;
      setActionError(
        err.response?.data?.detail || 'Failed to start second innings.'
      );
      await fetchMatchState(true);
    } finally {
      if (isMountedRef.current) {
        setIsSyncing(false);
      }
    }
  };

  // Render 404
  if (notFound) {
    return (
      <div className="min-h-screen flex flex-col bg-[#f3f2f8] text-black">
        <Navbar />
        <main className="flex-1 flex items-center justify-center p-6 text-center">
          <div className="max-w-sm space-y-3 rounded-2xl border-2 border-black bg-white p-6 shadow-[3px_3px_0px_#000]">
            <h1 className="text-lg font-black text-black">Match Not Found</h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              The link may be invalid or the match no longer exists.
            </p>
            <div className="pt-2">
              <Link
                to="/"
                className="rounded-xl border-2 border-black bg-[#ffd260] px-4 py-2 text-xs font-black text-black shadow-[2px_2px_0px_#000]"
              >
                Go Home
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // Render Initial Skeleton
  if (initialLoading || !displayedMatch) {
    return (
      <div className="min-h-screen flex flex-col bg-[#f3f2f8] text-black">
        <Navbar />
        <main className="flex-1 flex items-center justify-center p-4">
          <div className="w-full max-w-md space-y-3">
            <div className="h-28 rounded-2xl border-2 border-black/20 bg-white/60 animate-pulse" />
            <div className="h-10 rounded-xl border-2 border-black/20 bg-white/60 animate-pulse" />
            <div className="h-36 rounded-2xl border-2 border-black/20 bg-white/60 animate-pulse" />
          </div>
        </main>
      </div>
    );
  }

  const isScorer = displayedMatch.viewer_role === 'SCORER';
  const isMatchComplete = displayedMatch.status === 'COMPLETED';
  const isInningsBreak = displayedMatch.status === 'INNINGS_BREAK';
  const isLiveInnings =
    displayedMatch.status === 'INNINGS_1' || displayedMatch.status === 'INNINGS_2';

  return (
    <div className="min-h-screen flex flex-col bg-[#f3f2f8] text-black pb-4">
      <Navbar
        matchId={displayedMatch.match_id}
        role={displayedMatch.viewer_role}
        onShareClick={() => setShareModalOpen(true)}
      />

      <main
        className={`mx-auto w-full max-w-md flex-1 px-3 sm:px-4 py-3 ${
          isScorer ? 'space-y-2' : 'space-y-3'
        }`}
      >
        {/* Network Retry Notification */}
        <NetworkBanner isRetrying={networkError} />

        {/* Transient Action Error */}
        {actionError && (
          <div className="rounded-xl border border-black bg-[#fee2e2] p-2 text-xs font-bold text-black flex items-center justify-between gap-2 shadow-[1px_1px_0px_#000]">
            <span>{actionError}</span>
            <button
              onClick={() => setActionError(null)}
              className="font-bold text-black hover:opacity-60"
            >
              ✕
            </button>
          </div>
        )}

        {/* Scorer Conflict Alert */}
        {scorerConflictMessage && (
          <div className="rounded-xl border-2 border-black bg-white p-3 text-center space-y-2 shadow-[2px_2px_0px_#000]">
            <p className="text-xs font-bold text-black">
              {scorerConflictMessage}
            </p>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setScorerConflictMessage(null)}
                className="rounded-lg border border-black bg-white px-2.5 py-1 text-xs font-bold text-black hover:bg-slate-50"
              >
                View Only
              </button>
              <button
                type="button"
                disabled={isJoiningScorer}
                onClick={() => handleJoinScorer(true)}
                className="rounded-lg border-2 border-black bg-[#ffd260] px-3 py-1 text-xs font-black text-black shadow-[1.5px_1.5px_0px_#000] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none hover:bg-[#ffca40] transition-all disabled:opacity-50"
              >
                {isJoiningScorer ? 'Taking Over...' : 'Take Over Scorer'}
              </button>
            </div>
          </div>
        )}

        {/* Scoreboard Display (compact in scorer mode for zero-scroll viewport) */}
        <Scoreboard match={displayedMatch} compact={isScorer && isLiveInnings} />

        {/* Sync Bar: Visible with real-time sync indicators and retry CTA */}
        <SyncBar
          lastSyncedAt={lastSyncedAt}
          isSyncing={isSyncing}
          onSync={handleManualSync}
          syncStatus={syncStatus}
          pendingCount={pendingQueue.length}
          onRetry={handleRetry}
          errorMessage={syncError}
          compact={isScorer && isLiveInnings}
        />

        {/* Recent Scoring Balls */}
        <RecentEvents events={displayedMatch.recent_events || []} />

        {/* Innings Break Mode */}
        {isInningsBreak && (
          <InningsBreakCard
            match={displayedMatch}
            onStartSecondInnings={handleStartSecondInnings}
          />
        )}

        {/* Match Completed Mode */}
        {isMatchComplete && <MatchResultCard match={displayedMatch} />}

        {/* Viewer CTA: Join as Scorer (Only if match not completed) */}
        {!isScorer && !isMatchComplete && (
          <div className="rounded-2xl border-2 border-black bg-white p-4 text-center space-y-2 shadow-[3px_3px_0px_#000]">
            <div className="text-xs font-bold text-slate-500">
              {displayedMatch.scorer_active
                ? 'A scorer is currently recording this match.'
                : 'No active scorer.'}
            </div>
            <button
              type="button"
              disabled={isJoiningScorer}
              onClick={() => handleJoinScorer(false)}
              className="w-full rounded-xl border-2 border-black bg-[#ffd260] py-2 px-4 text-xs font-black text-black shadow-[2px_2px_0px_#000] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none hover:bg-[#ffca40] transition-all disabled:opacity-50"
            >
              {isJoiningScorer ? 'Joining...' : 'Score This Match'}
            </button>
          </div>
        )}

        {/* Scorer Controls & Actions (Only during live innings) */}
        {isScorer && isLiveInnings && (
          <div className="space-y-2 pt-0.5">
            <ScoringControls
              onScore={handleScoreEvent}
              disabled={false}
            />

            <ScorerActions
              onUndo={handleUndo}
              onEndInnings={handleEndInnings}
              onLeaveScorer={handleLeaveScorer}
              disabled={pendingQueue.length > 0}
            />
          </div>
        )}

        {/* If Scorer during Innings Break or Completed: allow leaving scorer role */}
        {isScorer && !isLiveInnings && (
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={handleLeaveScorer}
              className="rounded-xl border border-black bg-white px-3 py-1 text-xs font-bold text-black shadow-[1px_1px_0px_#000] hover:bg-slate-50"
            >
              Leave Scorer Role
            </button>
          </div>
        )}
      </main>

      {/* Reusable Share Modal */}
      <ShareModal
        matchId={displayedMatch.match_id}
        isOpen={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
      />
    </div>
  );
};
