import React from 'react';
import type { SyncStatus } from '../types/match';

interface SyncBarProps {
  lastSyncedAt: Date | null;
  isSyncing: boolean;
  onSync: () => Promise<void>;
  compact?: boolean;
  syncStatus?: SyncStatus;
  pendingCount?: number;
  onRetry?: () => void;
  errorMessage?: string | null;
}

export const SyncBar: React.FC<SyncBarProps> = ({
  lastSyncedAt,
  isSyncing,
  onSync,
  compact = false,
  syncStatus = 'SYNCED',
  pendingCount = 0,
  onRetry,
  errorMessage,
}) => {
  const formatTime = (date: Date | null) => {
    if (!date) return 'Not synced yet';
    return date.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  const isPendingSync = syncStatus === 'SYNCING' || pendingCount > 0;
  const isError = syncStatus === 'ERROR';

  return (
    <div
      className={`flex items-center justify-between rounded-xl border border-black bg-white px-3 py-1.5 shadow-[1.5px_1.5px_0px_#000] transition-colors ${
        isError ? 'bg-amber-50 border-amber-600' : ''
      } ${compact ? 'text-[11px]' : 'text-xs'}`}
    >
      <div className="flex items-center gap-1.5 font-medium truncate mr-2">
        {isError ? (
          <>
            <span className="inline-block h-2 w-2 rounded-full bg-amber-500 ring-2 ring-amber-200 shrink-0" />
            <span className="text-amber-800 font-bold truncate">
              {errorMessage || `Connection issue (${pendingCount} unconfirmed)`}
            </span>
          </>
        ) : isPendingSync ? (
          <>
            <span className="inline-block h-2 w-2 rounded-full bg-blue-500 animate-pulse ring-2 ring-blue-200 shrink-0" />
            <span className="text-blue-700 font-bold">
              Syncing… {pendingCount > 1 ? `(${pendingCount} pending)` : ''}
            </span>
          </>
        ) : (
          <>
            <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-emerald-200 shrink-0" />
            <span className="text-slate-600">
              Synced at{' '}
              <strong className="font-bold text-black">
                {formatTime(lastSyncedAt)}
              </strong>
            </span>
          </>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {isError && onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className={`flex items-center gap-1 rounded-lg border border-black bg-amber-400 px-2 py-0.5 font-black text-black shadow-[1px_1px_0px_#000] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none hover:bg-amber-300 transition-all ${
              compact ? 'text-[10px]' : 'text-xs'
            }`}
          >
            Retry
          </button>
        )}

        <button
          type="button"
          disabled={isSyncing || isPendingSync}
          onClick={onSync}
          className={`flex items-center gap-1.5 rounded-lg border border-black bg-[#ffd260] px-2.5 py-1 font-black text-black shadow-[1px_1px_0px_#000] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none hover:bg-[#ffca40] transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
            compact ? 'text-[10px]' : 'text-xs'
          }`}
          title="Fetch latest scores"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`h-3.5 w-3.5 shrink-0 ${isSyncing ? 'animate-spin' : ''}`}
          >
            <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />
          </svg>
          <span>{isSyncing ? 'Syncing...' : 'Sync'}</span>
        </button>
      </div>
    </div>
  );
};
