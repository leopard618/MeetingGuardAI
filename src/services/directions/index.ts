/**
 * DIRECTIONS area public API (1.7.1, owner: directions): the Directions button's address rule,
 * the maps app choice and opening a route. May import core and i18n only.
 */
export { MAPS_APPS, directionsAddress, directionsUrl, isMapsApp, type MapsApp } from './directions';
export { getMapsApp, mapsAppOptions, openDirections, setMapsApp, useMapsApp, useOpenDirections } from './mapsApp';
