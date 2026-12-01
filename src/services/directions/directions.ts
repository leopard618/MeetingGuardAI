/**
 * Directions (1.7.1, owner: directions). PURE: which meetings get a Directions button and the
 * route-preview URL of each maps app. No location permission and no running cost: the maps app
 * computes the route and the live traffic itself.
 *
 * The button shows only for a real place: an address that is not empty, not a link and not a
 * conference label ("Microsoft Teams Meeting" is what Outlook puts in the location field, and the
 * calendar import keeps it as a physical address).
 *
 * The URLs are https links: each opens the maps app when it is installed (universal links on
 * iPhone, app links on Android) and the web page otherwise, so no URL scheme has to be declared.
 * Each opens the route PREVIEW (start point = the current location), never turn-by-turn
 * navigation directly, except Waze, which has no preview link.
 */
import type { MeetingLocation } from '../../core/types';

export const MAPS_APPS = ['apple', 'google', 'waze'] as const;
export type MapsApp = (typeof MAPS_APPS)[number];

export type DirectionsPlatform = 'ios' | 'android' | 'web' | 'windows' | 'macos';

const MAX_ADDRESS_CHARS = 500;

/** The maps apps offered on this platform (Apple Maps exists only on Apple devices). */
export function mapsAppsFor(platform: DirectionsPlatform): readonly MapsApp[] {
  return platform === 'ios' || platform === 'macos' ? MAPS_APPS : ['google', 'waze'];
}

export function defaultMapsApp(platform: DirectionsPlatform): MapsApp {
  return platform === 'ios' || platform === 'macos' ? 'apple' : 'google';
}

export function isMapsApp(value: unknown): value is MapsApp {
  return (MAPS_APPS as readonly unknown[]).includes(value);
}

/** A stored choice that this platform does not offer (Apple Maps restored on Android) gets the default. */
export function effectiveMapsApp(stored: unknown, platform: DirectionsPlatform): MapsApp {
  return isMapsApp(stored) && mapsAppsFor(platform).includes(stored) ? stored : defaultMapsApp(platform);
}

const LINK_PATTERN = /(?:https?:\/\/|\bwww\.|\b(?:zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com|gotomeeting\.com|meet\.jit\.si)\b)/i;

/** Conference products: anywhere in the text ("Microsoft Teams Meeting", "Reunión de Microsoft Teams"). */
const CONFERENCE_PATTERN = /\b(?:microsoft teams|google meet|zoom meeting|skype|webex|whatsapp|facetime|gotomeeting|jitsi)\b/i;

/** Whole-value labels of a meeting without a place, in the five app languages. */
const VIRTUAL_LABELS = new Set([
  // en
  'zoom', 'meet', 'teams', 'teams meeting', 'online', 'online meeting', 'virtual', 'virtual meeting', 'remote',
  'phone', 'phone call', 'call', 'video call', 'conference call', 'tbd', 'tba', 'n/a', 'none',
  // es
  'en línea', 'en linea', 'reunión virtual', 'reunion virtual', 'llamada', 'videollamada', 'por teléfono', 'por telefono', 'teléfono', 'telefono',
  // pt
  'on-line', 'reunião virtual', 'reuniao virtual', 'chamada', 'videochamada', 'ligação', 'ligacao', 'por telefone', 'telefone',
  // fr
  'en ligne', 'réunion virtuelle', 'reunion virtuelle', 'visio', 'visioconférence', 'visioconference', 'appel', 'appel vidéo', 'téléphone',
  // de
  'online-meeting', 'videoanruf', 'videokonferenz', 'anruf', 'telefon', 'telefonat', 'virtuell',
]);

/**
 * The place to route to, or null when the meeting has none: no address, a purely virtual meeting,
 * a link, or a conference label.
 */
export function directionsAddress(location: Pick<MeetingLocation, 'type' | 'address'> | null | undefined): string | null {
  if (!location || location.type === 'virtual') return null;
  const address = (location.address ?? '').replace(/\s+/g, ' ').trim();
  if (address.length === 0) return null;
  // Something to find on a map has at least two characters that are not spaces or ASCII
  // punctuation ("-", "?", "..." are not places).
  if ((address.match(/[^\s!-/:-@[-`{-~]/g) ?? []).length < 2) return null;
  if (LINK_PATTERN.test(address) || CONFERENCE_PATTERN.test(address)) return null;
  const label = address.toLowerCase().replace(/[.!:;,]+$/u, '').trim();
  if (VIRTUAL_LABELS.has(label)) return null;
  return address.slice(0, MAX_ADDRESS_CHARS);
}

/** The route-preview URL of `app` to `address` (by car; the user can switch in the maps app). */
export function directionsUrl(app: MapsApp, address: string): string {
  const destination = encodeURIComponent(address);
  switch (app) {
    case 'apple':
      return `https://maps.apple.com/?daddr=${destination}&dirflg=d`;
    case 'waze':
      return `https://waze.com/ul?q=${destination}&navigate=yes`;
    default:
      return `https://www.google.com/maps/dir/?api=1&destination=${destination}`;
  }
}
