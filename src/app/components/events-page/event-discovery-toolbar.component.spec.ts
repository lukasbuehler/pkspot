import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { EventDiscoveryToolbarComponent } from './event-discovery-toolbar.component';

describe('event discovery chip rows', () => {
  it('keeps zero-count options visible and selectable', () => {
    const fixture = TestBed.createComponent(EventDiscoveryToolbarComponent);
    fixture.componentRef.setInput('view', 'list');
    fixture.componentRef.setInput('categoryOptions', [
      { id: 'jam', label: 'Jam', icon: 'groups', count: 1 },
      { id: 'camp', label: 'Camp', icon: 'groups', count: 0 },
    ]);
    expect(fixture.componentInstance.detailChips().map(chip => chip.urlParam)).toEqual(['category:jam', 'category:camp']);
    fixture.componentRef.setInput('selectedCategories', ['camp']);
    expect(fixture.componentInstance.detailChips()).toHaveLength(2);
    expect(fixture.componentInstance.selectedDetails()).toEqual(['category:camp']);
  });
  it('routes selections to the right filter group even when IDs match', () => {
    const fixture = TestBed.createComponent(EventDiscoveryToolbarComponent);
    fixture.componentRef.setInput('view', 'list');
    fixture.componentRef.setInput('categoryOptions', [{ id: 'jam', label: 'Jam', count: 2 }]);
    fixture.componentRef.setInput('seriesOptions', [{ id: 'jam', label: 'Series', count: 3 }]);
    const category = vi.fn(), series = vi.fn();
    fixture.componentInstance.categoryToggled.subscribe(category);
    fixture.componentInstance.seriesToggled.subscribe(series);
    fixture.componentInstance.toggleDetail('series:jam');
    expect(series).toHaveBeenCalledWith('jam');
    expect(category).not.toHaveBeenCalled();
  });
  it('leaves places to the location chip instead of the type chips', () => {
    const fixture = TestBed.createComponent(EventDiscoveryToolbarComponent);
    fixture.componentRef.setInput('view', 'calendar');
    fixture.componentRef.setInput('categoryOptions', [{ id: 'jam', label: 'Jam', count: 2 }]);
    fixture.componentRef.setInput('regionOptions', [{ id: 'europe', label: 'Europe', count: 4 }]);
    fixture.componentRef.setInput('placeRegionOptions', [{ id: 'europe', label: 'Europe', count: 4 }]);
    fixture.componentRef.setInput('selectedRegions', ['europe']);
    fixture.detectChanges();
    expect(fixture.componentInstance.detailChips().map(chip => chip.urlParam)).toEqual(['category:jam']);
    expect(fixture.componentInstance.dialogFiltersActive()).toBe(false);
    const row = fixture.nativeElement.querySelector('.chips-scroll-area');
    expect(row.querySelector('mat-chip')?.textContent).toContain('Europe');
    expect(row.firstElementChild?.tagName).toBe('APP-EVENT-PLACE-CHIP');
  });
  it('names a community, but not a map area', () => {
    const fixture = TestBed.createComponent(EventDiscoveryToolbarComponent);
    fixture.componentRef.setInput('view', 'list');
    fixture.componentRef.setInput('areaKey', 'locality:ch:bs:basel');
    fixture.componentRef.setInput('areaLabel', 'Basel');
    expect(fixture.componentInstance.communityLabel()).toBe('Basel');
    fixture.componentRef.setInput('areaKey', 'europe');
    expect(fixture.componentInstance.communityLabel()).toBe('');
  });
});
