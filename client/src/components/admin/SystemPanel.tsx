import { useCallback, useEffect, useMemo, useState } from 'react';
import { u } from '../../api';
import { useI18n } from '../../i18n';
import type { DashboardStats, OpLogEntry } from './admin-types';
import { Activity, BarChart, ExternalLink, Film, RefreshCw, Search, Trash2, Users, Zap } from '../Icons';

interface SystemPanelProps {
  stats: DashboardStats;
  getAuthHeaders: () => Record<string, string>;
  onStatsRefresh: () => void;
  onNotice: (message: string) => void;
  formatDuration: (seconds: number) => string;
}

export function SystemPanel({
  stats,
  getAuthHeaders,
  onStatsRefresh,
  onNotice,
  formatDuration,
}: SystemPanelProps) {
  const { lang } = useI18n();
  const ar = lang === 'ar';

  const [confirmRoomId, setConfirmRoomId] = useState<string | null>(null);
  const [confirmResetTelemetry, setConfirmResetTelemetry] = useState(false);

  const [logs, setLogs] = useState<OpLogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logLevel, setLogLevel] = useState<'all' | 'warn' | 'error'>('all');
  const [logSearch, setLogSearch] = useState('');

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const res = await fetch(u('/api/admin/logs?limit=120'), { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        setLogs(Array.isArray(data.logs) ? data.logs : []);
      }
    } catch {
      /* ignore transient fetch failure */
    } finally {
      setLogsLoading(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return logs.filter((entry) => {
      if (logLevel !== 'all' && entry.level !== logLevel) return false;
      if (q && !`${entry.scope} ${entry.message}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [logs, logLevel, logSearch]);

  const clearCache = async () => {
    try {
      const res = await fetch(u('/api/admin/clear-cache'), { method: 'POST', headers: getAuthHeaders() });
      if (res.ok) {
        onNotice(ar ? 'تم مسح كاش البث والمزودات والصفحة الرئيسية بنجاح' : 'Stream, provider, and discovery caches flushed');
        onStatsRefresh();
      }
    } catch (e: any) {
      onNotice(e?.message || 'Failed to clear cache');
    }
  };

  const rescanLibrary = async () => {
    try {
      const res = await fetch(u('/api/library/rescan'), { method: 'POST', headers: getAuthHeaders() });
      if (res.ok) {
        onNotice(ar ? 'بدأ فحص المكتبة في الخلفية...' : 'Library scan started...');
      }
    } catch (e: any) {
      onNotice(e?.message || 'Failed to start library scan');
    }
  };

  const resetTelemetry = async () => {
    try {
      const res = await fetch(u('/api/admin/telemetry/reset'), { method: 'POST', headers: getAuthHeaders() });
      if (res.ok) {
        setConfirmResetTelemetry(false);
        onNotice(ar ? 'تم تصفير بيانات التحليلات بنجاح' : 'Telemetry history reset');
        onStatsRefresh();
      }
    } catch (e: any) {
      onNotice(e?.message || 'Failed to reset telemetry');
    }
  };

  const closeRoom = async (roomId: string) => {
    try {
      const res = await fetch(u(`/api/admin/rooms/${encodeURIComponent(roomId)}/close`), {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        setConfirmRoomId(null);
        onNotice(ar ? `تم إنهاء الغرفة ${roomId}` : `Room ${roomId} closed`);
        onStatsRefresh();
      }
    } catch (e: any) {
      onNotice(e?.message || 'Failed to close room');
    }
  };

  const runtime = stats.runtime;

  return (
    <div className="space-y-6">
      {/* Runtime Performance & HTTP Pool Vitals */}
      {(runtime || stats.system) && (
        <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <BarChart className="size-4 text-emerald-400" />
              <h2 className="font-display text-base font-bold text-bone">
                {ar ? 'أداء الخادم ومجمع الاتصالات (Runtime Vitals)' : 'Runtime Performance & Connection Pool'}
              </h2>
            </div>
            {stats.system && (
              <span className="font-mono text-xs text-dust">
                {stats.system.nodeVersion} · {stats.system.platform}
              </span>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 font-mono">
            <div className="rounded-xl border border-white/10 bg-black/35 p-3.5">
              <span className="text-[11px] text-dust block">{ar ? 'استهلاك الذاكرة (RSS)' : 'Memory RSS / Heap'}</span>
              <p className="mt-1 text-lg font-bold tabular-nums text-gilt">
                {runtime?.memory.rssMb ?? stats.system?.memory.rssMb ?? 0} MB
              </p>
              <span className="text-[11px] tabular-nums text-dust">
                Heap: {runtime?.memory.heapUsedMb ?? stats.system?.memory.heapUsedMb ?? 0} / {runtime?.memory.heapTotalMb ?? stats.system?.memory.heapTotalMb ?? 0} MB
              </span>
            </div>

            <div className="rounded-xl border border-white/10 bg-black/35 p-3.5">
              <span className="text-[11px] text-dust block">{ar ? 'تأخير Event Loop (p95)' : 'Event Loop Delay (p95)'}</span>
              <p className="mt-1 text-lg font-bold tabular-nums text-emerald-400">
                {runtime ? `${runtime.eventLoop.p95Ms} ms` : '—'}
              </p>
              <span className="text-[11px] tabular-nums text-dust">
                {runtime
                  ? `p50: ${runtime.eventLoop.p50Ms}ms · ELU: ${Math.round(runtime.eventLoop.utilization * 100)}%`
                  : ''}
              </span>
            </div>

            <div className="rounded-xl border border-white/10 bg-black/35 p-3.5">
              <span className="text-[11px] text-dust block">{ar ? 'مجمع HTTP / كاش DNS' : 'Undici Pool & DNS Cache'}</span>
              <p className="mt-1 text-lg font-bold tabular-nums text-sky-400">
                {runtime ? `${runtime.httpPool.connectedOrigins} origins` : '—'}
              </p>
              <span className="text-[11px] tabular-nums text-dust">
                {runtime
                  ? `DNS: ${runtime.httpPool.dnsCacheEntries} · Hits: ${runtime.httpPool.dnsHits}/${runtime.httpPool.dnsHits + runtime.httpPool.dnsMisses}`
                  : ''}
              </span>
            </div>

            <div className="rounded-xl border border-white/10 bg-black/35 p-3.5">
              <span className="text-[11px] text-dust block">{ar ? 'مدة التشغيل المتواصل' : 'Process Uptime'}</span>
              <p className="mt-1 text-lg font-bold tabular-nums text-bone">
                {formatDuration(runtime?.uptimeSec ?? stats.system?.uptime ?? 0)}
              </p>
              <span className="text-[11px] tabular-nums text-dust">
                {ar ? 'تحديث تلقائي كل 15ث' : '15s telemetry cadence'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Active Watch Party Rooms */}
      <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Users className="size-4 text-gilt" />
            <h3 className="font-display text-base font-bold text-bone">
              {ar ? 'غرف المشاهدة الجماعية النشطة' : 'Active WatchParty Rooms'}
            </h3>
          </div>
          <span className="font-mono text-xs tabular-nums text-dust">
            {stats.rooms?.length ?? 0} {ar ? 'غرفة' : 'rooms'}
          </span>
        </div>

        {!stats.rooms || stats.rooms.length === 0 ? (
          <p className="py-6 text-center text-xs text-dust">
            {ar ? 'لا توجد غرف مشاهدة نشطة حاليًا.' : 'No active watch rooms right now.'}
          </p>
        ) : (
          <div className="space-y-2.5">
            {stats.rooms.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/35 p-3.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="size-2 rounded-full bg-emerald-400" aria-hidden="true" />
                    <h4 className="truncate text-sm font-bold text-bone">{r.title || r.id}</h4>
                    <span className="rounded bg-gilt/15 px-2 py-0.5 font-mono text-[10px] font-bold text-gilt">
                      {r.inviteCode}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-dust">
                    {ar ? 'المنشئ' : 'Host'}: <span className="text-bone">{r.hostName}</span> ·{' '}
                    {r.isPublic ? (ar ? 'عامة' : 'Public') : ar ? 'خاصة' : 'Private'}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <a
                    href={`/#/watch/${r.mediaId}?room=${r.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-bone transition hover:bg-white/10"
                  >
                    <ExternalLink className="size-3.5" />
                    <span>{ar ? 'دخول' : 'Join'}</span>
                  </a>

                  {confirmRoomId === r.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void closeRoom(r.id)}
                        className="min-h-[34px] rounded-lg bg-red-500 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-red-600"
                      >
                        {ar ? 'تأكيد الإنهاء' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRoomId(null)}
                        className="min-h-[34px] rounded-lg border border-white/15 px-2.5 py-1.5 text-xs text-dust hover:text-bone"
                      >
                        {ar ? 'إلغاء' : 'Cancel'}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRoomId(r.id)}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 transition hover:bg-red-500/20"
                    >
                      <Trash2 className="size-3.5" />
                      <span>{ar ? 'إنهاء الغرفة' : 'Close Room'}</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Maintenance Actions */}
      <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
        <div className="mb-4 flex items-center gap-2.5">
          <Trash2 className="size-4 text-blood-hot" />
          <h3 className="font-display text-base font-bold text-bone">
            {ar ? 'أدوات الصيانة والكاش' : 'Maintenance & Cache Tools'}
          </h3>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <button
            type="button"
            onClick={() => void clearCache()}
            className="rounded-xl border border-white/10 bg-white/[0.03] p-4 text-start transition hover:border-gilt/45 hover:bg-gilt/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
          >
            <Zap className="mb-2 size-5 text-gilt" />
            <h4 className="text-xs font-bold text-bone">{ar ? 'تنظيف كاش البث والاكتشاف' : 'Flush All Caches'}</h4>
            <p className="mt-1 text-[11px] text-dust">
              {ar ? 'مسح قطع الفيديو، روابط السنيفر، وكاش الصفحة الرئيسية' : 'Clear segments, orchestrator, and discovery caches'}
            </p>
          </button>

          <button
            type="button"
            onClick={() => void rescanLibrary()}
            className="rounded-xl border border-white/10 bg-white/[0.03] p-4 text-start transition hover:border-sky-400/45 hover:bg-sky-500/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
          >
            <Film className="mb-2 size-5 text-sky-400" />
            <h4 className="text-xs font-bold text-bone">{ar ? 'إعادة فحص المكتبة' : 'Rescan Media Library'}</h4>
            <p className="mt-1 text-[11px] text-dust">
              {ar ? 'البحث عن ملفات فيديو وترجمات محلية جديدة' : 'Scan local directories for new media & subtitles'}
            </p>
          </button>

          <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
            <Activity className="mb-2 size-5 text-rose-400" />
            <h4 className="text-xs font-bold text-bone">{ar ? 'تصفير التحليلات' : 'Reset Telemetry'}</h4>
            <p className="mt-1 text-[11px] text-dust">
              {ar ? 'حذف سجلات المشاهدة والبحث المخزنة' : 'Clear stored analytics & search counters'}
            </p>
            {confirmResetTelemetry ? (
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void resetTelemetry()}
                  className="rounded-lg bg-rose-500 px-3 py-1 text-[11px] font-bold text-white hover:bg-rose-600"
                >
                  {ar ? 'تأكيد التصفير' : 'Confirm Reset'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResetTelemetry(false)}
                  className="rounded-lg border border-white/15 px-2.5 py-1 text-[11px] text-dust hover:text-bone"
                >
                  {ar ? 'إلغاء' : 'Cancel'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmResetTelemetry(true)}
                className="mt-3 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-1 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20"
              >
                {ar ? 'تصفير السجل' : 'Reset History'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Live Operational Logs */}
      <div className="rounded-2xl border border-white/10 bg-crypt/85 p-5">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-display text-base font-bold text-bone">
              {ar ? 'سجل العمليات والأخطاء (Operational Logs)' : 'Operational Logs'}
            </h3>
            <p className="mt-0.5 text-xs text-dust">
              {ar ? 'أحدث الأحداث والتحذيرات المسجلة داخل الخادم' : 'Recent sanitized server events and warnings'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-1" role="group" aria-label="Filter log level">
              {(['all', 'warn', 'error'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  aria-pressed={logLevel === lvl}
                  onClick={() => setLogLevel(lvl)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium uppercase transition ${
                    logLevel === lvl
                      ? 'border-gilt bg-gilt/15 text-bone'
                      : 'border-white/10 bg-white/[0.02] text-dust hover:text-bone'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
            <div className="relative">
              <label htmlFor="admin-log-search" className="sr-only">
                {ar ? 'بحث في السجل' : 'Search logs'}
              </label>
              <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3 -translate-y-1/2 text-dust" />
              <input
                id="admin-log-search"
                type="search"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder={ar ? 'تصفية السجل...' : 'Filter logs...'}
                className="w-40 rounded-lg border border-white/10 bg-black/45 ps-7 pe-2.5 py-1 text-xs text-bone placeholder:text-dust/70 focus:border-gilt focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => void loadLogs()}
              disabled={logsLoading}
              className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1 text-xs text-bone hover:border-gilt/50"
            >
              <RefreshCw className={`size-3 text-gilt ${logsLoading ? 'animate-spin' : ''}`} />
              <span>{ar ? 'تحديث' : 'Reload'}</span>
            </button>
          </div>
        </div>

        {filteredLogs.length === 0 ? (
          <p className="py-6 text-center text-xs text-dust">
            {ar ? 'لا توجد سجلات مطابقة حاليًا.' : 'No operational logs match the filter.'}
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto rounded-xl border border-white/10 bg-black/45 p-2 font-mono text-[11px]" dir="ltr">
            {filteredLogs.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-baseline gap-2 border-b border-white/5 px-2 py-1.5 last:border-b-0"
              >
                <span className="shrink-0 tabular-nums text-dust/75">
                  {new Date(entry.at).toLocaleTimeString('en-GB', { hour12: false })}
                </span>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                    entry.level === 'error'
                      ? 'bg-rose-500/20 text-rose-300'
                      : entry.level === 'warn'
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'bg-white/10 text-dust'
                  }`}
                >
                  {entry.level}
                </span>
                <span className="shrink-0 font-semibold text-gilt">[{entry.scope}]</span>
                <span className="text-bone break-all">{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
