import { SpotSelectionDataService } from '../../services/spot-selection-data.service';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { Timestamp } from 'firebase/firestore';
import { LogEntryEditorComponent, previousDateKey } from './log-entry-editor.component';
import { PlannedSessionsService } from '../../services/planned-sessions.service';
import { FeatureTelemetryService } from '../../services/feature-telemetry.service';
import { StoreReviewService } from '../../reviews/store-review.service';
import { LogEntriesService } from '../../services/firebase/firestore/log-entries.service';
import { SessionRecordsService } from '../../services/firebase/firestore/session-records.service';
import type { SessionRecordDocument } from '../../../db/schemas/SessionRecordSchema';
import type { LogEntryDocument } from '../../../db/schemas/LogEntrySchema';
import { TrainingSummaryService } from '../../services/firebase/firestore/training-summary.service';
import { AuthenticationService } from '../../services/firebase/authentication.service';
import { BehaviorSubject } from 'rxjs';
const time = Timestamp.fromMillis(1000);
const record: SessionRecordDocument = {
  id: 'mine', owner_id: 'owner', source: 'check_in', time_zone: 'UTC',
  started_at: time, started_at_raw_ms: 1000, last_activity_at: time, last_activity_raw_ms: 1000,
  time_created: time, time_created_raw_ms: 1000, time_updated: time, time_updated_raw_ms: 1000,
  spot_visits: [{ spot_id: 'spot', arrived_at: time, arrived_at_raw_ms: 1000 }], people_present: [],
};
function setup(query: Record<string, string>, records: SessionRecordDocument[], lookup: SessionRecordDocument | null = null, entry?: LogEntryDocument, authState$ = new BehaviorSubject<{ uid: string } | null>({ uid: 'owner' })) {
  const getMine = vi.fn().mockResolvedValue(lookup), createManual = vi.fn(), create = vi.fn(), update = vi.fn();
  const setCheckInSessionDuration = vi.fn().mockResolvedValue({ endedAtRawMs: 0 });
  TestBed.configureTestingModule({ providers: [
    { provide: SpotSelectionDataService, useValue: { resolveVisitNames: vi.fn().mockResolvedValue(new Map([["spot", "Riverside"]])) } },
    { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap(entry ? {entryId: entry.id} : {}), queryParamMap: convertToParamMap(query) } } },
    { provide: Router, useValue: { navigateByUrl: vi.fn() } },
    { provide: StoreReviewService, useValue: { recordActivity: vi.fn(), offerAfterCompletion: vi.fn() } },
    { provide: FeatureTelemetryService, useValue: { failure: vi.fn() } },
    { provide: SessionRecordsService, useValue: { listMine: vi.fn().mockResolvedValue(records), getMine, createManual } },
    { provide: LogEntriesService, useValue: { create, update, getMine: vi.fn().mockResolvedValue(entry) } },
    { provide: PlannedSessionsService, useValue: { get: vi.fn().mockResolvedValue({ session: { spotId: 'spot', startsAt: 900, endsAt: 2000 } }) } },
    { provide: TrainingSummaryService, useValue: { setCheckInSessionDuration } },
    { provide: AuthenticationService, useValue: { user: { uid: authState$.value?.uid }, authState$ } },
  ] });
  const listMine = TestBed.inject(SessionRecordsService).listMine as ReturnType<typeof vi.fn>;
  return { component: TestBed.runInInjectionContext(() => new LogEntryEditorComponent()), getMine, createManual, create, update, setCheckInSessionDuration, listMine };
}
describe('private activity handoff', () => {
  it('saves a note against the selected check-in without creating another session', async () => {
    const { component, createManual, create } = setup({ sessionRecord: 'mine' }, [record]);
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    component.form.controls.note.setValue('Worked on quiet landings');
    await component.save();
    expect(create).toHaveBeenCalledWith({ note: 'Worked on quiet landings', sessions: [record] });
    expect(createManual).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(component.sessionPlaces().get('mine')).toBe('Riverside'));
  });
  it('preserves a legacy note while removing its audience choice from the editor and save payload', async () => {
    const entry = {id: 'legacy', owner_id: 'owner', visibility: 'public', note: 'Keep my memory', session_record_ids: ['mine']} as LogEntryDocument;
    const {component, update} = setup({}, [record], null, entry);
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    expect(component.form.getRawValue()).toEqual({note: 'Keep my memory'});
    await component.save();
    expect(update).toHaveBeenCalledWith('legacy', {note: 'Keep my memory', sessions: [record]});
    expect(entry.visibility).toBe('public');
  });
  it('selects an existing planned-session check-in without creating activity on page load', async () => {
    const { component, createManual, create } = setup({ plannedSession: 'plan' }, [record]);
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    expect(component.selectedIds()).toEqual(['mine']);
    expect(component.showNewSession()).toBe(false);
    expect(createManual).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  });
  it('links a check-in from the chosen day without asking the person to pick it', async () => {
    const today = Date.now();
    const todays = { ...record, id: 'today', started_at_raw_ms: today, spot_visits: [{ ...record.spot_visits[0], check_in_id: 'check-1', arrived_at_raw_ms: today }] };
    const { component, createManual, create, setCheckInSessionDuration, getMine } = setup({}, [todays, record], todays);
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    expect(component.selectedIds()).toEqual(['today']);
    expect(component.showNewSession()).toBe(false);
    component.setDuration(90);
    await component.save();
    expect(setCheckInSessionDuration).toHaveBeenCalledWith({ sessionRecordId: 'today', durationMinutes: 90 });
    expect(getMine).toHaveBeenCalledWith('today');
    expect(createManual).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith({ note: '', sessions: [todays] });
  });
  it('creates a manual session from date, time and duration when no check-in is linked', async () => {
    const today = Date.now();
    const todays = { ...record, id: 'today', started_at_raw_ms: today, spot_visits: [{ ...record.spot_visits[0], check_in_id: 'check-1', arrived_at_raw_ms: today }] };
    const manual = { ...record, id: 'manual', source: 'manual' as const };
    const { component, createManual, create, getMine } = setup({}, [todays], manual);
    createManual.mockResolvedValue('manual');
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    component.unlink('today');
    expect(component.showNewSession()).toBe(true);
    expect(component.spotIds()).toEqual(['spot']);
    component.detailsForm.patchValue({ date: '2026-10-10', time: '18:00' });
    component.setDuration(60);
    await component.save();
    const input = createManual.mock.calls[0][0];
    expect(input.startedAt).toEqual(new Date('2026-10-10T18:00'));
    expect(input.endedAt).toEqual(new Date(new Date('2026-10-10T18:00').getTime() + 60 * 60_000));
    expect(input.spotIds).toEqual(['spot']);
    expect(getMine).toHaveBeenCalledWith('manual');
    expect(create).toHaveBeenCalledWith({ note: '', sessions: [manual] });
  });
  it('rejects an invalid custom duration', async () => {
    const { component, create } = setup({ sessionRecord: 'mine' }, [record]);
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    component.setDuration('other');
    component.detailsForm.controls.customMinutes.setValue(2);
    await component.save();
    expect(component.error()).toContain('between 5 minutes and 12 hours');
    expect(create).not.toHaveBeenCalled();
  });
  it('loads an older history record through the owner-only service', async () => {
    const { component, getMine } = setup({ sessionRecord: 'mine' }, [], record);
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    expect(getMine).toHaveBeenCalledWith('mine'); expect(component.selectedIds()).toEqual(['mine']);
  });
  it('does not select a missing or inaccessible history record', async () => {
    const { component } = setup({ sessionRecord: 'missing' }, []);
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    expect(component.selectedIds()).toEqual([]); expect(component.error()).toBeTruthy();
  });
});

