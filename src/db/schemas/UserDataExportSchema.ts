/**
 * Contract of the `exportMyUserData` callable (GDPR Art. 15 and 20, Swiss
 * FADP Art. 25 and 28). The request is always empty: the export is built for
 * the signed-in account only. Dates are ISO strings so web and native
 * adapters read the same shape.
 */
export type ExportMyUserDataRequest = Record<string, never>;

export interface UserDataExportReady {
  status: "ready";
  export_id: string;
  /** Short-lived download link to the private ZIP file. */
  download_url: string;
  url_expires_at: string;
  /** When the export was built. A repeat request inside the limit reuses it. */
  created_at: string;
  /** Earliest time a new export with fresh data can be built. */
  next_export_available_at: string;
  size_bytes: number;
  /** True when this response links to an export built by an earlier request. */
  reused: boolean;
}

export interface UserDataExportInProgress {
  status: "in_progress";
  /** Suggested wait before asking again. */
  retry_after_seconds: number;
}

export type ExportMyUserDataResponse =
  | UserDataExportReady
  | UserDataExportInProgress;

/** Server-only state in `user_data_exports/{uid}`. */
export interface UserDataExportStateSchema {
  /** `deleting` marks an account deletion in progress; no build may publish then. */
  status: "building" | "ready" | "failed" | "deleting";
  export_id: string;
  started_at_raw_ms: number;
  completed_at_raw_ms?: number;
  storage_path?: string;
  size_bytes?: number;
  failure?: string;
}
