import { z } from 'zod';

/**
 * The six supported cities in data/seed/restaurants.json.
 */
export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Chennai',
  'Delhi',
  'Hyderabad',
  'Mumbai',
  'Pune',
] as const;

export const CitySchema = z.enum(SUPPORTED_CITIES);
export type SupportedCity = z.infer<typeof CitySchema>;

export interface Coordinates {
  lat: number;
  lng: number;
}

/**
 * Deterministic default city hub coordinates (verified inside seed bounding boxes).
 * Used for POST /api/eval/token users and as fallback when a user omits lat/lng.
 */
export const CITY_DEFAULT_COORDS: Record<SupportedCity, Coordinates> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export function getDefaultCityCoords(city: SupportedCity): Coordinates {
  return CITY_DEFAULT_COORDS[city];
}

export function normalizeCity(raw: string): SupportedCity | null {
  const normalized = raw.trim().toLowerCase();
  return SUPPORTED_CITIES.find((c) => c.toLowerCase() === normalized) ?? null;
}