describe('cold load and reload', () => {
  it('waits for the restored session before loading the entry', async () => {
    const entry = {id: 'kept', owner_id: 'owner', note: 'Keep me', session_record_ids: ['mine']} as LogEntryDocument;
    const authState$ = new BehaviorSubject<{ uid: string } | null>(null);
    const { component, listMine } = setup({}, [record], null, entry, authState$);
    await Promise.resolve();
    expect(listMine).not.toHaveBeenCalled();
    expect(component.signedIn()).toBe(false);

    authState$.next({ uid: 'owner' });
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    expect(component.form.getRawValue()).toEqual({note: 'Keep me'});
    authState$.next({ uid: 'owner' });
    expect(listMine).toHaveBeenCalledOnce();
  });
  it('leaves the editor when another account signs in', async () => {
    const entry = {id: 'kept', owner_id: 'owner', note: 'Private note', session_record_ids: ['mine']} as LogEntryDocument;
    const authState$ = new BehaviorSubject<{ uid: string } | null>({ uid: 'owner' });
    const { component, listMine } = setup({}, [record], null, entry, authState$);
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    const navigateByUrl = TestBed.inject(Router).navigateByUrl as ReturnType<typeof vi.fn>;

    authState$.next(null);
    authState$.next({ uid: 'someone-else' });

    expect(navigateByUrl).toHaveBeenCalledWith('/train/log', { replaceUrl: true });
    expect(listMine).toHaveBeenCalledOnce();
  });
  it('does not save over an entry that failed to load', async () => {
    const missing = {id: 'gone', owner_id: 'owner', note: '', session_record_ids: []} as unknown as LogEntryDocument;
    const { component, createManual, update } = setup({}, [record], null, missing);
    (TestBed.inject(LogEntriesService).getMine as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    await component.save();
    expect(createManual).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
describe('new entry after a failed load', () => {
  it('still saves a new manual entry when the check-in list fails to load', async () => {
    const manual = { ...record, id: 'manual', source: 'manual' as const };
    const authState$ = new BehaviorSubject<{ uid: string } | null>(null);
    const { component, createManual, create, listMine } = setup({}, [], manual, undefined, authState$);
    listMine.mockRejectedValue(new Error('offline'));
    createManual.mockResolvedValue('manual');
    authState$.next({ uid: 'owner' });
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    component.spotIds.set(['spot']);
    component.detailsForm.patchValue({ date: '2026-10-10', time: '18:00' });
    component.setDuration(60);
    await component.save();
    expect(createManual).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith({ note: '', sessions: [manual] });
  });
});
describe('previousDateKey', () => {
  it('steps back one calendar day across month, year and DST boundaries', () => {
    expect(previousDateKey('2026-08-20')).toBe('2026-08-19');
    expect(previousDateKey('2026-03-01')).toBe('2026-02-28');
    expect(previousDateKey('2026-01-01')).toBe('2025-12-31');
    expect(previousDateKey('2026-03-30')).toBe('2026-03-29');
  });
});
