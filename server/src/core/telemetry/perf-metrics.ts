import { monitorEventLoopDelay, performance, type EventLoopUtilization } from 'node:perf_hooks';
import { getHttpPoolStats } from '../net/http-client';

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

let prevElu: EventLoopUtilization | undefined;

const nsToMs = (ns: number): number => {
  if (!Number.isFinite(ns) || ns < 0) return 0;
  return Math.round((ns / 1e6) * 100) / 100;
};

const bytesToMb = (bytes: number): number => Math.round((bytes / (1024 * 1024)) * 10) / 10;

export function getRuntimePerformanceStats() {
  const elu = performance.eventLoopUtilization(prevElu);
  prevElu = performance.eventLoopUtilization();
  const mem = process.memoryUsage();

  return {
    eventLoop: {
      minMs: nsToMs(loopDelay.min),
      meanMs: nsToMs(loopDelay.mean),
      p50Ms: nsToMs(loopDelay.percentile(50)),
      p95Ms: nsToMs(loopDelay.percentile(95)),
      p99Ms: nsToMs(loopDelay.percentile(99)),
      maxMs: nsToMs(loopDelay.max),
      utilization: Math.round(elu.utilization * 1000) / 1000,
    },
    memory: {
      rssMb: bytesToMb(mem.rss),
      heapUsedMb: bytesToMb(mem.heapUsed),
      heapTotalMb: bytesToMb(mem.heapTotal),
      externalMb: bytesToMb(mem.external),
    },
    uptimeSec: Math.round(process.uptime()),
    httpPool: getHttpPoolStats(),
  };
}
