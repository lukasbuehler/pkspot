import { Injectable, inject } from "@angular/core";
import { AgeEligibilityService } from "./age-eligibility.service";
import { FunctionsAdapterService } from "./firebase/functions-adapter.service";

export interface CommunityEventAuthoringInput {
  name: string;
  description?: string;
  locality: string;
  countryCode: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  visibility: "public";
  broadcast: boolean;
}

export interface FormalEventSuggestionInput {
  name: string;
  description?: string;
  locality?: string;
  countryCode?: string;
  startsAt: string;
  endsAt: string;
  timeZone?: string;
  organizerName?: string;
  sourceUrl?: string;
}

export interface FormalEventAuthoringInput {
  name: string;
  slug?: string;
  description?: string;
  locality?: string;
  /** Required unless the event is a draft. */
  location?: { lat: number; lng: number };
  draft?: boolean;
  /** No times are known; `startsAt` and `endsAt` are the UTC day boundaries. */
  dateOnly?: boolean;
  startsAt: string;
  endsAt: string;
  timeZone?: string;
  organizerName?: string;
  organizationId?: string;
  coverImageUrl?: string;
}

@Injectable({ providedIn: "root" })
export class EventAuthoringService {
  private readonly _functions = inject(FunctionsAdapterService);
  private readonly _ageEligibility = inject(AgeEligibilityService);

  // Publishing on a self-declared 18+ basis also sends a fresh signed IP
  // region (`ipToken`); the server checks it against the restrict list.
  async createCommunityEvent(
    input: CommunityEventAuthoringInput,
  ): Promise<{ eventId: string; slug: string }> {
    return this._functions.callAuthenticatedAppChecked<
      CommunityEventAuthoringInput & { ipToken?: string },
      { eventId: string; slug: string }
    >("createCommunityEvent", {
      ...input,
      ...(await this._ageEligibility.actionEvidence()),
    });
  }

  async updateCommunityEvent(
    eventId: string,
    event: CommunityEventAuthoringInput,
  ): Promise<{ ok: true }> {
    return this._functions.callAuthenticatedAppChecked<
      { eventId: string; event: CommunityEventAuthoringInput; ipToken?: string },
      { ok: true }
    >("updateCommunityEvent", {
      eventId,
      event,
      ...(await this._ageEligibility.actionEvidence()),
    });
  }

  cancelCommunityEvent(eventId: string): Promise<{ ok: true }> {
    return this._functions.callAuthenticatedAppChecked<
      { eventId: string },
      { ok: true }
    >("cancelCommunityEvent", { eventId });
  }

  async createFormalEvent(
    input: FormalEventAuthoringInput,
  ): Promise<{ eventId: string; slug: string }> {
    return this._functions.callAuthenticatedAppChecked<
      FormalEventAuthoringInput & { ipToken?: string },
      { eventId: string; slug: string }
    >("createFormalEvent", {
      ...input,
      ...(await this._ageEligibility.actionEvidence()),
    });
  }

  submitFormalEventSuggestion(
    input: FormalEventSuggestionInput,
  ): Promise<{ suggestionId: string }> {
    return this._functions.callAuthenticatedAppChecked<
      FormalEventSuggestionInput,
      { suggestionId: string }
    >("submitEventSuggestion", input);
  }
}
