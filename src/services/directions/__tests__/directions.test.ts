import { defaultMapsApp, directionsAddress, directionsUrl, effectiveMapsApp, isMapsApp, mapsAppsFor } from '../directions';

const physical = (address: string | null) => ({ type: 'physical' as const, address });

describe('directionsAddress', () => {
  it('returns a real address, with spaces collapsed', () => {
    expect(directionsAddress(physical('  Av. Paulista 1578,\n São Paulo '))).toBe('Av. Paulista 1578, São Paulo');
    expect(directionsAddress({ type: 'hybrid', address: 'Calle Mayor 5, Madrid' })).toBe('Calle Mayor 5, Madrid');
  });

  it('hides the button without a place', () => {
    expect(directionsAddress(null)).toBeNull();
    expect(directionsAddress(undefined)).toBeNull();
    expect(directionsAddress(physical(null))).toBeNull();
    expect(directionsAddress(physical('   '))).toBeNull();
    expect(directionsAddress(physical('-'))).toBeNull();
    expect(directionsAddress(physical('...'))).toBeNull();
    expect(directionsAddress({ type: 'virtual', address: 'Main Street 1' })).toBeNull();
  });

  it('hides the button for links', () => {
    expect(directionsAddress(physical('https://zoom.us/j/123456'))).toBeNull();
    expect(directionsAddress(physical('Join at http://example.com/room'))).toBeNull();
    expect(directionsAddress(physical('www.example.com'))).toBeNull();
    expect(directionsAddress(physical('zoom.us/j/99'))).toBeNull();
    expect(directionsAddress(physical('meet.google.com/abc-defg-hij'))).toBeNull();
  });

  it('hides the button for conference labels in the five languages', () => {
    for (const label of [
      'Microsoft Teams Meeting',
      'Reunión de Microsoft Teams',
      'Microsoft Teams-Besprechung',
      'Google Meet',
      'Zoom',
      'zoom meeting',
      'Online',
      'Phone call',
      'En línea',
      'Videollamada',
      'Videochamada',
      'Ligação',
      'En ligne',
      'Visio',
      'Telefon',
      'Videokonferenz',
      'TBD',
      'Skype',
      'WhatsApp',
      'Online.',
    ]) {
      expect([label, directionsAddress(physical(label))]).toEqual([label, null]);
    }
  });

  it('keeps addresses that only contain a common word', () => {
    expect(directionsAddress(physical('Call Center, 5th Avenue 100'))).toBe('Call Center, 5th Avenue 100');
    expect(directionsAddress(physical('Room 4'))).toBe('Room 4');
  });
});

describe('directionsUrl', () => {
  const address = 'Av. Paulista 1578, São Paulo & Co';

  it('opens the route preview of each app with the address encoded', () => {
    const encoded = encodeURIComponent(address);
    expect(directionsUrl('apple', address)).toBe(`https://maps.apple.com/?daddr=${encoded}&dirflg=d`);
    expect(directionsUrl('google', address)).toBe(`https://www.google.com/maps/dir/?api=1&destination=${encoded}`);
    expect(directionsUrl('waze', address)).toBe(`https://waze.com/ul?q=${encoded}&navigate=yes`);
    expect(directionsUrl('google', address)).not.toContain('dir_action');
  });
});

describe('maps app choice', () => {
  it('offers Apple Maps only on Apple devices', () => {
    expect(mapsAppsFor('ios')).toEqual(['apple', 'google', 'waze']);
    expect(mapsAppsFor('android')).toEqual(['google', 'waze']);
    expect(defaultMapsApp('ios')).toBe('apple');
    expect(defaultMapsApp('android')).toBe('google');
  });

  it('falls back to the default for a missing, unknown or unavailable choice', () => {
    expect(effectiveMapsApp(null, 'ios')).toBe('apple');
    expect(effectiveMapsApp('waze', 'ios')).toBe('waze');
    expect(effectiveMapsApp('apple', 'android')).toBe('google');
    expect(effectiveMapsApp('here', 'android')).toBe('google');
    expect(isMapsApp('waze')).toBe(true);
    expect(isMapsApp('constructor')).toBe(false);
  });
});
