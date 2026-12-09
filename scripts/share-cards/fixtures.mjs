const photo = 'src/assets/events/swissjam/swissjam1.jpg';
const second = 'src/assets/events/swissjam/swissjam2.jpg';
const third = 'src/assets/events/swissjam/swissjam0.jpg';
// Shared by the local lab and the checked-in static fallback generator.
export const fallbackCard = { id: 'fallback', kind: 'page', label: 'PK Spot', showBrandIcon: true, title: 'Find your spot.\nMake your move.', subtitle: 'Parkour Spots, events and your next session.', detail: 'Built for the parkour community', photos: [] };
export const fixtures = [
  fallbackCard,
  { id: 'spot-photo', rating: 4.2, kind: 'spot', label: 'Spot', title: 'Grandstand Parkour Park', subtitle: 'Luzern, Switzerland', detail: 'Find your next training spot', photos: [photo] },
  { id: 'spot-collage', rating: 4.8, kind: 'spot', label: 'Spot', title: 'Sihlcity Parkour Park', subtitle: 'Example training spot · Zürich', detail: 'Explore on PK Spot', photos: [photo, second, third] },
  { id: 'spot-empty', kind: 'spot', label: 'Spot', title: 'Güterbahnhof Nord', subtitle: 'Example Spot · Bern, Switzerland', detail: 'Explore on PK Spot', photos: [] },
  { id: 'event-photo', kind: 'event', label: 'Event', title: 'Swiss Jam 2026', subtitle: '26–28 June 2026 · Switzerland', detail: 'Three days. One community.', photos: ['src/assets/events/swissjam/swissjam26_banner.jpg'] },
  { id: 'event-empty', kind: 'event', label: 'Event', title: 'Farang × TRAZER\nParkour 360 Jam', subtitle: '22 September 2026 · TRAZER Parkour 360', detail: 'Discover the event on PK Spot', photos: [] },
  { id: 'community-grid', kind: 'community', label: 'Community', title: 'Sydney', subtitle: '167 Spots', detail: 'Find your community on PK Spot', photos: Array.from({ length: 16 }, (_, index) => [photo, second, third][index % 3]) },
  { id: 'event-long-venue', kind: 'event', label: 'Event', title: 'xJam Winter 27', locationLabel: 'Jönköping', subtitle: 'Jan 4 – 6, 2027 · xFlow, Herkulesvägen 56, 553 02 Jönköping', detail: 'Discover the event on PK Spot', photos: ['src/assets/events/swissjam/swissjam26_banner.jpg'] },
  { id: 'genesis-title', kind: 'event', title: 'FIMBULWINTERJAM GENESIS', locationLabel: 'Järfälla', subtitle: '11 December 2026', photos: [photo] },
  { id: 'community', kind: 'community', label: 'Community', title: 'Prague', locationLabel: 'Czechia', subtitle: 'Find Spots. Meet your community.', detail: 'Explore Prague on PK Spot', photos: [photo, second, third] },
  { id: 'profile', kind: 'profile', label: 'Public profile', title: 'Alex Example', subtitle: 'Part of the parkour community', detail: 'Connect on PK Spot', photos: [] },
  { id: 'landing', kind: 'page', label: 'PK Spot', title: 'Find your place.\nMake your move.', subtitle: 'Spots, events and your next session.', detail: 'Built for the parkour community', photos: [photo] },
  { id: 'map', kind: 'page', label: 'Explore', title: 'The world is\nyour playground.', subtitle: 'Find parkour Spots around you.', detail: 'The PK Spot map', photos: [] },
  { id: 'events', kind: 'page', label: 'Events', title: 'Something to\nlook forward to.', subtitle: 'Jams, competitions, camps and workshops.', detail: 'Discover parkour events', photos: [second] },
  { id: 'training', kind: 'page', label: 'Training', title: 'Show up.\nKeep moving.', subtitle: 'Plan sessions and log your progress.', detail: 'Your training on PK Spot', photos: [] },
  { id: 'long-de', rating: 3.7, kind: 'spot', label: 'Spot', title: 'Ein besonders langer Name für einen Parkour-Spot am alten Güterbahnhof', subtitle: 'München, Deutschland', detail: 'Entdecke deinen nächsten Trainingsort', photos: [photo] },
];
