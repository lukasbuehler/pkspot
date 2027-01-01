import { SpotPreviewData } from "./SpotPreviewData";
import {
  ModerationReporterSchema,
  ReportModerationStatus,
} from "./MediaReportSchema";
import { UserReferenceSchema } from "./UserSchema";

type SpotData = Partial<SpotPreviewData> & {
  name: string; // english name
  id: string;
};

export enum SpotReportReason {
  Duplicate = "duplicate",
  TornDown = "torn down",
  DoesNotExist = "does not exist",
  /** A gym or hall that shut down. Offered for venues only. */
  PermanentlyClosed = "permanently closed",
  Private = "private",
  /** A Spot edit was wrong or harmful; the report names the edit. */
  BadEdit = "bad edit",
  Other = "other",
}

export const SPOT_REPORT_REASONS = Object.values(SpotReportReason);

export interface SpotReportEditSchema {
  id: string;
  type?: string;
  author_uid?: string;
  author_name?: string;
}

export interface SpotReportSchema {
  spot: SpotData;
  reason: SpotReportReason | string;
  /** Canonical reasons. `reason` remains for legacy clients and actions. */
  reasons?: (SpotReportReason | string)[];
  duplicateOf?: SpotData;
  /**
   * The reported edit for the "bad edit" reason. Server-written from the edit
   * document, including its real author, because the public edit may not
   * name them. Reports are readable by moderators only.
   */
  edit?: SpotReportEditSchema;
  /** Private reporter context; never copied to a public Spot warning. */
  comment?: string;
  comment_locale?: string;
  user: ModerationReporterSchema;
  createdAt?: unknown;
  status?: ReportModerationStatus;
  updated_at?: unknown;
  withdrawn_at?: unknown;
  superseded_at?: unknown;
  superseded_into?: string;
  submission?: {
    channel: "callable" | "direct" | "legacy_bridge";
    canonical?: boolean;
    accepted_at?: unknown;
  };
  resolvedAt?: unknown;
  resolvedBy?: UserReferenceSchema;
  resolutionNote?: string;
}
