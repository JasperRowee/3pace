import type http from "node:http";

export interface CloudSyncServerOptions {
  dataDir?: string;
  adminSecret?: string;
  maxBlobBytes?: number;
  maxTotalStorageBytes?: number;
  rateLimitPerMinute?: number;
  blobTtlDays?: number;
  sweepIntervalMs?: number;
  host?: string;
  port?: number;
}

export interface CloudSyncServerStats {
  ok: true;
  usedBytes: number;
  maxTotalStorageBytes: number;
  maxBlobBytes: number;
  rateLimitPerMinute: number;
  blobTtlDays: number;
  activeTokens: number;
  envelopeCount: number;
  blobCount: number;
}

export interface CloudSyncServerInstance {
  server: http.Server;
  start: (port?: number, host?: string) => Promise<{ host: string; port: number; baseUrl: string }>;
  close: () => Promise<void>;
  sweepExpired: (now?: number) => { removedBlobs: number; removedEnvelopes: number };
  getStats: () => CloudSyncServerStats;
  dataDir: string;
  adminSecret: string;
  generatedSecret: boolean;
  config: {
    maxBlobBytes: number;
    maxTotalStorageBytes: number;
    rateLimitPerMinute: number;
    blobTtlDays: number;
  };
}

export function createCloudSyncServer(options?: CloudSyncServerOptions): CloudSyncServerInstance;
