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
  it('keeps regions in the same chip row and routes their selections', () => {
    const fixture = TestBed.createComponent(EventDiscoveryToolbarComponent);
    fixture.componentRef.setInput('view', 'list');
    fixture.componentRef.setInput('categoryOptions', [{ id: 'jam', label: 'Jam', count: 2 }]);
    fixture.componentRef.setInput('regionOptions', [{ id: 'europe', label: 'Europe', count: 4 }]);
    fixture.componentRef.setInput('selectedRegions', ['europe']);
    expect(fixture.componentInstance.detailChips().map(chip => chip.urlParam)).toEqual(['category:jam', 'region:europe']);
    expect(fixture.componentInstance.selectedDetails()).toEqual(['region:europe']);
    const region = vi.fn();
    fixture.componentInstance.regionToggled.subscribe(region);
    fixture.componentInstance.toggleDetail('region:europe');
    expect(region).toHaveBeenCalledWith('europe');
  });
  it('shows the chosen country and community as removable chips', () => {
    const fixture = TestBed.createComponent(EventDiscoveryToolbarComponent);
    fixture.componentRef.setInput('view', 'list');
    fixture.componentRef.setInput('countryOptions', [
      { id: 'CH', label: 'Switzerland', flag: '🇨🇭', count: 3 },
      { id: 'DE', label: 'Germany', flag: '🇩🇪', count: 1 },
    ]);
    fixture.componentRef.setInput('selectedCountries', ['CH']);
    fixture.componentRef.setInput('areaKey', 'locality:ch:bs:basel');
    fixture.componentRef.setInput('areaLabel', 'Basel');
    const chips = fixture.componentInstance.detailChips();
    expect(chips.map(chip => chip.label)).toEqual(['Basel', '🇨🇭 Switzerland']);
    expect(fixture.componentInstance.selectedDetails()).toEqual(['community:locality:ch:bs:basel', 'country:CH']);
    expect(fixture.componentInstance.dialogFiltersActive()).toBe(true);
    const country = vi.fn(), area = vi.fn();
    fixture.componentInstance.countryToggled.subscribe(country);
    fixture.componentInstance.areaCleared.subscribe(area);
    fixture.componentInstance.toggleDetail('country:CH');
    fixture.componentInstance.toggleDetail('community:locality:ch:bs:basel');
    expect(country).toHaveBeenCalledWith('CH');
    expect(area).toHaveBeenCalledOnce();
  });
  it('shows no community chip for a map area', () => {
    const fixture = TestBed.createComponent(EventDiscoveryToolbarComponent);
    fixture.componentRef.setInput('view', 'list');
    fixture.componentRef.setInput('areaKey', 'europe');
    expect(fixture.componentInstance.detailChips()).toEqual([]);
  });
});
