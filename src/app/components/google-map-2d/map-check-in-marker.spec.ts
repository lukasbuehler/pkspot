// @vitest-environment node
import {signal} from '@angular/core';
import {describe, expect, it} from 'vitest';
import {GoogleMap2dComponent} from './google-map-2d.component';

type MarkerFilter = {
  _getVisibleHighlightedSpotPreviews(): {id: string}[];
  _getVisibleRegularSpotMarkers(): {id: string}[];
};

describe('check-in marker replacement', () => {
  it('hides only the matching pill and restores it when the check-in marker disappears', () => {
    const spots = [{id: 'nearby'}, {id: 'other'}];
    const show = signal(true);
    const current = signal({id: 'nearby'});
    const component = Object.assign(Object.create(GoogleMap2dComponent.prototype), {
      highlightedSpots: () => spots,
      selectedSpot: () => null,
      pickedSpot: () => null,
      shouldShowCheckInMarker: show,
      checkInSpot: current,
    }) as MarkerFilter;
    expect(component._getVisibleHighlightedSpotPreviews()).toEqual([{id: 'other'}]);
    current.set({id: 'other'});
    expect(component._getVisibleHighlightedSpotPreviews()).toEqual([{id: 'nearby'}]);
    show.set(false);
    expect(component._getVisibleHighlightedSpotPreviews()).toEqual(spots);
  });

  it('retains circles and polygons while replacing their check-in pills', () => {
    const spots = [{id: 'nearby', location: {latitude: 47, longitude: 8}},
      {id: 'area', bounds_raw: [{lat: 47, lng: 8}, {lat: 47.001, lng: 8}, {lat: 47, lng: 8.001}]}];
    const selected = signal<{id: string} | null>(null);
    const component = Object.assign(Object.create(GoogleMap2dComponent.prototype), {
      _zoom: () => 18, highlightedSpots: () => spots, selectedSpot: selected,
      shouldShowCheckInMarker: () => true, checkInSpot: () => ({id: 'nearby'}),
    }) as GoogleMap2dComponent;
    expect(component.getVisibleHighlightedSpotAreas()).toEqual([
      expect.objectContaining({id: 'nearby-location-radius', center: {lat: 47, lng: 8}}),
      expect.objectContaining({id: 'area-bounds', path: spots[1].bounds_raw}),
    ]);
    selected.set({id: 'area'});
    expect(component.getVisibleHighlightedSpotAreas()).toHaveLength(1);
  });

  it('also replaces regular Spot markers without hiding neighboring Spots', () => {
    const spots = [{id: 'nearby'}, {id: 'other'}];
    const show = signal(true);
    const component = Object.assign(Object.create(GoogleMap2dComponent.prototype), {
      _zoom: () => 18, showSpotPreview: () => true, showVisibleSpotPins: () => true,
      hideRegularSpotPins: () => false, selectedSpot: () => null, isEditing: () => false,
      pickedSpot: () => null,
      highlightedSpots: () => [], spots: () => spots,
      shouldShowCheckInMarker: show, checkInSpot: () => ({id: 'nearby'}),
      isSelectedSpotBeingEdited: () => false, isSameAsSelectedSpot: () => false,
    }) as MarkerFilter;
    expect(component._getVisibleRegularSpotMarkers()).toEqual([{id: 'other'}]);
    show.set(false);
    expect(component._getVisibleRegularSpotMarkers()).toEqual(spots);
  });

  it('replaces the pill or pin of a Spot picked on the map while it loads', () => {
    const spots = [{id: 'picked'}, {id: 'other'}];
    const picked = signal<{id: string} | null>({id: 'picked'});
    const component = Object.assign(Object.create(GoogleMap2dComponent.prototype), {
      _zoom: () => 18, showSpotPreview: () => true, showVisibleSpotPins: () => true,
      hideRegularSpotPins: () => false, selectedSpot: () => null, isEditing: () => false,
      pickedSpot: picked,
      highlightedSpots: () => spots, spots: () => spots,
      shouldShowCheckInMarker: () => false, checkInSpot: () => null,
      isSelectedSpotBeingEdited: () => false, isSameAsSelectedSpot: () => false,
      _hasHighlightedPreviewMarker: () => false,
    }) as MarkerFilter;
    expect(component._getVisibleHighlightedSpotPreviews()).toEqual([{id: 'other'}]);
    expect(component._getVisibleRegularSpotMarkers()).toEqual([{id: 'other'}]);
    picked.set(null);
    expect(component._getVisibleHighlightedSpotPreviews()).toEqual(spots);
    expect(component._getVisibleRegularSpotMarkers()).toEqual(spots);
  });
});
