/**
 * The maps app choice (Settings > Directions) and opening a route (owner: directions).
 *
 * The choice is per DEVICE, like the theme (GLOBAL_STORAGE_KEYS.mapsApp): Apple Maps exists only on
 * the iPhone, and the maps apps installed differ per phone. Nothing goes to Firestore.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Platform } from 'react-native';

import { GLOBAL_STORAGE_KEYS } from '../../core/identifiers';
import { createLogger } from '../../core/logger';
import { useT } from '../../i18n';
import { directionsUrl, effectiveMapsApp, mapsAppsFor, type DirectionsPlatform, type MapsApp } from './directions';

const log = createLogger('directions');

const platform = Platform.OS as DirectionsPlatform;

let current: MapsApp = effectiveMapsApp(null, platform);
let loaded: Promise<MapsApp> | null = null;
const listeners = new Set<(app: MapsApp) => void>();

function load(): Promise<MapsApp> {
  if (!loaded) {
    loaded = AsyncStorage.getItem(GLOBAL_STORAGE_KEYS.mapsApp)
      .then((stored) => {
        current = effectiveMapsApp(stored, platform);
        listeners.forEach((listener) => listener(current));
        return current;
      })
      .catch((error: unknown) => {
        log.warn('could not read the maps app choice', error);
        return current;
      });
  }
  return loaded;
}

export function mapsAppOptions(): readonly MapsApp[] {
  return mapsAppsFor(platform);
}

export async function getMapsApp(): Promise<MapsApp> {
  return load();
}

export async function setMapsApp(app: MapsApp): Promise<void> {
  current = effectiveMapsApp(app, platform);
  loaded = Promise.resolve(current);
  listeners.forEach((listener) => listener(current));
  await AsyncStorage.setItem(GLOBAL_STORAGE_KEYS.mapsApp, current);
}

/** The current choice; re-renders when it changes. */
export function useMapsApp(): MapsApp {
  const [app, setApp] = useState(current);
  useEffect(() => {
    listeners.add(setApp);
    void load().then(setApp);
    return () => {
      listeners.delete(setApp);
    };
  }, []);
  return app;
}

/** Opens the route to `address` in the chosen maps app; false when no app could open it. */
export async function openDirections(address: string): Promise<boolean> {
  const app = await load();
  try {
    await Linking.openURL(directionsUrl(app, address));
    return true;
  } catch (error) {
    log.warn(`could not open ${app} directions`, error);
    if (app === 'google') return false;
    // The web page of Google Maps opens in any browser.
    try {
      await Linking.openURL(directionsUrl('google', address));
      return true;
    } catch {
      return false;
    }
  }
}

/** openDirections with the error message (an Alert, like a meeting link that does not open). */
export function useOpenDirections(): (address: string) => void {
  const t = useT();
  return useCallback(
    (address: string) => {
      void openDirections(address).then((opened) => {
        if (!opened) Alert.alert(t('common:directions.openFailed'));
      });
    },
    [t],
  );
}
